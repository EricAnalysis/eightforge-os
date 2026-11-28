# V1 A–D — Codex audit reconciliation and acceptance instructions

**Date:** 2026-11-28
**Branch:** `claude/v1-operational-continuity`
**Worktree:** `C:/Dev/eightforge-os-opcontinuity`
**Base:** S1–S4 report commit `041da8f` (tree `643e0cd`)
**Status of this document:** a hand-off for independent audit. It is not an acceptance. No independent acceptance is claimed here.

## 1. Codex S1–S4 audit findings and how each was reconciled

Codex audited the S1–S4 branch (`041da8f`) and raised two P0 invariants. Codex then ran out of usage partway through remediation. Its commits on this branch were reviewed line by line, kept unchanged, and requalified (§3).

| Finding | Invariant | Closing commits | Author | Requalification evidence |
|---|---|---|---|---|
| **P0-1** | An unverified processing-trace ceiling (`canonical_contract_intelligence`) never becomes governing financial authority. | `3e55d8a` (admission boundary in `buildFactsByDocumentId`), `77c6c4e` (alias and amendment trace tests) | Claude (`3e55d8a`), Codex (`77c6c4e`) | harness a1–a5 (§3); `guardedTraceCeilingBoundary.test.ts` |
| **P0-2** | Every approval-authorized execution rechecks current eligibility at the final mutation boundary. | `561c136` (recheck before each task insert or update), `b385b74` (PostgREST stale-write proof, wired into the authoritative stage) | Codex | `approvalFreshness.test.ts`, `approvalActionEngine.test.ts`, `approvalActions.postgrest.test.ts`, harness o1 automatic-approval check |
| Detached freshness | A detached document's unavailable marker must not make the ceiling look stale. | `f377025` (`sameContractCeilingAuthority` compares only ceiling-document qualifications) | Codex | `contractCeilingFreshness.test.ts`; harness c1–c3 |
| Correction history | After a save, the document page shows the persisted correction history, not the optimistic one. | `88b9dfa` | Codex | `documentFactOverrideHistoryClient.test.ts` |
| Refused-run explanation | A refused revalidation names the responsible document. | `69bfa5f` (`authorityFailure {documentId, authorityStatus}`; ValidatorTab "Validation paused by unavailable document evidence"). Extended in `c46224a` with `correctableFieldKeys`. | Codex (+ Claude for D-4) | `triggerProjectValidation.test.ts`; harness `authorityFailure` bodies |
| Owner decision D-4 (after the Codex audit) | A held governing document is admitted on covering current corrections, bound to the refused generation | `c46224a` | Claude | `operatorAdmission.test.ts`; harness v3 e1–e8, s1, s3 |

### P0-1 trace authority controls (required regressions)

| Required regression | Where proven | Result |
|---|---|---|
| Verified $833,640 fact vs unverified $900,000 / $999,999 trace | harness a1; unit boundary test | Validator NTE 833640 from `normalized_row`. Before `3e55d8a`, on `041da8f`: 999999 from `canonical_contract_intelligence`. |
| Trace without a verified fact | harness a2 (conditional ceiling, trace 410000) | Truth serves no ceiling; the strict Validator holds the run on the `pending_evidence_review` contract; the trace is never admitted |
| Multiple conflicting traces (base 999999, amendment 777777 / 666666) | harness a3 | Amendment's verified 918,200 governs; no trace value admitted |
| Operator correction | harness b10, o1 | `human_override` governs Truth and finance |
| Verified governing amendment | harness a3 | 918,200 `normalized_row` from the amendment |
| Stale generation | harness a4 | Truth serves no ceiling from the stale amendment; the run is held naming it; no decision-eligible NTE finding rests on the trace |
| Failed / partial publication | harness a5, b02, b03 | Same as stale, for `failed` (a5); in b02/b03 the run is held naming the partial document |
| Strict-admission interaction | harness b01–b12 (D-2 matrix) | Trace boundary holds in every D-2 control |

The boundary is at admission (guarded mode only), not in `currentCeilingFact`. Codex's hand-built fixture (`codex-fixture.sha256`) feeds `currentCeilingFact` records directly, so it bypasses admission. It still passes on head and is not by itself evidence of the defect or the fix. The integrated harness runs are the evidence. Legacy (unguarded) ranking is unchanged on purpose.

### P0-2 final-boundary controls

`executeApprovalActions` has exactly two callers: the manual route `app/api/projects/[id]/execute-approval-actions/route.ts`, and the automatic post-validation path in `lib/validator/persistValidationRun.ts`. No scheduler calls it. A retry is a repeat invocation of either caller.

| Control | Proof |
|---|---|
| Manual execution with a stale snapshot writes nothing | `approvalActions.postgrest.test.ts`. Persisted task rows are byte-compared before and after. |
| A supplied snapshot is only an identity expectation, rechecked against the persisted current snapshot | `approvalFreshness.test.ts` "checks a provided snapshot against the persisted current snapshot" |
| Source changed before execution | "a supplied snapshot whose source changed before execution is refused" |
| Inputs change between task writes | "stops remaining actions when inputs change between task writes" |
| Historical or cross-project snapshot or run | "a historical or cross-project supplied approval cannot create tasks"; "a snapshot or run from another project is never current" |
| Missing or failed current-input lookup | "a missing or failed current input lookup refuses a supplied snapshot" (fail closed) |
| Stale retries, then a valid reapproval | "stale retries remain refused and a later valid reapproval can execute repeatedly" |
| Automatic post-validation execution still runs for a current approval | harness o1 automatic-approval check. The run is marked complete before `executeApprovalActions`, so the recheck sees the new run as current. |
| Approval status and the proceed gate | S4 `approval_current`; `canProjectProceed` fails closed (unknown) |

**Residual (recorded, not closed):** eligibility is rechecked immediately before each task write, but there is no database-level fence between the check and the write. A concurrent input change inside that interval is not excluded. Closing it needs an atomic RPC or a constraint, which would be a schema change and is out of scope.

## 2. Reused audit evidence

| Evidence | Location | Identity |
|---|---|---|
| 9c05297 operator-resolution qualification (run-k1, run-d1, run-guidance, run-f1) | `C:/Dev/eightforge-opres-evidence/` (`run*/`, `opres-e2e.py`) | as found; the v2 harness copies originals under `opc/harness-v2/ORIGINALS.sha256` |
| S1–S4 gates on 041da8f | `C:/Dev/eightforge-opres-evidence/impl/` | report `V1-OPERATOR-AUTHORITY-INTEGRITY-IMPLEMENTATION.md` |
| Codex 208 consumer harness | `C:/Dev/eightforge-208-audit-evidence/consumers/` (read only) | adapted copies record their source SHA-256 |
| Codex hand-built trace fixture | `opc/codex-fixture.sha256`, `opc/codex-fixture-on-head.log` | hashed before use |

## 3. Requalification and final gates

See `V1-A-D-COMPLETION-REPORT.md` §4. Every gate there names the commit and tree it ran on.

## 4. Evidence identity limitations (disclosed)

1. **Six shared-run PDFs.** Codex regenerated six fixture PDFs inside the shared `run/` directory, so their original bytes cannot be restored. `opc/shared-run-pdfs-as-found.sha256` records them as found. No v2 run reads `run/`; v2 writes its fixtures under each run's own `out/fixtures`.
2. **Two 208-matrix runs are VOID** (`opc/consumers208-orig`, `opc/consumers208-d2`, each with `VOID.txt`). They imported the worktree while C-1 edits were uncommitted. The final matrix was rebuilt into new directories on the committed tree.
3. **Prep directories removed.** `opc/final208-orig` and `opc/final208-d2` were created for b4de328 and deleted unrun when 85c45ec superseded that tree. They held only copied scripts, and no run wrote to them.
4. **Mocked boundaries.** The harness stubs storage in memory, mocks `getActorContext`, and runs `after()` inline. Production auth, storage and background scheduling are not exercised.
5. **No production census.** `scripts/sql/census-v1-ceiling-corrections.sql` has not been run.

## 5. Independent acceptance instructions

1. Verify the final commit and tree (`V1-A-D-COMPLETION-REPORT.md` §1) and that the worktree is clean.
2. Re-run `npx tsc --noEmit`, `npm run build`, and the focused suites listed in the completion report.
3. Re-run the harness with fresh names, using `opc/harness-v3` (v2 plus the D-4 controls e1–e8; built by `build-harness-v3.py`, hashes in `V3.sha256`). `OPRES_RUN` must start with `opc` and be a new directory; `OPRES_DB` must be a new database. Use all 35 scenarios, then compare against the classification in completion report §5.
4. Re-run the PostgREST stage (`scripts/qualify-gate3-postgrest-wsl.py`). It now includes `approvalActions.postgrest.test.ts`.
5. Re-run the SQL suites (Case A/B 83, availability 7, cross-document 13).
6. Review the D-4 admission rule (`operatorAdmitsUnavailableDocument`, `operatorAdmissionGap`) against the owner decision. Then decide the open owner items in `V1-REMAINING-RELEASE-BACKLOG.md` (R-2 first).
