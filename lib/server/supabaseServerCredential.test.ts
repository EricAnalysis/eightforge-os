import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  EIGHTFORGE_PRODUCTION_SUPABASE_ORIGIN,
  redactSupabaseServerCredentials,
  resolveSupabaseServerCredential,
} from '@/lib/server/supabaseServerCredential.mjs';
import { validateConfig } from '../../scripts/docker/verify-dev-supabase.mjs';

const sandboxUrl = 'https://sandbox.supabase.co';
const productionUrl = EIGHTFORGE_PRODUCTION_SUPABASE_ORIGIN;
const productionRef = new URL(productionUrl).hostname.split('.')[0];
const preferred = 'sb_secret_synthetic';
const legacy = 'legacy-fixture';
const bind = (scope: string, url: string, key: string) =>
  createHash('sha256').update(JSON.stringify([scope, url, key])).digest('hex');

const jwt = (ref?: string) => 'fixture.' +
  Buffer.from(JSON.stringify({ role: 'service_role', ...(ref ? { ref } : {}) })).toString('base64url') +
  '.signature';

describe('Supabase server credential selection', () => {
  it('uses scoped secret-only and mixed configurations', () => {
    const env = {
      VERCEL_ENV: 'production',
      SUPABASE_SECRET_KEY: preferred,
      EIGHTFORGE_SUPABASE_CREDENTIAL_BINDING: bind('production', productionUrl, preferred),
    };
    expect(resolveSupabaseServerCredential(productionUrl, env)).toBe(preferred);
    expect(resolveSupabaseServerCredential(productionUrl, { ...env, SUPABASE_SERVICE_ROLE_KEY: legacy })).toBe(preferred);
  });

  it('preserves legacy-only environments and falls back for a blank preferred value', () => {
    expect(resolveSupabaseServerCredential(sandboxUrl, { SUPABASE_SERVICE_ROLE_KEY: legacy })).toBe(legacy);
    expect(resolveSupabaseServerCredential(sandboxUrl, {
      SUPABASE_SECRET_KEY: '  ',
      SUPABASE_SERVICE_ROLE_KEY: legacy,
    })).toBe(legacy);
    expect(resolveSupabaseServerCredential(sandboxUrl, {})).toBeNull();
    const localLegacy = jwt();
    expect(resolveSupabaseServerCredential('http://localhost:54321', {
      SUPABASE_SERVICE_ROLE_KEY: localLegacy,
    })).toBe(localLegacy);
  });

  it('rejects an invalid preferred value even when a legacy value is present', () => {
    expect(() => resolveSupabaseServerCredential(sandboxUrl, {
      SUPABASE_SECRET_KEY: 'misconfigured-secret',
      SUPABASE_SERVICE_ROLE_KEY: legacy,
    })).toThrow('Invalid Supabase server credential configuration.');
  });

  it('blocks inherited production credentials and binds Preview credentials to the branch', () => {
    const env = {
      VERCEL_ENV: 'preview',
      VERCEL_GIT_COMMIT_REF: 'feature-a',
      SUPABASE_SECRET_KEY: preferred,
      SUPABASE_SERVICE_ROLE_KEY: jwt('sandbox'),
      EIGHTFORGE_SUPABASE_CREDENTIAL_BINDING: bind('production', productionUrl, preferred),
    };
    expect(() => resolveSupabaseServerCredential(sandboxUrl, env)).toThrow('restricted to the verified Production endpoint');
    expect(() => resolveSupabaseServerCredential(productionUrl, env)).toThrow('restricted to the verified Production endpoint');

    const branchLegacy = env.SUPABASE_SERVICE_ROLE_KEY;
    const isolated = {
      ...env,
      SUPABASE_SECRET_KEY: '',
      EIGHTFORGE_SUPABASE_CREDENTIAL_BINDING: bind('preview:feature-a', sandboxUrl, branchLegacy),
    };
    expect(resolveSupabaseServerCredential(sandboxUrl, isolated)).toBe(branchLegacy);
    expect(() => resolveSupabaseServerCredential(sandboxUrl, {
      ...isolated, VERCEL_GIT_COMMIT_REF: 'feature-b',
    })).toThrow('not bound');
    expect(() => resolveSupabaseServerCredential(sandboxUrl, {
      ...isolated, SUPABASE_SECRET_KEY: preferred,
    })).toThrow('restricted to the verified Production endpoint');
  });

  it('rejects opaque or hosted legacy credentials inherited into local acceptance', () => {
    expect(() => resolveSupabaseServerCredential('http://127.0.0.1:54321', {
      SUPABASE_SERVICE_ROLE_KEY: preferred,
      EIGHTFORGE_SUPABASE_CREDENTIAL_BINDING: bind('standalone', 'http://127.0.0.1:54321', preferred),
    })).toThrow('restricted to the verified Production endpoint');
    expect(() => resolveSupabaseServerCredential('http://127.0.0.1:54321', {
      SUPABASE_SERVICE_ROLE_KEY: jwt('production'),
    })).toThrow('does not match');
  });


  it('refuses rebound Production and opaque Preview credentials even with current digests', () => {
    const preview = { VERCEL_ENV: 'preview', VERCEL_GIT_COMMIT_REF: 'branch' };
    for (const url of [productionUrl, sandboxUrl]) {
      expect(() => resolveSupabaseServerCredential(url, {
        ...preview,
        SUPABASE_SECRET_KEY: preferred,
        EIGHTFORGE_SUPABASE_CREDENTIAL_BINDING: bind('preview:branch', url, preferred),
      })).toThrow('restricted to the verified Production endpoint');
    }

    const productionLegacy = jwt(productionRef);
    expect(() => resolveSupabaseServerCredential(productionUrl, {
      ...preview,
      SUPABASE_SERVICE_ROLE_KEY: productionLegacy,
      EIGHTFORGE_SUPABASE_CREDENTIAL_BINDING: bind('preview:branch', productionUrl, productionLegacy),
    })).toThrow('isolated Supabase project');
  });

  it('rejects stale, changed, wrong-scope and wrong-endpoint Production bindings', () => {
    const production = { VERCEL_ENV: 'production', SUPABASE_SECRET_KEY: preferred };
    const current = bind('production', productionUrl, preferred);
    for (const digest of [
      bind('production', sandboxUrl, preferred),
      bind('preview:branch', productionUrl, preferred),
      bind('production', productionUrl, 'sb_secret_old_fixture'),
    ]) {
      expect(() => resolveSupabaseServerCredential(productionUrl, {
        ...production, EIGHTFORGE_SUPABASE_CREDENTIAL_BINDING: digest,
      })).toThrow('not bound');
    }
    expect(() => resolveSupabaseServerCredential(productionUrl, {
      ...production, SUPABASE_SECRET_KEY: 'sb_secret_changed_fixture',
      EIGHTFORGE_SUPABASE_CREDENTIAL_BINDING: current,
    })).toThrow('not bound');
    expect(() => resolveSupabaseServerCredential(sandboxUrl, {
      ...production, EIGHTFORGE_SUPABASE_CREDENTIAL_BINDING: bind('production', sandboxUrl, preferred),
    })).toThrow('restricted to the verified Production endpoint');
  });

  it('redacts configured credentials without selecting either one', () => {
    expect(redactSupabaseServerCredentials(`request rejected: ${preferred} ${legacy}`, {
      SUPABASE_SECRET_KEY: preferred,
      SUPABASE_SERVICE_ROLE_KEY: legacy,
    })).toBe('request rejected: [redacted] [redacted]');
  });
});

describe('Supabase admin SDK authentication', () => {
  function configureProduction() {
    vi.resetModules();
    vi.stubEnv('VERCEL', '1');
    vi.stubEnv('VERCEL_ENV', 'production');
    vi.stubEnv('VERCEL_TARGET_ENV', 'production');
    vi.stubEnv('SUPABASE_URL', productionUrl);
    vi.stubEnv('SUPABASE_SECRET_KEY', preferred);
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', legacy);
    vi.stubEnv('EIGHTFORGE_SUPABASE_CREDENTIAL_BINDING', bind('production', productionUrl, preferred));
  }

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.resetModules();
  });

  it('keeps the admission header and never retries with legacy after a preferred-key 401', async () => {
    configureProduction();

    const received: [string | null, string | null][] = [];
    const transport = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      received.push([headers.get('apikey'), headers.get('x-eightforge-processing-admission')]);
      return Response.json({ code: 'invalid_api_key', message: 'Rejected fixture credential' }, { status: 401 });
    });
    vi.stubGlobal('fetch', transport);
    const { getSupabaseAdmin } = await import('@/lib/server/supabaseAdmin');
    const { runWithDocumentProcessingAdmission } = await import('@/lib/server/documentProcessingAdmissionContext');
    const admin = getSupabaseAdmin()!;
    const result = await runWithDocumentProcessingAdmission('synthetic-admission', async () =>
      admin.from('document_extractions').select('id'));
    expect(result.status).toBe(401);
    expect(received).toEqual([[preferred, 'synthetic-admission']]);
  });

  it('reports an admin rejection as a server configuration error without logging the key', async () => {
    configureProduction();
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY', 'sb_publishable_fixture');
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const target = new URL(input instanceof Request ? input.url : input);
      if (target.pathname.endsWith('/auth/v1/user')) {
        return Response.json({ id: 'synthetic-user', email: 'fixture@example.invalid' });
      }
      if (target.pathname.endsWith('/rpc/is_platform_owner')) return Response.json(false);
      return Response.json({ message: preferred, code: preferred }, { status: 401 });
    }));
    const { getActorContext } = await import('@/lib/server/getActorContext');
    const request = new Request('https://eightforge.invalid', {
      headers: { authorization: 'Bearer synthetic-user-session' },
    });
    expect(await getActorContext(request)).toEqual({
      ok: false, status: 503, error: 'Supabase rejected the server credential',
    });
    expect(JSON.stringify(log.mock.calls)).not.toContain(preferred);
  });

});

describe('isolated entrypoints', () => {
  it('keeps Docker on local legacy keys even with a recomputed binding', () => {
    const target = 'http://host.docker.internal:54321';
    const env = {
      NEXT_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:54321',
      SUPABASE_URL: target,
      NEXT_PUBLIC_SUPABASE_ANON_KEY: 'sb_publishable_fixture',
      SUPABASE_SERVICE_ROLE_KEY: jwt(),
    };
    expect(validateConfig(env)).toEqual(env);
    expect(() => validateConfig({ ...env, SUPABASE_SECRET_KEY: preferred })).toThrow('restricted to the verified Production endpoint');
    const modern = {
      ...env,
      SUPABASE_SECRET_KEY: preferred,
      EIGHTFORGE_SUPABASE_CREDENTIAL_BINDING: bind('standalone', target, preferred),
    };
    expect(() => validateConfig(modern)).toThrow('restricted to the verified Production endpoint');
    expect(() => validateConfig({ ...modern, SUPABASE_URL: productionUrl })).toThrow('approved pair');
  });


  it('blocks the test-user seeder from Production even with --force', () => {
    let failure: { status?: number; stderr?: string } | undefined;
    try {
      execFileSync(process.execPath, ['scripts/seed-test-user.mjs', '--force'], {
        encoding: 'utf8',
        env: {
          ...process.env,
          NEXT_PUBLIC_SUPABASE_URL: productionUrl,
          NEXT_PUBLIC_SUPABASE_ANON_KEY: 'sb_publishable_fixture',
          E2E_TEST_USER_PASSWORD: 'synthetic-password',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (error) {
      failure = error as typeof failure;
    }
    expect(failure?.status).toBe(1);
    expect(failure?.stderr).toContain('test-user seeder is disabled for the EightForge Production project');
  });

  it('stops a byte-pinned evaluation at its CLI boundary without reporting the secret', () => {
    try {
      execFileSync(process.execPath, [
        'node_modules/vite-node/vite-node.mjs', '--config', 'vitest.config.ts',
        'scripts/evaluation/phase17/runPhase17ContinuationEvaluation.ts',
      ], { encoding: 'utf8', env: { ...process.env, SUPABASE_SECRET_KEY: preferred }, stdio: ['ignore', 'pipe', 'pipe'] });
      throw new Error('Frozen evaluation unexpectedly started');
    } catch (error) {
      const failure = error as { status?: number; stderr?: string };
      expect(failure.status).toBe(1);
      expect(failure.stderr).toContain('Frozen evaluation refuses SUPABASE_SECRET_KEY');
      expect(failure.stderr).not.toContain(preferred);
    }
  }, 20_000);
});
