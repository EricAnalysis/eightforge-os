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

**New R-3 finding (confirmed, not closed):** a deterministic interleaving after the final eligibility read and before the task insert or update writes one task under a stale approval. The controls and replayable patch are in `C:/Dev/eightforge-opres-evidence/opc/r3-race-2026-11-28/`. The mocked interleaving is not a database concurrency qualification, but the separate PostgREST requests and lack of a shared fence leave the same interval in production. Closing it requires a scoped atomic input-revision or locking contract across the hash-affecting input writers. Do not accept or waive this as a sequential-test gap.

**Update 2026-11-29 (branch `claude/v1-r3-r10-authority`).** R-3 is now fenced, pending independent audit. A shared project authority-input revision is bumped by triggers on all 21 input tables. The fenced task-write RPC refuses with 55000 unless the run's revision is unchanged. Proof: disposable PostgreSQL, both interleavings. R-10 is closed in code (reviews never govern the Validator or Ask). See `V1-R3-R10-AUTHORITY-CLOSURE.md` (§7 gives the audit steps). The original finding above is kept as the audit record.

## Continuation after D-4

- Verify baseline `c46224abd5ce27085885cc642a42a336dfab13b0` and report commit `e0ea26796655a78f5c11b00a86a5b76b6da104e4` are ancestors of implementation `631f7f3ae650502cac878f2e23060b1609433645` (tree `003ec61c3bc6ede517592017f6ec10a01ad10410`).
- Review `19a3a75`: an empty-withheld pending document now needs a current ceiling or contract-date correction. The unrelated-correction admission bug was reproduced and corrected; focused tests passed. Explicit withheld, stale, failed, conflicting, and relationship cases remain in the edge matrix. Integrated replay on the final tree is reported in the completion addendum.
- Review `631f7f3`: project review actions, finding-context return, fact-versus-finding guidance, readiness copy, and Ask wording for an operator correction on a partial publication. Ask still does not synthesize a billed comparison; current Validator is the decision surface.
- Review o1's two later failures separately from the D-1 base-override decision: Truth/Ask show a corrected amendment ceiling while strict Validator holds on an uncorrected contract date. This field-versus-run presentation gap is R-8, not a valid approval.
- Preserve `V1_RELEASE_HOLD`. No production census, push, merge, deployment, or feature activation is claimed.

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

1. Verify the final commit/tree, ancestry, and clean worktree (`V1-A-D-COMPLETION-REPORT.md` §1 and continuation addendum).
2. Review the R-3 race patch and its failing insert/update controls. Require an atomic freshness design and a disposable PostgreSQL concurrent proof before clearing R-3. Preserve valid execution, idempotency, and historical approvals.
3. Review D-4 empty-withheld admission against the owner rule. Re-run the focused admission, Ask, and operator UI tests; `npx tsc --noEmit` and the build are the affected integrated gates. Reuse SQL and unchanged corpus proof where dependency identity remains valid.
4. Re-run the 35-scenario harness with fresh `OPRES_RUN` and `OPRES_DB` identifiers, comparing every one of the 13 historical failures with the new tree. Do not overwrite `opc/runs/d4-c46224a` or the continuation run.
5. On a seeded non-production browser stack, complete scenario A (Project → Documents → Truth → Validator → Findings → Evidence → Audit) and scenario B (held evidence → source correction → revalidation → Truth/Validator → Audit). Include o1's corrected-ceiling/held-run state (R-8). Record rendered observations and action results; code inspection alone is not acceptance.
6. Obtain the read-only production correction census from the owner, the exact Golden workbook and PDF or manifest decision, and an operator-confirmed pricing page range. Reconcile the four inherited Vitest failures separately; do not call load-sensitive full-suite timeouts a clean pass.
7. Real corpus: follow `V1-REAL-CORPUS-QUALIFICATION.md` §7. Re-run each recorded command with its environment, reproduce the `8c055ec` bisect (F-2/F-3) and the Phase B volatile-field diff (F-4), and count no skipped suite as passing. Golden stays unaccepted until its §4 inputs are supplied.
8. Rendered verification: rebuild the disposable stack as described in `V1-RENDERED-OPERATOR-VERIFICATION.md` §1 (fresh names and ports). Repeat Scenarios A and B and o1 in a browser, including the document page that failed before `668ffa5`. Run the guard test `lib/architecture/documentProjectEmbedHint.test.ts`. Note that the step-5 browser requirement is met there for a dev build only.
9. R-9: confirm that Correct value calls `facts/override` (not `facts/review`) and that Override authority writes nothing. Run `components/document-intelligence/FactEvidencePanel.r9.test.tsx` and the view-model R-9 tests. Repeat the b01/e8 browser checks in `V1-R9-CORRECTION-UX-CLOSURE.md` §6.
