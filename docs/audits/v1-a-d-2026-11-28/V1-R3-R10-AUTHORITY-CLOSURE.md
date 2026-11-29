# V1 R-3 + R-10 authority integrity closure

**Date:** 2026-11-29
**Branch:** `claude/v1-r3-r10-authority`, worktree `C:\Dev\eightforge-os-r3r10` (local, unpushed)
**Baseline:** `9b7ca70`. The full commit, tree and ancestry were verified and the worktree was clean before work began.
**Disposition:** `V1_R3_R10_READY_FOR_INDEPENDENT_AUDIT` (§8).

`V1_RELEASE_HOLD` stays in force. Nothing was pushed, merged or deployed, and nothing touched production.

## 1. Commits

| Commit | Tree | Scope |
|---|---|---|
| `b2cf66d` | `3a1c7f5` | R-3: approval task writes fenced against concurrent input changes (migration 20261129010000) |
| `3d45a5a` | `99408c6` | R-3 follow-up: the run's authority revision is read defensively (`sourceSnapshot?.project?`) |
| `c1b3acc` | `29ac35f` | R-10: fact reviews never govern the Validator or Ask |
| `f3524da` | `8fb6d51` | R-10: census rewritten as the owner adjudication list |
| *(next commit)* | — | Closure report, backlog and acceptance-note update |

## 2. R-3: approval execution TOCTOU (P0)

**Invariant.** An approval-authorized task write cannot commit against approval evidence that a concurrent governing-input change has invalidated.

### Design: one revision, both sides participate

Migration `20261129010000_v1_approval_authority_fence.sql` (the only migration):

- **Revision.** `projects.authority_input_revision bigint NOT NULL DEFAULT 0`.
- **Input side.** Statement-level AFTER INSERT, UPDATE, DELETE and TRUNCATE triggers on all 21 tables the Validator's strict loader and read RPCs consume. The table list is derived from the loader's reads and from the bodies of `read_a2_current_document_facts`, `read_a2_scoped_project_facts`, `read_a2_scoped_contract_rate_rows`, `read_a2_current_contract_rate_rows` and `read_contract_ceiling_qualifications`.
  - Each trigger bumps the revision of every affected project through `bump_authority_input_revision(uuid[])`, a SECURITY DEFINER function that locks the project rows in id order.
  - A move between projects bumps both projects. A global `canonical_authority_mode` change bumps every project.
  - `projects.validation_phase` is an input; the output columns (`validation_status`, `validation_summary_json`) are not.
- **Run side.** The strict loader reads the project row first, so `project_validation_runs.inputs_authority_revision` is the revision the inputs were read at. The column is write-once and is stamped after completion, before any side effect that executes an approval.
- **Write side.** `write_approval_task_fenced(...)` (service_role only):
  - locks the project row `FOR NO KEY UPDATE`;
  - raises 55000 (`approval_inputs_changed`, `approval_inputs_unfenced` or `approval_project_not_found`) unless the run's revision is still the project's;
  - otherwise updates the active task or inserts one, with source `approval_engine`.
  - Error 55000 is deliberate: PostgREST retries 40001.
- **Engine.** `approvalActionEngine` keeps the TS eligibility recheck and writes only through the RPC. A refusal maps to `inputs_changed` / `inputs_unfenced` and writes nothing. A run with no recorded revision is `inputs_unfenced` and not current, so it fails closed.

The lock and the revision are shared: every input writer takes the project row lock through the bump, and the task writer takes it to check. No approval state machine was added. The snapshot, idempotent update and audit paths are unchanged.

**Historical upgrade.** Existing complete runs are backfilled to revision 0 and every project starts at 0. A pre-migration approval stays current until the first input change after migration. The existing input-hash recheck still catches any change made between the run and the migration.

**Writer set.**
- The fence covers every table the loader reads.
- `mobile_tickets` and `load_tickets` do not exist in the schema. If they are created they must join the fence.
- `rules` was a false positive in the inventory.

### Atomic proof (disposable PostgreSQL 18, after208 + 209)

Evidence: `C:\Dev\eightforge-opres-evidence\r3r10\r3-proof-final.log`. Driver: `r3-proof.sh`.

| Test | Result |
|---|---|
| T1 current approval | created, then idempotent update of the same task id |
| T2 input change, then stale write | `approval_inputs_changed` (expected 0, current 1); task rows unchanged |
| T3 retry of the stale write | refused again; unchanged |
| T4 unrelated project change | the target project's revision is unchanged; a current write succeeds |
| T5 interleave: input txn open, fenced write | the write **waits** on the lock (`waiting:1`), then refuses (expected 1, current 2); task rows unchanged |
| T6 interleave: fenced write first | the input **waits**; the write commits; a later write at the old revision is refused |
| T7 rolled-back input | no bump |
| T8 phase vs output columns | the phase bumps; the output columns do not |
| T9 document moved between projects | both projects bump |
| T10 global mode change | every project bumps |
| T11 per-table coverage | 13 tables PASS through their real triggers. The 8 without fixture rows have all 4 triggers present, using mapping kinds already proven. |
| T12 insert path | a rolled-back insert bumps, and the bump rolls back with it |
| T13 run revision | write-once (`immutable`) |

Persisted task rows were recorded before and after each refusal; none changed.

PostgREST stage: a fresh replay of all 209 migrations passed. The authoritative group passed 15/15, including the new real-DB R-3 test in `approvalActions.postgrest.test.ts`. Evidence: `r3r10/postgrest-r3d/runner.log`. The rerun at the final commit is in §5.

## 3. R-10: historical valued reviews

**Owner decision (2026-11-28).**
- A fact review is not a canonical correction.
- Valued historical reviews do not independently establish governing authority.
- An operator correction uses the source-bound correction contract (`document_fact_overrides`).
- Review history is preserved.

### Trace and consistency

| Consumer | Before | After (`c1b3acc`) |
|---|---|---|
| Governed Project Truth | never read reviews | unchanged |
| Validator fact assembly (`buildFactsByDocumentId`) | latest current-source corrected / valued confirmed review became a `human_review` fact at priority 1 (ceiling keys skipped when guarded) | **no fact from any review**. Not a value, and not operator provenance on a machine value either. A confirmation equal to the machine value used to mark invoice lines `operator_asserted` and switch the contract context (`hasHumanOverrides`); Truth sees neither. |
| D1 governed values | `human_review` ranked as a human correction | reviews rank nowhere; only `human_override` and region assertions count |
| Ask general retrieval | an accepted review replaced the value and resolved conflicts | a confirmation may only re-affirm a value that **every** observation of the key already has, so it never selects. **Only a source-bound correction resolves a conflict.** |
| Document Ask (`effectiveReviewedFactForAskDocument`) | answered "X resolves to *review value*" | answers only from an active source-bound correction |
| Document view model | a corrected review was the effective display (R-9 ceilings excepted) | a corrected review, or a confirmation with a different value, is **"Review note (not applied)"**; the machine value stays the display |
| Finding outcome "Correct" | a review counted as a canonical mutation | only a source-bound correction verifies it |
| Financial composition | consumes Validator facts | follows the Validator; review-only equals no-decision (parity test) |

Shared rule: `lib/factReviewAuthority.ts` (`reviewValueMayApply`, `sameFactValue`). No review is deleted, converted or edited. The review writer (`facts/review`) is unchanged.

### Correction preservation

The intended correction in a legacy review is preserved as review history and shown on the document page as an unapplied note. The note directs the operator to **Correct value**, which records it as a source-bound correction on the current source. That is the supported adjudication path. The census lists every such row.

### Controls

`lib/validator/r10ReviewAuthorityControls.test.ts` runs the real Validator assembly, document Ask and the shared rule, in both guarded and legacy modes where they differ.

| # | Control | Validator | Ask | Truth |
|---|---|---|---|---|
| 1 | current source-bound correction | `human_override` effective | answers the correction | correction (unchanged) |
| 2 | historical corrected review, no correction | no review fact; facts equal the no-review baseline | no answer | no read |
| 3 | confirmed review carrying a value (equal or different) | no review fact | no answer | no read |
| 4 | stale-source review | no effect | no answer | no read |
| 5 | review shadowed by a correction | correction governs; review value absent | correction | correction |
| 6 | contract date | governed row stays | — | governed |
| 7 | contractor name | governed row stays | no answer from review | governed |
| 8 | contract ceiling | ceiling unchanged (guarded and legacy); correction moves it | — | correction only |
| 9 | governing amendment | amendment ceiling unchanged by review; correction moves it | — | correction only |
| 10 | conflicting historical reviews | nothing resolved or selected | no answer; Ask conflict stays held | no read |

**Mutation check.** With the pre-R-10 `projectValidator.ts` restored temporarily, 8 of the 16 control tests fail (controls 2, 3, 4, 6, 7, 8 legacy, 10). With R-10 all 16 pass. Controls 8 (guarded) and 9 already passed before R-10, because guarded serving skipped ceiling reviews.

Further coverage:
- **Financial parity.** In `projectValidator.categoryRescueParity.test.ts`, the `human_review` scenarios now assert that findings, exposure, validation units and rate items equal a `no_operator_decision` control run, in both pricing branches.
- **Ask.** `lib/ask/retrieval.test.ts` covers four cases: a correction resolves; a corrected review does not; a confirmation matching one side of a conflict does not select it; correction source binding holds.
- **Tripwire.** A test pins the five runtime readers of `document_fact_reviews`. A new reader fails it until it is audited.

Tests that encoded "a review sets the value" were changed to express the operator value as a source-bound correction, each with a review-only twin. No expected canonical value was changed merely to pass.

### Census

`scripts/sql/census-v1-legacy-contract-reviews.sql` (`f3524da`) is read-only (`BEGIN READ ONLY … ROLLBACK`) and contains no write statement. It now:
- lists every latest current-source valued review not shadowed by a current correction;
- includes the ceiling keys, flagged `is_ceiling_key`;
- flags `was_validator_input`: the rows R-10 changes.

**Positive control on a disposable DB.** Database `r10_census_b` (after208 + 209). The fixture is `r3r10/r10-census-fixture.sql`: legacy-shaped rows inserted under `session_replication_role=replica`. Log: `r3r10/r10-census-2.log`.

| Section 4 total | Expected | Actual |
|---|---|---|
| counted_unshadowed_total | 6 | 6 |
| contract_family_unshadowed | 5 | 5 |
| ceiling_unshadowed | 2 | 2 |
| changed_by_r10_unshadowed | 4 | 4 |
| shadowed_total | 1 | 1 |

- The stale-source review and the `needs_followup` review appear only in section 1; the stale one shows `bound_to_current_source = 0`.
- The deleted document is excluded.
- The conflicting pair yields only the latest review.
- The review and override tables have identical row counts and md5 checksums before and after the run.

An earlier attempt (`r10-census-1-fixture-type-error.log`) failed on the fixture, not the census: `amendment` is not a valid `document_type`, and the transaction rolled back.

## 4. Production census prerequisites (owner only; not run)

Run against production, read-only:

1. Use the direct database connection, as a role that can read `documents`, `document_fact_reviews` and `document_fact_overrides`. Belt and braces:
   ```
   PGOPTIONS='-c default_transaction_read_only=on' psql "$PROD_DB_URL" -X -v ON_ERROR_STOP=1 \
     -f scripts/sql/census-v1-legacy-contract-reviews.sql > census-v1-r10-prod.txt
   ```
   The script also opens its own `BEGIN READ ONLY` and ends with `ROLLBACK`. It needs no new migration: it reads only columns that are already in production.
2. Section 3 contains organization, project and document IDs and the reviewed values. Keep the output local; do not paste it into tickets or chats.
3. Interpretation:
   - If `counted_unshadowed_total = 0`, R-10 changes nothing observable in production.
   - Otherwise, for each section-3 row the owner chooses one of two outcomes:
     - **re-enter** the value with Correct value on the document page, which records it as a source-bound correction on the current source;
     - **leave it** as history; its value is not applied.
   - Ceiling rows (`is_ceiling_key`) were already not Validator inputs under guarded serving, and the R-9 page already showed them as notes.
4. **Revalidation after deploy (required).** R-10 is a code change, not an input change, so neither the input hash nor the R-3 revision marks an existing approval stale. For every project with a `was_validator_input` row in section 3, rerun validation after the R-10 deploy, before relying on its approval. Do this before re-entering corrections, so the first run shows the review-free state.

## 5. Integrated qualification

| Gate | Result |
|---|---|
| `npx tsc --noEmit` | PASS (exit 0) |
| Targeted suites (validator, Ask, view model, server, app/api, components) | PASS: 271 files, 2701 passed, 121 skipped, 0 failed |
| R-10 control matrix | 16/16 PASS; mutation check fails 8 against pre-R-10 code |
| R-3 disposable-DB concurrency proof | 14 PASS (§2) |
| Census positive control | PASS (§3) |
| Full `npx vitest run` (at `f3524da`) | 740 files: 704 passed, 13 failed, 23 skipped. 8557 tests: 8354 passed, 30 failed, 173 skipped. The 13 failed files were rerun serially (`--no-file-parallelism`): 10 pass. The 4 remaining tests are exactly the **inherited** failures in the backlog. `importBoundaries` (×2) shows the same 5 recorded edges and none new; `linearProjectionDeliveryBoundaries` and `replayServiceRoleFidelity` are also inherited. The other 26 were load timeouts. Logs: `r3r10/full-vitest-f3524da.log`, `r3r10/rerun-failed-serial.log`. |
| PostgREST stage at final code (`f3524da`) | PASS. Official v14.7 tarball (sha256 verified). Fresh replay of all 209 migrations passed. Authoritative group: 10/14 (4 skipped), 3/5 (2 skipped) and **15/15** (authority mutations, fact-correction route, approval actions including the R-3 test). Hold and shadow groups pass. Log: `r3r10/postgrest-final/runner.log`. |
| Production build (`npm run build`, 8 GB heap) | PASS: compiled successfully, 69/69 static pages, exit 0. The build ran in a clean `git archive` export of `f3524da` (`C:\Dev\eightforge-r3r10-build`) after a real `npm ci` (468 packages). The worktree's `node_modules` is a junction, which Turbopack refuses (`Symlink node_modules is invalid`, `r3r10/build-final.log`); that failure is environmental. The two `pdfjs-dist` "package seems invalid" notices are pre-existing (same 2 in `impl/final-build.log`). Log: `r3r10/build-final-clean.log`. |

Golden limitations are preserved: no Golden expected value was changed, and no authority check was weakened.

## 6. Remaining blockers and open gates

1. **Production census and post-deploy revalidation (owner, release prerequisite).** See §4.
2. **Rendered check of the generalized review note.** Not done: the local stack is stopped. The R-9 browser verification covered the ceiling note. The note text is now general ("Project Truth, validation and Ask do not apply a review value…"), and non-ceiling fields now show it. The view-model tests cover it; the browser does not.
3. **R-3 coverage depth.** Eight input tables had no fixture rows. Their triggers are present and use proven mapping kinds; the insert path is proven on `project_validation_rule_state`.
4. **Future input tables** (for example, if `mobile_tickets` or `load_tickets` are created) must join the fence. The migration's DO loop is the single place to add one.
5. **Environment.** WSL timed out under host memory pressure (`Wsl/Service/0x8007274c`). One PostgREST attempt hung and one failed on WSL; both are recorded (`postgrest-r3b`, `postgrest-r3c`), with no product cause found. The rerun passed.
6. **Inherited.** The previously recorded inherited failures stay as listed in the backlog; none are waived here.

## 7. Codex audit instructions

1. Check out `claude/v1-r3-r10-authority` at the final commit. Verify the tree and that `git log 9b7ca70..HEAD` shows exactly the commits in §1.
2. **R-3.** Review `supabase/migrations/20261129010000_v1_approval_authority_fence.sql`:
   - Check the 21-table list against the strict loader (`lib/validator/projectValidator.ts` loaders) and against the bodies of the five read RPCs named in §2.
   - Check that the RPC refuses on mismatch, and that `approvalActionEngine` has no other `workflow_tasks` write path for approval tasks.
   - Replay: create a DB from a 208-migration template, apply 209, run `r3-proof.sh`, and compare with `r3-proof-final.log`.
3. **R-10.**
   - Run `npx vitest run lib/validator/r10ReviewAuthorityControls.test.ts lib/ask lib/documentIntelligenceViewModel.test.ts lib/validator/projectValidator.categoryRescueParity.test.ts --reporter verbose`.
   - Mutation check: temporarily restore `projectValidator.ts` from `3d45a5a` and confirm the controls fail.
   - Confirm that `lib/canonical` reads no `document_fact_reviews`.
4. **Census.** Run `r10-census-run.sh` with `DB=<fresh name>` and compare section 4 with §3.
5. **PostgREST.** Run `scripts/qualify-gate3-postgrest-wsl.py` with `V1_POSTGREST_TARBALL` set to the verified v14.7 tarball.
6. Expected disposition if all reproduce: as recorded below.

## 8. Disposition

**`V1_R3_R10_READY_FOR_INDEPENDENT_AUDIT`**

- **R-3** is fenced, with both sides participating in one shared revision and lock. Concurrent interleavings were proven on disposable PostgreSQL with zero stale task writes, and PostgREST passes at the final code.
- **R-10** is closed in code: no consumer applies a review value where Project Truth does not. Ten controls and a mutation check back it; review history is preserved and no review was converted.
- All gates pass apart from the 4 inherited failures.

What remains is outside this scope by restriction: the owner's production census, post-deploy revalidation (§4), the rendered check of the generalized note, and Codex's independent audit. `V1_RELEASE_HOLD` stays in force.
