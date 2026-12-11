# A1/A2 canonical authority integration plan

**Date:** 2026-12-11 (drafted against `ee34eb2`; revised the same day at S0 closure).
**Status:** S0 closed. The owner decided D1–D6 (§9). S1 is implemented and locally qualified as a **draft** migration PR. It is unapplied and needs independent acceptance and explicit migration authorization before merge. S2–S6 have not started. Nothing is activated, and no provider calls were made.
**Baseline:** `main` at `07c4d83d69029fb25d4d15a0b25f51f8d7b38186`, the #334 merge. Production serves `dpl_HCXVgvBX9zeF67U9fXkcFAhECuWF`. The production migration ledger head is `20261210010000` (148 rows). Pins, hashes and rollback targets are in the [release record](../handoffs/atomic-persistence-migrations-release-2026-12-11.md). The S0 closure is recorded in [canonical-authority-s0-closure-2026-12-11.md](../handoffs/canonical-authority-s0-closure-2026-12-11.md).
**Compatibility foundation:** the main-adapted atomic publisher, migration `20261210010000` (file SHA-256 `8e92bb16…d496`), as shipped by #334 on top of #335.

This plan sequences the integration of authority mechanisms that are already implemented. Every slice ports existing commits and adapts them to main. None of them redesigns a mechanism. Re-auditing the mechanisms is out of scope.

---

## 1. Source material

All V1 and Gate 3 refs are **local only**. They have no `origin/` counterpart and exist only in `C:\Dev\eightforge-os`. Never prune, gc or delete them. Under D1 (§9) they are also pinned as 83 immutable local tags, `refs/tags/preserve/2026-12-11/<branch>`, with a verified encrypted backup. They are never pushed to the public repository. Port sources are cited by these tags.

| Ref | Tip | Role |
| --- | --- | --- |
| `claude/field-relational-intelligence` | `8addf27` (2026-12-06) | Most complete V1 lineage: all 86 V1-only migrations, through `20261206010000`. Use it as the canonical port source. |
| `claude/project-truth-corrective` | `7f053b7` (2026-12-05) | Ancestor of FRI. Source of `cf3e448` (#332) and `3cc1a27`. |
| `claude/v1-validation-publication-hardening` | `3173224` (2026-12-01) | V1 fence chain through `20261129060000`, with its reports. |
| `claude/v1-r3-r10-authority` | `30086ce` (2026-11-29) | R-3 approval fence and R-10 review authority, with the closure report. |
| `claude/gate3-complete` | `4855e85` (2026-11-18) | Gate 3 A1/A2 plus claim and semantic authority, through D1. |
| `codex/gate3b-a1-evidence` | `1c22903` (2026-11-11) | A1/A2 release hardening and `docs/runbooks/a1-a2-authority-release.md`. |
| `codex/atomic-publication-readiness` | `bd9bbf0` (2026-12-11) | The publisher (#334) on top of #335. |

Key reports on FRI: `docs/audits/v1-a-d-2026-11-28/V1-R3-R10-AUTHORITY-CLOSURE.md`, `V1-VALIDATION-PUBLICATION-HARDENING.md`, `docs/audits/v1-operational-blocker-closure/REPORT.md`, `docs/audits/gate3-completion-2026-11-16/`, `docs/runbooks/a1-a2-authority-release.md`, `docs/a2-s2-processing-publication.md`.

## 2. Findings that determine the sequence

1. **Schema distance.** Main's last migration is `20261105120200` (Gate 1 processing hold, write fence and platform owner). FRI adds 86 migrations, versioned `20261106120000` to `20261206010000`. #332 lands `20261205010000` and #334 lands `20261210010000`. Every V1 migration ported after #334 therefore sorts below the production head, so **every ported migration must be restamped** above the head at merge time. The A1 runbook already requires this: the ledger maximum must be lower than every version being merged.
2. **The fence chain is not coupled to A1/A2.** The only A1/A2 references in `20261117320300`…`20261129060000` are:
   - nine table names in the input-inventory list of `20261129010000`;
   - the `extraction_authority_private` schema that holds the lease interval in `20261117320500`.

   A1 creates that schema with `CREATE SCHEMA IF NOT EXISTS`, so creating it earlier is safe. The revision trigger's `generation` mapping runs as dynamic SQL and is used only by A2 tables. So revision tracking, completion binding, run ownership and the approval fence can land **before** A1/A2, on main's own input inventory.

   The publisher's migration header (item 5) and runbook (§"Deferred dependencies") say the revision fence "depends on the A1/A2 source-promotion tables". That holds for the V1 inventory, not for the mechanism. Correct the runbook text. Do not edit the qualified migration bytes. **Demonstrated (D2):** S1 replays on main's 149-migration chain with no A1/A2 table and passes IF1–IF15, RB1–RB4 and C1–C8 there. Its fence mapping omits V1's `generation` and `global` kinds, which only A1/A2 tables use.
3. **A1/A2 has no safe mixed-version window.** The runbook proved, on PG17 with PostgREST (2026-11-11), that an expand-only split lets the deployed app bypass authority silently. Without `20261116125000_gate3_shadow_isolation`, enforced guards make production lose facts. A1/A2 therefore ships as one hold → drain → migrate → deploy → verify release, in `shadow` mode, with shadow isolation included.
4. **Exact-source identity depends on the A1 schema, not on A1 activation.** `extraction_authority_private.document_current_source` joins `document_extraction_authority` and `document_extraction_publications`, and falls back to the latest `extraction_source_artifacts` row. In shadow mode no A1 authority row exists, so identity resolves from artifacts. Activation changes the selected row, not the identity, because identity is compared by SHA-256.
5. **V1 publication paths are superseded by main's publisher.**
   - `20261205040000` (V1 `publish_validation_run`) is superseded.
   - `complete_validation_run_bound` and `complete_precedence_validation_run` (`20261129020000`) are V1's publication entry points.

   Installing these next to `20261210010000` would create a parallel publication path. Fold their checks (bound revision, lease token) into `publish_validation_run` instead. Keep `project_validation_publications`, `project_validation_publication_changes` and the activity events. The publisher header already anticipates this: "the V1 fence port replaces publish_validation_run (drop this signature) and keeps the ledger."
6. **Main's Validator inputs differ from V1's R-3 inventory.**
   - Main's Validator reads `document_fact_anchors` through `loadInvoiceFactOverrideAnchors` (`lib/validator/projectValidator.ts:3841`, released in #323). #332 adds the anchor writer `record_document_fact_anchor`.
   - V1's 21-table list has no `document_fact_anchors`.
   - Nine tables in V1's list do not exist on main: the A1/A2 tables, `canonical_authority_mode` and `a2_d1_revoked_generations`.
7. **Main has released TS authority that overlaps V1's SQL semantic layer.**

   | Main release | TS authority |
   | --- | --- |
   | #321 | Date roles |
   | #323 | Cited financial overrides |
   | #324 | Dated ceiling applicability |
   | #326 | Pricing dimensions |
   | #327 | Party partition |
   | #328 | Instrument authority |
   | #329 | Correspondence |
   | #330 | Namespaced binding |
   | #331 | Typed identifiers |
   | #333/#335 | Finding preservation |

   V1 implements overlapping semantics as SQL claim proofs and semantic closures (`20261116127000`…`20261128030000`, `20261205030000`). Most of them are generated by `scripts/gate3/generate-*.ts`. They must be regenerated from main's extractor rules, withhold-only, or they become a parallel truth path.
8. **Every authority file touched by the fence port also changed on main since `56a3906`:** `persistValidationRun.ts`, `projectValidator.ts`, `shared.ts` and `triggerProjectValidation.ts`. The A1/A2 port additionally overlaps `intelligencePersistence.ts`, `documentExtraction.ts` and `lib/ask/retrieval.ts`. Port by re-applying intent on main, not by cherry-picking.

## 3. Mechanism map (historical provenance)

| # | Mechanism | V1 migrations | App commits | Existing proofs | On main |
| --- | --- | --- | --- | --- | --- |
| 1 | Source generation and promotion (A1/A2) | `20261109130000` A1 (orig. `20261109033515`, `977ef63`); `20261110120000`, `20261110123000`, `20261110220125`, `20261111032314` (`4af65cd`, `dd9010c`, `1c22903`); `20261115153229` (`bf00c70`); `20261115163300` (`fa19721`); `20261116120000`–`20261116124000` (`85f4874`, `244fd86`, `e0b55ca`, `6036baa`, `7a2b4bb`); `20261116125000` shadow isolation (`f442dc4`); `20261116126000` legacy assessment/bootstrap (`43ed0a6`) | `blobExtractionPublication.ts`, `sourceBoundNormalizationPublication.ts`, `currentSourceGenerationRead.ts`, `spreadsheetGenerationProcessing.ts`, `gate3LegacyBackfill.ts`, `processDocument.ts`, `jobs/process` route | `verify-blob-extraction-authority.sql`, `verify-a2-*.sql`, `verify-gate3-{a1-pointer-consistency,a2-claim-binding,a2-p1-p3,a2-retry,shadow-isolation,legacy-backfill}.sql`, `blobExtractionPublication.postgrest.test.ts`, `spreadsheetGenerationProcessing.postgrest.test.ts`, `verify-a1-publication-{concurrency,postgrest}` | Absent. Gate 1 hold and write fence are present (`20261105120000`–`120200`). |
| 2 | Exact-source identity | `20261117260000` (`e4a42e0`), `20261117270000` (`071385d`), `20261117280000` (`e4d6e79`), V1-B1 part of `20261117300000` (`de40132`) | `60a775e` (`currentSourceIdentity.ts`, decision readers), `de40132` | `verify-v1-atomic-authority.sql` (+ upgrade pre/post), `verify-v1-precedence-source-binding.sql`, `verify-v1-reviewed-source-authority.sql`, `verify-v1-reviewed-source-race-{pre,post}.sql`, `verify-v1-acceptance-closure.sql` | Absent. `extraction_source_artifacts` (SHA-256) exists. |
| 3 | Canonical fact authority | Guarded read: `20261115163300`, P-C reader `20261117140000` (`277a1af`), `20261117170000` (`3e7507b`). Claim/semantic: `20261116127000`–`20261117250000`, `20261117290000`, `20261117310000`, `20261117320000`, `20261117320400`, `20261127041951`–`20261128030000`, `20261205030000` (`3cc1a27`). R-10 review authority (`c1b3acc`, no migration). | `guardedA2FactRead.ts`, `governedScopedFactRead.ts`, `canonical/governedFacts.ts`, `factReviewAuthority.ts` | `verify-gate3-*`, `verify-v1-*-upgrade-{pre,post}.sql`, `scripts/gate3/check-d1-cohort-verdicts.py`, `r10ReviewAuthorityControls.test.ts` | Absent. Main serves legacy facts through TS resolvers. |
| 4 | Precedence admission | (a) Admission: `20261117320300` (`2beb045`). (b) Source-bound decision RPCs `apply_document_precedence_decision` / `apply_document_relationship_decision` with receipts and decision revision: `20261117260000`, `20261117270000`, `20261117280000`. | `revalidationRequests.ts`, `triggerProjectValidation.ts`, `document-precedence` route (`de40132`) | `verify-v1-precedence-validation-admission.sql` | Absent. The route writes `documents` / `document_relationships` directly. |
| 5 | Authority-input revision tracking | `20261129010000` (`b2cf66d`, `3d45a5a`); ownership `20261129030000` (`5d1130f`) | `triggerProjectValidation.ts`, `validationInputsFence.ts` (`89dbaf4`) | R-3 T1–T13 (driver `r3-proof.sh` lived outside the repo and is not on this host), `approvalActions.postgrest.test.ts` | Absent. Publisher has `mark_validation_inputs_read` (clock only). |
| 6 | Validation-run ownership and completion fences | Ownership/lease `20261117320500` (`51a9a1f`); completion binding `20261129020000` (`89dbaf4`); identity and publication `20261129040000` (`f5d1b9c`); result lock `20261129050000` (`c30cf32`); member DELETE removed `20261129060000` (`6ab16dd`). V1 publish `20261205040000` (`3cc1a27`) is **superseded**. | `persistValidationRun.ts` | `verify-v1-validation-run-ownership.sql`, `verify-v1-validation-ownership-concurrency.sh` | Partial: the publisher provides an atomic transaction, supersession, browser-role write refusal and a downstream claim. It provides no lease, no revision binding and no server-role fence. |
| 7 | Approval authority fencing | `write_approval_task_fenced` in `20261129010000`; ownership `20261129030000`; revision-current eligibility (`f5d1b9c`) | `approvalActionEngine.ts`, `approvalEligibility.ts`, `ApprovalNotCurrentBanner.tsx` | R-3 T1–T13 (re-create), `approvalActions.postgrest.test.ts` | Absent. Approval runs post-commit inside the publisher's downstream claim and writes `workflow_tasks` directly. |

Adjacent human-decision lanes interact with 6 and 7 but are not among the seven mechanisms:
- `20261205020000` (`c5a91aa`): system dispositions, never human dismissals.
- `20261205050000` (`5c7c0ad`): one live Validator successor.
- `20261206010000` (`7d1327d`): atomic execution outcomes.

## 4. Dependency graph

```
#332 anchors ──┐
#334 publisher ┴─► S1 revision + completion fences ─┬─► S2 approval fence
                    (mechanisms 5, 6-completion)    └─► S3 precedence admission + run leases (mechanisms 4a, 6-lease)
                                                         │
Gate 1 hold (on main) ──► S4 A1/A2 shadow (mechanism 1, + fence inventory extension)
                                │
                                ├─► S5 exact-source identity + source-bound decisions (mechanisms 2, 4b)
                                └─► S6 canonical fact authority, non-serving (mechanism 3; needs S5 for reviewed-source reads)
                                         │
                                         └─► S7 activation (owner decision; not an implementation slice)
```

Hard edges, each traced to an object dependency:
- S1 → publisher: `publish_validation_run` and the ledger.
- S2 → S1: `authority_input_revision` and `inputs_authority_revision`.
- S3 → S1: the lease check is folded into the same `publish_validation_run` signature that S1 replaces.
- S4 → Gate 1: hold, drain state and write fence.
- S5 → S4: the A1 publication tables are read by `document_current_source`.
- S6 → S4 and S5: the A2 generations, and the readers' current-source checks.

S2 and S3 are independent of each other. S4 is independent of S1–S3, but landing S1 first means S4 must extend the fence inventory in the same release.

## 5. Releasable slices

Rules for every slice:
- Restamp above the production head at merge time.
- Put a provenance header in each new migration: original filename, commit, and the exact deltas from the original.
- Gate on Node 24 (`fnm exec --using=24`).
- Prove on a disposable `supabase/postgres:17` replay of `main` plus the slice. A fresh replay is not proof of a hosted upgrade.
- Require owner migration approval before merge: the Supabase integration may apply migrations on merge.
- Do not run hosted migrations, change production, activate features or make paid AI calls under this plan.

### S0. Baseline and preservation (no code)

- **Scope:**
  - #332 and #334 complete their own qualification. The S1 base is main after both merges. The #334 base is the `bd9bbf0` reconciliation with #335; its exact SHA is recorded at merge.
  - Correct the publisher runbook's dependency statement (finding 2).
  - Record a restamp map file listing original version → new version → source commit.
- **Acceptance:**
  - The production migration ledger head is known (read-only).
  - The restamp map lists every version.
  - The preservation decision (D1) is taken before any branch-side work.
- **Closed 2026-12-11:**
  - #332 merged as `aea9ca3`; #334 merged as `07c4d83`. Both were applied once by the Supabase integration and promoted. The production ledger head is `20261210010000` (148 rows).
  - D1 preservation is done and its recoverability verified. The runbook dependency statement is corrected (D2). The restamp map is in §10.
  - The first live publication check is an **outstanding operational gate**, not a completed production proof.
  - See the [S0 closure record](../handoffs/canonical-authority-s0-closure-2026-12-11.md).

### S1. Authority-input revision tracking and completion fences (mechanisms 5 and 6, completion side)

> **As built (draft PR, unapplied):** migration `20261211120000_validation_authority_input_fence.sql`. Under D4 it also carries the run lease (ownership, bounded 15-minute lease, expiration and stale-worker refusal) for **every** publication-capable run. Main has one run path, `runValidationFlow`, so this was the minimum dependency for safe S1 publication. S3 keeps precedence admission only (below). Other deltas from this section:
> - the V1 backfill of complete runs to revision 0 is **not** ported. Historical runs keep a NULL bound revision, and nothing is rewritten.
> - `20261129060000` is not ported: `enforce_validation_publication_authority` already refuses member DELETE.
> - terminal outcomes are database-owned (IF15).
> - re-execution is bounded to 3 executions and a 240 s request budget.
>
> The pinned inventory, evidence and limits are in the [S0 closure record](../handoffs/canonical-authority-s0-closure-2026-12-11.md#s1-status).

- **Port (one migration):**
  - From `20261129010000`: the `projects.authority_input_revision` column, `bump_authority_input_revision`, `authority_input_fence_trigger`, the phase trigger, and the write-once run revision. Exclude `write_approval_task_fenced` (S2).
  - From `20261129020000`: the binding trigger only (no run enters `complete` without a bound revision).
  - `20261129030000`: trusted-writer ownership of both revisions.
  - `20261129040000`: run identity binding.
  - `20261129050000`: completed run is final.
  - `20261129060000`: drop `pvr_runs_delete_org`.
- **Adaptations:**
  - **Inventory:** replace V1's 21-table list with main's Validator reads. Candidates verified present on main:
    - `documents` (`documents`);
    - `document_relationships`, `contract_upload_guidance`, `invoice_line_rate_links`, `project_validation_rule_state`, `transaction_data_datasets`, `transaction_data_rows` (`project`);
    - `document_extractions`, `document_fact_overrides`, `document_fact_reviews`, **`document_fact_anchors`** (`document`);
    - `extraction_source_artifacts`, `human_fact_assertions` (`source_document`).

    Derive the final list mechanically from the loader, and add a tripwire test that fails when the loader reads an unlisted table (the R-10 tripwire pattern).
  - **Revision stamping:** `mark_validation_inputs_read` stamps the database clock time and the project revision on the run together, write-once, before inputs load. It replaces V1's "read project row first" convention in `triggerProjectValidation` (`b2cf66d`, `3d45a5a`).
  - **Publication check:** `publish_validation_run` gains the bound-revision check under its existing project-then-run lock order. On a mismatch it refuses with 55000 (`validation_inputs_changed`) and applies nothing. The ledger records the refusal under a new outcome value, after a widened CHECK.
  - **Superseded entry points:** do not install `complete_validation_run_bound` or V1's `20261129040000` `project_validation_publication_guard` as a second guard. Main's `enforce_validation_publication_authority` already owns browser-role refusal. Keep one guard.
  - **Signature change:** the replaced `publish_validation_run` signature is dropped and replaced. The previous application must fail closed (run failed, published result untouched).
- **Conflicts:**
  - `persistValidationRun.ts` (publisher + #335 `c99d54b` finding preservation)
  - `triggerProjectValidation.ts`
  - `shared.ts`
  - The V1 backfill of existing complete runs to revision 0 must run before the result lock is installed.
- **Downstream consumers:**
  - `persistValidationRun`, the downstream recovery route `/api/internal/validation-downstream-recovery`, the Validator tab and summary readers (`validationSummarySource`), Project Overview validation state.
  - Every writer of the inventory tables. Each bumps the revision through its trigger, including #332 `record_document_fact_anchor` and the #323 override routes.
- **Acceptance:**
  1. Re-create R-3 T1–T13 as an in-repo SQL proof, wired into `verify-step0-migration-replay.sh`:
     - bump on commit;
     - interleaved writer waits then refuses;
     - rollback does not bump;
     - unrelated project unchanged;
     - document move bumps both projects;
     - phase bumps, output columns do not;
     - per-table coverage through the real triggers for every inventory table.
  2. Publisher proofs PB1–PB13 still pass. New proofs:
     - a stale-revision publish leaves findings, evidence, resolution state, project state, run status and activity unchanged, and records the refusal;
     - an exact replay of a published run returns the recorded outcome;
     - a human-resolved finding is never reopened.
  3. In-place upgrade from a database at the #334 head with populated publisher tables:
     - row counts and md5 of `project_validation_publications`, `project_validation_publication_changes`, `activity_events`, `project_validation_findings` and `project_validation_evidence` are identical before and after;
     - the `project_validation_runs` rewrite is limited to the reported revision-0 backfill.
  4. Ownership: anon, authenticated and service_role cannot set either revision (V1 R-3 D1 shapes). A completed run's columns are immutable except `updated_at` (23001). A member DELETE matches no rows.
  5. Service-role writer inventory: `insertRunRow`, `markRunFailed`, human resolution routes and execution-item linking are each shown not to write revision or identity columns, or not to touch completed runs.
  6. Compatibility matrix:
     - previous app on the migrated database fails closed;
     - new app on the migrated database works;
     - rollback (drop functions and triggers, keep columns and ledger) works.
  7. Gates: `tsc`, `next build`, and the focused Validator, publication and recovery suites green. Full Vitest green or triaged per CLAUDE.md.
- **Rollback:** a forward migration drops the triggers and the new signature and restores the publisher signature. Columns, ledger and history are retained.

### S2. Approval authority fence (mechanism 7)

- **Port:**
  - `write_approval_task_fenced` from `20261129010000`;
  - `approvalActionEngine` writing tasks only through the RPC (`b2cf66d`);
  - revision-current eligibility in `approvalEligibility.ts` (`f5d1b9c`);
  - `ApprovalNotCurrentBanner.tsx`.
- **Adaptation:** approval runs inside the publisher's downstream claim. Each fenced write first confirms the claim (`check_validation_downstream_claim`). A 55000 `approval_inputs_changed` or `approval_inputs_unfenced` result is a terminal, recorded outcome of the downstream step, not a retry loop for `/api/internal/validation-downstream-recovery`.
- **Conflicts:**
  - `approvalActionEngine.ts`, `approvalEligibility.ts`, `approvalSnapshots.ts`
  - `persistValidationRun.ts` (downstream step)
- **Downstream consumers:** approval timeline, decision page, My Actions, workflow tasks.
- **Acceptance:**
  1. T1–T6 for the task write: current write creates, then updates idempotently; stale write refused and retry refused; interleave waits, then refuses or commits correctly. Task rows are byte-identical after every refusal.
  2. A run with no bound revision is `inputs_unfenced` and fails closed.
  3. The approval engine has no direct `workflow_tasks` insert or update (tripwire). Human-created tasks and historical approval tasks are untouched.
  4. A recovery sweep on a refused approval step converges: no repeated attempts, and the outcome is recorded.
  5. Browser gate (UX reviewer): the "approval not current" state renders in the current workbench.
- **Rollback:** revert the engine to direct writes and drop the function. The revision infrastructure stays.

### S3. Precedence admission and run leases (mechanisms 4a and 6, ownership side)

> **Revised by D4 (2026-12-11):** S1 now carries the run lease for every publication-capable run: lease token, bounded lease in `extraction_authority_private.validation_run_lease()`, terminal reasons, retirement with an activity event, and the stale-worker refusal in `publish_validation_run`. S3 therefore ports **precedence admission only** (`precedence_admitted`, `admit_document_precedence_validation`, the retained revalidation request), on top of S1's lease. It does not install V1's `claim_` / `renew_` / `fail_precedence_validation_run` as a second lifecycle: admission issues and checks the S1 lease. The adaptation and acceptance items below that describe an admitted-runs-only lease are superseded by S1's IF9, IF10 and IF15. Acceptance items 1 and 4 still apply, rewritten against the S1 lease.

- **Port:**
  - `20261117320300`: `precedence_admitted`, `admit_document_precedence_validation`.
  - `20261117320500`: `claim_` / `renew_` / `fail_precedence_validation_run`, the lease interval, terminal reasons, and lease-expired retirement in admission.
  - App: the admission parts of `2beb045` and `51a9a1f`, and the retained revalidation request that #332 deliberately left out (`cf3e448` item 7, `retainRevalidationRequest`).
- **Adaptation:**
  - The lease check folds into `publish_validation_run`. A run with `precedence_admitted` must present the current unexpired lease token. A lost lease publishes nothing and returns false, as V1 did.
  - `CREATE SCHEMA IF NOT EXISTS extraction_authority_private` moves into this migration.
  - The V1 lease covers admitted runs only. Ordinary runs are protected by S1's revision binding plus publisher supersession. This plan keeps that scope. Generalizing leases to all runs would be new design and needs a decision (D4).
- **Conflicts:**
  - `revalidationRequests.ts`, `triggerProjectValidation.ts`, `persistValidationRun.ts`
  - The `document-precedence` route, changed on main by #328 and #330
- **Downstream consumers:** document precedence and relationship routes, the Validator tab in-flight state, operational queue.
- **Acceptance:**
  1. `verify-v1-precedence-validation-admission.sql`, `verify-v1-validation-run-ownership.sql` and `verify-v1-validation-ownership-concurrency.sh` pass on main + S1 + S3.
  2. Lease behavior:
     - an expired lease is retired with `terminal_reason = lease_expired` and an activity event, and the original run and request event are kept;
     - an in-lease slow worker is never cancelled;
     - an exact repeat is idempotent;
     - `in_flight` and `unchanged` statuses are returned correctly.
  3. The 15-minute lease exceeds the longest declared `maxDuration` on main (660 s) and the 800 s platform limit assumed by the downstream claim.
  4. Publisher PB proofs and S1 proofs still pass.

### S4. Source generation and promotion, shadow mode (mechanism 1)

- **Port (restamped, content unchanged unless listed):**
  - `20261109130000` → `20261116126000` as in the §3 row 1.
  - A new small migration adds the A1/A2 tables to the S1 fence inventory:
    - `document_extraction_authority`, `document_extraction_publications`, `source_output_generations`, `spreadsheet_source_authority` (`document`);
    - `spreadsheet_project_contributions`, `spreadsheet_transaction_generations` (`project`);
    - `source_output_generation_candidates` (`generation`);
    - `canonical_authority_mode` (`global`).
  - App: `977ef63`, `4af65cd`, `dd9010c`, `1c22903`, `bf00c70`, the guarded-read parts of `fa19721` (consumers off), `f442dc4`, `43ed0a6` (assessment only), `85f4874`, `244fd86`, `e0b55ca`, `6036baa`, `7a2b4bb`.
- **Gate 2 relation:** `20261106120000`/`20261107195610` (#305), `20261108*` (#310) and `20261109120000` (RPC refusals) have no shared function definitions with A1/A2 (runbook restamp note). They are an independent track, not prerequisites. Confirm this with a `pg_proc` diff of the replayed chain.
- **Adaptations:**
  - Regenerate the A2 inventory parity (`scripts/generate-a2-inventory-parity-sql.mjs`, `scripts/fixtures/a2-inventory-parity.json`) from main's normalizer. Main's normalizer changed in #318, #331 and #335 `c99d54b` (`normalizeNode.ts`, `contractIdentifiers.ts`).
  - Re-apply the `intelligencePersistence.ts` changes (no direct fact writer) on top of the #323 cited-override and #335 identity changes.
  - Re-apply A2-S1/S2 on main's `transactionDataPersistence`.
- **Deployment:**
  - A maintenance window: hold, then Gate 1 `drain_state = drained`, then migrate, then deploy the exact build, then verify.
  - No instance of the previous build may run against the migrated database.
  - Roll back only to S4-capable builds.
  - `canonical_authority_mode` stays `shadow`. `EIGHTFORGE_A2_GUARDED_SERVING_ENABLED` stays unset.
- **Downstream consumers:** `processDocument`, `/api/jobs/process/[jobId]`, canonical intelligence, Validator trigger, Ask retrieval, Project Truth. All must behave exactly as before in shadow mode.
- **Acceptance:**
  1. Full chain replay on PG17: main + #332 + #334 + S1–S3 + S4. All A1/A2 SQL suites and both PostgREST suites pass.
  2. **Shadow parity:**
     - for the frozen cohort (Golden, Goodlettsville, MDOT, STL, MVSU), blobs and active facts match the pre-S4 build field for field, apart from A2 diagnostic rows;
     - Validator findings match under `scripts/gate3-compare-validator-shadow.ts`, run twice, deterministically.
  3. In shadow mode no A1 authority row is created.
  4. The old direct writers are refused visibly (42501, job fails before `extracted`), never silently.
  5. `lock_timeout` aborts cleanly (55P03), and a re-drain and retry succeeds.
  6. Every A1/A2 table write bumps the project revision (S1 per-table proof extended).
  7. Every guarded consumer reports an explicit nonserving state.
  8. Read-only preflight SQL from the runbook is prepared. Running it against production needs owner authorization.

### S5. Exact-source identity and source-bound human decisions (mechanisms 2 and 4b)

- **Port:**
  - `20261117260000`, `20261117270000` and `20261117280000`: `document_current_source`, `documents.current_source_sha256`, reviewed-source binding on overrides and reviews, `apply_document_fact_correction`, `record_document_fact_review`, `apply_document_precedence_decision`, `apply_document_relationship_decision`, `authority_decision_receipts`, rank retirement on source change.
  - The V1-B1 serialization and receipt lookup from `20261117300000`.
  - App: `60a775e`, the source-identity parts of `de40132`, and R-10 `c1b3acc` (a review never governs; owner decision 2026-11-28).
- **Adaptations:**
  - Main's override flow (`/facts/override`, used by #323) supplies the reviewed SHA. **Decided (D3):** #332's `record_document_fact_anchor` owns anchor-to-override source compatibility. It refuses to anchor an override whose binding is not the current source. The #323 financial readers call the same verification contract to refuse incompatible legacy evidence. They do not re-derive the rule.
  - Main's `document-precedence` route (#328/#330 instrument authority and namespaced binding) moves to the decision RPCs with receipts and decision revision.
  - #329's correspondence review decision is traced for its writes, and moved if it writes authority fields.
- **Historical effect:** existing overrides and reviews bind only where the source in force at decision time is still current. Other rows remain held with history kept. Before scheduling, run the read-only censuses (`census-v1-legacy-contract-reviews.sql`, `census-v1-ceiling-corrections.sql`) on a disposable copy. Running them against production needs owner authorization.
- **Acceptance:**
  1. All §3 row 2 SQL suites pass, including the upgrade pre/post pairs and the reviewed-source race pre/post.
  2. `r10ReviewAuthorityControls.test.ts` passes 16/16, and the mutation check shows the expected 8 failures with R-10 reverted.
  3. Anon and authenticated cannot write overrides, reviews or authority fields.
  4. On a source change, a manual rank is retired in the same transaction, with its journal.
  5. The row counts and md5 of the pre-existing columns of `document_fact_overrides`, `document_fact_reviews` and `document_fact_anchors` are unchanged by the upgrade.
  6. Browser gate (UX reviewer): "reviewed source changed" (55000) and "Review note (not applied)" render clearly in the current workbench.

### S6. Canonical fact authority, non-serving (mechanism 3)

- **S6a, infrastructure:**
  - The guarded A2 read and current-generation read.
  - The P-C scoped reader (`20261117140000`, `20261117170000`).
  - `guardedA2FactRead.ts`, `governedScopedFactRead.ts`, `canonical/governedFacts.ts`.
  - Readers stay off.
- **S6b, claim and semantic families:** regenerate with `scripts/gate3/generate-*.ts`, using main's released TS extractor and evidence rules as the single source. Covers:
  - claim spans: dates, parties, typed fields, lists and vendor, invoice proofs, rate rows, native tables;
  - D1 semantics, NTE role, applicability, closure;
  - V1 semantic closures;
  - the ceiling families `20261127041951`–`20261128030000`;
  - the party entity boundary `20261205030000`.

  SQL gates are **withhold-only**: they may withhold a fact that TS accepts, never assert one that TS rejects. Port family by family, each separately reviewable.
- **Superseded or not ported:** `20261126152941_contract_ceiling_presentation`, whose presentation is now #324's TS projection. Confirm it has no remaining reader before dropping it from the port.
- **Acceptance:**
  1. For each family, JS/SQL parity holds on the generator fixtures. The withhold-only property is tested: no SQL-served value is absent from the TS result.
  2. `expected-cohort-verdicts.json` is re-derived on main and matched with `check-d1-cohort-verdicts.py`.
  3. Each upgrade pre/post pair passes.
  4. No consumer serves.

### S7. Activation (owner decision boundary, not part of this plan's implementation)

Activation covers:
- the legacy bootstrap, which needs a production adapter with durable checkpoints and independent source-byte and claim verification (still missing per the runbook);
- the `canonical_authority_mode` switch to `authoritative`;
- guarded serving;
- `storedContractEvidenceState` consumers (`de40132`).

Each needs a separate platform-owner decision after S4–S6 parity evidence.

## 6. Disposition of the remaining FRI migrations

| Migrations | Disposition |
| --- | --- |
| `20261106120000`, `20261107195610`, `20261108120000`, `20261108130000`, `20261109120000` | Gate 2 track (#305, #310, RPC refusals). Independent of this plan. |
| `20261205040000` | Superseded by `20261210010000`. Do not port. |
| `20261205010000` | Ported as #332. |
| `20261205020000`, `20261205050000`, `20261206010000` | Adjacent human-decision lane. The publisher's per-project downstream claim mitigates DL-5 for publication-driven syncs only. Sequence them before S2 if decision writers outside the claim remain. |
| `20261201160000`, `20261202183941`, `20261203190000`–`20261203234500`, `20261204053516`, `20261204060000`, `20261205000000` | ForgeWing and operator-improvement. Out of scope. |
| `20261203230000_v1_equal_customer_access` | RBAC deferred by the handoff. Out of scope. |

## 7. Cross-cutting acceptance rules

- One publication path: `publish_validation_run`. One browser-role guard: `enforce_validation_publication_authority`. One current-source identity function. No consumer computes its own.
- Preserve the publisher's ledger, change history and activity events, every human resolution, and override, review and anchor history: verified by row counts and md5 before and after each upgrade.
- Every refusal is non-retryable (55000 or 42501, never 40001) and applies nothing.
- Ticket-grain quantities are not affected by any slice. S4 shadow parity includes ticket-grain totals for the cohort.
- Each slice records files changed, the source-of-truth path, consumers, gates, open browser gates and its rollback, per CLAUDE.md.

Reviewer routing:

| Slices | Reviewers |
| --- | --- |
| S1–S3 | `eightforge-execution-reviewer`, `eightforge-migration-reviewer`, `eightforge-audit-reviewer` |
| S4 | `eightforge-truth-engine-reviewer`, `eightforge-document-intelligence-reviewer`, `eightforge-migration-reviewer`, `eightforge-performance-reviewer` |
| S5 | `eightforge-cross-document-reviewer`, `eightforge-supabase-reviewer`, `eightforge-ux-reviewer` |
| S6 | `eightforge-truth-engine-reviewer`, `eightforge-cross-document-reviewer` |

## 8. Order and parallelism

S0 → S1 → (S2 ∥ S3) → S4 → S5 → S6a → S6b (family by family) → S7 decision.

S4 preparation (restamping, inventory parity regeneration, conflict re-application) can proceed on a branch during S1–S3. It merges only after S1, so its fence-inventory extension has a target.

## 9. Owner decisions (decided 2026-12-11)

| # | Decision | How it is applied |
| --- | --- | --- |
| **D1** | Preserve the historical V1 and Gate 3 branches as immutable local tags plus a verified encrypted backup, and verify recoverability. Do not push private engineering evidence or historical branches to the public repository. | 83 annotated local tags `refs/tags/preserve/2026-12-11/<branch>`, covering every local-only, unmerged branch. A `git bundle` of those tags is AES-256 encrypted with gpg, and its passphrase is protected by Windows DPAPI (current user). Recoverability was verified on 2026-12-11 and again at S0 closure: decrypt, `git bundle verify`, fetch into a bare repository, refs equal to the manifest and to the live tags, `git fsck` clean. Nothing was pushed. Evidence is in the [S0 closure record](../handoffs/canonical-authority-s0-closure-2026-12-11.md#d1-preservation). |
| **D2** | S1–S3 are accepted before A1/A2. Show that the mechanisms do not depend on the missing A1/A2 tables, and update the plan and the publication runbook. | Finding 2. S1 qualified on main's chain without A1/A2. The runbook "Deferred dependencies" section is updated. S4 extends the fence inventory with the A1/A2 tables, adding the `generation` and `global` mappings, in the same release that creates them. |
| **D3** | Enforce anchor-to-override source compatibility at the anchor-writing boundary. Readers refuse incompatible legacy evidence using the same verification contract, with no duplicated business logic. | S5 adaptation (above). Until S5, anchors and overrides are S1 authority inputs: a change to either refuses a publication in flight (IF6, C8). |
| **D4** | Every publication-capable Validator run must eventually have ownership, bounded leases, expiration handling and stale-worker refusal. Recover the existing lease mechanism and adapt it minimally. Do not create competing lifecycle systems. | Done in S1 for every run (one run path on main). S3 is reduced to precedence admission on top of the S1 lease. |
| **D5** | Defer the S4 maintenance window and hosted shadow processing until separately authorized. Prepare a representative comparison cohort from existing evidence where available. | S4 is not scheduled. Cohort inventory is in §11. |
| **D6** | SQL claim safeguards may withhold unsupported values, never manufacture authoritative ones. The released TypeScript contractual and financial semantics stay the business-rule authority. Prevent SQL/TS divergence. | S6b: withhold-only SQL generated from main's TS rules, with JS/SQL parity and a withhold-only test for each family. S1 adds no semantic SQL. |

## 10. Restamp map

Recovered, unapplied migrations get unique forward-only versions above the production ledger head (`20261210010000`), in dependency order. Applied migrations are never renumbered or modified.

| Original version (source commit) | New version | Disposition |
| --- | --- | --- |
| `20261205010000_atomic_document_fact_anchor` (`cf3e448` → `b7db77d`) | `20261205010000` | Applied as #332. Kept: it sorted above the head (`20261105120200`) when applied. |
| `20261205040000` V1 `publish_validation_run` (`3cc1a27`) | — | Superseded by `20261210010000` (#334, applied). Not ported. |
| `20261129010000_v1_approval_authority_fence` (`b2cf66d`, `3d45a5a`) | `20261211120000` (S1) | Revision column, bump function, fence trigger, phase trigger. `write_approval_task_fenced` is deferred to S2, which gets its own new version. |
| `20261129020000_v1_validation_completion_binding` (`89dbaf4`) | `20261211120000` (S1) | Binding rule only. Its completion functions are folded into `publish_validation_run`. |
| `20261129030000_v1_approval_fence_ownership` (`5d1130f`) | `20261211120000` (S1) | Trusted writer and owner guards. |
| `20261129040000_v1_validation_publication_hardening` (`f5d1b9c`) | `20261211120000` (S1) | Run identity binding only. Its guard is not installed. |
| `20261129050000_v1_validation_run_result_lock` (`c30cf32`) | `20261211120000` (S1) | Result lock. |
| `20261117320500_v1_validation_run_ownership` (`51a9a1f`) | `20261211120000` (S1) | Lease, expiration and terminal reasons, generalized to every run (D4). |
| `20261129060000_v1_validation_run_member_delete_removed` (`6ab16dd`) | — | Not ported. #334's guard already refuses member DELETE. |
| `20261117320300` precedence admission (`2beb045`) | next free version above S1, at S3 merge | S3. |
| §3 rows 1–3 (A1/A2, exact-source identity, canonical fact authority) | next free versions at S4–S6 merge, in §3 order | Restamped at merge. Content is unchanged unless the slice lists a delta. |

Every port source is the `preserve/2026-12-11/<branch>` tag of the branch named in §1.

## 11. Comparison cohort (D5, prepared, not run)

| Project | Evidence available on `main` | Elsewhere |
| --- | --- | --- |
| Golden | `docs/audits/canonical-golden-full-chain-shadow-2026-08-01.md` and related Golden audits; `lib/evaluation/benchmark` | V1 `expected-cohort-verdicts.json` |
| Goodlettsville | `lib/contracts/__fixtures__/goodlettsville_price_sheet.pdf`, `goodlettsvillePriceSheet.test.ts`, `scripts/reprocess-goodlettsville-canonical-category-backfill.ts` | V1 cohort verdicts |
| TDOT | `lib/evaluation/tdotPhase1*` harness and tests | V1 cohort verdicts |
| MDOT | `scripts/reprocess-mdot-section-905-rate-rows.ts`; `docs/audits/canonical-authority-shadow-cohort-review-2026-08-06.md` | Production project data only |
| St. Louis | No fixture or audit on `main` | Production project data only |
| Neenah | `lib/extraction/email/neenahEml.acceptance.test.ts` | Production project data only |
| Escambia | No fixture on `main` | Production project data only |
| MVSU | `docs/audits/canonical-authority-shadow-cohort-review-2026-08-06.md` | V1 cohort verdicts |

V1 cohort verdicts are `docs/audits/gate3-d1-contract-fact-semantics-2026-11-18/expected-cohort-verdicts.json` and `docs/audits/v1-integration-2026-11-20/expected-cohort-verdicts-v1.json`, at `preserve/2026-12-11/claude/field-relational-intelligence`. They cover Golden, Goodlettsville, TDOT and MVSU. The production-only projects need an authorized read-only export, or the S4 shadow run itself, before they can join the parity set. Neither is authorized.
