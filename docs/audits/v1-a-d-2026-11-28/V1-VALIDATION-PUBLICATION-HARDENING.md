# V1 validation authority publication hardening

Date: 2026-11-30 (fixture update and completed-run result lock, §11, and the founder product decision on historical runs, §12, 2026-12-01). Author: Claude (Opus 5.5). Status: **VALIDATION_PUBLICATION_READY_FOR_REAUDIT**.
`V1_RELEASE_HOLD` stands. There was no production access, push, merge, deployment or feature activation. Every database used was disposable.

## 1. Baseline

| | |
|---|---|
| Baseline commit | `9797b22d5fecb0cbf35a9b14abe058c1fa21b10b` (`claude/v1-r3-remediation`), tree `84ed9761fb888ee6751406294123d21ffd1dde67`, 211 migrations |
| Findings source | independent R-3 verification, `C:\Dev\eightforge-opres-evidence\r3-claude-verify\` (V24, V26, V28 and the eligibility observation; that evidence is unchanged) |
| Implementation worktree | `C:\Dev\eightforge-os-vph`, branch `claude/v1-validation-publication-hardening` (new; Codex's worktree, branch and evidence were not touched) |
| Build worktree | `C:\Dev\eightforge-os-vph-build`, detached at the code commit, clean `npm ci` |
| Evidence | `C:\Dev\eightforge-opres-evidence\vph\` (new folder; `INDEX.md`) |
| Databases | disposable WSL PostgreSQL 18.6 cluster (`vph_*` databases, `after208` template + 209..212) |

The original R-3 defects (D1–D3) are not reopened. The approval engine is not redesigned, and no authority resolver, role, policy, grant or function signature is added.

## 2. Root causes

**Finding 1: completed run identity.**
- `pvr_runs_update_org` lets any same-organization member UPDATE any column of `project_validation_runs`.
- 211 made only `inputs_authority_revision` database-owned. `project_id` and `inputs_snapshot_hash` stayed member-writable at every status, and service_role could write them too.
- `currentApprovalEligibility` relies on both columns: the run's project must match, and its hash must equal the current inputs hash.

**Finding 2: project validation publication.**
- `projects_update_by_org` / `projects_insert_by_org` let a member write `validation_status` and `validation_summary_json`.
- Only the two completion functions (`complete_validation_run_bound`, `complete_precedence_validation_run`) are meant to publish them. Nothing in the database enforced that.

**Finding 3: approval eligibility freshness.**
- `currentApprovalEligibility` compared only the inputs hash.
- The fenced writer (`write_approval_task_fenced`) compares the run's bound revision with the project's current revision.
- So after any fenced input write that left the hash unchanged, eligibility (and `canProjectProceed`, the approval-status route and the R-8 banner) reported **current**, while every fenced approval write refused the same approval.
- Confirmed failing-before in TypeScript; see §5.

## 3. Minimal changes

Code commit `f5d1b9c60e915779d4d7e0484ee9ecac900afbd1`, tree `91b47726dab88de78f17b6f67fba5ba2321e00df` (212 migrations).

| File | Change |
|---|---|
| `supabase/migrations/20261129040000_v1_validation_publication_hardening.sql` (new, 212) | two guard functions and three triggers (§4) |
| `lib/server/approvalEligibility.ts` | new optional dependency `readProjectRevision`, defaulting to the existing `readProjectAuthorityInputRevision` (`lib/validator/validationInputsFence.ts`). It is checked after the run revision and before the inputs hash. Mismatch gives `inputs_changed`; unreadable gives `read_failed`. |
| `lib/server/approvalEligibility.test.ts` | the helper now declares the project revision (default: the run's own revision); 5 new cases |
| `lib/server/approvalFreshness.test.ts` | the mock admin now returns a `projects` row (default: the run's revision); 3 new cases |

There are no UI changes. The R-8 banner already maps `inputs_changed` to "Documents, corrections or settings changed after the last validation… revalidate". That text is accurate for a revision bump, which is what any fenced input or setting write causes. The operator's Revalidate (`/api/projects/[id]/revalidate`, `force: true`) runs even when the hash is unchanged. Every completed run writes a new approval snapshot bound to the current revision, so a stale approval always has a guided way back to current.

## 4. Database controls (migration 212)

The migration reuses 211's ownership rule, `public.authority_fence_trusted_writer(TG_RELID)`: the table owner, which is who the SECURITY DEFINER completion functions run as.

**1. `project_validation_runs_identity_binding`.** BEFORE UPDATE, only when `project_id` or `inputs_snapshot_hash` changes.
- If the run is complete, the change is refused for **every** writer with `restrict_violation` (23001). This matches the existing immutability of the producer identity and the bound revision.
- Otherwise a non-trusted writer (authenticated, anon, service_role) is refused with `insufficient_privilege` (42501).
- Nothing in the server or the SQL functions changes these columns after insert. The hash is written at insert by `insertRunRow` and by the admission function.

**2. `project_validation_publication_guard_upd`.** BEFORE UPDATE, only when `validation_status` or `validation_summary_json` changes.
- A non-trusted writer is refused (42501). The only writers are the two completion functions.

**3. `project_validation_publication_guard_ins`.** BEFORE INSERT, only when a new project arrives already published (status other than `'NOT_READY'` or a non-null summary).
- A non-trusted writer is refused (42501). The API route's insert payload carries neither column.

Everything else is unchanged:
- RLS still scopes rows first, so a cross-tenant write is still `rows=0`.
- Renaming, archiving and phase changes (with their revision bump) still work.
- Trigger functions are revoked from PUBLIC/anon/authenticated.
- The migration rewrites no row and is idempotent.

## 5. Results

### Database qualification (`vph-controls.sql`, the same file on both sides)

| Side | Database | Result |
|---|---|---|
| 211 baseline | `vph_base_202611301630` | 31 PASS, **17 FAIL**: every finding case accepted (`rows=1`), which is the failing-before proof |
| 212 candidate | `vph_cand_202611301630` | **48 PASS, 0 FAIL** |

| Required item | Controls (212) |
|---|---|
| 1 authenticated run-identity mutation | H01/H02 repoint of complete and running runs refused; H12 non-identity column still writable |
| 2 anonymous mutation | H09 `rows=0`, H10 completion not callable, H18 publication `rows=0` |
| 3 hash rewrite | H03/H04/H05 member, H06 service_role, H08 owner (completed) refused; H11 rows unchanged |
| 4 attempted publication | H13–H17 member/service_role status, summary and downgrade refused; H19/H20 pre-published insert refused; H21/H22 ordinary inserts accepted; H25 state unchanged; H26 no approval or audit record written |
| 5 trusted completion | S01, H30, H31 (status and summary published together), H32 idempotent retry, H33 admitted (leased) completion |
| 6 failure / recovery | H27 invalid publication refused with nothing half-written; H28 stale completion publishes nothing; H29 the server's fail path; H34 admitted fail path; H30/H31 revalidation; H23/H24 lifecycle (archive, phase) |
| 7 stale eligibility (DB side) | H36 run revision 1 < project revision 2; H37 fenced write refused (`approval_inputs_changed`); H38 nothing written |
| 8 current eligibility (DB side) | H35 fenced write at the bound revision = current revision is written |
| 9 final fenced task execution | H35/H37/H38; H39 a member cannot call the fenced writer |
| 10 tenant / project isolation | H40/H41 cross-org writes `rows=0`; H42/H43 cross-org moves refused; H44 history readable in-org (7) and invisible cross-org (0); H45 published state readable; H46 org-2 untouched |

### Eligibility (TypeScript)

| | Result |
|---|---|
| Failing-before | the new tests against the unchanged `approvalEligibility.ts`: **6 FAIL** (stale revision with unchanged hash; stale decided before the hash load; unreadable revision; `canProjectProceed` stale; `executeApprovalActions` stale; revision move between plan and write) (`freshness-before.log`, `eligibility-before.log`) |
| Passing-after | `approvalEligibility.test.ts` 16/16; `approvalFreshness.test.ts` 20/20 |

## 6. Regressions

| Gate | Result |
|---|---|
| Focused vitest (approval eligibility, freshness, enforcement, action engine, action history, snapshots, not-current banner, persistValidationRun, validationSnapshotConsistency, approvalGate, commandCenterApproval, projectApprovalExecutionState) | **12 files, 207/207** |
| `npx tsc --noEmit` (8 GB heap) | exit 0. The first run hit TS2589 on the new reader call; fixed with the same `as never` cast the validator already uses at its own call of this reader. |
| R-3 D1 / D2 / D3 proofs (the remediation's own, copied), fresh 212 databases | **20/20, 13/13, 17/17** (`recheck-202611301633.log`) |
| Independent 210/211 controls (copy; V24/V26/V28 now expect the hardened result) | all 31 control IDs PASS, 0 FAIL |
| Real-session concurrency (D2/D3 lock order) on 212 | **16/16** |
| Repository SQL suite `verify-v1-precedence-validation-admission.sql` | PVA1–PVA4 PASS on 211 and 212 |
| Repository SQL suite `verify-v1-validation-run-ownership.sql` | As first run: VO1–VO8 PASS on 211 and 212; VO9 errored **identically on 211 and 212** because it named the 6-argument `complete_precedence_validation_run` that migration 210 replaced (fixture drift that predates this change). **After the fixture commit `36e0f9e` (2026-12-01): VO1–VO9 all PASS on 211 and on 212** (`fixtures-7arg-202612010412.log`). |
| Repository script `verify-v1-validation-ownership-concurrency.sh` (own throwaway cluster, full replay) | As first run: `REPLAY PASS 212 migrations`; OC1/OC2 PASS; OC3 errored **identically at 9797b22** (`REPLAY PASS 211`, same error) on the same removed signature. **After `36e0f9e`: OC1–OC3 all PASS (lock waits observed, `stale:false`, nothing published), with a full replay at 212 and at 211** (the same migrations minus `20261129040000`) (`fixtures-7arg-202612010412.log`). |
| Full Step-0 migration replay (212 migrations + SQL fixtures) | **step0_exit=0**. The 81 PASS lines are identical to Codex's 211 run (`q-step0-candidate-official-20261130-1548.log`) except `FRESH REPLAY: PASS (212 migrations)`. |
| PostgREST stages (`scripts/qualify-gate3-postgrest-wsl.py`, official v14.7 binary, sha256 verified) | **GATE3 POSTGREST (WSL): PASS**, fresh replay of 212 migrations. All 7 stages pass, including authorityMutations + factCorrectionRoute + approvalActions **17/17** (`ef_pgrst_6db4eeea-*.log`). |
| Production build (clean `npm ci` in `C:\Dev\eightforge-os-vph-build` at `f5d1b9c` / tree `91b4772`, 8 GB heap) | **exit 0**: compiled successfully, 69/69 static pages, worktree clean afterwards |

## 7. Migration and upgrade

- **Ordering.** `20261129040000` sorts after `20261129030000` (211). It is additive (functions and triggers only). It adds no column, constraint, index, policy or grant, and rewrites no row.
- **209 → 210 → 211 → 212 over existing history** (`upgrade.sh`): **12/12 PASS**.
  - The history covers a run completed under 209 without a revision, a bound complete run, a running run, a failed run, a VALIDATED project and a FINDINGS_OPEN project.
  - Every run row and the project publication/revision state are byte-identical across 212 (md5).
  - History stays member-readable.
  - The legacy unbound run stays unfenced and cannot be adopted or rewritten.
  - The legacy VALIDATED publication cannot be forged or downgraded.
  - A run created before 212 completes and publishes after it.
  - Re-applying 212 is a no-op.
  - 211's guards and the producer-identity trigger are still present.
- **Production note.** Applying 212 makes direct writes of these columns fail with 42501/23001. The trace found no server, route or SQL path that writes them other than the completion functions, which are trusted. Owner-level maintenance (migrations) can still change a run that is not yet complete. A completed run's identity is immutable unless triggers are disabled.

## 8. Final commit / tree

| | Commit | Tree |
|---|---|---|
| Code (migration + eligibility + tests) | `f5d1b9c60e915779d4d7e0484ee9ecac900afbd1` | `91b47726dab88de78f17b6f67fba5ba2321e00df` |
| Report (this file + nothing else) | `dcd8d25ec62ff20dc9274eedf969618abea87f35` | `1ba97115c284aada6d17a69d8dd764f5a2ddf2fc` |
| Fixtures (VO9 + OC3 to the 7-argument signature; test-only, 2 files) | `36e0f9eaacfa8389dc274a4a733b12247e16e66c` | `9fe6a4f65d04692eafb8c2904184e08e3cecd804` |
| Report update (§6, §8, §9, §10) | `07e8c34f9026a4d441adc0354f06dbaeb6c78b07` | `ac8942565fa2e3cce4afacd956bd96e87dc839f0` |
| Result lock (migration 213 + B8.4b fixture; see §11) | `c30cf32ef249ea9932fabf64343100c0a27c0869` | `456dbea756d73b2b4bd3ecdb762985d2149a1727` (213 migrations) |
| Report update (§11) | `b6f39727ff44e306d8d926951286a8e0a131ab86` | `7060286144f01c3cdf20052c3a9c7b3948271a7d` |
| Linear boundary test drift (test-only, 1 file) | `7bcffdd488b165ea3b3c7edd0c3de3b9befb1ad5` | `9c9e650352df47aedeb37727ff1fab0fcacb2299` |
| Report updates (§8, §9; triage) | `204664e`, `03710fb` | — |
| Bootstrap `BYPASSRLS` reassert (test-infra, 1 line) | `b696d42` | — |
| Invoice patterns moved into the extraction layer (product code, pure move, 3 files) | `9db6a1b3b5c3f8179f28c3011aa086c9695a6ef9` | `0d108835de4d8c48d8b069bb83b2decab8cdfc2b` |
| Report update (§9 fixes) | `0895eaf` | — |
| Canonical seal: 4 reviewed edges added (test-only, owner-accepted) | `ab27ea138dddc67e4e24f622dd944ae2243d7bf2` | `207b20190783c2429735f1020f7662d5977dae98` |
| Report update (§9 seal) | the commit after `ab27ea1` on `claude/v1-validation-publication-hardening` | — |
| Member DELETE of runs removed (migration 214; see §12) | `6ab16ddf130b49e327cdeab5db64584b76d9bc30` | `3ed2db8cde3dbd57d99a08a94b421f023e154762` (214 migrations) |
| Report update (§12) | the commit after `6ab16dd` | — |

All commits are local and unpushed. The fixture commit changes no migration and no application code (`git diff --stat dcd8d25 36e0f9e` lists only the two fixture files), so the code-level results in §4–§7 (controls, eligibility, D1–D3, Step-0, PostgREST, tsc, build) still apply unchanged. Neither fixture is part of Step-0 or CI; both run standalone.

## 9. Remaining blockers

None for this scope. These remain open and are outside it:
- ~~VO9 / OC3 fixture drift~~: **closed** by `36e0f9e` (2026-12-01). Both fixtures now use the 7-argument signature and pass in full on 211 and 212.
- ~~Other member-editable output columns~~: **closed** by `c30cf32` (migration 213, §11, 2026-12-01). A completed run is now final for every writer.
- ~~**Member DELETE of runs** (`pvr_runs_delete_org`)~~: **closed** by `6ab16dd` (migration 214, §12, 2026-12-01) after the founder product decision that V1 has no delete-validation-run feature. Project deletion and its cascade still work.
- **Refused runs still write findings** (found 2026-12-01, §12; open, not fixed). V1-critical for the current-validation display.
- ~~`linearProjectionDeliveryBoundaries.test.ts` text drift~~: **closed** by `7bcffdd` (2026-12-01).
  - The test now asserts an active `run_fixture scripts/sql/verify-linear-projection-delivery.sql` line, and a `run_fixture` helper that runs `psql --file` and returns its exit status.
  - It was mutation-checked: removing, commenting out or `|| true`-ing the line, or making the helper skip `--file` or return 0, each fails it.
  - All 4 tests in the file pass (`linear-drift-vitest-202612010502.log`).
- **Two other pre-existing architecture test failures** (not touched; found while running all of `lib/architecture`, 44 files: 42 pass, 3 tests fail in 2 files). They fail identically in the clean checkout at `f5d1b9c` (`arch-base-f5d1b9c.log`), and none of the files involved changed since `9797b22`.
  - `importBoundaries.test.ts`: 2 tests report unexpected production import edges against the frozen exception list.
  - `replayServiceRoleFidelity.test.ts`: 1 test reports `scripts/sql/gate3-disposable-bootstrap.sql: duplicate_object path does not reassert BYPASSRLS`.
  - Triage (2026-12-01): none is a runtime defect. All three come from Gate 3 / V1 commits that are not on `main`, so `main` is unaffected.
  - **Row 3 closed 2026-12-01 by `ab27ea1`** (owner: "Add the 4 canonical edges to the seal"). The 4 edges are in `CANONICAL_PRODUCTION_EDGES` under a "Gate 3 / V1 authority edges" amendment block, each with its commit and purpose. No production code changed. All of `lib/architecture` passes: **44/44 files, 499/499 tests** (`seal-vitest-202612010533.log`).
  - **Fixed 2026-12-01 (owner: "apply both"):** rows 1 and 2 of the table below.
    - `b696d42` (bootstrap): on throwaway clusters with a pre-created plain `service_role`, `rolbypassrls` is `f` before and `t` after. The two 28-line files differ only in that line (`bootstrap-bypassrls.log`). The fresh path is unchanged: ownership concurrency replays 213 migrations and OC1–OC3 PASS (`triage-fix-ownership-concurrency-*.log`).
    - `9db6a1b` (invoice patterns): the 4 definitions move byte-for-byte to `lib/extraction/claimEvidence/invoicePatterns.ts` (no imports). `invoiceParser` and `invoiceClaimSpans` import from there.
    - Results: all of `lib/architecture` plus the 10 invoice / claim-evidence test files ran, 54 files: **645 passed, 1 failed** (only the open canonical-seal test). The layer rule and `replayServiceRoleFidelity` now pass. `tsc` exit 0. A clean production build at `9db6a1b` exits 0 (69/69 pages); its 2 "package seems invalid" warnings also appear in the `f5d1b9c` build (`triage-fix-*.log`).

    | Failure | Introduced by | Classification | Recommended fix |
    |---|---|---|---|
    | `replayServiceRoleFidelity`: `gate3-disposable-bootstrap.sql:14` swallows `duplicate_object` without reasserting `BYPASSRLS` | `d1a1cbd` (2026-11-18, the file's only commit) | **Genuine harness gap.** A pre-existing plain `service_role` would stay without RLS bypass, which is unfaithful to hosted Supabase. Latent: every current caller (4 scripts) runs it on a fresh `initdb` cluster, where the role never pre-exists. | Copy Step-0's own idiom (`verify-step0-migration-replay.sh:50`): `EXCEPTION WHEN duplicate_object THEN ALTER ROLE service_role BYPASSRLS`. One line, test-infra only. |
    | `importBoundaries` layer rule: `lib/extraction/claimEvidence/invoiceClaimSpans.ts -> @/lib/invoices/invoiceParser` | `fa78c8a` (2026-11-17, invoice typed-field claim proofs) | **Real Extraction → Invoices back-edge.** It imports 4 regex constants (`DATE_CAPTURE`, `DATE_RANGE_RE`, `INVOICE_NUMBER_RE`, `THROUGH_ONLY_RE`), while `invoiceParser` already imports its shared helpers *from* `lib/extraction/claimEvidence/invoiceNames.ts`, the established direction. | Move the 4 constants into the extraction layer, beside `invoiceNames.ts`, and have `invoiceParser` import them. A pure move with no behaviour change (the same objects stay shared). Do not add a new frozen exception: the list exists for legacy edges only. |
    | `importBoundaries` canonical seal: 4 edges into `lib/canonical` | `ecf82e0` (11-16, input fingerprint: `triggerProjectValidation -> projectTruthPublicationIdentity`); `277a1af` (11-17, P-C governed scoped fact reader: `projectFacts` (type-only) and `governedScopedFactRead -> governedFacts`); `4855e85` (11-18, D1 closure: `projectValidator -> d1ContractFields`) | **Seal not extended.** Each is a deliberate dependency from reviewed Gate 3 / D1 work; `projectValidator` is already sealed to the same publication-identity module. The no-reader-cutover test still passes. | Add the 4 edges to `CANONICAL_PRODUCTION_EDGES`, each with an amendment comment naming its commit and purpose, so the seal stays a review record. This needs a reviewer's acceptance of each edge, not only a test edit. |
- **Full vitest suite at `b079c37` (2026-12-01): no real failures.**
  - 741 files: 711 passed, 7 failed, 23 skipped. 8,583 tests: 8,401 passed, 7 failed, 175 skipped. 4 unhandled errors. Run time 477 s (`full-vitest-202612010534.log`).
  - Every failure was a timeout under full-suite load, with no assertion failure:
    - 6 at the default 5 s: `recoveryReviewBoundaries`, `assessmentSupportingFile`, `documentExtraction.transactionData`, `extractionRuntimeIdentity.fingerprints`, `gitAncestry.actual-checkout`, `normalizeNode.transactionData`;
    - 1 at 60 s: `benchmarkDelegatedApprovalCli`.
  - The 4 unhandled errors are vitest's own `[vitest-worker]: Timeout calling "onTaskUpdate"`.
  - Rerun individually, as CLAUDE.md prescribes, all 7 files pass: **71/71 tests**, each file in 2.5–5.6 s (`full-vitest-rerun-*.log`).
- **Production census / post-deploy revalidation** of R-3 (from earlier work) remain open and need production access, which this assignment excludes.
- **`V1_RELEASE_HOLD`** stands. Merge order is 209–211 (R-3) before 212.

## 10. Codex acceptance instructions

1. **Verify identity.**
   - `git -C C:\Dev\eightforge-os-vph rev-parse f5d1b9c^{tree}` should equal `91b47726dab88de78f17b6f67fba5ba2321e00df`.
   - `git diff --stat 9797b22 f5d1b9c` should list exactly 4 files.
   - The parent of `f5d1b9c` is `9797b22`.
2. **Read the migration.** `supabase/migrations/20261129040000_v1_validation_publication_hardening.sql` should contain no grant, policy, column or row change, and reuse `authority_fence_trusted_writer`.
3. **Re-run the DB qualification on fresh disposable databases.** From PowerShell:

   ```powershell
   wsl -d Ubuntu -- bash /mnt/c/Dev/eightforge-opres-evidence/vph/run.sh <ts>
   ```

   Expect 17 FAIL on base and 48/48 PASS on cand.

   ```powershell
   wsl -d Ubuntu -- bash /mnt/c/Dev/eightforge-opres-evidence/vph/upgrade.sh <ts>
   ```

   Expect 12/12.

   ```powershell
   wsl -d Ubuntu -- bash /mnt/c/Dev/eightforge-opres-evidence/vph/recheck.sh <ts>
   ```

   Expect D1 20, D2 13, D3 17, controls 31, concurrency 16, 0 FAIL.

   If you want independent controls, write your own instead of reusing these.
4. **TypeScript.** Run this in the vph worktree:

   ```powershell
   npx vitest run lib/server/approvalEligibility.test.ts lib/server/approvalFreshness.test.ts lib/server/__tests__/approvalEnforcement.test.ts lib/server/__tests__/approvalActionEngine.test.ts
   ```

   To see the failing-before cases, restore `lib/server/approvalEligibility.ts` from `9797b22` and run the two test files again: 6 FAIL.
5. **Gates.** Run `tsc` (8 GB heap) and a production build from a clean `npm ci` checkout. Step-0 is in `step0.sh <db>`.
6. **Fixtures.** `git diff --stat dcd8d25 36e0f9e` should list only `scripts/sql/verify-v1-validation-run-ownership.sql` and `scripts/verify-v1-validation-ownership-concurrency.sh`. Then run:

   ```powershell
   wsl -d Ubuntu -- bash -c "tr -d '\r' < /mnt/c/Dev/eightforge-opres-evidence/vph/fixtures-7arg.sh > /tmp/fx7.sh && bash /tmp/fx7.sh <ts>"
   ```

   Expect VO1–VO9 and PVA1–PVA4 PASS on 211 and 212, and `VALIDATION OWNERSHIP CONCURRENCY: PASS` at 212 and at 211.
7. **Accept or refuse.** Accept only if the identity, publication and freshness controls hold and the D1–D3 proofs still pass. A writer that legitimately needs direct publication or identity changes would be a refusal reason. None was found.

## 11. Addendum: completed run result lock (2026-12-01)

Requested by the owner after §9 listed the open item: *"Lock completed run counts and status too."*

### Root cause

- After 212, a completed run's identity (`project_id`, `inputs_snapshot_hash`) and its bound revision were immutable.
- Its recorded result was not. `pvr_runs_update_org` let any same-organization member update `status`, `findings_count`, `critical_count`, `warning_count`, `info_count`, `rules_applied`, `completed_at`, `run_at` and `terminal_reason`. service_role and the table owner could too.
- 211 only requires a bound revision to *enter* `complete`, and that revision survives a status change. So a member could move a completed run out to `failed`, rewrite its counts, and move it back to `complete`. That forged a completed result that eligibility and the admission dedupe (`unchanged`) would read (control L05 on 212).

### Trace (no legitimate writer is affected)

| Writer | Filter | Touches a completed run? |
|---|---|---|
| `admit_document_precedence_validation` (reservation and lease retirement) | `status = 'pending'` / `'running'` | no |
| `claim_` / `renew_precedence_validation_lease`, `fail_precedence_validation_run` | `pending` / `running` | no |
| `complete_validation_run_bound`, `complete_precedence_validation_run` | return early on an already-complete run (`already_complete` / `true`, or 55000 at another revision) | no write |
| `markValidationRunFailed` (TS) | `.in('status', ['pending','running'])` | no (0 rows) |
| admitted `rules_applied` attach (TS) | `.eq('status','running')` + lease token | no |
| migration 209 backfill of `inputs_authority_revision` on completed runs | historical; runs before 213 | n/a |

### Change

Commit `c30cf32`, tree `456dbea`, 213 migrations:
- **Migration `20261129050000_v1_validation_run_result_lock.sql`.** It adds one `BEFORE UPDATE` trigger, `project_validation_runs_result_lock`, which fires only `WHEN (OLD.status = 'complete')`.
  - Any change to any column except `updated_at` is refused with **23001**, for every writer, the table owner included. That is the same code the completed-run identity and revision rules use.
  - A no-op update still succeeds.
  - It adds no role, policy, grant, column, constraint or signature, and rewrites no row.
  - A future maintenance migration that must rewrite completed runs has to disable the trigger explicitly.
- **`scripts/sql/verify-improvement-lifecycle.sql` (B8.4b, a Step-0 fixture).**
  - It asserted "ordinary run updates still work" by editing `findings_count` on a run it inserted as `complete`. Under 213 that would also make its producer-identity refusals pass for the wrong reason, because both triggers raise 23001.
  - The ordinary update and the producer checks now use an unfinished (`development`) run, which tests the producer-identity guard on its own.
  - The fixture also asserts that the completed run is final.
  - No other fixture uses these rows, and the production-observation reads filter on `production`.

### Results (`C:\Dev\eightforge-opres-evidence\vph\`)

| Gate | 212 (base) | 213 (candidate) |
|---|---|---|
| Result-lock controls `rl-cases.sql` (24 checks: member, anon, service_role, owner, out-and-back loop, trusted completion/retry/admitted/fail/admission, row md5, records, history, tenant isolation) | **12 FAIL** (L01–L07, L09, L10, L19, L21, L23: failing-before) | **24/24 PASS** (`rl-controls-202612010427.log`) |
| The 48 publication controls (`vph-controls.sql`, unchanged) | 48/48 | **48/48** |
| Upgrade 209→212→213 over existing history (`rl-upgrade.sh`) | — | **12/12** (R0–R11): every run row and project state byte-identical; the legacy unbound completed run and bound completed run are locked; a pre-213 running run completes and is then locked; failed runs are not locked; idempotent; all 8 prior guards present |
| D1 / D2 / D3, Claude's 210/211 controls, real-session concurrency (`rl-recheck.sh`) | — | **20 / 13 / 17 / 31 / 16**, 0 FAIL (`rl-all-202612010427.log`) |
| SQL suites + ownership concurrency (`rl-suites.sh`) | — | VO1–VO9, PVA1–PVA4, OC1–OC3 all PASS; `REPLAY PASS 213 migrations` |
| Full Step-0 replay | — | first run: `step0_exit=3`, stopped at the B8.4b fixture above; after the fixture change: **step0_exit=0**, `FRESH REPLAY: PASS (213 migrations)`, the same 46 fixtures and PASS lines as the 212 run (`rl-step0-202612010431.log`) |
| PostgREST WSL runner (v14.7, sha256 verified) | — | **GATE3 POSTGREST (WSL): PASS**, all 7 stages, approvalActions 17/17 (`rl-postgrest-202612010435.log`). One earlier attempt failed before any test: PostgREST could not bind its random REST port (`Address in use`); the retry on a new port passed. |
| vitest: every test that reads migrations or SQL fixtures (38 files) + the approval/validation focus set | — | 41 files passed, 2 skipped; **662 passed, 1 failed**. The failure is the pre-existing `linearProjectionDeliveryBoundaries` text drift (§9), identical at `f5d1b9c` |
| `tsc` / production build | — | not rerun: `c30cf32` changes no TypeScript and nothing the build reads (a SQL migration and a SQL fixture only); the §6 results at `f5d1b9c` stand |

### Codex acceptance (in addition to §10)

1. `git diff --stat 07e8c34 c30cf32` should list exactly the migration and `scripts/sql/verify-improvement-lifecycle.sql`. The migration should contain one function and one trigger and nothing else.
2. Run the controls and the upgrade check:

   ```powershell
   wsl -d Ubuntu -- bash -c "tr -d '\r' < /mnt/c/Dev/eightforge-opres-evidence/vph/rl-run.sh > /tmp/rl.sh && bash /tmp/rl.sh <ts>"
   ```

   Expect base 12 FAIL; cand 24/24; 48/48 on both.

   ```powershell
   wsl -d Ubuntu -- bash -c "tr -d '\r' < /mnt/c/Dev/eightforge-opres-evidence/vph/rl-all.sh > /tmp/rla.sh && bash /tmp/rla.sh <ts>"
   ```

   Expect upgrade 12/12; recheck 20/13/17/31/16; suites PASS; `step0_exit=0`.
3. Write your own control for the out-and-back loop rather than trusting L05.
4. Refusal reasons:
   - any trusted path that must rewrite a completed run (the trace found none);
   - a Step-0 fixture whose producer-identity refusal now passes only because of the result lock.

## 12. Addendum: founder product decision on current vs. historical runs (2026-12-01)

The founder decided that V1 shows the latest eligible validation result, keeps completed runs as historical evidence, and has no run deletion, archive or run-management feature. This section reassesses the member-DELETE finding against that decision and answers the five questions asked.

### Disposition

| # | Question | Answer |
|---|---|---|
| 1 | Does the Validator display only the latest eligible run? | **Partly.** The approval gate, status, counts and summary come from `projects.validation_status` / `validation_summary_json`, which only a trusted completion at the current inputs revision can publish (212). The findings list does not: it is every `project_validation_findings` row with `status = 'open'`, and a refused or stale run writes those rows before its completion is refused (see the gap below). The newest run row (any status) is also read, but only for the "in progress" indicator, the rules-applied count and a fallback last-run time. |
| 2 | Does Audit preserve the required history? | **Mostly, with gaps.** See the table below. |
| 3 | Is direct database deletion of runs used by any legitimate workflow? | **No.** Nothing in `app/`, `lib/` or `components/` deletes a run with a user session. The server writes runs only through the service role. Project deletion (`DELETE /api/projects/[id]`) runs as the service role and cascades to runs as a referential action, which RLS does not filter. |
| 4 | Is one narrow database-policy change necessary? | **Yes, and done.** Migration 214 drops `pvr_runs_delete_org` and nothing else (`6ab16dd`). |
| 5 | Remaining V1-critical gap? | **One:** refused or stale runs still change the findings the Validator shows. Not fixed here: it is application code, outside the scope this decision authorized. |

### Audit: what it shows (verified in code, not in the browser)

The Audit tab (Project Overview → Audit) is built in `lib/projectOverview.ts` from `activity_events`, loaded by `loadProjectActivityEvents` with its default limit of the **most recent 150 events** per project. Members can only read `activity_events` (one SELECT policy, no write policies), so it is append-only from the operator's side. `components/projects/ProjectAuditForge.tsx` is not mounted anywhere.

| Needed | Present? | Where |
|---|---|---|
| What finding was originally identified | Yes | `validation_finding_generated`: check key, rule, severity, status, problem, impact, required action, run id |
| Which evidence supported it | **No** | Evidence anchors (source document, page, fact, record) live only in `project_validation_evidence`. The Validator shows them only for currently open findings, and no event carries them. |
| What correction or operator decision occurred | Yes | `override_applied`, `review_recorded`, `review_correction_applied`, `execution_item_corrected` / `_overridden`, decision status changes |
| Whether the correction was accepted | Partly, not verified end to end | The correction events are listed, but I did not trace an "accepted" state through to the Audit rendering. |
| What later validation established | Yes, at run level | `validation_run_completed` (emitted only after a completed run): status, critical/warning counts, new and resolved finding counts, rule version. Per-finding `status_changed` events record a finding resolved as "not observed". |

The smallest supported fix for the evidence gap is to add the finding's evidence references (document id, page, fact id, record id), not the values, to the `validation_finding_generated` payload, through the existing `logActivityEvent`. This is proposed only, not built.

The 150-event window means long-lived projects lose older history from the Audit view, though not from the database.

### Gap: refused runs still write findings (V1-critical, open)

`persistValidationRun` writes findings, in this order:

1. `persistFinding` inserts new open findings and rebinds carried-forward ones to the new run.
2. `markStaleOpenFindingsResolved` resolves open findings not seen in this run, as "not observed".
3. The completion RPC (`complete_validation_run_bound` or `complete_precedence_validation_run`) runs.

When completion is refused (55000, inputs changed; or ownership lost), the run is marked failed and nothing is published. The finding writes from steps 1 and 2 are not undone, so the Validator's findings list shows a refused run's findings beside a gate published by an older run.

The `validation_finding_generated` and lifecycle events from those steps also reach Audit.

**Proof** (`dl-refused-run-findings-probe.log`):
- Setup: a throwaway test on the existing mock, with inputs read at revision 7 and the project at 8. The test was never committed; the file was restored with `git checkout --`.
- The run was refused and marked failed, and the project status stayed unpublished.
- The prior open finding went to `resolved`, and a new open finding bound to the refused run appeared.
- The existing test 'inputs changed after loading: refused, nothing published…' does not check findings.

The next successful run reconciles the table, so the effect lasts until then.

**Smallest fix (proposed, not built):** make the Validator list only open findings bound to the run that published the current project state, instead of all open findings. The underlying finding writes would stay unchanged.

The alternative is to move the finding writes inside the completion transaction. That is a larger change to the completion path.

### Change (migration 214, `20261129060000_v1_validation_run_member_delete_removed.sql`)

`DROP POLICY IF EXISTS pvr_runs_delete_org ON public.project_validation_runs;` and nothing else.

There are no role, grant, column, constraint, trigger or function changes, and no row is rewritten. With RLS enabled and no DELETE policy, an authenticated or anon DELETE matches no rows. The service role and the table owner are unaffected. The SELECT, INSERT and UPDATE policies are unchanged.

Not changed, and noted for the owner: members can still DELETE and UPDATE `project_validation_findings` and `project_validation_evidence` directly (`pvf_findings_*_org`, `pve_evidence_*_org`, 20260811170000). That is the same class of path one level down. I did not trace whether any operator workflow uses those policies, so they are not proposed for removal here.

### Results (`C:\Dev\eightforge-opres-evidence\vph\`)

| Gate | Base (213) | Candidate (214) |
|---|---|---|
| Member DELETE controls `dl-cases.sql`: 14 checks covering member (own and other organization, completed, running, whole project), anon, survival of run/finding/evidence, member read, policy set, service role, owner, project-delete cascade, audit records | **FAIL** on X01 and X02: a member deleted both a completed and a running run. The later checks then fail because those rows are gone. | **14/14 PASS** (`dl-controls-202612010817.log`) |
| Result-lock controls `rl-cases.sql` | — | **24/24 PASS**. D01 (member DELETE of a completed run) now reports `rows=0`. |
| 48 publication controls | — | **48/48** |
| Full Step-0 replay | — | **step0_exit=0**, `FRESH REPLAY: PASS (214 migrations)`, 46 fixtures, the same 196 PASS lines as the 213 run (order-insensitive; `dl-step0-202612010817.log`) |
| PostgREST WSL runner | — | **GATE3 POSTGREST (WSL): PASS**, fresh 214 replay (`dl-postgrest-202612010821.log`) |
| vitest: `lib/architecture`, `lib/validator`, approval eligibility/freshness, and every other test that reads migrations (141 files) | — | **1,546 passed, 2 failed.** Both failures were 5 s timeouts while Step-0 loaded the machine. Rerun alone, both pass: `nextConfigTracing` 8/8, `recoveryReviewBoundaries` 33/33 (`dl-vitest-*.log`). |
| `tsc` / build | — | Not rerun: `6ab16dd` adds one SQL migration and changes nothing TypeScript or the build reads. |

### Codex acceptance

1. `git show --stat 6ab16dd` should list only the migration, whose only statement is the `DROP POLICY`.
2. Run the controls:

   ```powershell
   wsl -d Ubuntu -- bash -c "tr -d '\r' < /mnt/c/Dev/eightforge-opres-evidence/vph/dl-run.sh > /tmp/dl.sh && bash /tmp/dl.sh <ts>"
   ```

   Expect base FAIL on X01/X02, cand 14/14, result lock 24/24, publication 48/48.
3. Reasons to refuse:
   - a legitimate user-session path that deletes runs (the trace found none);
   - a project or organization deletion that stops cascading.
4. Separately, decide whether the refused-run findings gap blocks V1, and which fix to take.
