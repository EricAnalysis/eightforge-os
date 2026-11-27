# V1 estimated and provisional NTE authority closure

**Disposition: `V1_ESTIMATED_NTE_READY_FOR_REAUDIT`.** `V1_RELEASE_HOLD` remains. This is a local result, not independent acceptance.

## 1. Starting point

- **Starting commit and tree (verified directly):** `28c33f7cd002516bf39d5776a852895b0b512dc1`, tree `8421a67699719bd0409f7264141083aabd53ac22`, 205 migrations.
- **Isolated checkout:** `C:/Dev/eightforge-os-estimated-nte`, branch `claude/v1-estimated-nte-authority`.
- **Evidence:** `C:/Dev/eightforge-estimated-nte-evidence`.
- **Inputs read:** `C:/Dev/eightforge-case-a-205-evidence/INDEPENDENT-V1-CASE-A-205-ACCEPTANCE.md`, `N06-APPLICABILITY.md`, the n06 fixtures, producer output and logs.

## 2. Reproduced defects (205, before)

| Case | Real producer → A1 → A2 → readers | Complete generation → strict `loadValidatorSourceSnapshot` |
|---|---|---|
| A1: page 1 "shall not exceed $833,640"; page 2 "Increasing this estimated NTE requires Board approval." | `verified_scoped`, no notice | **loads as governing**: NTE 833,640, 12% at $100,000 billed |
| A2: "Provisional contractor compensation under this agreement shall not exceed $833,644." | `verified_scoped`, with an unrelated future-increase note | **loads as governing**: NTE 833,644, 12% |

The independent audit's `n06-semantics.sql`, unchanged, fails `provisional_current` on 205. The committed suite counted n06 as a skipped `OPEN_FINDING` (`consumers/out-baseline205/`, `iter/before-*`).

## 3. Root causes

- **A2.** `a2_nte_role_withholding` rejects nonbinding wording before the amount (proposed, tentative, estimated, approximate, …). Its list does not include provisional, indicative, nonbinding or preliminary.
- **A1.** "Estimated" modifies "this NTE": a back-reference to the page-1 ceiling itself. Two things let it through:
  - No rule tests whether another sentence calls the established ceiling nonbinding.
  - The future-adjustment noun phrase does not allow "estimated", so the sentence was neither an adjustment nor a condition, and the amount verified.

During the trace, two more over-withholdings showed up. Both are identical on 205, and both violate the same invariant from the other side:

- "Compensation for **preliminary** engineering services … shall not exceed $71,280" was withheld, because the operative-context lead check reads a scope qualifier as a ceiling qualifier.
- "The stated ceiling is **not** an estimate" was withheld, because the role and operative checks ignore the negation.

## 4. Applicability interpretation (owner invariant)

A nonbinding word affects authority only when it qualifies the operative monetary claim. Each case falls into one of three outcomes:

1. **Qualifies the claim's own compensation noun** ("Estimated/Provisional/Preliminary/Indicative contractor compensation … shall not exceed $X"): the amount is nonbinding. Role withholding applies, so the amount is preserved but never governing.
2. **Another sentence describes the established ceiling itself as nonbinding.** This can be attributive ("this estimated NTE", "the stated provisional ceiling") or predicative ("the ceiling stated above is provisional", "this NTE is an estimate", "the stated NTE remains provisional until …"). The source both fixes and estimates one amount, so the result is **unresolved**: `claim_applicability_unresolved`. The amount and the exact sentence are shown, governing is held, and the evidence to review is named.
3. **The word qualifies something else** (an estimated increase, estimated project costs or quantities, preliminary engineering services, or a denial such as "is not an estimate"): no effect on the ceiling. A future condition keeps its future-increase notice.

A denial clears the ceiling only when it is the whole sentence. "The stated ceiling is not an estimate but applies only after the Board approves the agreement" stays an initial condition.

## 5–6. Minimal correction and new migration

**Migration `20261127230000_v1_estimated_nte_applicability.sql`** brings the inventory to 206 migrations (SHA-256 `8a518a4a…`). Functions are copied from their latest definitions, and each `[20261127230000]` mark is the only difference. There are no changes to grants, RLS, schema or prior migrations.

New helpers:
- `a2_final_nonbinding_ceiling_reference`, `a2_final_ceiling_binding_affirmation` (anchored), `a2_final_without_scope_phrases`;
- `a2_ceiling_unresolved_sentences`, which covers other sentences only (the claim's own sentence is outcome 1).

Changes to existing functions:

| Function | Change |
|---|---|
| `a2_nte_role_withholding` | Provisional, indicative, nonbinding or preliminary compensation is held. The nonbinding-word tests skip scope phrases ("for estimated quantities of fill"). The next-sentence test hands nonbinding references to the unresolved rule and ignores anchored denials. |
| `a2_contract_claim_withholding` | Adds `claim_applicability_unresolved`. It comes after the monetary, role, D1, applicability, token and competing-ceiling reasons, and before the operative-context and authorization reasons. |
| `a2_final_operative_context_withholding` | For ceilings only: scope phrases in the lead are skipped, and anchored denials do not qualify. |
| `a2_ceiling_authorization_clauses` | "must/shall be approved/authorized/executed" also limits a future increase. This affects notes only. |
| `read_contract_ceiling_presentation` | Adds a new `applicability_unresolved` kind with the stated amount and the exact unresolved sentences. Existing kinds are unchanged. |
| Revocation (append-only) | Verified NTE generations that the corrected rule now withholds (unresolved, role or conditional) are revoked, so they stop serving as current. |

**Backward-compatible TypeScript extension** (the existing presentation could not distinguish unresolved from conditional):

- `ContractCeilingPresentation` gains `{ kind: 'applicability_unresolved'; statedAmount }`, plus `isHeldCeilingNote`, and the title "Contractual applicability unresolved · Stated NTE $X".
- The server mapper accepts the new kind.
- The Project Truth gate binds the new kind only to `claim_applicability_unresolved`.
- The Ask withheld-note path accepts held notes.
- Two unit tests were added.

**Housekeeping found during this work.** The earlier rounds committed generator `.ts` files under `docs/audits/…/generation/`, and standalone `tsc` fails on them. This was confirmed on the clean 28c33f7 checkout: exit 2, 4 × TS2307 (`tsc-28c33f7.log`). Their prior "TypeScript passed" proof was taken before those files were added. They are renamed to `.ts.txt`, and standalone `tsc` now passes.

## 7. Regressions (before 205 → after 206)

`scripts/sql/verify-v1-case-a-future-adjustment.sql` has 69 real-producer cases with A1, A2, the scoped and current readers, the note, generation status, and claim-span and note provenance. **n06 now gates, with no skip.**

- 205: 11 failures. 206: **69/69, 0 skipped**.
- The independent 21-case harness, unchanged: 21/21 on both.
- The independent `n06-semantics.sql`, unchanged:
  - 205: fails on `provisional_current`.
  - 206: fails only on `n06_exact`. Its expected label is the "placeholder `governing`" that the audit's own N06-APPLICABILITY.md says to override.
  - A copy with that one label set to the audit's judgment (withheld/unresolved): **5/5** on 206.

| Group | Cases (amounts vary) | 206 result |
|---|---|---|
| Positive | fixed NTE; estimated project costs ($412,375); estimated quantities ($527,940); same-sentence estimated quantities scope ($349,815); preliminary engineering scope ($71,280); denial "is not an estimate" ($813,570); future written amendment and Board approval (a01–a13, i_*); "must be approved by the Board of Commissioners" ($684,215); executed amendment; warranty limit | verified, with a future-increase notice where a future condition exists |
| Negative | provisional current ($833,644); provisional pending award ($286,410, initial-award notice); preliminary ($93,415) and indicative ($205,640) compensation; estimated contract value with no maximum (producer emits no NTE); draft financial estimate; proposed and unapproved increases; initial award, Board and funding conditions; unresolved renewal | withheld, never governing |
| Ambiguous | n06 ($833,640); "the ceiling stated above is provisional" ($354,920); "this NTE is an estimate" ($468,105); "remains provisional until the Council adopts the final budget" ($702,640); same-page "the foregoing NTE is approximate" ($931,760); q20 "This estimated NTE may increase …" | withheld, `claim_applicability_unresolved`, with an `applicability_unresolved` notice quoting the sentence |
| Estimated future vs current | "An estimated increase in this NTE requires Board approval" | verified, future-increase notice |
| Initial condition | denial plus "applies only after the Board approves the agreement" ($158,730) | withheld, conditional notice |

Expectation changes, each a semantic correction and not a pass adjustment:
- n06 and q20: withheld with no note → withheld with the unresolved notice, which category 5 requires.
- e05: withheld plus the "pending award" conditional notice.
- e19: withheld plus the conditional notice.
- e13: authority correct (verified), but its note is lost because "and its estimated cost" splits the clause. This is a recorded presentation limitation; e13b gates the "must be approved" pattern.

## 8. Financial authority (actual loopback PostgREST, handlers, strict loader)

These are 8 scenarios through the governed-facts route, Project Truth, Overview, the Validator notice, the three Ask routes, and `loadValidatorSourceSnapshot` into financial rules, routing and exposure. On 205 they ran in record-only mode as evidence; on 206 they ran with full assertions and all passed.

| Scenario | 205 | 206 |
|---|---|---|
| n06, complete generation | governing, 12% | refused `A2AuthorityUnavailable(pending_evidence_review)`; unresolved notice with $833,640 and the sentence; Ask says "Contractual applicability unresolved … unavailable for billing comparisons and enforcement" |
| Provisional, complete generation | governing, 12% | refused; Unavailable; no future note |
| Estimated project costs, complete | governing, 24% | governing, 24% (unchanged) |
| Clarified source (n06 without "estimated"), complete | governing + future note | same: fresh validated authority is usable |
| $124,900, complete | 80% / 104% | 80% (informational); 104% `FINANCIAL_NTE_EXCEEDED`, critical, decision-eligible |
| $57,249.35 Case B | conditional, refused | unchanged |
| Partial generations (real producer) | refused | refused |

Unavailable authority is never converted into zero or unlimited. The strict loader refuses the whole snapshot, the same way as for Case B today. Consequence: unrelated financial findings are not computed for a held ceiling generation. That is existing loader behavior and was not changed.

## 9. History

There are 24/24 upgrade checkpoints. The new one, `ESTIMATED_NTE_UPGRADE=PASS`, is seeded at 205 with complete, governing estimated, provisional, unconditioned and estimated-costs ceilings. After 206 it verifies:

- candidate history is unchanged;
- no revocation is removed or reattributed;
- exactly the two unsupported generations are revoked by 20261127230000 and stop serving in both readers;
- the two valid ceilings are not revoked and still govern;
- a fresh publication of the estimated source is held as unresolved with its notice;
- a clarified republication governs with a future-increase notice;
- a republished provisional source cannot govern.

Freshness passes, as do the 202→203→204 and 204→205 controls.

## 10. Gates (final tree)

| Gate | Result |
|---|---|
| Fresh replay | 206/206 (DB pass and PostgREST run) |
| SQL suites | 37/37 |
| Upgrade checkpoints | 24/24 |
| D1 frozen cohort | PASS, 17 documents, 19 copies, 262 exact fields, 29 D1 withheld |
| Neenah signed | `QUALIFY_DONE`, identical to 205 ($150,000 verified_scoped) |
| Codex inputs | future-amendment unchanged 16/19 (stale fragment plus CAD/AUD); fragment-corrected 17/19; novel and adversarial 17/19 (CAD/AUD unsupported) |
| PostgREST | authoritative, hold and shadow: 7/7 stages, 26 passed, 38 mode skips |
| TypeScript (8 GB heap) | pass |
| Production build | pass, 69/69 |
| Focused application tests | 1,570 passed, 5 skipped |
| Neenah EML | 28 passed |
| Full Vitest | 8,232 passed, **4 failed**, 165 skipped. These are the same 4 inherited assertions (import boundaries ×2, Linear replay, bootstrap service_role BYPASSRLS on the pre-existing `gate3-disposable-bootstrap.sql`). |
| Golden export | 12/13, missing 2026-007 cover |
| Golden pricing and pinned | 1 passed, **1 failed** (row 6.9), 3 skipped (missing TDOT/MDOT/pinned) |

## 11. Remaining blockers

- **Inherited:** the 4 Vitest assertions, Golden row 6.9, the Golden cover and fixtures, and unsupported CAD/AUD.
- **Not implemented, cross-document case:** a *separate later document* (for example a letter) that calls a base document's established ceiling provisional does not affect the base document's A2 verdict. This rule is per document; within-document later pages are covered. A cross-document conflict needs the precedence graph and is outside this narrow change.
- **e13 note limitation:** "increase to this NTE and its estimated cost must be approved" keeps correct authority but loses the future note, because of clause splitting.
- Generations recorded before 206 that the rule now withholds are revoked by the migration, and fresh, supported publication and promotion is required. No production census was run.

## 12. Exact implementation tree and re-audit instructions

The commit and tree are recorded in `C:/Dev/eightforge-estimated-nte-evidence/DELIVERED-IDENTITY.txt` after commit; a report cannot contain its own tree hash.

For an independent Codex re-audit:

1. Verify the commit and tree. Confirm 206 migrations and the SHA-256 of `20261127230000_v1_estimated_nte_applicability.sql`.
2. On a fresh replay, run unchanged:
   - `C:/Dev/eightforge-case-a-205-evidence/n06-semantics.sql`: expect only `n06_exact` to differ from its placeholder label;
   - `C:/Dev/eightforge-case-a-independent-evidence/independent-semantics.sql`: expect 21/21;
   - the committed `verify-v1-case-a-future-adjustment.sql`: expect 69/69, 0 skipped.
3. Generate new estimated and provisional placements with distinct amounts and structures through the real producer. In particular, try predicative forms not listed above, other nonbinding words, and denials that hide conditions.
4. Run the 205→206 upgrade (`verify-v1-estimated-nte-upgrade-pre/post.sql`) and a complete-generation strict-loader probe (`consumers/e2e-extended.py`) for unresolved, provisional and estimated-costs cases.
5. Confirm standalone `tsc` on the committed tree (not a pre-docs tree).
