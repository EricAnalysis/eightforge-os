# Supabase server credential scope

The server selects a non-blank `SUPABASE_SECRET_KEY` first and uses `SUPABASE_SERVICE_ROLE_KEY` when the preferred value is absent or blank. A failure of the selected credential stops the request.

Opaque credentials under either variable name are supported only at the verified EightForge Supabase Production origin in the Vercel Production scope. Vercel Preview, Vercel Development, and custom non-production scopes require a legacy service-role JWT whose project reference matches the isolated native Supabase URL. They refuse the EightForge Production endpoint. Docker development continues to use its own local legacy service-role JWT.

## Generate the binding securely

`EIGHTFORGE_SUPABASE_CREDENTIAL_BINDING` is a lowercase, 64-character SHA-256 hex digest of UTF-8 `JSON.stringify([scope, apiUrl, key])`. The digest detects configuration drift. It is not proof of issuance. Verify the candidate independently against its intended Supabase project with a non-mutating admin request before generating the digest. A successful admin `listUsers({ page: 1, perPage: 1 })` can be recorded as HTTP status only.

Run the following in PowerShell with Node 24. Use an access-controlled dotenv file for exactly one intended deployment scope. Supply a new output filename in an access-controlled directory. The command writes the digest without displaying it.

```powershell
$source = 'C:\private\verified-supabase.env'
$output = 'C:\private\verified-supabase-binding.txt'
$scope = 'production' # Or, for example, 'preview:your-branch'
@'
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { parseEnv } from 'node:util';

try {
  const [source, output, scope] = process.argv.slice(2);
  const env = parseEnv(readFileSync(source, 'utf8'));
  const apiUrl = new URL(env.SUPABASE_URL ?? env.NEXT_PUBLIC_SUPABASE_URL).href.replace(/\/$/, '');
  const credential = env.SUPABASE_SECRET_KEY?.trim() || env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (!scope || !credential) throw new Error();
  const digest = createHash('sha256').update(JSON.stringify([scope, apiUrl, credential]), 'utf8').digest('hex');
  writeFileSync(output, digest + '\n', { flag: 'wx', mode: 0o600 });
  console.log('Binding saved to the protected file.');
} catch {
  console.error('Binding generation failed.');
  process.exitCode = 1;
}
'@ | node --input-type=module - $source $output $scope
```

The runtime accepts the binding as either a Vercel Config or Secret variable. Prefer Secret where available to limit access to the credential fingerprint. Server credential values themselves belong in Secret variables. Keep the binding and both server keys out of browser-facing configuration.

## Configure each environment

| Environment | Configuration |
| --- | --- |
| Production | Scope the verified opaque key to Production as `SUPABASE_SECRET_KEY`. Set the matching binding in Production with scope `production`. Use the verified EightForge Production URL and its corresponding public configuration. If retaining a legacy fallback, scope it to Production. |
| Default Preview | Remove inherited Production database URLs, browser configuration, and both server credentials from Preview. Leave the default server keys and binding unset. A binding for one branch cannot authorize another. |
| Branch-specific Preview and custom non-production | Use an isolated native Supabase project and its matching public settings and verified legacy `SUPABASE_SERVICE_ROLE_KEY`. Leave `SUPABASE_SECRET_KEY` unset. Bind the legacy key only on that branch. With Vercel system variables enabled, the scope is `<VERCEL_TARGET_ENV or VERCEL_ENV>:<VERCEL_GIT_COMMIT_REF or VERCEL_URL>`. |
| Development | Keep Production values out of Development. Use the local stack's legacy JWT for ordinary development and Docker. Vercel Development with a hosted database uses an isolated legacy credential and the corresponding Development scope and branch in the binding. |
| Existing `.env.local` | A working standalone legacy JWT paired with its corresponding native or local endpoint requires no new binding. An isolated local workflow should use separate local configuration and local credentials. A legacy key for a custom hostname requires a binding. |

## Rotate and clear older Preview exposure

Verify the issuing project and perform the admin check again when a key changes. Set the new credential and regenerate the matching scoped binding before allowing a deployment. An integration refresh that changes a credential requires the same re-verification. A legacy rollback requires a matching binding in scopes that require one. Clear a retired binding in a standard legacy-only environment.

Vercel applies changes only to new deployments. Review older deployments from affected Preview scopes, including direct deployment URLs. Have the authorized owner restrict or retire any deployment retaining an inappropriate credential. A corrected alias or a new deployment does not update an older deployment's environment. Verify effective scope isolation and the actual replacement before pushing this change.

Dedicated engineering workers reject admin keys under either variable name. Frozen evaluation commands reject inherited preferred keys while preserving their pinned sources.
