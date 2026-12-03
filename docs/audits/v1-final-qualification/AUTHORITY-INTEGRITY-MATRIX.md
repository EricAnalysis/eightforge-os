# Authority integrity matrix (V1 final qualification, 2026-11-21)

**Baseline.** Code tree `c22bc5a` (`c0f2009`).

- The migrations and SQL suites are **byte-identical** to the tree qualified on 2026-11-20 (`9e5943c` / `1fd490b`, 187 migrations).
- This session's two code changes:
  - the spreadsheet evidence append in `16f33e7`, TypeScript only, no authority logic;
  - a qualification script.
- The database results below are from the 2026-11-20 disposable runs on identical SQL. The Docker daemon is not running in this session, so they could not be re-run here.

## Invariants

| Area | Invariant | Evidence | Result |
|---|---|---|---|
| **D1** | Contract dates need a label and a valid calendar date | `verify-gate3-contract-fact-semantics.sql` CF1 (41 cases) | PASS |
| D1 | Contract parties need role binding | same, plus cohort `claim_role_unproven` | PASS |
| D1 | Insurance and bonding excerpts stay withheld | `claim_obligation_unproven` | PASS |
| D1 | `termination_clause` always withheld | `claim_clause_unproven` | PASS |
| D1 | Form-only claims cannot verify D1 fields | CF3: forged row refused (55000) | PASS |
| D1 | Invalid generations revoked; readers serve nothing | UP0–UP5 (with 220000 and 230000 applied) | PASS |
| D1 | The 29 frozen D1 fields stay withheld | cohort checker: 262 exact, 29 withheld | PASS |
| D1 | Legacy heuristics derive no completeness, gap or FEMA conclusion from unproven text | `heuristicDecisionEngine.d1.test.ts` (in the full run) | PASS |
| **F-2** | Reference-only never governs by ranking or recency | `documentPrecedence.referenceOnly.test.ts` 18/18 | PASS |
| F-2 | An override counts only as the document's own explicit selection (override and rank 1) | side-effect bypass tests (`09c85c9`) | PASS |
| F-2 | Operator override audit | `document-precedence` route logs `document_precedence_changed` (old and new values, actor) | PASS (by code) |
| F-2 | A lone superseded or archived contract still governs | characterization test | **Known limitation, owner decision OD-1** |
| **F-3** | Magnitudes normalize; trillion is unsupported | `monetaryExpression.test.ts` | PASS |
| F-3 | SQL rejects truncated or scaled claims | MC1 (26), MC2 (34 parity), MC3, MC4; MU0–MU5 | PASS |
| F-3 | Proposed amounts and conflicting ceilings are withheld | MC1 | PASS |
| **NTE role** | `20261117230000` is ordered after `220000` and before FDE r2 `20261118120000` | migration list | PASS |
| NTE role | The Neenah $150,000 ceiling still verifies | cohort plus Neenah run (187 migrations) | PASS |
| NTE role | The Lee civil penalty is never the ceiling | NR2 (`n_statutory_penalty_lee`), cohort | PASS |
| NTE role | Penalty, damages, deductible, liability, threshold, task-order and expense amounts withheld | NR2 (16 cases) | PASS |
| NTE role | Previously verified unbound NTEs stop serving | NRU0–NRU2 | PASS |
| **Readers** | P-C scoped and project readers serve only verified, non-revoked facts | `verify-gate3-pc-scoped-reader.sql` 14; PostgREST harness | PASS |
| Readers | Tenant isolation: cross-project and cross-tenant reads refused | PostgREST `governedScopedFactRead` | PASS |
| **A2 retry and correction** | Retry lineage, no supersede of complete, corrections independent | correction verifier 47 PASS / 0 BAD | PASS |
| **Email** | An email never governs, produces no A2 candidates, and amends nothing | `documentExtraction.email.test.ts`; Neenah A1/A2: 0 candidates | PASS |

## Consumer trace (where authoritative values come from)

| Consumer | Guarded A2 serving on | Legacy mode (serving off) |
|---|---|---|
| Project Truth (`lib/projectFacts.ts`) | Governed reads (`useGovernedProjectAuthority`); D1 trace facts dropped | Reads document facts and extracted blobs (`contractCeilingFallback` from `contract_ceiling` / `nte_amount`). **Legacy path, documented, unchanged.** |
| Validator (`projectValidator.ts`) | `buildFactsByDocumentId({ injectLegacyBlobFacts: !guardedA2ServingEnabled() })`: governed facts only; `governedD1Values` for contract fields; guarded contract rate rows | Legacy blob facts injected (NTE, rates). **Legacy path.** |
| Contract analysis (`analyzeContractIntelligence`) | Rates only through the fail-closed pricing scope (operator range); no canonical rows without it | same |
| Invoice analysis | Label-bound A2 invoice proofs; copied amount due never verified | Typed fields |
| Heuristic decisions | No D1-derived completeness, gap or FEMA decisions | same (D1 removed them in both modes) |
| Operator corrections | Region-bound assertions and overrides take effect through the governed resolution | same |

**Bypass assessment.** Extraction data reaches consumers without governed verification **only in legacy mode** (serving off), which is the pre-cutover behavior the Gate 3 plan keeps until activation. No governed-mode bypass was found. Activating guarded serving is an owner release step, not done here.
