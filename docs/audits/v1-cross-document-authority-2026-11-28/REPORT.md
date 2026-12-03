# V1 cross-document authority and NTE presentation closure

**Disposition: `V1_CROSS_DOCUMENT_AUTHORITY_READY_FOR_REAUDIT`.** `V1_RELEASE_HOLD` remains. This is a local result, not independent acceptance.

## 1. Starting point

- **Starting commit and tree (verified directly):** `c24b7b0fa1285dafef88b645a49a569c66386b52`, tree `9615b68308bb2b2d8b68361f64149e95707b0fc9`, 206 migrations (branch `claude/v1-estimated-nte-authority`).
- **Isolated checkout:** `C:/Dev/eightforge-os-crossdoc`, branch `claude/v1-cross-document-authority`.
- **Evidence:** `C:/Dev/eightforge-crossdoc-evidence`.
- **Inputs read:** `C:/Dev/eightforge-estimated-206-audit-evidence/INDEPENDENT-V1-ESTIMATED-NTE-ACCEPTANCE.md`, `CROSS-DOCUMENT-AUTHORITY.md`, `SEMANTIC-ACCEPTANCE-FINDINGS.md`, and the audit's fixtures.

## 2. Reproduced failures (206, unchanged audit fixtures)

**A1, cross-document applicability.**
- The audit's `crossdoc-live.sql`, run on a fresh 206 replay: the base `nte_amount` 833,640 is `governing`. The `amends`-linked executed amendment ("The base agreement ceiling of $833,640 is provisional; final compensation will be set in a later signed schedule.") has no NTE fact.
- The audit's precedence probe, pointed at the clean checkout: `governing_nonnumeric_amendment` resolves to `selected base 833640`. All other controls match the audit's log (`iter/before-precedence.log`).

**A2, missing notes.**
- The audit's `semantic-suite-final.sql` on 206: 14 pass, 2 fail.
  - `negated_estimate`, $802,570: "The stated ceiling is not an estimate. Any increase requires a signed written amendment."
  - `lost_note_estimated_costs`, $670,450: "Any increase to this NTE and its estimated cost must be approved by the Board."
- Both verify, with no note.
- The first boundary where each note disappears is the SQL note classifier `a2_ceiling_authorization_clauses`, before guarded serving and every TypeScript consumer.

## 3. Root causes

- **A1.** A2 is per document, so the base generation correctly verifies on its own source. The single application resolver `resolveContractCeilingSource` (`lib/documentPrecedence.ts`) only considered amendments that carry a numeric value; with none, it fell back to the base. A governing amendment's non-numeric statement about the base never reached it.
- **A2.**
  - The anaphoric "Any increase requires …" has no ceiling noun, so it was neither a ceiling reference nor a ceiling change.
  - "Any increase to this NTE **and its** estimated cost must be approved" is split into two clauses. The change is in one and the condition in the other, while the classifier required both in a single clause.

## 4. Minimal corrections

**Migration `20261128010000_v1_cross_document_ceiling_qualification.sql`** (207 migrations) changes no verdict, revocation, grant, RLS or schema.

1. `a2_final_base_ceiling_qualification(sentence)`: the existing single-document nonbinding-ceiling predicate, plus the base/original agreement's ceiling forms, optionally with its amount.
2. `public.read_contract_ceiling_qualifications(org, project)`: SECURITY DEFINER, service_role only. It reads each document's **current** publication through the scoped project reader's own selection: primary source, a generation that is complete, partial or pending review. Never stale, shadow, failed or uninitialized. It returns the qualifying sentences with page, publication and generation, and decides nothing about authority.
3. `a2_ceiling_authorization_clauses` (copied from 206, with marked changes):
   - An opening "Any/each/every increase/adjustment/amendment … requires/shall/must" is a ceiling change when the **preceding** sentence names the ceiling or states the claim.
   - The sentence-level future-increase notice is generalized: the condition may sit in any other clause of the sentence, provided every clause naming the ceiling changes it. This subsumes the earlier leading-condition branch.
   - Notes are display metadata only.

**Application (one resolver, no second precedence engine).**

| Change | Where |
|---|---|
| `resolveContractCeilingSource` gains `ceilingQualifications` and a fail-closed `ceilingQualificationsUnavailable`. Among applicable amendments (directed `amends`, current-eligible, same rank comparison), a qualifying amendment with no value is a candidate. If it ranks highest, the result is the new status `unresolved`, carrying the stated amount of the ceiling it amends and the qualifications. Equal-rank mixes are a `conflict`. A later or higher numeric replacement still governs. With unreadable qualifications, any amended ceiling is `unavailable`. | `lib/documentPrecedence.ts` |
| `loadContractCeilingPrecedence` = the precedence snapshot plus qualifications. It reads them only under guarded A2 serving, and records a read failure as unavailable, never as "none". | `lib/server/documentPrecedence.ts` |
| Every ceiling-deciding consumer uses it: Validator/strict loader, governed-facts route and client hook, Project Truth/Overview/Validator workspace (through `governedAuthority`), presentation, Ask current ceiling, Ask retrieval, and saved-summary freshness. | `projectValidator.ts`, `route.ts`, `useGovernedProjectAuthority.ts`, `projectFacts.ts`, `contractCeilingPresentation.ts`, `currentContractCeiling.ts`, `retrieval.ts`, `validationSummarySource.ts` |
| Unresolved cross-document note: `applicability_unresolved` with optional `statedDocumentId`/`statedDocumentName`. The note's document, publication, generation, page and condition are the amendment's sentence, and the stated amount is the base's. Project Truth binds it to the resolver's `unresolved` result and the amendment's served generation. Document Ask on the base answers with it. | `lib/contracts/contractCeilingPresentation.ts` and the consumers above |

## 5. Invariants

- An eligible governing amendment can change a ceiling's applicability without a replacement amount. The absence of an amount never makes the base authoritative.
- A detached, `supplements`, reversed, draft, reference-only, archived or superseded document never changes current authority. This is the existing precedence gate, unchanged.
- No new recency rule.
- A qualification is A1 source text from the current publication. Republication replaces it, and a replaced source removes it.
- The stated amount and both source statements remain visible, while governing and financial authority is held.
- A future-increase notice never becomes an initial condition or a monetary input.

## 6. Regressions

| Suite | 206 | 207 |
|---|---|---|
| Audit `semantic-suite-final.sql` (unchanged) | 14/16 | **16/16** |
| Committed Case A suite: 69 prior cases + the audit's 14 non-duplicate cases | 80/83 | **83/83, 0 skipped** |
| New `verify-v1-cross-document-ceiling-qualification.sql` (actual A1/A2): current-publication read bound to its generation, base and replacement produce none, same-byte republication, source replacement, cross-organization and role scope, predicate controls | — | **13/13** |
| `lib/documentPrecedence.test.ts` cross-document block: governing qualifier; base-only, detached, supplements, reversed, draft, reference-only, archived, superseded; replacement and later replacement; qualifier above a numeric amendment; conflicts in both insertion orders; no invented amount | — | **24/24 (file)** |
| Audit's 21-case Case A harness, unchanged | 21/21 | 21/21 |

e13's recorded limitation is closed, so its expectation moved from governing/no note to `future_increase`.

## 7. Real financial and consumer results

**Two-document E2E.** This runs on the final 207 replay, with actual A1/A2, loopback PostgREST, the governed-facts route, Project Truth, Overview, the Validator notice, the three Ask routes, and the strict `loadValidatorSourceSnapshot` (`consumers/e2e-crossdoc.py`). All 9 pass, and were rerun after the last TS change.

| Scenario | Consumers | Strict loader |
|---|---|---|
| Base only | $833,640 | loads; NTE 833,640; $950,000 billed → critical, decision-eligible overage |
| Governing qualifier | Unavailable; `applicability_unresolved` notice from the amendment, bound to its generation, stated amount 833,640; all Ask routes "Contractual applicability unresolved" | refused (the amendment has no verified fact, so its generation is not complete) |
| Governing replacement $918,200 | $918,200 | loads; NTE 918,200 |
| Detached, supplements, archived qualifier | $833,640 resolved, no notice | refused because the extra document is non-complete (existing loader rule, fail-closed) |
| Conflicting amendments | "Conflicting amendment ceilings", no notice | refused |
| Partial (real producer) qualifier | unresolved notice | refused |
| Later replacement amends the qualifier, $905,000 | $905,000 | refused (non-complete qualifier present) |

**Complete-generation composition** (`consumers/financial-composition.ts`). This uses the actual `deriveValidatorSourceSnapshot` → `buildValidatorInputFromSourceSnapshot` → `runFinancialIntegrityRules` → `evaluateFindingRouting` → `resolveProjectExposure` path, with the qualification input the loader supplies, and $950,000 billed.

- **Governing qualifier and conflict:** NTE null, utilization null, only the informational non-routable `FINANCIAL_NTE_FACT_MISSING`.
- **Base, detached, supplements, archived:** 833,640 at 114%, critical, decision-eligible.
- **Replacement:** 918,200 at 103%.
- **Later replacement:** 905,000 at 105%.

Promotion marks a generation complete only when a candidate verifies. So a real amendment that only qualifies the base, with no fact of its own, keeps the project out of strict enforcement by the existing rule, independently of this change.

## 8. History

There are 25/25 upgrade checkpoints. The new one, `CROSS_DOCUMENT_UPGRADE=PASS`, is seeded at 206 and verifies after 207:

- candidates, verdicts and generation statuses are unchanged;
- the revocation ledger is unchanged in count and attribution;
- the base still verifies on its own source;
- the amendment's existing publication yields its qualification;
- the existing $670,450 generation shows its future-increase note at read time.

No revocation is needed. No verdict changes, the cross-document decision is read-time precedence, and recovery runs through the existing workflow: a later governing replacement, superseding or archiving the amendment, or republishing it without the statement.

## 9. Qualification (final tree)

| Gate | Result |
|---|---|
| Fresh replay | 207/207 (DB pass and PostgREST run) |
| SQL suites | 38/38 |
| Upgrade checkpoints | 25/25 |
| D1 frozen cohort | PASS, 17 documents, 19 copies, 262 exact fields, 29 D1 withheld |
| Neenah signed | `QUALIFY_DONE`; $150,000 verified_scoped |
| Audit and Codex inputs | 206 semantic 16/16; Case A 21/21; n06 unchanged fails only its placeholder label (label-corrected 5/5); Codex future-amendment 16/19 unchanged (stale fragment plus CAD/AUD), fragment-corrected 17/19, novel and adversarial 17/19 (CAD/AUD) |
| PostgREST | authoritative, hold and shadow: 7/7 stages, 26 passed, 38 mode skips (rerun on the final code) |
| TypeScript (8 GB heap) | pass |
| Production build | pass, 69/69 |
| Focused application tests | 1,576 passed, 5 skipped |
| Neenah EML | 28 passed |
| Full Vitest | 8,238 passed, **4 failed**, 165 skipped. Same four inherited assertions; the import-boundary detail is identical to the prior round, so this change adds no new edge. |
| Golden export | 12/13 (missing 2026-007 cover) |
| Golden pricing and pinned | 1 passed, **1 failed** (row 6.9), 3 skipped |

The first full-suite run failed 49 tests in 10 files. The cause was loading qualifications in the generic precedence loader, which made unrelated consumers and test doubles call or refuse the new RPC. It was corrected by:

- a ceiling-scoped loader that reads only under guarded serving and holds the ceiling on a failed read;
- two test mocks that now export the new loader (test infrastructure only; no assertion changed).

The affected 12 files then passed 273/273, followed by the clean rerun above. Both logs are kept in `app/`.

## 10. Remaining blockers

- **Inherited:** the 4 Vitest assertions, Golden row 6.9, the Golden cover and fixtures, unsupported CAD/AUD, and the n06 placeholder label in the old independent fixture.
- **Not changed, reported:**
  - The strict loader refuses any project in which a contract-family document has a non-complete generation, including a detached one. This is existing and fail-closed.
  - Analogous cross-document applicability for **dates and rates**: an amendment saying "the base term is provisional" is not handled. The ceiling path was the demonstrated defect, and no shared boundary required extending it.
  - A human correction on the base ceiling does not override a governing amendment's qualification. Recovery is through the amendment chain.
- No production census was run.

## 11. Final implementation identity

The commit and tree are recorded in `C:/Dev/eightforge-crossdoc-evidence/DELIVERED-IDENTITY.txt` after commit; a report cannot contain its own tree.

## 12. Commands for independent acceptance

1. Verify the commit and tree, the 207-migration count, and the SHA-256 of `20261128010000_v1_cross_document_ceiling_qualification.sql`.
2. On a fresh replay, run these unchanged:
   - `C:/Dev/eightforge-estimated-206-audit-evidence/semantic-suite-final.sql` (expect 16/16) and `crossdoc-live.sql`;
   - the committed `verify-v1-case-a-future-adjustment.sql` (expect 83/83) and `verify-v1-cross-document-ceiling-qualification.sql` (expect 13/13).
3. Run `npx vitest run lib/documentPrecedence.test.ts lib/ask/conditionalCeilingRoutes.test.ts lib/projectFactsGovernedCeiling.test.ts`.
4. Run the two-document E2E: `AUDIT_TEMPLATE=<db> python consumers/e2e-crossdoc.py`, with the evidence copy in `docs/audits/v1-cross-document-authority-2026-11-28/generation/`. Run the composition probe `financial-composition.ts.txt` (rename to `.ts`).
5. Try new amendment wordings and relationship graphs (multi-level chains, mixed ranks, rank retirement, operator override). Check that only an eligible directed `amends` statement changes current authority.
6. Run the 206→207 upgrade (`verify-v1-cross-document-upgrade-pre/post.sql`). Run standalone `tsc` on the committed tree.
