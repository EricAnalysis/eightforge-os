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
| Final implementation commit | `c46224a` (tree `59a8c07`), D-4. The previous tip, `85c45ec` (tree `c207d54`), was fully gated before D-4 (§4.2). |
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
| D | Operator UX consolidation | none (audit only) | Code-supported state documented; rendered verification open (R-7) |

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
| o1 (4) "base correction becomes current authority", "set_governing base…", "re-approval restores…", "revision supersedes…" | 4 FAIL | **Expected by owner decision D-1.** A base correction must not override an applicable governing amendment. The same 4 failed in the P0-2 requalification run. The automatic-approval and stale-execution checks in o1 pass. |
| s1 (2), s3 (2) "… governs Ask" | 4 FAIL | **Harness wording drift.** The checks expect the pre-S3 Ask text. The actual Ask answer serves the corrected value labelled "Operator-corrected contract ceiling: $410,000 / $560,000". |
| s1 (2) "correction reaches strict Validator NTE", s3 "UI add reaches Validator" | 3 PASS | **R-1 closed by D-4.** On 85c45ec these 3 failed. |
| s5 (2) "missing-amendment finding closed", "Validator loads with the new amendment" | 2 FAIL | **Fail-closed by design (R-4), now guided.** The newly linked amendment comes out `evidence_qualified_partial` and withholds `contract_date`. The refusal now names that field (`correctableFieldKeys: ["contract_date"]`), so the operator can correct it (D-4) or supersede or remove the amendment (b06, c1–c3). The scenario does not record that correction, so its expectations still fail. |

Total: 114 PASS, 13 FAIL, and every failure is accounted for:
- 3 are expected by D-2;
- 4 are expected by D-1;
- 4 are harness wording drift;
- 2 are the guided s5 hold (R-4).

No failure is a fail-open: in every failing check the Validator refuses rather than enforcing a wrong value.

**Refusal guidance observed in the run (`correctableFieldKeys`):**
- `["nte_amount"]`: b02 and a2 (conditional contract), e3, e8.
- `["contract_date"]`: s5, and o1's linked amendment.
- `[]` (any one verifiable correction): b03 and s3, where the document withholds nothing.
- Absent (no correction path): stale and failed documents.

**D-4 nuance (accepted under the rule as decided).** When a pending document withholds nothing, any one current correction admits it. This cannot fabricate a ceiling: the admitted document contributes only that correction, and the ceiling resolver still applies the document's unavailable ceiling marker. An amendment admitted on an unrelated correction therefore leaves the ceiling held (C-2), not served.

## 6. Remaining blockers

See `V1-REMAINING-RELEASE-BACKLOG.md`. In priority order:
1. R-2: production census (owner-run, read only).
2. R-7: rendered UX verification in a browser.
3. R-3: P0-2 check-to-write interval (accept or schedule).
4. Golden missing evidence (Workstream C).
5. Workstream D consolidation (vocabulary, controls) is not started; audit only.
6. The inherited failures.

R-1 is closed by D-4 (`c46224a`).

## 7. Safe to commit?

Yes, locally, as reviewable commits. Every commit is minimal, has its own message, and passes the gates in §4. It is not safe to release: `V1_RELEASE_HOLD` stays until R-2 has run, the rendered verification (R-7) is done, and an independent audit accepts.
