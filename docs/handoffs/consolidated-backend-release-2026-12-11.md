# Consolidated backend release

December 11, 2026

[PR #335](https://github.com/EricAnalysis/eightforge-os/pull/335) consolidated the qualified pricing, contractual authority, canonical identity and Validator finding-preservation code into one production-target build. The two migration PRs have a [separate readiness report](./backend-migration-readiness-332-334-2026-12-11.md).

## Release identity

| Evidence | Exact pin |
| --- | --- |
| GitHub main before release | `ebd318be8a121fa31a3bcffa1db1b0628d713d82` |
| Qualified integration head | `c99d54bd0cec3a90d25b682ba3fd45af01539896` |
| GitHub main merge | `ee34eb296fbf636b7d22cad4ae41da0a01180ebc` |
| Qualified, GitHub test merge and production source tree | `496e243056017d4a2ede66cf6887cd5874b0af0f` |
| Production-target Vercel deployment | `dpl_5rjwFQCDVh3j9F21pttcshFdW64i` |
| Prior Ready rollback deployment | `dpl_3vnofvKZ4PDCYsVsfRqxu2naGMHz`, from `9cf61d8daa4c79a02ae1318b215ed6c9b43537a4` |

The supplied main pin did not resolve. The production delivery used the verified origin main and previous handoff pin. The GitHub test merge, candidate and merged main had the identical Git tree. Vercel's production target identifies the merge SHA. There are no Supabase path changes in that tree.

| Release group | Qualified PR heads included in main |
| --- | --- |
| A · Pricing | #326 `b9902197e61f12f74f73bc6ea850801ff107901c`, #327 `5aa139abf7c5d1705e28889638b10a362e7c73ee` |
| B · Contractual authority | #328 `ab37b576a3e5d9d38b4b071b96bd66fa2c252e9e`, #329 `451fbe79bf83036151b1ba5c76c75e92840a7312` |
| C · Canonical identity | #330 `4dfce5ccf668cde6a324216ef1b6a97291730a0b`, #331 `ad714f5037582378227e8b96ebaa026a4f073d85` |
| D · Finding preservation | #333 `94cd43a029ff7cc37b4e5cd2bf0eb9422b847484` |

GitHub recognized the PRs directly based on main as merged. The two stacked PRs, #327 and #329, were closed after verifying their exact heads were present in main. GitHub declined to retarget them because both heads were already contained in main.

## Acceptance and corrections

- Reused the [qualification of PRs #326–#329](./backend-pr-326-329-qualification-2026-12-11.md) and its targeted pricing, party, instrument and email checks. The standalone contractual authority boundary and the shared #324 ceiling resolver remain in place. Both pricing PRs traveled together.
- #330 and #331 added typed and namespaced references and kept same-scheme conflicts in the human decision path. The integration fix normalized whitespace before reference matching (#19), avoided per-match scans of prior identifier spans (#21), and bounded list evidence with explicit truncation (#22). It also rejected an unmatched base reference, contradictory references and dependent instruments. The persisted invoice rate comparison now uses the same contract binding as the invoice skill. Raw evidence remains available.
- #333 now traces the active party-partition producer, leaves the retired schedule requirement unmapped, and retains disabled, muted, skipped, failed and unknown rule findings. Held findings feed published state and approval, with existing decisions and execution items protected. The tests verify the actual rule identifiers against the integrated producer mapping.
- The combined release passed 215 targeted tests and TypeScript. Full Vitest passed with 8,006 tests and 154 skipped. Ask's deterministic two-pass diagnostic and Vercel's normal preview checks passed. Security findings from the previous and current groups were addressed by code and regression evidence under the owner's instruction to keep paid Vercel Agent reviews disabled. Historical Vercel findings were left in the tracker for audit. [Full Vitest PR](https://github.com/EricAnalysis/eightforge-os/actions/runs/48809697717) · [Full Vitest branch](https://github.com/EricAnalysis/eightforge-os/actions/runs/48809648958) · [Ask diagnostic](https://github.com/EricAnalysis/eightforge-os/actions/runs/48809697595) · [Vercel preview](https://vercel.com/ericanalysis-projects/eightforge-os/7YowAuHQiGjEQKZ6XqSmAqAMaE3J)

## Production smoke and rollback

Production main CI passed on the exact deployed SHA. The production-target artifact was staged with automatic custom-domain assignment off. Its protected URL reached the application's sign-in screen before traffic moved. [Main CI](https://github.com/EricAnalysis/eightforge-os/actions/runs/48810711556) · [Production deployment](https://vercel.com/ericanalysis-projects/eightforge-os/5rjwFQCDVh3j9F21pttcshFdW64i)

The first promotion served the project and stored pricing view. At 10:16–10:17 a.m. Eastern, two contractual-ceiling reads returned 503 and two resolution-queue reads returned 500. Supabase API Gateway logged 500s for document and extraction reads in the same window, and PostgreSQL recorded statement timeouts. The same two application routes also returned 200 on the candidate outside the timeout window. Rolled back all three aliases to the prior deployment. Authenticated ceiling and resolution reads returned 200 after rollback. [Supabase logs](https://supabase.com/dashboard/project/jpzeckefppmiujwajgvk/logs)

Re-promoted the same artifact at 10:22 a.m. Eastern after the timeout window. Ran the authenticated smoke sequentially on Golden Project. Project Overview and Project Truth showed the governing agreement and withheld the ceiling pending a verified effective date. Validator rendered saved findings. The resolution queue loaded. Pricing Assembly showed 117 stored rows labeled as observed pricing, with governing-rate and eligibility decisions directed to Validator. No case was submitted to Ask or ForgeWing. The Ask release proof is the deterministic CI diagnostic.

All eight ceiling and resolution requests recorded after the retry returned HTTP 200. The promotion window contained 245 recorded requests, zero 5xx responses, and zero error or fatal runtime logs. `eightforge.app`, `www.eightforge.app` (redirect), and `eightforge-os.vercel.app` all resolve to the qualified deployment. Automatic custom-domain assignment remains off. The ready prior deployment was used for the successful rollback and remains the traffic rollback target. [Rollback deployment](https://vercel.com/ericanalysis-projects/eightforge-os/3vnofvKZ4PDCYsVsfRqxu2naGMHz)

Native email extraction stayed off. Neither production email environment switch was configured. No hosted reprocessing, production data mutations, provider calls, migrations, or recovery scheduling were performed during the release qualification and smoke.

Stored pre-release evidence retains its original provenance. The seven private Neenah cases remain pending corpus access before native email enablement. Migration approvals and the deferred Validator publication fences are tracked in the migration readiness report.
