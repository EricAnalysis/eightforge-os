# V1 A–D completion report

**Date:** 2026-11-28
**Disposition:** `V1_A_D_IMPLEMENTED_WITH_BLOCKERS`
**Release:** `V1_RELEASE_HOLD` stays in force. Nothing has been pushed, merged, deployed or activated. No production access.

## 1. Identity

| | |
|---|---|
| Branch | `claude/v1-operational-continuity` (local, unpushed) |
| Worktree | `C:/Dev/eightforge-os-opcontinuity` |
| Base | `041da8f` (S1–S4 report; tree `643e0cd`) |
| D-4 baseline | `c46224abd5ce27085885cc642a42a336dfab13b0` (tree `59a8c07`); report commit `e0ea26796655a78f5c11b00a86a5b76b6da104e4` (tree `55c00824c2346f4e780b420d43323be38722a5df`). The worktree was clean before continuation. |
| Final implementation commit | `631f7f3ae650502cac878f2e23060b1609433645` (tree `003ec61c3bc6ede517592017f6ec10a01ad10410`), after D-4 admission fix `19a3a755d4692b506f9effc9637677aa5ec0ae23`. |
| Report commit | the commit that adds this file (see `git log -1 -- docs/audits/v1-a-d-2026-11-28/`) |
| Migrations | 208, unchanged. No schema change. |

Codex's independent audit checkout (`C:/Dev/eightforge-operator-authority-independent`, at `041da8f`) and the S1–S4 branch were not modified.

## 2. Task ledger

| ID | Task | Commit | State |
|---|---|---|---|
| P0-1 | Trace ceiling never governs under guarded serving | `3e55d8a` (+ Codex tests `77c6c4e`) | Done; requalified |
| P0-2 | Final-boundary eligibility recheck (manual and automatic) | Codex `561c136`, `b385b74` | Done; requalified. Residual check-to-write interval recorded (backlog R-3). |
| A (freshness) | Detached markers ignored in ceiling freshness | Codex `f377025` | Done |
| A (decision safety) | Stale approvals plan and write nothing | S4 `8f17ed5` + `561c136` | Done |
| B (D-2) | Strict admission: hold only on required unavailable evidence | `f8939cb` | Done; 12 controls 15/36 → 36/36 |
| B (C-1) | Name the governing document that holds an unavailable or conflicting ceiling (Truth, Ask, Validator workspace) | `e4a8193` | Done |
| B (C-2) | `FINANCIAL_NTE_FACT_MISSING` cites the holding document first | `3799338` | Done |
| B (refused runs) | Refused revalidation names the document | Codex `69bfa5f` | Done |
| B (correction recovery) | Correction history refreshes after save | Codex `88b9dfa` | Done |
| B (guidance) | No "run validation, then ask again" loop; link to the Validator | `b4de328` | Done |
| B (guidance accuracy) | Offer only resolutions that actually release a paused run; name only real controls | `85c45ec` | Done. This change came from final qualification s1/s3. |
| B (D-4) | A held governing document is admitted on covering operator corrections. Its refusal names the fields still to correct. | `c46224a` | Done (owner decision D-4, 2026-11-28); R-1 closed |
| C | Golden and extraction qualification | none | Missing evidence recorded; nothing fabricated (backlog §C) |
| B (D-4 edge) | Empty-withheld pending evidence cannot be released by unrelated corrections | `19a3a75` | Done in the admission boundary; zero-withheld admission requires a current ceiling or contract-date correction. |
| D | Operator UX consolidation | `631f7f3` | Project review actions, finding return link, resolution vocabulary, readiness guidance, and Ask's partial-correction copy improved. Rendered end-to-end verification remains open (R-7). |
| R-3 | Approval check-to-write race | no fix | **Confirmed defect.** Deterministic insert and update interleavings persist one task after the authority hash changes. A shared atomic freshness contract across all input writers is required; see §6. |

## 3. Source-of-truth paths and downstream consumers

- **Ceiling.** One resolver, `resolveContractCeilingSource` (`lib/documentPrecedence.ts`).
  - Truth and Ask reach it through `resolveGovernedContractCeiling` / `governedCeilingTruthValue`, plus the new `governedCeilingHold`.
  - The Validator reaches it through `buildFactLookups` / `currentCeilingFact`.
  - Hold sources come from the same markers the resolver uses (`unavailableCeilingSources`, `withHeldCeilingClaims`). There is no parallel truth path.
- **Validator admission.**
  - `buildFactsByDocumentId` is the only producer of Validator facts; the P0-1 boundary lives there.
  - `deriveValidatorSourceSnapshot` is where D-2's `requiredGuardedDocumentIds` applies, and where D-4's `operatorAdmitsUnavailableDocument` / `operatorAdmissionGap` decide admission.
  - D-4 reads withheld field keys only. The source is the existing governed scoped read (`readScopedProjectFacts`), reached through `readGuardedWithheldStates` in `lib/server/guardedA2FactRead.ts`, and the read is bound to the publication and generation the strict read refused.
  - An admitted document contributes only its current corrections (`human_override` facts). No scoped value becomes a Validator fact.
- **Approval.** `approvalEligibility` plus `currentActionSnapshot` (`approvalActionEngine`). The callers are the manual route and `persistValidationRun`.
- **Consumers affected:**
  - Project Truth row and Validator workspace (`ceilingHold`);
  - `CeilingHoldNotice` in ProjectOverview (2 sites) and ValidatorTab;
  - the Ask ceiling answer (hold lines, only while the read is current);
  - the `FINANCIAL_NTE_FACT_MISSING` finding;
  - Project Intelligence guidance;
  - document-page correction history;
  - the trigger result's `authorityFailure.correctableFieldKeys` and the ValidatorTab paused banner (`pausedValidationActionText`).

## 4. Gates

### 4.0 Continuation after D-4

On implementation head `631f7f3`, the D-4 edge review passed seven focused Vitest files (84 tests). The operator/Ask changes passed `lib/ask/conditionalCeilingRoutes.test.ts` and `components/validator/ValidatorDecisionExecutionPanel.test.tsx` (22 tests). `npx tsc --noEmit` passed after both commits. The production build passed with an 8 GB Node heap and disposable public Supabase placeholders; all 69 pages generated. Existing pdfjs externalization warnings remained. Older gates in §§4.1–4.2 are historical proof, not runs on this tree.

**Integrated replay on the exact implementation tree:** `opc/harness-v3` ran all 35 scenarios in a fresh database `opc_final_631f7f3` and fresh output `C:/Dev/eightforge-opres-evidence/opc/runs/final-631f7f3/`. The driver exited 0; 127 checks yielded **114 pass / 13 fail**. The failing scenario/check set is identical to the D-4 baseline (empty set difference), and every failure is classified in §5. `results.json` SHA-256: `BDF1234DE094A7A10357BF1FBABBFDA8890075B621069320989CDE258FAC3866`; `probe.log` SHA-256: `FBAE5C1167BC9853D0991F093525662DA76034F80DE5CF5D5A587EDD3EC78DCC`. Driver log: `opc/final-631f7f3-driver.log` (SHA-256 `B040535901F0C21096746428AC13FE3C55256AFD3B4380120CD57EBBCB288066`). The separate zero-withheld unrelated-correction control is a focused unit regression; harness v3 does not contain that case.

In the new replay, s1's operator correction loads a $410,000 NTE and s3/e4 load $560,000; all three show `VALIDATED`. Ask now labels each amount "Operator-corrected" and directs comparison questions to current Validator. The four s1/s3 Ask check failures persist because harness v3 still requires the older "Current authorized" wording. That stale expectation is retained as historical evidence and needs a versioned harness amendment in independent acceptance, rather than editing the preserved run.

The three inherited architecture test files were run once on this implementation tree, serially, with ample headroom: 74 passed and the same four assertions failed (two frozen import-edge assertions, the Linear replay literal assertion, and the disposable service-role duplicate-path assertion). The failure payloads match the prior D-4 and 041da8f evidence. This is a focused inherited-failure check, not a clean full-suite pass. The full D-4 Vitest run and its load-sensitive timeout analysis remain in §4.1.

### 4.0.1 Rendered operator verification

An isolated browser scenario A/B pass was attempted. No authenticated local application stack is available: Docker Desktop's daemon is absent, no local app listener exists on the checked ports, and the local `npm run start -- -p 3217` command was rejected by the execution runtime before launch. The disposable PostgreSQL/PostgREST harness is API-level and does not provide a signed-in browser session. There are no screenshots or rendered action results. **Rendered UX acceptance is open (R-7).** Code inspection, component tests, TypeScript, and build do not substitute for it.

| Scenario | Code and API evidence | Rendered/action evidence still needed |
|---|---|---|
| A — normal review | Project header links Documents/Facts, Validator findings/evidence, and Audit; Validator evidence targets carry source and finding context; Truth/Validator/Audit routes compile. | Signed-in traversal from project list through source evidence and back to the same finding, then Audit, with readable status and live links. |
| B — human resolution | D-4 harness previously exercised source-bound corrections, strict NTE validation, Truth, and audit API data; `19a3a75` narrows empty-withheld admission; document return preserves `findingId`. | A pending/partial governing source corrected through the document UI, followed by actual revalidation, updated Truth/Validator and persisted Audit, with screenshots or browser observations. |

### 4.0.2 UX reviewer verdict

**Pass with concerns for the scoped code changes; rendered acceptance open.** The existing project and document components remain the only workflow surfaces. Key remaining issue: the authenticated correction-to-revalidation journey and status behavior have not been observed in a browser. Minimal next fix is any defect demonstrated by that pass. Regression risk is a stale or unsupported finding return when the finding disappears after revalidation; the route falls back to the current issue list. Suggested test is scenario A/B on a disposable seeded stack. Positive finding: evidence links already retain source page/fact targets, and the new return path retains finding context without duplicating the document detail view.

The R-3 control is deliberately red on baseline `e0ea267`: both a task insert and update wrote one task after an injected source-hash change. Its replayable patch and logs are in `C:/Dev/eightforge-opres-evidence/opc/r3-race-2026-11-28/`. This is a mocked interleaving, not a PostgreSQL concurrency test. No R-3 production fix is claimed.

### 4.1 Final tree, D-4 (`c46224a`, tree `59a8c07`)

The identity files record `dirty=0` at the start and end of each run (`d4-c46224a-identity.txt`, `d4-chain.log`).

| Gate | Result | Evidence (SHA-256 prefix) |
|---|---|---|
| `npx tsc --noEmit`, default heap | PASS (299,249 types, the same as before D-4) | run before commit |
| `npm run build` (8 GB heap, as in every V1 build gate) | PASS, 69/69 pages | `d4-build.log` (`20aeae09`) |
| Focused suites (operatorAdmission, triggerProjectValidation, projectIntelligence, requiredGuardedDocuments, guardedTraceCeilingBoundary, ceilingHoldExplanation, financialIntegrity) | 13 files, 226/226 | run before commit |
| Harness v3: v2's 27 scenarios plus D-4 controls e1–e8 (`OPRES_RUN=opc/runs/d4-c46224a`, `OPRES_DB=opc_d4_c46224a`) | 114 pass / 13 fail, classified in §5. Compared with 85c45ec, the only change is that the 3 R-1 failures now pass. | `runs/d4-c46224a/results.json` (`8fe2a317`), `probe.log` (`8754fa61`); harness `harness-v3/V3.sha256`, built from v2 by `build-harness-v3.py` (v2 unchanged) |
| 208 consumer matrix, `d2` expectations | 15/15 PASS | `d4-208-c46224a-d2/run.log` |
| 208 consumer matrix, original expectations | 10/15, the same 5 intended D-2 flips | `d4-208-c46224a-orig/run.log` |
| PostgREST WSL stage | PASS (authoritative correction and approval stage 14/14) | `postgrest-c46224a/runner.log` (`9134f8d8`) |
| SQL suites | carried from 4.2. D-4 changes no SQL, migration or RPC. | `final-sql/` |
| Full vitest | Full run: 736 files, 8310 passed / 31 failed / 172 skipped; 27 of the 31 were timeouts under host load. Serial rerun of the 16 failed files: 246 passed, 4 failed, exactly the inherited failures. Their failure output is identical to the 85c45ec rerun (and so to 041da8f) except file counts. The snapshot line-ending rewrite was restored; the tree is clean. | `d4-vitest-full.log`, `d4-vitest-failed-rerun.log` |

The 208 `run.log` files and the harness driver log are short deterministic summaries ("probe exit 0", PASS/FAIL lines), so their hashes repeat across runs. Each run's own record is its `results.json`.

### 4.2 Previous tip (`85c45ec`, tree `c207d54`)

Evidence root: `C:/Dev/eightforge-opres-evidence/opc/`. Every run used a new output directory and a new database name; none was reused. The chain log `final-chain.log` records `HEAD 85c45ec tree c207d54 dirty=0` at both start and end.

| Gate | Tree | Result | Evidence (SHA-256 prefix) |
|---|---|---|---|
| `npx tsc --noEmit` | c207d54 | PASS | run after the 85c45ec edit (clean) |
| `npm run build` (Turbopack) | c207d54 | PASS, 69/69 pages | `final-build-r3.log` (`167b0eee`) |
| Focused suites (projectIntelligence, ceilingHold, financialIntegrity, ask) | c207d54 | 27 files, 304/304 | run before commit |
| Harness v2, all 27 scenarios (`OPRES_RUN=opc/runs/final-85c45ec`, `OPRES_DB=opc_final_85c45ec`) | c207d54 | 83 pass / 16 fail, classified in §5. The fail set is identical to the b4de328 run (`opc/runs/final-b4de328`). | `runs/final-85c45ec/results.json` (`8f7c996c`) |
| 208 consumer matrix, `d2` expectations | c207d54 | 15/15 PASS | `final208-85c45ec-d2/run.log` (`bdd74f1b`) |
| 208 consumer matrix, original expectations | c207d54 | 10/15. The 5 failures are exactly the D-2 intended flips (detached stale, supplements, archived, superseded, reference-only now load instead of refuse). | `final208-85c45ec-orig/run.log` (`6ca7532e`) |
| PostgREST WSL stage (fresh replay of 208 migrations; authoritative, hold, shadow) | c207d54 | PASS. The authoritative correction and approval stage passed 14/14, including `approvalActions.postgrest.test.ts`. | `postgrest-85c45ec/runner.log` (`3880c297`) |
| SQL Case A/B | see note | 83/83 | `final-sql/verify-v1-case-a-future-adjustment.log` (`82d00cc7`) |
| SQL governing-source availability | see note | 7/7 | `final-sql/…availability.log` (`7ce0586e`) |
| SQL cross-document qualification | see note | 13/13 | `final-sql/…cross-document….log` (`a3996b02`) |
| Full vitest | c207d54 | Full run: 735 files, 8298 passed / 25 failed / 172 skipped. 21 of the 25 were timeouts under host load (19 at 5 s, 2 at 30 s). Serial rerun of the 12 failed files (`--no-file-parallelism`): 225 passed, 4 failed. The 4 are exactly the inherited failures, and their failure output is identical to 041da8f except timings and paths (`inherited-*.log`). The full run rewrote the `normalizeTransactionData` snapshot line endings; it was restored with `git checkout` and the tree is clean. | `final-vitest-full.log`, `final-vitest-failed-rerun.log` |

Notes:
- **SQL suites** ran on b4de328 (tree 75ea784). 85c45ec changes only four TypeScript files (two text sources, two tests), and no SQL, migration or loader file, so the SQL evidence carries to c207d54 unchanged. The script SHA-256 values are in `final-sql/SOURCE.sha256`.
- **Build heap.** `npm run build` with Node's default heap fails twice (`final-build.log`, `final-build-r2.log`) with "JavaScript heap out of memory" in the TypeScript step, after compiling successfully. It passes with the documented invocation used for every earlier V1 build gate: `NODE_OPTIONS=--max-old-space-size=8192` and placeholder public env. This is a host and heap limit, not a code failure, but it is disclosed.
- **Earlier qualification.** Phase 1 requalification of the Codex commits on 69bfa5f is recorded separately: focused 302/302 (`phase1-focused.log`), P0 matrix `runs/p0-requal-69bfa5f`, and PostgREST `postgrest-69bfa5f`. The D-2 matrix went from 15/36 before (`runs/d2-before-69bfa5f-r2`) to 36/36 after.

## 5. Harness classification (final tree, harness v3 on `c46224a`)

| Scenarios | Checks | Result | Classification |
|---|---|---|---|
| e1, e2, e4 (D-4 admission) | 15 | all PASS | Pending contract with an `nte_amount` correction (e1) or a UI-key correction (e2), and a contract with no extracted ceiling plus an operator add (e4). Each is admitted; finance and Truth use the operator value from `human_override`; an overage at $950,000 is decision-eligible. |
| e3, e5, e6, e8 (D-4 refusals) | 12 | all PASS | Conflicting ceiling corrections (e3), a stale amendment (e5), a failed amendment (e6), and a correction bound to another source (e8) all stay held, naming the document, with no ceiling and no decision. e3 and e8 ask for one current ceiling correction; e5 and e6 offer no correction path. |
| e7 | 1 | PASS | A qualifying amendment with a ceiling correction is admitted at the operator's 833,640 (`human_override`). |
| a1–a5 (P0-1 trace) | 14 | all PASS | Required P0-1 regressions |
| b01–b12 (D-2) | 36 | all PASS | Required D-2 controls |
| f1, k1, s4 | 4 | all PASS | Conversational no-write; S1 key convergence; stale approval |
| c1, c2, c3 "strict loader holds the project" | 3 FAIL | **Expected by D-2.** These expectations recorded the 9c05297 defect, where a detached document blocked validation. D-2 releases detached documents on purpose, and the same scenarios' release checks pass. |
| o1 (4) "base correction becomes current authority", "set_governing base…", "re-approval restores…", "revision supersedes…" | 4 FAIL | The first two are expected under D-1: a base correction cannot override the applicable amendment. The latter two show corrected amendment ceiling values in Truth/Ask while strict Validator holds on its uncorrected date (R-8). Automatic-approval and stale-execution checks pass. |
| s1 (2), s3 (2) "… governs Ask" | 4 FAIL | The checks expect the pre-S3 "Current authorized" label; Ask correctly labels the amount "Operator-corrected". The old additional claim that comparison authority was unavailable contradicted the strict loader's accepted correction and VALIDATED result; `631f7f3` replaces that claim with a direction to the current Validator. Re-run the integrated scenario on the new tree. |
| s1 (2) "correction reaches strict Validator NTE", s3 "UI add reaches Validator" | 3 PASS | **R-1 closed by D-4.** On 85c45ec these 3 failed. |
| s5 (2) "missing-amendment finding closed", "Validator loads with the new amendment" | 2 FAIL | **Fail-closed by design (R-4), now guided.** The newly linked amendment comes out `evidence_qualified_partial` and withholds `contract_date`. The refusal now names that field (`correctableFieldKeys: ["contract_date"]`), so the operator can correct it (D-4) or supersede or remove the amendment (b06, c1–c3). The scenario does not record that correction, so its expectations still fail. |

Each failing check on `631f7f3` is reconciled individually below. Names are the harness check names, retained in `results.json`.

| Scenario | Failing check | Observed result and disposition |
|---|---|---|
| c1 | strict loader holds the project | Loads base $833,640; stale pre-D-2 expectation. |
| c2 | strict loader holds the project (unprocessed detached) | Loads base $833,640; stale pre-D-2 expectation. |
| c3 | strict loader holds the project | Loads base $833,640 after detached reprocess; stale pre-D-2 expectation. |
| o1 | base correction becomes current authority | Truth stays unavailable because Amendment 2 still governs; D-1 owner decision. |
| o1 | set_governing base makes base ceiling current | Truth remains unavailable with the same applicable amendment; D-1 owner decision. |
| o1 | re-approval restores the override | Truth shows corrected $833,640 while strict loader holds on partial Amendment 2; no valid re-approval. Field-level correction and run-level hold need clearer presentation (R-8). |
| o1 | revision supersedes the prior override everywhere | Truth/Ask show revised $840,000, while strict loader still holds on the partial amendment. Correction history is preserved, but current approval is not restored (R-8). |
| s1 | UI-key correction governs Ask | Ask says "Operator-corrected" $410,000; strict loader loads and validates. Old wording expectation. |
| s1 | nte_amount correction governs Ask | Same $410,000 human-correction label and valid strict NTE; old wording expectation. |
| s3 | UI add governs Ask | Ask says "Operator-corrected" $560,000; strict loader loads and validates. Old wording expectation. |
| s3 | nte_amount add governs Ask | Same $560,000 human-correction label and valid strict NTE; old wording expectation. |
| s5 | missing-amendment finding closed | Finding remains open because the linked amendment's `contract_date` is uncorrected; scenario omits required human step. |
| s5 | Validator loads with the new amendment | Strict loader refuses the partial amendment; expected until date correction or retirement. |

Total: 114 PASS, 13 FAIL, and every failure is accounted for:
- 3 are expected by D-2;
- 2 are expected by D-1 and 2 show a field-versus-run presentation gap (R-8);
- 4 are harness wording drift;
- 2 are the guided s5 hold (R-4).

No fail-open was observed among these 13 checks. The strict loader **loads** in c1–c3 and s1/s3; it holds in o1's amendment cases and s5. These are distinct behaviors, not one refusal class.

**Refusal guidance observed in the run (`correctableFieldKeys`):**
- `["nte_amount"]`: b02 and a2 (conditional contract), e3, e8.
- `["contract_date"]`: s5, and o1's linked amendment.
- `[]` (a current ceiling or contract-date correction): b03 and s3, where the document withholds nothing. The earlier "any correction" rule was corrected in `19a3a75`.
- Absent (no correction path): stale and failed documents.

**D-4 edge correction.** The previous empty-withheld branch admitted a pending document after an unrelated correction. The corrected branch requires a current source-bound ceiling or contract-date correction. Explicit withheld fields still require complete coverage; stale and failed publications remain excluded. Legitimate s3 human correction remains available.

## 6. Remaining blockers

See `V1-REMAINING-RELEASE-BACKLOG.md`. In priority order:
1. R-2: production census (owner-run, read only).
2. R-3: confirmed approval-authorized task race; design and implement an atomic input-revision/lock contract across writers, then prove it on disposable PostgreSQL.
3. R-7: rendered UX verification in a browser.
4. Golden missing evidence (Workstream C).
5. R-8: corrected ceiling display versus held validation needs a coherent field-versus-run presentation; authenticated scenario A/B browser acceptance remains open.
6. The inherited failures.

R-1 is closed by D-4 (`c46224a`).

## 7. Safe to commit?

Yes, locally, as reviewable commits. `V1_RELEASE_HOLD` stays until R-3 is closed, R-2 has run, rendered verification is complete, missing Golden evidence is supplied, and an independent audit accepts.
