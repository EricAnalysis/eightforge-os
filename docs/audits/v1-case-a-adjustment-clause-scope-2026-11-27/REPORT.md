# V1 Case A adjustment-clause scope remediation

**Disposition: `V1_CASE_A_REMEDIATION_READY_FOR_REAUDIT`.** `V1_RELEASE_HOLD` remains. This is a local result, not independent acceptance.

## Identity

| Item | Value |
|---|---|
| Starting commit / tree | `59ed70fc981ac8a0e1360fd0447f014b7b61eb65` / `b6e9ed3cb02471c59892d7d584e5a3b1abae00a6` (branch `claude/v1-case-a-future-amendment`), 204 migrations, both verified directly |
| Isolated checkout | `C:/Dev/eightforge-os-case-a-clauses`, new branch `claude/v1-case-a-adjustment-clauses` |
| New migration | `20261127180000_v1_case_a_adjustment_clause_scope.sql`; 205 migrations after it |
| Final commit / tree | recorded in `C:/Dev/eightforge-case-a-clauses-evidence/DELIVERED-IDENTITY.txt` after commit (the report cannot contain its own tree) |

Inputs read:

- the independent acceptance report,
- `SEMANTIC-FINDINGS.md`,
- `CONSUMER-FINANCIAL-FINDINGS.md`,
- `history-findings.md`,
- the prior remediation report.

External evidence is in `C:/Dev/eightforge-case-a-clauses-evidence`. No existing worktree was changed.

## Root cause

Both defects were traced from producer span through A1 and A2 to presentation, on a fresh 204 replay.

1. **Same sentence ($284,650).** The producer span and A1 publication are correct. At A2, `a2_nte_role_withholding` tests the entire text after the amount (`v_long_post`) against `c_nonoperative` and `c_following`. The future clause "but the parties may increase this NTE only after …" matches "only after", so A2 records `claim_role_unproven`. Migration 204's adjustment exemption applies only to the *next* sentence (`v_next`). A semicolon ends `v_long_post`, which is why the semicolon form passed.
2. **Gerund ($364,580).** `a2_final_ceiling_adjustment` recognized passive, modal and intransitive changes, but not a clause opening with a gerund ("Increasing this NTE …"). `a2_final_conditioned_ceiling` therefore read "requires prior written Board approval" as a condition on the established ceiling, and A2 recorded `claim_authorization_conditional`.
3. **Found during the trace (same class).** A sentence holding an initial condition and a later increase ("shall not exceed $427,915 only after the Board … approves this agreement, but the parties may increase this NTE by written amendment") was withheld correctly, but the operator saw no conditional notice. The presentation guard `a2_nte_prospective_change` refused because "may increase" appears in the later-adjustment clause. This behaves the same on 204.

## Minimal SQL change

The new migration copies each function from its latest definition. Each `[20261127180000]` mark is the only difference.

- `a2_final_ceiling_adjustment`: adds one branch for a clause-initial gerund whose object is the ceiling (increasing, raising, amending, …). The existing guard still applies, so a clause that also approves or establishes the ceiling is not an adjustment.
- New `a2_final_without_adjustments(text)`: drops only the clauses for which that shared predicate holds, and keeps any such clause that contains nonbinding wording (the same list as `a2_final_adjustment_confined`).
- `a2_nte_role_withholding`: the `c_following` and `c_nonoperative` tests on `v_long_post` read the text without those adjustment clauses. Any other condition after the amount still withholds, for example "only after the Board approves this agreement".
- `a2_final_operative_context_withholding`: the same-sentence tail check gets the confined exemption that 204 gave the adjacent and document checks (ceiling only).
- New `a2_nte_prospective_change_scoped` and `read_contract_ceiling_presentation`: the prospective-change guard ignores later-adjustment clauses. Proposed, requested and draft wording in the amount's own clause is still refused. This change is presentation only.
- The append-only revocation statement is unchanged, under the new migration name. This change only removes withholding, so the statement is expected to revoke nothing.

There is no blanket keyword exemption. The test is per clause and bound to the subject: the change verb must take the ceiling itself. There are no changes to grants, RLS, RBAC, consumers, TypeScript or prior migrations.

## Results (real producer → A1 → A2 → scoped reader → current-document reader → presentation)

`scripts/sql/verify-v1-case-a-future-adjustment.sql` now has 48 cases: the 20 prior cases, the independent audit's 21 cases (exact text and amounts, `i_` prefix), and 7 new controls. In addition to scope, note and reader checks, each case now asserts:

- the producer's NTE claim span and amount,
- the A1 publication for the document,
- generation status by scope,
- that the note's publication, generation and page match.

| Case | 204 | 205 |
|---|---|---|
| i_ip03 same sentence, comma/but, $284,650 | withheld `claim_role_unproven`, no note | verified_scoped + future_increase (generation-bound) |
| i_ix21 gerund, page 2, $364,580 | withheld, false `authorization_conditional` | verified_scoped + future_increase |
| i_ix20 same sentence, semicolon, $253,470 | pass | pass |
| n01 same sentence + Board approval, $318,240 | withheld | verified_scoped + future_increase |
| n07 semicolon + Board approval, $942,050 | withheld | verified_scoped + future_increase |
| n03 gerund before the ceiling, $506,330 / n04 gerund appropriation, $615,470 | false conditional | verified_scoped + future_increase |
| a01 original $124,900 | pass | pass |
| n02 initial condition + future increase in one sentence, $427,915 | withheld, no notice | withheld, `authorization_conditional` notice quoting the initial Board clause |
| n05 "Paying the stated ceiling requires prior written Board approval", $724,180 | withheld conditional | unchanged |
| b15 $57,249.35 written award; i_in09–in12 initial award, Board, funding and proposed; i_im15, i_ix19, b14 mixed; x16 approve-or-revise; b17, b18 | withheld | unchanged |
| executed amendment, proposed larger amendment, warranty limit, initial/renewal unresolved, conflicting amounts (i_im13–18, e07, p06, p19, w08, r09) | as expected | unchanged |
| **n06 open finding** "Increasing this estimated NTE requires Board approval", $833,640 | verified_scoped | verified_scoped (unchanged) |

Totals:

- Suite: 40 pass, 7 fail and 1 open finding on 204; **47 pass, 0 fail, 1 open finding on 205**.
- The independent audit's `independent-semantics.sql`, unchanged: **19/21 on 204, 21/21 on 205**.

n06 is a pre-existing gap in nonbinding detection: "estimated" in a sentence that does not open by naming the ceiling is not detected. It is identical on 204 and was not caused by this change. It is kept in the suite, runs in full, and is reported as `OPEN_FINDING`, the same way the CAD/AUD controls are handled. It was not fixed here because it is outside the two defects.

## Consumers and finance (loopback PostgREST, actual handlers, strict loader)

These runs use the independent audit's harness, changed only so the two corrected cases are expected to pass and complete-generation variants are added (`consumers/adapt.py`). All 8 scenarios pass. For each, the harness checks:

- the governed-facts route, Project Truth, Overview, the Validator notice, Ask This Project, structured Project Ask and Document Ask;
- authority scope;
- that the note's document, publication and generation match the served generation;
- the actual `loadValidatorSourceSnapshot` path into financial rules, routing and exposure.

| Scenario | Authority | Strict financial loader |
|---|---|---|
| $284,650 same sentence / $364,580 gerund (producer, partial) | verified_scoped + future_increase | refused, `A2AuthorityUnavailable(evidence_qualified_partial)` |
| Same two, complete generation | governing + future_increase | loads; NTE = stated amount; utilization 35% and 27% at $100,000 billed |
| $124,900 complete | governing | $100,000 billed: 80%, informational only. $130,000 billed: 104%, `FINANCIAL_NTE_EXCEEDED` critical, decision-eligible |
| $124,900 producer (partial), proposal $275,000 (partial) | verified_scoped | refused (partial); proposed $340,000 never appears |
| $57,249.35 Case B | no fact; `authorization_conditional` notice with stated amount and Procurement Committee clause | refused, `A2AuthorityUnavailable(pending_evidence_review)`; no utilization, no overage decision |

## History

The upgrade controls run in the historical harness:

- 202→203→204→205 (`CASE_A_UPGRADE=PASS`) and 203's own control (`CONDITIONAL_UPGRADE=PASS`).
- The new 204→205 control (`CASE_A_CLAUSE_UPGRADE=PASS`), which seeds the two defect texts and Case B at 204. It verifies:
  - candidate history is unchanged,
  - no revocation is removed or reattributed,
  - none of the seeded generations was revoked,
  - recorded withheld generations stay withheld,
  - a fresh publication and promotion makes $284,650 and $364,580 govern, with generation-bound notices,
  - a republished Case B cannot govern and stays `authorization_conditional`.

Independent freshness also passes.

## Gates

**Independently run on this candidate**

| Gate | Result |
|---|---|
| Fresh replay | 205/205 (DB pass and PostgREST run) |
| Historical upgrade checkpoints | 23/23 |
| SQL suites | 37/37, including the five named in the brief and the expanded Case A suite |
| Frozen D1 cohort | PASS, 17 documents, 19 copies, 262 fields exact, 29 D1 withheld |
| Neenah signed | `QUALIFY_DONE`; $150,000 verified_scoped |
| Codex inputs | future-amendment unchanged 16/19 (stale fragment plus CAD/AUD); fragment-corrected 17/19; novel and adversarial 17/19 (CAD/AUD unsupported) |
| PostgREST | authoritative, hold and shadow: 7/7 stages, 26 passed, 38 mode skips |
| Focused Ask and financial tests | 90/90 in 6 files |
| `lib/architecture` | 493 passed, 4 failed. These are the four inherited assertions. The service_role check flags only the pre-existing `scripts/sql/gate3-disposable-bootstrap.sql`, none of the new scripts. |

The first DB pass reported 3 upgrade failures. This was a harness defect: my generated upgrade list had CRLF line endings, so the post-script paths were not found. The three checkpoints were rerun on the same cluster with `rerun-upgrades.sh` and all passed. Both logs are kept.

**Reused proof** (from `C:/Dev/eightforge-case-a-closure-evidence`, tree `b6e9ed3`): TypeScript passed with an 8 GB heap; the production build passed 69/69; full Vitest gave 8,230 passed, 4 failed, 165 skipped; Golden export 12/13; Golden pricing 1 passed, 1 failed (row 6.9), 3 skipped. These remain valid because this change touches only SQL, SQL fixtures and docs. No TypeScript, package, parser or consumer file changed, so the TypeScript and build dependency path is identical.

## Remaining blockers and recommendation

- These are inherited and unchanged: the four Vitest assertions, Golden row 6.9, the missing 2026-007 cover and TDOT/MDOT/pinned fixtures, and unsupported CAD/AUD.
- New open finding n06: "estimated" wording in a gerund future-increase sentence does not withhold the page-1 ceiling. This is pre-existing (identical on 204) and needs an owner decision on whether such wording should make the ceiling unresolved.
- Generations recorded under 204 need fresh publication and promotion. No production census was run.

Recommendation: independent re-audit of the two corrected forms and the n02 notice, plus an owner decision on n06. Keep the release hold. No push, merge, deployment, production access, activation or RBAC change was made.
