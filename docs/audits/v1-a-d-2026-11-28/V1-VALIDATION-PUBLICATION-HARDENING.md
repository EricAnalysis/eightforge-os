# V1 validation authority publication hardening

Date: 2026-11-30 (fixture update 2026-12-01). Author: Claude (Opus 5.5). Status: **VALIDATION_PUBLICATION_READY_FOR_REAUDIT**.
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
| Report update (this section, §6, §9, §10) | the commit after `36e0f9e` on `claude/v1-validation-publication-hardening` | — |

All commits are local and unpushed. The fixture commit changes no migration and no application code (`git diff --stat dcd8d25 36e0f9e` lists only the two fixture files), so the code-level results in §4–§7 (controls, eligibility, D1–D3, Step-0, PostgREST, tsc, build) still apply unchanged. Neither fixture is part of Step-0 or CI; both run standalone.

## 9. Remaining blockers

None for this scope. These remain open and are outside it:
- ~~VO9 / OC3 fixture drift~~: **closed** by `36e0f9e` (2026-12-01). Both fixtures now use the 7-argument signature and pass in full on 211 and 212.
- **Other member-editable output columns.** A completed run's counts and `rules_applied`, and its `status` moving away from `complete`, are still member-writable. They do not authorize anything: eligibility requires `complete`, and the fenced writer checks only revisions. A member could still make a run look failed (denial within its own organization). This was not in the three findings and is left for an explicit decision.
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
