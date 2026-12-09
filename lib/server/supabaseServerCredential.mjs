import { createHash } from 'node:crypto';

if (typeof window !== 'undefined') {
  throw new Error('Supabase server credentials are available only on the server.');
}

export const SUPABASE_SERVER_CREDENTIAL_KEYS = /** @type {const} */ ([
  'SUPABASE_SECRET_KEY',
  'SUPABASE_SERVICE_ROLE_KEY',
]);
export const SUPABASE_CREDENTIAL_BINDING = 'EIGHTFORGE_SUPABASE_CREDENTIAL_BINDING';
// Project identity recorded in docs/runbooks/production-migration-apply.md.
export const EIGHTFORGE_PRODUCTION_SUPABASE_ORIGIN = 'https://jpzeckefppmiujwajgvk.supabase.co';

/** @typedef {Readonly<Record<string, string | undefined>>} Environment */

/** @param {Environment} env */
function deploymentScope(env) {
  if (!env.VERCEL && !env.VERCEL_ENV && !env.VERCEL_TARGET_ENV) return 'standalone';
  if (env.VERCEL_ENV === 'production' && (!env.VERCEL_TARGET_ENV || env.VERCEL_TARGET_ENV === 'production')) {
    return 'production';
  }

  const deployment = env.VERCEL_GIT_COMMIT_REF || env.VERCEL_URL;
  return deployment ? `${env.VERCEL_TARGET_ENV || env.VERCEL_ENV || 'preview'}:${deployment}` : null;
}

/** @param {string} credential */
function legacyClaims(credential) {
  const parts = credential.split('.');
  if (parts.length !== 3) return null;
  try {
    const claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    return claims && typeof claims === 'object' ? claims : null;
  } catch {
    return null;
  }
}

/**
 * Select once before constructing the SDK client. The binding detects
 * configuration drift; the deployment and target gates enforce isolation.
 * @param {string | undefined} url
 * @param {Environment} [env]
 * @returns {string | null}
 */
export function resolveSupabaseServerCredential(url, env = process.env) {
  const preferred = env.SUPABASE_SECRET_KEY?.trim();
  const credential = preferred || env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (!credential) return null;

  const opaque = /^sb_secret_[\w-]+$/.test(credential);
  if ((preferred && !opaque) || credential.startsWith('sb_publishable_')) {
    throw new Error('Invalid Supabase server credential configuration.');
  }

  let target;
  try {
    target = new URL(url ?? '');
  } catch {
    throw new Error('Invalid Supabase server URL configuration.');
  }
  if (!['http:', 'https:'].includes(target.protocol) || target.username || target.password) {
    throw new Error('Invalid Supabase server URL configuration.');
  }

  const scope = deploymentScope(env);
  const nonProductionDeployment = scope !== 'production' && scope !== 'standalone';
  const productionHost = new URL(EIGHTFORGE_PRODUCTION_SUPABASE_ORIGIN).hostname;
  if (opaque && (scope !== 'production' || target.href !== EIGHTFORGE_PRODUCTION_SUPABASE_ORIGIN + '/')) {
    throw new Error('Opaque Supabase server credentials are restricted to the verified Production endpoint.');
  }

  const claims = opaque ? null : legacyClaims(credential);
  const hostedRef = /^([a-z0-9-]+)\.supabase\.co$/.exec(target.hostname)?.[1];
  const localTarget = ['localhost', '127.0.0.1', '[::1]', 'host.docker.internal'].includes(target.hostname);
  if ((claims?.role && claims.role !== 'service_role') ||
      (claims?.ref && (localTarget || (hostedRef && hostedRef !== claims.ref)))) {
    throw new Error('Supabase server credential does not match the configured target or role.');
  }

  // A recomputed binding cannot authorize Production or an unverifiable
  // legacy key in a Vercel non-production deployment.
  if (nonProductionDeployment && (
    !hostedRef || target.href !== `https://${target.hostname}/` || target.hostname === productionHost ||
    claims?.role !== 'service_role' || claims?.ref !== hostedRef
  )) {
    throw new Error('Vercel non-production requires a legacy service-role key for its isolated Supabase project.');
  }

  const binding = env[SUPABASE_CREDENTIAL_BINDING]?.trim();
  if (opaque || nonProductionDeployment || (claims?.ref && !hostedRef) || binding) {
    const expected = scope && createHash('sha256')
      .update(JSON.stringify([scope, target.href.replace(/\/$/, ''), credential]))
      .digest('hex');
    if (!expected || binding !== expected) {
      throw new Error('Supabase server credential is not bound to this target and deployment scope.');
    }
  }

  return credential;
}

/** @param {string} message @param {Environment} [env] */
export function redactSupabaseServerCredentials(message, env = process.env) {
  const values = SUPABASE_SERVER_CREDENTIAL_KEYS
    .map((name) => env[name]?.trim())
    .filter(Boolean)
    .sort((first, second) => (second?.length ?? 0) - (first?.length ?? 0));
  for (const value of values) {
    if (value) message = message.replaceAll(value, '[redacted]');
  }
  return message;
}
