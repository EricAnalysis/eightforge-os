# Gate 2 → Gate 3 migration-chain integration: Evidence (2026-11-16)

**Disposition: `GATE_3_GATE_2_INTEGRATION_CI_REPLAY_PASS_WITH_BLOCKERS`** (the combined CI fresh replay passes; release blockers are listed under [Result](#result)).

- **Gate 3 input:** `43ed0a6` (LEG-2/LEG-3 on FLAG-OFF `f442dc4`), tree `2f83a117`.
- **Gate 2 input:** `35e3454` (RPC refusal fix on corrected FDE S3 `ae8f418`), the qualified Gate 2 release candidate.
- **Commits:**
  - merge `d3f28b7` (tree `8e930398`);
  - 40001 fixture fix `f6df96c` (tree `c4df8f87`);
  - CI post-A1 fixture rewrite `4ee6a06` (tree `3f284ccd`).
- **Branch:** `claude/gate3-gate2-integration` (worktree `C:\Dev\eightforge-os-gate3-int`). It is a merge commit, not a rebase:
  - Gate 3's 28 commits include merges of `197fd90` and `53ed7d1`, so a linear rebase would rewrite history it shares with Gate 2.
  - The merge produces the same tree a rebase would have to reach, and keeps both inputs addressable.

## What changed relative to the Gate 3 input

Git's merge base is recent: both lines contain `53ed7d1`. Only these paths differ from `43ed0a6`:

| Path | Resolution |
|---|---|
| `supabase/migrations/20261108130000_workflow_assessment_claim_fencing_enforcement.sql` | Gate 2's corrected S3 (blob `0e7c149`, telemetry bound to the call ledger) replaces the vulnerable `74335fd`. |
| `scripts/sql/verify-workflow-assessment-claim-fencing.sql` | Gate 2's verifier (blob `81be0d9`), a 48-line superset that covers the S3 telemetry fix. |
| `scripts/verify-step0-migration-replay.sh` | Keeps Gate 3's A1-split harness (`run_fixture`, CRLF-safe concurrency script) and adds Gate 2's `verify-fde-plan-approval.sql` fixture in Gate 2's position. The A1 path follows the restamp. |
| `supabase/migrations/20261109033515_…` → `20261109130000_document_extraction_authority_publication.sql` | Restamped with content unchanged (100% rename), so A1 sorts after Gate 2's head `20261109120000`. Every later Gate 3 migration already sorted after it. |
| `docs/runbooks/a1-a2-authority-release.md` | The restamping plan is replaced by a record of what was done. |

**Why the restamp changes no final definition:**
- The RPC migration re-creates 13 functions.
- None of them is created, replaced or dropped by any Gate 3 migration (checked by name across `20261109033515` and every `202611[1x]*` file).
- RPC's lineage precondition checks only the #305 region helper, which Gate 3 does not touch.

Historical audit records under `docs/audits/` keep the old A1 filename, because it was correct when they were written.

## Verification

Logs are in `logs/`. All database runs used disposable containers.

| Run | Tree | Result |
|---|---|---|
| `verify-shadow-and-legacy.out` | merge | 165-migration replay (A1 at its new position); shadow isolation 15/15; LEG 20/20 |
| `codex-disposable-verifier.out` | merge | 165-migration replay; audit t1-t4, t4d, inv2; claim binding; pointer consistency; A4 retry; A3 parity. Exit 0, 47 PASS, 0 BAD. The three FINDING probes are unchanged (authoritative-mode probes, as before). |
| `step0-ci-replay-before-fixture-rewrite.out` | `c4df8f87` | The CI job "Phase 1B Postgres regression" reproduced locally: `postgres:17-alpine` service, `node:24-bookworm` runner, `npm ci`, the workflow's own stub SQL, then `scripts/verify-step0-migration-replay.sh`. All 165 migrations apply; 25 fixtures pass; it stops at the first post-A1 fixture (see below). |
| `step0-ci-replay.out` | `3f284ccd` (`4ee6a06`) | The same CI job after the fixture rewrite: **`FRESH REPLAY: PASS (165 migrations)`**, 45 fixtures pass, harness exit 0. This includes the four rewritten fixtures and the five Gate 3 suites. |

**Defect found and fixed (`f6df96c`).**
- Gate 3's `4af65cd` had reverted three fixtures to expect 40001 (`serialization_failure`), although the RPC migration in the same chain raises 55000:
  - `verify-customer-header-mapping-lifecycle.sql`;
  - `verify-forgewing-value-reading.sql`;
  - `verify-region-bound-human-fact-assertions.sql`.
- The merge kept Gate 3's side, and the first CI run failed at `verify-region-bound-human-fact-assertions.sql:133`.
- Gate 2's versions differ only in those lines and are now used. No other fixture expects 40001.

**Pre-existing defect (not introduced by the integration), fixed in `4ee6a06`.**
- The CI harness's post-A1 fixtures still exercise the pre-correction A1 contract. They were last changed on 2026-11-11 (`4af65cd`), before:
  - `bf00c70`, which revoked `publish_blob_extraction_reservation` and `backfill_blob_extraction_authority` from `service_role`;
  - `244fd86`, which retired the backfill body;
  - `f442dc4`, which seeds shadow mode and so refuses every A1/A2 write until the mode is authoritative.
- Affected fixtures:
  - `verify-blob-extraction-authority.sql` (fails first: "legacy backfill retired");
  - `publish-improvement-measurement-source-a1.sql`;
  - `verify-a2-normalization-promotion.sql`;
  - `verify-a2-current-generation-read.sql`;
  - very likely the A2-S1/A2-S2 spreadsheet fixtures.
- It was invisible because the run never got past the 40001 fixtures.
- They also ran as `postgres` and rolled back, so the deferred A1 pointer-consistency check never fired. Their inner-publisher calls appeared to succeed.
- The A2-S1/A2-S2 spreadsheet fixtures needed no change and pass.

**The rewrite (`4ee6a06`).** Each fixture keeps the properties it tested where they still exist, and asserts the retirement where the old path is gone. Disposable authoritative mode is set inside each fixture's own rolled-back transaction, the pattern the Gate 3 suites use, so the deployed shadow mode is what every other fixture sees.

| Fixture | Now verifies |
|---|---|
| `verify-blob-extraction-authority.sql` | As deployed (shadow): A1 reservation refused with the mode error; the retired backfill is refused. Under authoritative mode, through `publish_verified_blob_extraction_reservation`: cross-tenant historical blob refused; a historical (blob, no authority) document refused by A1 with sources unchanged; failed first publication leaves no authority, blob or publication; unverified and mismatched source bytes refused; first publication initializes version 1 with the pointer set; a newer unusable blob inherits A's verified snapshot (version 2); an incomplete candidate set is atomic; stale CAS refused; direct-write guard; publication history immutable; a published document cannot be deleted (RESTRICT). Then `SET CONSTRAINTS ALL IMMEDIATE`, privileges (`service_role` cannot execute the inner publisher or the backfill), and unpublished documents cascading cleanly. |
| `publish-improvement-measurement-source-a1.sql` | The pre-A1 B8.4c source stays legacy: backfill refused; A1 refused in shadow and authoritative mode; direct insert refused; identity and data exact. |
| `verify-improvement-measurement.sql` | Its identity assertion now requires no A1 authority row instead of the retired backfill's `authority_version = 2`. |
| `verify-a2-normalization-promotion.sql` | The old six-argument RPC refuses. Evidence-qualified complete generation; changed replay 23505; exact replay; direct fact insert refused; A1 advance invalidates facts; promotion against a stale publication refused; revalidation at the new version; a newer usable blob replaces facts exactly, with history superseded. |
| `verify-a2-current-generation-read.sql` | `uninitialized` → `pending` → `complete` → `legacy_unverified` (other owner) → `stale` → `failed` (through `record_failed_evidence_qualified_normalization`) → `not_found` cross-org → non-service role refused. |
| `verify-step0-migration-replay.sh` | Also runs `verify-gate3-shadow-isolation`, `-legacy-backfill`, `-a2-claim-binding`, `-a1-pointer-consistency` and `-a2-p1-p3`. `verify-gate3-a2-retry` needs the external audit `t1.sql` fixture, so it stays in Codex's verifier. |

**Mutation probes** were run on the kept disposable replay database; each was reverted and the fixture re-passed:

| Weakened contract | Caught by the rewritten fixture as |
|---|---|
| Inner publisher re-granted to `service_role` | "service_role can execute an unverified A1 path" |
| Mode left authoritative | "A1 fixture expects the deployed shadow mode" |
| A1-advance fact invalidation trigger disabled | "A2 FAIL: A1 advance did not invalidate A facts" |

**Observation for activation review.** A published document cannot be deleted: `document_extraction_publications` references documents `ON DELETE RESTRICT`. Source artifacts already restricted deletion since July, so this is not new for documents with verified bytes. Any user-facing delete flow still needs a defined path once authority is active.

## Result

The Gate 2 head is integrated, and the combined Gate 1 → Gate 2 → Gate 3 chain passes the CI fresh replay locally (165 migrations, 45 fixtures). Codex's verifier and the LEG/shadow runners pass as well. Release qualification is still blocked:

1. **The CI result is a local reproduction.** GitHub Actions has not run this branch, because nothing is pushed.
2. **Gate 2's recorded production head.** It must be confirmed as `20261109120000` against the live migration ledger before release; otherwise restamp again.
3. **Unchanged from the LEG record:**
   - owner decisions on `source_unbound` and evidence-incomplete documents;
   - evidence-family coverage;
   - build;
   - PostgREST suites;
   - activation procedure.

## Review targets

1. `20261108130000` equals Gate 2's `0e7c149` byte for byte (`git ls-files -s`).
2. The A1 rename is content-identical (R100), and no function is shared between RPC and Gate 3 migrations.
3. In every file auto-merged to Gate 3's side, the remaining differences from `35e3454` are intentional:
   - Postgres 17 in CI;
   - A1-split identity assertions in `verify-improvement-measurement.sql` and `verify-triaged-signal-plan-source.sql`;
   - Windows `wsl.exe` support in two TypeScript scripts.
