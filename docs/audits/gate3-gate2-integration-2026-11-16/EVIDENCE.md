# Gate 2 → Gate 3 migration-chain integration: Evidence (2026-11-16)

**Disposition: `GATE_3_GATE_2_INTEGRATION_WITH_BLOCKERS`**

- **Gate 3 input:** `43ed0a6` (LEG-2/LEG-3 on FLAG-OFF `f442dc4`), tree `2f83a117`.
- **Gate 2 input:** `35e3454` (RPC refusal fix on corrected FDE S3 `ae8f418`), the qualified Gate 2 release candidate.
- **Commits:** merge `d3f28b7` (tree `8e930398`), then fixture fix `f6df96c` (tree `c4df8f87`).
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
| `codex-disposable-verifier.out` | merge | 165-migration replay; audit t1�t4, t4d, inv2; claim binding; pointer consistency; A4 retry; A3 parity. Exit 0, 47 PASS, 0 BAD. The three FINDING probes are unchanged (authoritative-mode probes, as before). |
| `step0-ci-replay.out` | `c4df8f87` | The CI job "Phase 1B Postgres regression" reproduced locally: `postgres:17-alpine` service, `node:24-bookworm` runner, `npm ci`, the workflow's own stub SQL, then `scripts/verify-step0-migration-replay.sh`. All 165 migrations apply; 25 fixtures pass; it stops at the first post-A1 fixture (see below). |

**Defect found and fixed (`f6df96c`).**
- Gate 3's `4af65cd` had reverted three fixtures to expect 40001 (`serialization_failure`), although the RPC migration in the same chain raises 55000:
  - `verify-customer-header-mapping-lifecycle.sql`;
  - `verify-forgewing-value-reading.sql`;
  - `verify-region-bound-human-fact-assertions.sql`.
- The merge kept Gate 3's side, and the first CI run failed at `verify-region-bound-human-fact-assertions.sql:133`.
- Gate 2's versions differ only in those lines and are now used. No other fixture expects 40001.

**Pre-existing blocker (not introduced by the integration).**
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
- These checks are covered today by Codex's disposable verifier and the Gate 3 SQL suites, which run under an explicit disposable authoritative mode.
- The CI harness itself needs those fixtures rewritten to the verified A1 contract, plus an authoritative-mode step for its post-A1 phase.

## Result

The Gate 2 head is integrated and the combined chain replays. Every Gate 3 suite passes on it: shadow isolation, LEG, Codex's verifier and the authority suites. Release qualification is still blocked:

1. **Stale CI harness post-A1 fixtures** (above). The combined CI replay cannot pass until they are rewritten.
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
