# Atomic persistence migrations release

December 11, 2026

The owner authorized controlled production application of two migrations and
their qualified application changes:
[#332](https://github.com/EricAnalysis/eightforge-os/pull/332) and
[#334](https://github.com/EricAnalysis/eightforge-os/pull/334). Both shipped in
sequence. Each migration was applied once, by the Supabase GitHub integration
on merge, and verified before its application was promoted. This release does
not grant complete V1 publication authority. See
[Authority limits](#authority-limits).

Baseline: [PR #335](https://github.com/EricAnalysis/eightforge-os/pull/335)
production merge `ee34eb296fbf636b7d22cad4ae41da0a01180ebc`, tree
`496e243056017d4a2ede66cf6887cd5874b0af0f`, deployment
`dpl_5rjwFQCDVh3j9F21pttcshFdW64i`. Inputs were the
[consolidated release record](./consolidated-backend-release-2026-12-11.md),
the [migration readiness report](./backend-migration-readiness-332-334-2026-12-11.md)
and the [publication runbook](../runbooks/validation-publication.md).

## Release identity

| Record | Phase 1: atomic fact anchors (#332) | Phase 2: atomic Validator publication (#334) |
| --- | --- | --- |
| Migration | `20261205010000_atomic_document_fact_anchor.sql` | `20261210010000_validation_run_atomic_publication.sql` |
| File SHA-256 | `f7fdd2126224b6805d38ba8f970ed2ef1457527529c8eab085d4c63ace0a2f6d` | `8e92bb16e59530736314e3ec23ef664cb03b9e35b6209e151190d2ae1decd496` |
| Qualified SQL commit | `b7db77d1e893c61bd102cab7ee1427790ef227a7` | `faefed542e7a7d0909234259dda57c62cb4e195f` |
| Application correction | Same commit | `bd9bbf0b61a8d1093315defccf044a2ebd044bc8`, plus `89cd385` (recovery route test) |
| Final candidate | `12eff3a575089d450db18f77a83ad32ea41dca8d` | `eaaf0a22a088cd32466d3f0b14b6244d892e0bc7` |
| Candidate and merge tree | `db7814025d8ce3faf15b25c2a9acda4fe167e831` | `e5c9f278436697dcaabd6f16f8e9a865a856a46e` |
| Main merge | `aea9ca3f1769a740ced93968a44d735a21c4dc0d`, 15:47:22 UTC | `07c4d83d69029fb25d4d15a0b25f51f8d7b38186`, 16:00:21 UTC |
| Ledger row | `20261205010000 atomic_document_fact_anchor`, 4 statements, ledger 146 to 147 | `20261210010000 validation_run_atomic_publication`, 39 statements, ledger 147 to 148 |
| Production deployment | `dpl_ASPrtDb5fTXZBvguxwMnnBvdGyod`, promoted about 15:52 UTC | `dpl_HCXVgvBX9zeF67U9fXkcFAhECuWF`, promoted about 16:04 UTC |
| Rollback deployment | `dpl_5rjwFQCDVh3j9F21pttcshFdW64i` (#335) | `dpl_ASPrtDb5fTXZBvguxwMnnBvdGyod` (Phase 1) |

Each final candidate is a merge of then-current main into the qualified branch.
The qualified commit stays in history, and the migration bytes are unchanged.
Each candidate's tree equals the tree that GitHub merged into main. The #334
migration, rollback SQL, PB, PR and concurrency proof assets are byte-identical
to `faefed5`. The #332 migration is byte-identical to `b7db77d`.

## CI evidence

| Run | Phase 1 (`12eff3a` / `aea9ca3`) | Phase 2 (`eaaf0a2` / `07c4d83`) |
| --- | --- | --- |
| Full Vitest, candidate | [push](https://github.com/EricAnalysis/eightforge-os/actions/runs/48816434343) and [PR](https://github.com/EricAnalysis/eightforge-os/actions/runs/48816440823): 8,011 passed, 154 skipped | [push](https://github.com/EricAnalysis/eightforge-os/actions/runs/48818736174) and [PR](https://github.com/EricAnalysis/eightforge-os/actions/runs/48818744883): 8,032 passed, 154 skipped |
| PostgreSQL replay, candidate | [FA1–FA6](https://github.com/EricAnalysis/eightforge-os/actions/runs/48816440898/job/150093296445) | [FA1–FA6, PB1–PB13, PR1–PR5, C1–C4](https://github.com/EricAnalysis/eightforge-os/actions/runs/48818744801) |
| Ask diagnostic | n/a | [Passed](https://github.com/EricAnalysis/eightforge-os/actions/runs/48818744802) |
| Main after merge | [Full Vitest](https://github.com/EricAnalysis/eightforge-os/actions/runs/48817545920), [replay](https://github.com/EricAnalysis/eightforge-os/actions/runs/48817546002/job/150097218172), Supabase deploy check passed | [Full Vitest](https://github.com/EricAnalysis/eightforge-os/actions/runs/48819993512) (8,032 passed, 154 skipped), [replay](https://github.com/EricAnalysis/eightforge-os/actions/runs/48819993489/job/150105932129), Supabase deploy check passed |

Vercel preview builds passed for both candidates. Paid Vercel Agent reviews
stayed disabled. The Phase 2 replay applies `20261205010000` before
`20261210010000`, so its PB, PR and C cases ran against the deployment order
production received. The SQL and its dependencies were unchanged, so the
earlier PB1–PB13, PR1–PR5 and C1–C4 qualification still applies. They also
passed again on the final candidate.

Local gates on Node 24.23.0 matched CI. Phase 1 passed TypeScript and 97
anchor-related tests. Phase 2 passed TypeScript and 118 focused tests covering
the Validator publisher, the trigger, recovery, the recovery route and the anchor route.

## Production procedure and verification

**Pre-apply health.** The statement timeouts recorded in the #335 release came
from 15:16 to 15:17 UTC. They were authenticated-role reads that hit the 8 s
limit while the first promotion was warming. No timeout, deadlock or 5xx
occurred from 15:20 UTC through the end of this release. Before each merge,
the database showed no active client statements, no ungranted locks and no
long transactions. It used 14 of 60 connections.

**Phase 1 catalog.** The pre-merge ledger head was `20261105120200` with 146 rows.
After the merge:

- The ledger recorded `20261205010000` once.
- `record_document_fact_anchor(...)` exists as a `SECURITY DEFINER` function
  with `search_path=""`, returning `SETOF document_fact_anchors`. Its ACL is
  `{postgres=X, service_role=X}`, and `anon` and `authenticated` cannot execute it.
- The live function body MD5 `d1936587d35a3397b4378b636b7dfc2c` matches the file.
- `anon` and `authenticated` lost INSERT and UPDATE on `document_fact_anchors`
  and keep SELECT. `service_role` keeps INSERT and UPDATE, so the previous
  application stays compatible. The three RLS policies are unchanged.
- Counts were unchanged: 0 anchors, 7 overrides and 2,515 activity events.
- PostgREST's `pgrst_ddl_watch` event trigger is enabled, so the schema cache
  reloaded on the DDL.

**Phase 2 catalog.** Before the merge, `activity_events_event_type_check`
matched the pre-migration text. None of the publication objects existed, and
the counts were 2,515 activity events, 179 runs, 486 findings, 2,885 evidence
rows and 11 projects. After the merge:

- The ledger recorded `20261210010000` once.
- The constraint includes `validation_finding_resolved` and
  `validation_finding_changed` and is validated.
- Both ledger tables exist with RLS enabled. Only `service_role` has SELECT,
  and no role has INSERT.
- Six functions exist with `search_path=""` and ACL
  `{postgres=X, service_role=X}`. The five RPCs are `SECURITY DEFINER`.
- Four enabled authority triggers are on `projects`, which fires only on
  `validation_status` and `validation_summary_json`, and on
  `project_validation_runs`, `project_validation_findings` and
  `project_validation_evidence`.
- All existing counts are unchanged, and the publications table is empty.

The integration applied the whole migration at 16:00:57 UTC with no lock wait
and no error. A browser code review confirmed that client components only
SELECT the newly fenced tables.

**Read-only smoke.** The smoke ran after each promotion. All three aliases resolved to the new
deployment, and `www.eightforge.app` returned a 308 redirect to
`eightforge.app`. The landing and login pages returned 200. Signed-out POSTs to
both anchor routes returned 401 before any database call. The recovery route
returned `503 recovery_not_configured` for unauthenticated and wrong-token
requests (see below). Vercel recorded no error, fatal or warning runtime logs.
Supabase recorded no 5xx, no statement timeout and no authority refusal.

No production validation run was submitted, and no anchor was created or
replaced. No data was mutated, no hosted reprocessing or provider calls ran,
and recovery was not scheduled.

**Authenticated read-only smoke.** It ran on
`dpl_HCXVgvBX9zeF67U9fXkcFAhECuWF` from 16:17 to 16:18 UTC, after the owner
signed in to the built-in browser. No control that writes was used: not
Revalidate, Reprocess, Move, Remove or any resolution action.

- **Golden Project Overview:** approval gate Approved and $815,559.35 billed.
  Invoices 2026-002 ($534,757.10) and 2026-003 ($280,802.25) both MATCH with
  $0 at risk. The ceiling is unresolved pending a verified effective date.
  These values match the #324 and #335 records.
- **Validator:** gate Clear, 0 blockers and 339 of 339 stored findings
  resolved, rendered from the existing runs and evidence through the newly
  fenced tables.
- **Resolution queue:** loaded with nothing to resolve.
- **Document:** invoice 2026-003 opened. Its Facts ledger showed 26 facts,
  including human overrides with actor, machine value and per-fact anchor
  counts.
- **Requests:** every API request returned 200. These were session
  capabilities, operations, actionable summary, contract ceiling, approval
  status and history, resolution cases, the document, diagnostics, region
  assertions and the file. One contract-ceiling request was aborted as a
  duplicate client fetch, and its retry returned 200. Supabase recorded 283 of
  287 edge requests at 200 after 16:04 UTC, with no 5xx, no statement timeout
  and no authority refusal.
- **Runtime logs:** no errors. The warnings were the known
  `state-projection-shadow-mismatch` backlog, legacy decisions without
  `project_id` being omitted from the execution queue, and PDF.js
  `@napi-rs/canvas` polyfill notices. The shadow mismatch is the operational
  backlog item already recorded in the current handoff. The PDF.js notice also
  appears in the previous #335 deployment's logs. The legacy-decision notice is
  read-path filtering of existing rows. Neither migration touches that path.

## Open gates and findings

- **The publication path has not run in production.** `project_validation_publications` is empty.
  The next authorized or naturally triggered validation run is the first live
  publication. Check it with runbook step 4 and expect `published`,
  `activity_event_count >= 1` and `downstream_status = 'complete'`. A manual
  smoke run needs separate authorization.
- **`CRON_SECRET` is absent from the production deployment.** The recovery
  route fails closed: it returns 503 for every caller and runs nothing. Until
  the owner configures the secret, an operator cannot run recovery in
  production. A `failed` or abandoned `pending` downstream synchronization then
  stays recorded in the ledger until a later publication supersedes it. The two
  scheduled sweeps (`forgewing-shadow-cleanup`, `workflow-assessment-sweep`)
  check the same variable, so they probably fail the same way today. This is a
  pre-existing condition. Configuring the secret is an owner decision because it
  activates those sweeps. This session could not list environment variables
  (403).
- **Five validation runs have been in `running` for 61 to 199 days.** These are historical orphans
  from May 26 to October 10. The publisher refuses to publish them as
  superseded or stale, and nothing reaps them. They were left untouched. See
  run leases below.
- **The runbook's rollback trigger check was imprecise (corrected).** Its
  check, a `LIKE` on `%validation_publication_authority`, matches only the
  `projects` trigger and misses the other three. The PR3 proof is still sound
  because it also asserts `enforce_validation_publication_authority()` is gone,
  and the rollback drops that function without `CASCADE`. The runbook now checks
  the function and the triggers by their function. The qualified proof assets
  were not changed.
- **Recovery route coverage was missing (corrected in `89cd385`).** The new
  `lib/validator/validationDownstreamRecoveryRoute.test.ts` covers the missing
  secret, wrong or missing bearer tokens, the body bounds (limit 1–50, UUID
  run ID, boolean dry run), pass-through of a targeted dry run, the default GET
  batch and an opaque 503 on failure.

## Rollback

Traffic rollback uses Vercel's supported rollback and keeps the migrated
database, which is backward compatible.

- **Phase 2 incident:** roll traffic back to `dpl_ASPrtDb5fTXZBvguxwMnnBvdGyod`.
  The previous publisher still works against the migrated schema (PR1). Its
  service-role writes pass the authority triggers, and its
  `validation_finding_resolved` and `_changed` events are now accepted.
- **Phase 1 incident:** roll traffic back to `dpl_5rjwFQCDVh3j9F21pttcshFdW64i`.
  Both migrations stay compatible with it. Its anchor routes write as
  `service_role`, which keeps INSERT and UPDATE.
- **Git:** `git revert -m 1 07c4d83` and then, if needed, `git revert -m 1 aea9ca3`,
  each through the usual PR checks. Reverting a merge does not roll back the
  database.
- **Schema rollback** is not automatic and needs separate authorization.
  - #334: drain or account for pending downstream rows, revert the application
    first, then run `scripts/sql/rollback-20261210010000-validation-run-atomic-publication.sql`
    in one transaction (PR2–PR5). It drops the functions and triggers and
    clears claims. It keeps every ledger row, change-history row, replaced
    evidence, activity event and the widened constraint.
  - #332: retire the RPC only after callers are reverted. Restore browser-role
    table grants only if explicitly intended.
  - Preserve all anchor, override, activity, publication and human-decision
    records in every case.

## Authority limits

This release qualifies a transaction and retry boundary for anchors and
Validator publication. It is not complete V1 publication authority. These
remain separate dependencies, each needing its own qualification:

- **Input-revision freshness.** Supersession orders attempts by input-read time.
  It does not prove the inputs stayed current.
- **Run ownership and leases.** Any server process can publish any running run,
  and nothing reaps a run abandoned before publishing.
- **Approval authority fencing.** Approval snapshots and actions run after the
  commit and are not fenced to the publication.
- **Server-role write fencing.** `service_role` writers stay outside the
  publication RPC. These include the previous application, run creation and
  failure marking, human resolution routes and execution-item linking.
- **A1/A2 source promotion.**

Not activated: native email extraction, hosted reprocessing, paid AI calls,
recovery scheduling, full canonical authority, and Vercel Agent paid reviews.
