# V1 Case A future-amendment semantic closure

**Disposition: `V1_CASE_A_REMEDIATION_READY_FOR_REAUDIT`.** `V1_RELEASE_HOLD` remains. This is a local remediation result, not independent acceptance. The inherited release blockers below are unchanged.

## Starting point

| Item | Verified value |
|---|---|
| Audited commit | `d773f7521194db49be64714638da4b7b5e74f25e` (`codex/conditional-authority-remediation`) |
| Audited tree | `982581359fa10aedd228cc9b8d405b2fa63d01f5` |
| Parent | `be97fcbf1cebb1bd4918089a119d0ca5f3aaf7d6` (202 migrations) |
| Migration inventory | 203 verified before the change, 204 after |
| Worktree | `C:/Dev/eightforge-os-case-a-closure`, branch `claude/v1-case-a-future-adjustment` from the audited commit |

Inputs read: `C:/Dev/eightforge-conditional-reaudit-evidence/INDEPENDENT-V1-CONDITIONAL-AUTHORITY-REAUDIT.md` and `future-amendment-producer.log`. External evidence for this work is in `C:/Dev/eightforge-case-a-closure-evidence`. Existing worktrees and the primary checkout were not modified.

## Reproduced failure, and the parent

Codex's `future-amendment-producer.sql` was run unchanged on fresh disposable replays ([before-future-amendment-203.log, before-future-amendment-202.log]).

| Tree | `a_addendum_only` ($124,900; page 2: "The parties may increase this NTE only after both parties execute a written amendment.") |
|---|---|
| 203 (audited) | withheld, `pending_evidence_review`, `claim_authorization_conditional`, no note. Exact match with Codex. |
| 202 (parent) | withheld, `claim_authorization_conditional`, **and** the future-increase sentence was presented as an `authorization_conditional` note on page 1 |

The defect therefore predates the audited candidate. Migration 203 removed the mislabeled note but kept the withholding. The original wording ("can raise the NTE only through an addendum") passed at 203 only because "only through" is not a condition-precedent cue.

## Root cause

The defect is in SQL. No TypeScript path classifies ceiling conditions: `lib/server/contractCeilingPresentation.ts`, `lib/projectFacts.ts` and `lib/ask/currentContractCeiling.ts` only consume `read_a2_scoped_project_facts` and `read_contract_ceiling_presentation`.

The source-to-consumer path runs as follows:

- The producer captured the amount and its span correctly on page 1.
- Sentence segmentation (`a2_final_document_sentences`) joined page 2 as its own sentence, which is correct.
- In A2 promotion, `a2_record_candidates` calls `a2_contract_claim_withholding`, which reaches `a2_final_operative_context_withholding`.
- That function's document-wide loop calls `a2_final_conditioned_ceiling(sentence)` (`20261117320400`). The predicate holds when a clause names the ceiling, carries a condition precedent, and is **not** `a2_final_modification`.

`a2_final_modification` recognized a future change only in passive ("may be increased"), infinitive ("to increase") and nominal ("an increase in the") forms. The active form ("may increase this NTE") was not recognized. The probe shows `ceiling_ref=t`, `cond_precedent=t`, `modification=f`, so `conditioned_ceiling=t` ([root-cause-probe.log]). The amendment condition on the *increase* was therefore attached to the *established ceiling*, and A2 recorded `claim_authorization_conditional`.

The note classifier (`a2_ceiling_authorization_clauses`, `20261127041951`) used a separate, looser test: modal, then any text within 50 characters, then raise or increase. So the two paths disagreed on the operative subject, which is the inconsistency Codex identified.

Withholding verdicts are recorded at promotion and stored. Guarded serving and Project Truth read the stored verdict, and presentation recomputes only the note. So the fix belongs in the shared SQL predicates. Consumers need no change.

## Implementation

Migration `20261127120000_v1_case_a_future_adjustment_scope.sql` applies the owner invariant: a condition governing a potential future adjustment must not invalidate an established ceiling.

1. **`a2_final_ceiling_adjustment(clause)`** (new) is subject-bound. It holds when `a2_final_modification` holds, or when the clause has a modal and a change verb whose **object is the ceiling** ("may increase this NTE"), or the ceiling as the **subject** of the change ("this NTE may increase"). It does not hold when the same clause also authorizes or establishes the ceiling ("approve or revise the stated ceiling"); that case stays conditional.
2. **`a2_final_adjustment_confined(sentence)`** (new) gives a sentence-level exemption only when every qualifying clause is a ceiling adjustment and the sentence contains no nonbinding or planning language.
3. **`a2_final_conditioned_ceiling`**:
   - The per-clause exclusion now uses (1).
   - A leading condition now conditions the ceiling only when some ceiling clause in the sentence is not itself an adjustment.
4. **`a2_ceiling_authorization_clauses`**:
   - `changes_ceiling` uses the same predicate (1), replacing the looser regex.
   - A leading-condition sentence whose condition precedes an increase clause produces a `future_increase` notice (the whole sentence).
5. **`a2_final_operative_context_withholding`** and **`a2_nte_role_withholding`**: the existing `NOT a2_final_modification(...)` ceiling exemptions also accept (2).
6. Upgrade: this is the same append-only revocation statement as 203, under the new migration name.

Functions 3–5 are copied verbatim from their latest definitions. Each `[20261127120000]` mark is the only difference (diff checked). No schema, grant, consumer or TypeScript change was made. Case B rules, the qualifier exceptions, the competing-ceiling, proposal and role checks, and `read_contract_ceiling_presentation` are unchanged.

### Why a migration, and what it does to history

The authoritative verdict is written at A2 promotion, so a SQL-function change is required. Existing generations are not rewritten:

- A Case A generation withheld under the earlier rule stays as recorded.
- A generation revoked by 203 stays revoked.
- Corrected current evidence requires a fresh publication and promotion, which is the same rule 203 established.
- Because `changes_ceiling` is now stricter, any verified generation that would newly compute as conditional is revoked (append-only). None existed in any fixture.

## Regression evidence

`scripts/sql/verify-v1-case-a-future-adjustment.sql` has 20 cases. Each runs real `buildEvidenceV1` and `buildNormalizationCandidates` output through the repository harness: A1 publication, A2 promotion, guarded scoped reader, current-document reader, then presentation. Amounts vary.

| Case | Before (203) | After |
|---|---|---|
| a01 future written amendment, separate page ($124,900) | FAIL withheld | verified_scoped, future_increase |
| a02 future Board approval ($312,480.50) | FAIL | verified_scoped, future_increase |
| a03 future funding appropriation ($2,715,000) | FAIL | verified_scoped, future_increase |
| b04 initial written award ($46,730) | withheld conditional | unchanged |
| b05 initial funding approval ($803,115.75) | withheld conditional | unchanged |
| p06 requested increase, not executed ($150,600) | verified | unchanged |
| e07 executed amendment, new ceiling ($468,250) | verified | unchanged |
| w08 unrelated warranty limit ($97,410) | verified | unchanged |
| r09 initial and renewal ceilings, term unresolved | withheld | unchanged |
| a10 future condition, separate page section ($39,875) | FAIL | verified_scoped, future_increase |
| a11 future condition adjacent ($58,320) | FAIL | verified_scoped, future_increase |
| a12 future condition preceding ($731,990) | FAIL, mislabeled conditional | verified_scoped, future_increase |
| a13 intransitive "this NTE may increase" ($205,500) | FAIL role | verified_scoped, future_increase |
| b14 initial condition and increase in one sentence ($412,600) | withheld conditional | unchanged |
| b15 Codex $57,249.35 written award | withheld conditional | unchanged |
| x16 "approve or revise the stated ceiling" ($86,100) | withheld conditional | unchanged |
| b17 inverted initial condition ($129,400) | withheld conditional | unchanged |
| b18 ceiling approval pending ($64,750) | withheld conditional | unchanged |
| p19 proposed $340,000 plus future amendment clause ($275,000) | FAIL | verified_scoped $275,000, future_increase |
| q20 "this estimated NTE may increase" ($98,000) | withheld | unchanged |

Totals: 12/20 before, **20/20 after**.

## End-to-end qualification

Final 204-migration replay, loopback PostgREST 14.7, actual route handlers ([e2e/]):

- **$124,900, real producer.** The governed-facts route serves `nte_amount` 124,900 as `verified_scoped`. Project Truth, Overview and the Validator note show $124,900 with a page 1 `future_increase` notice quoting "both parties execute a written amendment". The rendered note reads "Additional authorization required for an increase". All three Ask routes give the verified scoped ceiling and the notice, and none says "Authorization conditional".
- **The same text as a complete generation.**
  - The ceiling is `governing`, and Ask reports "Current authorized contract ceiling: $124,900".
  - Validator and exposure: $100,000 billed gives 80% and no overage.
  - $130,000 billed gives `FINANCIAL_NTE_EXCEEDED`, critical, decision-eligible.
- **Proposed increase.** $340,000 never appears in any answer. With $300,000 billed against the complete $275,000 ceiling, the result is 109% and a decision-eligible overage.
- **$57,249.35 written-award control.**
  - The stated amount is shown as `Authorization conditional` with the Procurement Committee clause.
  - Guarded facts: none. Utilization: null.
  - Only the informational, non-routable `FINANCIAL_NTE_FACT_MISSING` finding appears; there is no overage decision.

The producer's own fixture yields an `evidence_qualified_partial` generation, because other contract fields are pending. Under existing policy, a scoped ceiling is display and Ask evidence, not enforcement authority. This matches Codex's Neenah result, and this change does not alter it.

## Gates (final tree)

| Gate | Result |
|---|---|
| Fresh replay | 204/204 |
| Historical upgrade checkpoints | 22/22: the 20 inherited, 203's `CONDITIONAL_UPGRADE=PASS`, and the new `CASE_A_UPGRADE=PASS` (seeded at 202, then 203 and 204 applied) |
| SQL suites | 37/37, including the new suite |
| Repository conditional-authority suite | 17 pass, 2 unsupported-currency skips |
| Codex future-amendment input, unchanged | 16/19. `a_addendum_only` is now verified_scoped with a future_increase notice, but still fails on fixture expected fragment "countersigned by the City Manager", left over from the clause Codex's generator replaced. CAD and AUD are unsupported. |
| The same input, only that fragment corrected | 17/19 (CAD and AUD only) |
| Codex novel and adversarial semantics inputs | 17/19 each (CAD and AUD only, as in Codex's run) |
| Independent freshness | pass |
| Frozen D1 cohort | PASS, 17 documents, 19 copies, 262 fields exact, 29 D1 withheld |
| Neenah signed PDF | identical to Codex's notices: $150,000 verified_scoped, 3 verified, 0 rate rows |
| PostgREST, authoritative, hold and shadow | 7/7 stages; 26 passed, 38 mode skips |
| Standalone TypeScript (8 GB heap) | pass |
| Production build | pass, 69/69. A first attempt ran out of the default 2 GB heap in its type-check step under concurrent load; it was rerun with 8 GB. |
| Focused application tests | 1,568 passed, 5 skipped |
| Neenah EML | 28 passed |
| Full Vitest | 8,230 passed, 4 failed, 165 skipped. Same four inherited assertions as Codex; the replay-fidelity one flags the pre-existing `scripts/sql/gate3-disposable-bootstrap.sql` |
| Golden export | 12/13, missing 2026-007 PDF cover (inherited) |
| Golden pricing and pinned | 1 passed, 1 failed (inherited row 6.9), 3 skipped (unavailable TDOT/MDOT and pinned workbook) |

Commands and logs: `run-suite-before-after.sh`, `final-db-gates.sh` with `final-db/`, `e2e-rest.py` and `e2e-financial.ts` with `e2e/`, `postgrest.log`, `final-app-gates.ps1` with `app/`, `tsc.log` and `build.log`. Generators are in `gen/`.

## Remaining blockers and limits

- These release blockers are inherited and unchanged: the four full-suite assertions, Golden row 6.9, the missing Golden evidence, and unsupported CAD/AUD formats.
- Not tested: a future-increase condition in the same sentence as the amount ("shall not exceed $X, but the City may increase this NTE only after …"). The pre-existing long-sentence check in `a2_nte_role_withholding` was not changed, so such a ceiling is expected to stay withheld (fail closed), but this was not run.
- Existing production generations withheld under the earlier rule need fresh publication and promotion to become current. No production census was run.
- This report does not claim independent acceptance. No push, merge, deployment, production access, activation or RBAC change was made.
