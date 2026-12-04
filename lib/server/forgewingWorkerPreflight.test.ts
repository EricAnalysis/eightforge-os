import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';


const SCRIPT = 'scripts/workers/forgewing-worker-preflight.mjs';

function run(env: Record<string, string>): { code: number; output: string } {
  try {
    const output = execFileSync(process.execPath, [SCRIPT, '--checkout', process.cwd()], {
      encoding: 'utf8', env: { PATH: process.env.PATH ?? '', ...env } as unknown as NodeJS.ProcessEnv,
    });
    return { code: 0, output };
  } catch (error) {
    const failure = error as { status?: number; stdout?: string };
    return { code: failure.status ?? -1, output: failure.stdout ?? '' };
  }
}

const token = (role: string) => {
  const b = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${b({ alg: 'HS256' })}.${b({ role, exp: Math.floor(Date.now() / 1000) + 30 * 86_400 })}.signature-secret-part`;
};

describe('Forgewing worker host preflight (S8)', () => {
  it('reads its model list from the registry and keeps no list of its own', () => {
    const script = readFileSync(SCRIPT, 'utf8');
    expect(script).toContain("import(new URL('../../lib/server/ai/forgewingModelRegistry.ts', import.meta.url))");
    expect(script).not.toMatch(/claude-(sonnet|opus|haiku)-\d/);
  });

  it('reports the registry default as compatible and an unregistered pin as unavailable', () => {
    const base = { SUPABASE_URL: 'x', SUPABASE_PUBLISHABLE_KEY: 'y', ANTHROPIC_API_KEY: 'test',
      FORGEWING_ENGINEERING_WORKER_ACCESS_TOKEN: token('forgewing_engineering_worker'),
      FORGEWING_SHADOW_ENABLED: '1', FORGEWING_REPOSITORY_PLAN_GUIDANCE_ENABLED: '1' };
    const fallback = run(base);
    expect(fallback.output).toContain('PASS  model registry readable');
    expect(fallback.output).toContain('claude-sonnet-5-5 (compatible)');
    const retired = run({ ...base, FORGEWING_MODEL: 'claude-sonnet-4-6' });
    expect(retired.output).toContain('not an active registry model');
    expect(retired.output).toContain('FAIL  selected model available for provider reasoning');
  }, 60_000);

  it('fails closed without a worker token, or with a service-role token or key', () => {
    expect(run({ SUPABASE_URL: 'x', SUPABASE_PUBLISHABLE_KEY: 'y' }).code).toBe(1);
    const serviceRole = run({ SUPABASE_URL: 'x', SUPABASE_PUBLISHABLE_KEY: 'y',
      FORGEWING_ENGINEERING_WORKER_ACCESS_TOKEN: token('service_role') });
    expect(serviceRole.code).toBe(1);
    expect(serviceRole.output).toContain('FAIL  worker token role is exactly forgewing_engineering_worker');
    const withKey = run({ SUPABASE_URL: 'x', SUPABASE_PUBLISHABLE_KEY: 'y', SUPABASE_SERVICE_ROLE_KEY: 'k',
      FORGEWING_ENGINEERING_WORKER_ACCESS_TOKEN: token('forgewing_engineering_worker') });
    expect(withKey.output).toContain('FAIL  SUPABASE_SERVICE_ROLE_KEY absent from the worker environment');
  }, 60_000);

  it('never prints the token', () => {
    const secret = token('forgewing_engineering_worker');
    const result = run({ SUPABASE_URL: 'x', SUPABASE_PUBLISHABLE_KEY: 'y', FORGEWING_ENGINEERING_WORKER_ACCESS_TOKEN: secret });
    expect(result.output).not.toContain('signature-secret-part');
    expect(result.output).not.toContain(secret.split('.')[1]!);
  }, 60_000);

  it('reports a suspended repository-plan model as unavailable when reasoning gates are on', () => {
    const result = run({ SUPABASE_URL: 'x', SUPABASE_PUBLISHABLE_KEY: 'y', ANTHROPIC_API_KEY: 'test',
      FORGEWING_ENGINEERING_WORKER_ACCESS_TOKEN: token('forgewing_engineering_worker'),
      FORGEWING_SHADOW_ENABLED: '1', FORGEWING_REPOSITORY_PLAN_GUIDANCE_ENABLED: '1',
      FORGEWING_SUSPENDED_MODELS: 'claude-sonnet-5-5' });
    expect(result.code).toBe(1);
    expect(result.output).toContain('suspended: provider reasoning stays disabled');
    expect(result.output).toContain('FAIL  selected model available for provider reasoning');
  }, 60_000);
});
