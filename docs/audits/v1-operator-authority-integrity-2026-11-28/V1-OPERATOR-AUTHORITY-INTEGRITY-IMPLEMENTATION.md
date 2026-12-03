# V1 operator authority integrity: implementation (S1–S4)

**Disposition: `V1_OPERATOR_AUTHORITY_INTEGRITY_WITH_BLOCKERS`.** The four authorized slices are implemented, committed locally, and qualified on the final tree. The remaining operational blockers are outside S1–S4, are owner-deferred, and are listed in §8. `V1_RELEASE_HOLD` remains.

Restrictions held throughout:
- no production access;
- no push, merge, deployment or activation;
- no new RBAC, migration, withdrawal mutation or strict-admission change;
- no destructive cleanup.

## 1. Verified baseline

| Item | Value |
|---|---|
| Starting commit | `9c05297eb6767cbc80dd9d046d38c375a0329f9d` |
| Starting tree | `7964911729dd1806c40411aaf7e43fee334bc74c` |
| Migrations | 208 (unchanged by this work; 0 migration files touched) |
| Worktree | `C:/Dev/eightforge-os-authority-integrity`, branch `claude/v1-operator-authority-integrity` (new) |
| Evidence | `C:/Dev/eightforge-opres-evidence/impl/` (this round) and `C:/Dev/eightforge-opres-evidence/run-*` (failing-before qualification on 9c05297) |
| Plan implemented | `docs/audits/v1-operator-resolution-2026-11-28/V1-OPERATOR-AUTHORITY-INTEGRITY-PLAN.md`, untracked in the primary checkout |

Existing worktrees and untracked audit documents were not modified.

## 2. Implementation commits

| Slice | Commit | Tree |
|---|---|---|
| S1 effective NTE consistency | `8f225ca2c01c80655ea2d407c4e60cc2dfe456c2` | `12a4659191ff2f3cc810179ead620117c49b2d9f` |
| S2 correction route on the real schema | `f6eda1225b1da9e3980ec2e1c957e5e567b1bb44` | `11a421e8f0afdef5efa2c63ab8b90c9538448d75` |
| S3 provenance and explanation | `4be594b205751d8b949cc496a311cdbf0d33afb6` | `3175d10d350dd0bc380d62f51c91323bc09e051d` |
| S4 approval freshness | `8f17ed565a12e50d7c1ae8e32a476a00c651c501` | `a31f83b10af64e616b0ee59d612e5a1859a0d3ad` |

This report is a separate docs commit on top of S4. Its identity is recorded in `C:/Dev/eightforge-opres-evidence/impl/DELIVERED-IDENTITY.txt`. The implementation tree is S4's.

## 3. Changes by slice

### S1: one effective ceiling-correction rule

**`lib/documentFactOverrides.ts`:**
- adds `CONTRACT_CEILING_FIELD_KEYS` (`nte_amount`, `contract_ceiling`) and `CONTRACT_CEILING_CORRECTION_KEY = 'nte_amount'`;
- adds the pure rule `selectCurrentCeilingCorrection`: exactly one current ceiling correction serves; more than one is a conflict, and nothing is chosen.

**`lib/projectFacts.ts` `governedCeilingTruthValue`:** applies the rule across both keys. This adapter serves Project Truth, Ask and the presentation.

**`lib/validator/projectValidator.ts` `currentCeilingFact`:** now exported, and applies the same rule to `human_override` records. The key-order tie-break in `compareFactPriority` can no longer choose between two corrections. This adapter serves the Validator and strict finance.

**`app/api/documents/[id]/facts/override/route.ts`:** for a ceiling key, the predecessor set is both keys, so the atomic RPC supersedes every active ceiling correction, and the new row is stored as `nte_amount`. Other fields are unchanged.

**`scripts/sql/census-v1-ceiling-corrections.sql`:** a new read-only census.

**Not done:** no broad alias in `lib/effectiveFacts.ts`, and no change to machine-fact grouping.

### S2: fact-correction route

**`app/api/documents/[id]/facts/override/route.ts`:**
- the machine-history select names only existing columns;
- the activity payload's `page` is `null` (fact rows carry no page).
- No column was added.

**New real-schema regression:** `lib/server/factCorrectionRoute.postgrest.test.ts`, registered in the authoritative stage of `scripts/qualify-gate3-contract-rate-rows.sh`. It uses a fourth-organization fixture (actor 97, project 306, contracts 130/131), so no other suite's exact sets change.

A first fixture attempt inserted a machine fact row directly. The existing guard `guard_fact_mutation` correctly refused it ("fact mutation requires source-bound publication"), so the fixture was removed. The guard is intact.

### S3: provenance and explanation

**`lib/ask/currentContractCeiling.ts`:** a `human_correction` value is answered as "Operator-corrected contract ceiling: $X", with the support line "Recorded by an operator as a correction on {document}; it is not a value verified from the document text." Machine-verified wording is unchanged.

**`lib/server/contractCeilingPresentation.ts` and `lib/contracts/contractCeilingPresentation.ts`:**
- a correction on a base that an applicable amendment qualifies no longer suppresses the `applicability_unresolved` notice;
- the notice carries `statedOrigin: 'human_correction'` and reads "Contractual applicability unresolved · Operator-corrected NTE $X".
- Precedence is unchanged (D-1).

### S4: approval freshness and execution safety

**`lib/server/approvalEligibility.ts` (new):** a snapshot is history and is never rewritten. It is a **current** approval only while its own run is `complete` and that run's `inputs_snapshot_hash` equals the project's current inputs hash.

**`lib/validator/triggerProjectValidation.ts`:** exports `loadCurrentValidationInputsSnapshotHash`. It computes the hash exactly as a trigger does, and throws when the strict loader refuses, which means not current. This is the same completed-run plus inputs-hash rule `publishProjectTruthShadow.ts:245` applies.

**`lib/server/approvalEnforcement.ts` `canProjectProceed`:**
- an approving snapshot (`approved` or `approved_with_exceptions`) that is not current returns `unknown` (fail closed);
- blocked, needs-review, no-snapshot and not-evaluated behavior is unchanged.

**`lib/server/approvalActionEngine.ts` `executeApprovalActions`:**
- a snapshot not handed over by the run that just persisted it is acted on only while current;
- a stale one plans and writes nothing and reports `approval_current: false` with the reason;
- the post-run path (`persistValidationRun`, which passes its fresh snapshot) is unchanged.

**`app/api/projects/[id]/approval-status/route.ts`:** returns the snapshot unchanged, plus `approval_current` and `approval_not_current_reason`.

**A correction made during implementation (positive-control finding).** The first rule also required the snapshot's run to be the *latest* completed run. The runtime positive control (o1 state 3) showed that two runs over identical inputs complete when an override's own revalidation request and a manual revalidation both run. Only the first persisted a snapshot, so a current approval was wrongly reported stale.

The rule was narrowed to the run's own completion plus an inputs-hash match. That keeps every stale case caught: a later run over different inputs makes the current hash differ. The unit tests cover both the original cases and this one.

**Existing tests updated, not weakened:**
- In `lib/server/__tests__/approvalEnforcement.test.ts`, the fixtures now model a current approval explicitly, because under S4 an approved snapshot without a matching run is not current.
- A stale counterpart test was added.

## 4. Before/after evidence

| Control | Before | After |
|---|---|---|
| `lib/ceilingCorrectionConsistency.test.ts` (Truth versus Validator; both keys; conflicts in either order; held vs current) | 4 / 8 fail (`impl/s1-before.log`, only an `export` added) | 8 / 8 |
| Route predecessor set and stored key (mocked route test) | 1 fail (`impl/s1-route-before.log`) | 22 / 22 (`impl/s1-route-after.log`) |
| Read-only census | — | `impl/s1-census.log` (see §5) |
| `lib/server/factCorrectionRoute.postgrest.test.ts`, real schema | 4 / 6 return **500** (`impl/postgrest-s2-before/`) | 6 / 6, stage 13 / 13 (`impl/postgrest-s2-after/`) |
| Ask provenance and presentation retention (`conditionalCeilingRoutes`, `contractCeilingPresentation.provenance`) | 2 fail (`impl/s3-before.log`) | 56 / 56 with neighbouring suites (`impl/s3-after.log`) |
| `lib/server/approvalFreshness.test.ts` (`canProjectProceed`, `executeApprovalActions`) | 5 / 8 fail (`impl/s4-before.log`) | 119 / 119 with approval and validation suites (`impl/s4-related.log`) |
| Runtime k1: one document-page correction (counterfactual schema on 9c05297, real schema after) | Truth $833,640 vs Validator $900,000 (`run-k1/`) | Agree (`impl/final-harness/`) |
| Runtime d1: stale approval through `POST execute-approval-actions` and persisted `workflow_tasks` | `approved`; re-planned "Project approved — ready for export" and "Generate approval log", 2 tasks updated (`run-d1/`) | `approval_current: false`, 0 planned, 0 created or updated, task rows byte-identical (`impl/final-harness/`) |

## 5. Effective NTE consistency

**Runtime: final harness (`impl/final-harness/`), committed schema, no counterfactual column.**
- **s3 (missing extraction, add through the document-page key `contract_ceiling`):** Truth "$560,000 · Human correction". On 9c05297 this was "Unavailable", because the route returned 500 and Truth ignored the key.
- **k1 (complete base, document-page correction $900,000):** Truth, Ask, the Validator loader and finance agree on $900,000. The Validator loader reports `nte` from `human_override`, and Ask says "Operator-corrected".
- **o1 (deciding-amendment correction):** Truth "$833,640 · Human correction"; Ask "Operator-corrected contract ceiling: $833,640"; loader `nte` 833640 from `human_override`; financial composition at $950,000 billed gives decision-eligible critical `FINANCIAL_NTE_EXCEEDED`.
- **Ambiguity:** two current corrections on one document (one under each key) leave Truth/Ask/presentation and the Validator unavailable in either order (unit tests). A new correction supersedes both, which is the supported neutralization (route tests).
- **Amendment precedence:** the 208 independent consumer matrix (15 scenarios, adapted harness `impl/consumers208/`, adaptation recorded in `ADAPTATION.txt`) passes **15/15** on the final tree.
- **Operator correction scope (D-1):** a correction on the base, or `set_governing` on the base, does not override an applicable governing amendment (o1 states 1–2). The notice now stays and marks the stated amount operator-corrected.

**Census (read-only).**
- It ran on every database reachable here: the disposable `after208` template and all `opres_*` qualification databases.
- Ambiguous documents were found **only** in `opres_cf` and `opres_guidance` (two each). The qualification harness deliberately wrote both keys there under the counterfactual schema, so they act as a positive control that the census detects the case.
- The local default PostgreSQL cluster needs interactive sudo and was not read.
- **The production census has not been run** (no production access). It is a release prerequisite: any non-zero `ambiguous_documents` must be reported for owner adjudication. S1 fails closed on such documents and never chooses.

## 6. Approval freshness results

| Check (actual routes and functions over the disposable stack, `impl/final-harness/` o1) | Result |
|---|---|
| Current approval (state 3): `GET approval-status` | `approval_current: true` |
| Current approval: `POST execute-approval-actions` | Plans `mark_project_ready` and `generate_approval_log`; `approval_current: true` |
| Current approval: `canProjectProceed` | `allowed` |
| After the governing amendment's source change (state 4; revalidation refused): `approval-status` | `approved` snapshot unchanged, `approval_current: false`, reason `inputs_unavailable` |
| After the source change: `execute-approval-actions` | 0 planned, 0 created, 0 updated; `workflow_tasks` rows identical before and after |
| After the source change: `canProjectProceed` | `unknown` (fail closed) |
| History | Earlier snapshots and earlier tasks untouched |

`canProjectProceed` gates the project-archive PATCH, which requires an admin role. The harness actor is a member, so the gate function was called directly; the route wiring is unchanged.

## 7. Audit and provenance

The correction route (real schema, `factCorrectionRoute.postgrest.test.ts`) records:
- `document_fact_overrides` with `field_key = 'nte_amount'`, `created_by`, `reason`, `reviewed_source_sha256`, and the supersession chain (`supersedes_override_id`, `is_active`);
- one `override_applied` activity event with `changed_by`;
- a revalidation request only after commit.

An exact replay creates no second row and no second revalidation. A foreign-organization document returns 404 with no write; a correction reviewed on another source returns 409 with no write; an invalid value returns 400 with no write.

Historical correction rows are never rewritten. A legacy `contract_ceiling` row remains as history until a new correction supersedes it.

On provenance:
- Truth labels the value "Human correction".
- Ask labels it "Operator-corrected" and names the document only as where the correction was recorded.
- Validator evidence keeps "Human fact override: {reason}".
- The original machine and source evidence are unchanged and remain accessible.

## 8. Remaining operational blockers (outside S1–S4)

1. **D-2, strict admission (deferred to the next phase by the owner).**
   - An operator correction cannot clear `pending_evidence_review` or `evidence_qualified_partial`.
   - The Validator therefore holds wherever a contract-family document is not complete, even though Truth and Ask honor the correction. Ask states "Complete authority for billing comparisons and enforcement is unavailable" in those cases.
   - Archive, reference-only and soft-delete do not release the hold. A successful reprocess does (c3).
   - Final-harness fails attributable to this: s1, s2a, s3 and s5 Validator checks; c1/c2 releases; o1 re-approval and revision.
2. **D-3, withdrawal (deferred post-V1).**
   - A new correction supersedes or revises an override (o1 state 6; route tests).
   - There is **no** neutralization back to the machine value without entering that value as another operator correction. That remains an operational gap.
3. **D-1, project-level override.** None exists. The supported path for an amendment-qualified ceiling is a correction on the deciding amendment. The coverage gap is recorded and no new authority subsystem was added.
4. **Latent: unverified trace ceiling values in the Validator.** Under guarded serving, the Validator still admits `canonical_contract_intelligence` trace facts for ceiling keys (`projectValidator.ts`, canonical-fact collection). They rank above `normalized_row`, while Truth never reads them. Today strict admission masks this: any held ceiling makes the generation non-complete. It must be closed before D-2 relaxes admission. It was not reproducible at runtime here (no trace persisted), so it was not changed.
5. **Document page display.** After saving a ceiling correction, the page can show the superseded row as active until it reloads (client state keyed on the raw key). The server state is correct.
6. **`projects.validation_status`** keeps its last value when a run is refused. Approval eligibility (S4) no longer relies on it, but the Validator tab label can be stale.
7. **Carried over from the qualification and plan:**
   - C-1/C-2 explanation and navigation;
   - the refused-run explanation and guidance loop;
   - reprocess reporting `PROCESSING_FAILED` on success;
   - the 208 transient detached-marker over-withholding;
   - Golden row 6.9 and the 2026-007 cover;
   - the production census and cutover rehearsal.

## 9. Regression gates (final tree `8f17ed5`)

| Gate | Result | Evidence |
|---|---|---|
| Standalone TypeScript (`tsc --noEmit`) | Pass (exit 0) | `impl/tsc-s4.log` |
| Production build | Pass, 69/69 static pages | `impl/final-build.log` |
| Focused suites (16 files: ceiling, precedence, Ask, presentation, override route, approval, validation run and trigger) | 269 / 269 | `impl/final-focused.log` |
| PostgREST WSL stage (fresh 208 replay; authoritative, hold and shadow stages) | Pass: replay 208, 7/7 stages, 13/13 in the mutation and correction stage | `impl/final-postgrest/` |
| 208 independent consumer matrix | 15 / 15 | `impl/consumers208/run.log` |
| Operator scenarios (final harness, committed schema) | 35 pass / 22 fail; every fail classified (see below) | `impl/final-harness/summary.txt` |
| Full Vitest (730 files, `--maxWorkers=4`) | 8,277 passed, 6 failed, 171 skipped, 1 unhandled worker RPC timeout. The 6 failures are the **4 inherited** assertions (importBoundaries ×2, Linear delivery boundary, replay `service_role` fidelity) plus 2 source-scanning architecture tests that timed out at 5,000 ms under load. Rerun alone (threads pool, one worker): the two timeouts pass. The 4 inherited failures have **byte-identical failure details on 9c05297** (3,047 diff lines, no difference), so this round adds no new edge. | `impl/final-full-vitest.log`, `impl/arch-rerun-*.log(.detail)` |
| SQL suites on a fresh 208 clone | Case A/B future adjustment 83/83; governing source availability 7/7; cross-document qualification 13/13 | `impl/sql-*.log` |

**Classification of the 22 harness fails.**
- **5 Ask checks** still expect the pre-S3 wording. The actual answers are the operator-corrected wording with the correct amount, consistent with Truth.
- **14** come from D-2 (strict admission).
- **2** come from D-1, by design.
- **o1 re-approval and revision** also come from D-2.

No SQL migration or upgrade control was affected, since no migration changed. The fresh 208 replay passed in the PostgREST stage, and the three ceiling SQL suites pass on the final tree (rows above).

## 10. Exact final commit and tree

- **Implementation:** `8f17ed565a12e50d7c1ae8e32a476a00c651c501`, tree `a31f83b10af64e616b0ee59d612e5a1859a0d3ad`, 208 migrations.
- **Report commit:** see `DELIVERED-IDENTITY.txt`.

## 11. Codex independent-audit instructions

1. Verify the commit and tree identities above and in `DELIVERED-IDENTITY.txt`. Confirm 208 migrations, and that `git diff 9c05297..8f17ed5 -- supabase/migrations` is empty. Run `npx tsc --noEmit` and `npm run build` on the committed tree.
2. Run `python scripts/qualify-gate3-postgrest-wsl.py`, with `V1_POSTGREST_TARBALL` set to the official v14.7 asset. Expect PASS, including `factCorrectionRoute.postgrest.test.ts` 6/6. Revert only `f6eda12`'s route hunk to confirm 4 cases return 500.
3. Run the focused suites listed in §9. Then try new conflict shapes:
   - two current ceiling corrections across keys on an **amendment**;
   - a held plus a current correction;
   - an invalid-value correction beside a valid one.

   Truth, Ask, presentation and `currentCeilingFact` must agree or fail closed together.
4. Rerun the operator harness (`C:/Dev/eightforge-opres-evidence/opres-e2e.py`, with `OPRES_REPO` set to the worktree and `OPRES_APPROVAL_ACTIONS=1`, without `OPRES_COUNTERFACTUAL`). Then try approval cases:
   - a source change with no revalidation;
   - a precedence change after approval;
   - an override followed by a successful revalidation.

   The latter must become current again.
5. Run `scripts/sql/census-v1-ceiling-corrections.sql` (read-only) against any database you are authorized to read. Report rows; do not modify them.
6. Rerun the 208 consumer matrix (`impl/consumers208/`) and the Case A/B, availability and cross-document SQL suites on a fresh 208 replay. Expect 15/15, 83/83, 7/7 and 13/13.
7. Judge the remaining blockers in §8 as out of scope for S1–S4. Confirm that none of them was made worse.
