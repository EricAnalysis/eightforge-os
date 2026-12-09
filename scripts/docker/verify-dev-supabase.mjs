import { spawn } from 'node:child_process';
import { lstatSync, readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import {
  resolveSupabaseServerCredential,
  SUPABASE_CREDENTIAL_BINDING,
  SUPABASE_SERVER_CREDENTIAL_KEYS,
} from '../../lib/server/supabaseServerCredential.mjs';

const configFile = '/run/secrets/docker-dev-supabase';
const requiredKeys = [
  'NEXT_PUBLIC_SUPABASE_URL',
  'SUPABASE_URL',
  'NEXT_PUBLIC_SUPABASE_ANON_KEY',
];
const credentialKeys = [...SUPABASE_SERVER_CREDENTIAL_KEYS, SUPABASE_CREDENTIAL_BINDING];
const permittedKeys = [...requiredKeys, ...credentialKeys];

// Docker Desktop maps the API port on the Windows host into the container.
// Keep both ends of each approved pair here, outside the runtime config.
const approvedTargets = new Map([
  ['http://127.0.0.1:54321', 'http://host.docker.internal:54321'],
  ['http://localhost:54321', 'http://host.docker.internal:54321'],
]);

function isLocalLegacyKey(key, role) {
  if (!/^[\w-]+\.[\w-]+\.[\w-]+$/.test(key)) return false;

  try {
    const claims = JSON.parse(Buffer.from(key.split('.')[1], 'base64url').toString('utf8'));
    return claims.role === role && !Object.hasOwn(claims, 'ref');
  } catch {
    return false;
  }
}

export function validateConfig(config) {
  if (Object.keys(config).some((key) => !permittedKeys.includes(key))) {
    throw new Error('The development config may contain only the permitted Supabase settings.');
  }

  for (const key of requiredKeys) {
    if (!config[key]?.trim()) throw new Error(`Missing required development setting ${key}.`);
  }

  const browser = config.NEXT_PUBLIC_SUPABASE_URL.replace(/\/$/, '');
  const server = config.SUPABASE_URL.replace(/\/$/, '');
  if (!approvedTargets.has(browser) || approvedTargets.get(browser) !== server) {
    throw new Error('Configure an approved pair of local browser and container Supabase URLs.');
  }

  const publicKey = config.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!/^sb_publishable_[\w-]+$/.test(publicKey) && !isLocalLegacyKey(publicKey, 'anon')) {
    throw new Error('Use the local Supabase publishable or legacy anon key for the browser.');
  }

  const serverKey = resolveSupabaseServerCredential(server, config);
  if (!serverKey || (!/^sb_secret_[\w-]+$/.test(serverKey) && !isLocalLegacyKey(serverKey, 'service_role'))) {
    throw new Error('Use the local Supabase secret or legacy service-role key for the server.');
  }

  return { ...config, NEXT_PUBLIC_SUPABASE_URL: browser, SUPABASE_URL: server };
}

function loadConfig() {
  // These are the dotenv names Next.js reads in development. A checkout mount
  // or stale container with any of these files must fail before Next starts.
  for (const name of ['.env', '.env.local', '.env.development', '.env.development.local']) {
    if (lstatSync(name, { throwIfNoEntry: false })) {
      throw new Error('Remove workstation dotenv files from the container application directory.');
    }
  }

  let config;
  try {
    config = parseEnv(readFileSync(configFile, 'utf8'));
  } catch {
    throw new Error('Provide the development-only .env.docker-dev.local configuration.');
  }

  return validateConfig(config);
}

function start() {
  let config;
  try {
    config = loadConfig();
  } catch (error) {
    console.error(`[docker-dev] ${error.message}`);
    process.exitCode = 1;
    return;
  }

  const env = { ...process.env };
  for (const key of credentialKeys) delete env[key];
  const server = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'dev', '--hostname', '0.0.0.0'], {
    env: { ...env, ...config, NODE_ENV: 'development' },
    stdio: 'inherit',
  });
  const stop = (signal) => server.kill(signal);
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  server.on('error', () => {
    console.error('[docker-dev] Could not start Next.js.');
    process.exitCode = 1;
  });
  server.once('exit', (code, signal) => {
    process.exitCode = code ?? (signal === 'SIGINT' || signal === 'SIGTERM' ? 0 : 1);
  });
}

if (import.meta.main) start();
