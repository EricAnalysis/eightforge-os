import json
from pathlib import Path
R = Path('C:/Dev/eightforge-os-estimated-nte')
G = Path('C:/Dev/eightforge-estimated-nte-evidence/gen')
base = json.loads((R / 'docs/audits/v1-case-a-adjustment-clause-scope-2026-11-27/generation/case-a-cases.json').read_text(encoding='utf-8'))
# n06 becomes a gating case: the established ceiling is unresolved, not verified.
# q20 is the same class ("this estimated NTE"): still withheld, now with the
# unresolved notice the owner rule requires (it previously had no notice).
for c in base:
    if c[0] == 'n06_gerund_estimated_ceiling_control':
        c[4:7] = ['withheld', 'applicability_unresolved', 'Increasing this estimated NTE requires Board approval']
    if c[0] == 'q20_estimated_ceiling_planning_control':
        c[4:7] = ['withheld', 'applicability_unresolved', 'This estimated NTE may increase']
ind = json.loads(Path('C:/Dev/eightforge-case-a-205-evidence/n06-cases.json').read_text(encoding='utf-8'))
exp = {  # the independent 205 audit's applicability judgments
    'n06_exact': ['withheld', 'applicability_unresolved', 'Increasing this estimated NTE requires Board approval'],
    'future_unqualified': ['governing', 'future_increase', 'Board approval'],
    'estimate_explicit_current': ['withheld', None, None],
    'estimate_explicit_future': ['governing', 'future_increase', 'Board approval'],
    'provisional_current': ['withheld', None, None],
}
ind = [['j_' + c[0]] + c[1:4] + exp[c[0]] for c in ind if c[0] != 'n06_exact']  # n06_exact is the committed n06 case
P1 = 'Contractor compensation under this agreement shall not exceed ${}.'
new = [
    # Positive: a fixed ceiling with other things described as estimated.
    ['e01_fixed_estimated_project_costs', 412375, P1.format('412,375'), 'The estimated project costs are summarized in Exhibit C.', 'governing', None, None],
    ['e02_fixed_estimated_quantities', 527940, P1.format('527,940'), 'Estimated quantities for each bid item appear in the schedule of values.', 'governing', None, None],
    ['e09_preliminary_engineering_scope', 71280, 'Compensation for preliminary engineering services under this agreement shall not exceed $71,280.', '', 'governing', None, None],
    # Authority correct; the note is lost because "and its" splits the clause (recorded limitation).
    ['e13_estimated_cost_of_future_increase', 579330, P1.format('579,330'), 'Any increase to this NTE and its estimated cost must be approved by the Board.', 'governing', None, None],
    ['e13b_future_increase_must_be_approved', 684215, P1.format('684,215'), 'Any increase to this NTE must be approved by the Board of Commissioners.', 'governing', 'future_increase', 'Board of Commissioners'],
    ['e15_ceiling_negated_estimate', 813570, P1.format('813,570'), 'The stated ceiling is not an estimate.', 'governing', None, None],
    ['e18_same_sentence_estimated_quantities_scope', 349815, 'Compensation for estimated quantities of fill material under this agreement shall not exceed $349,815.', '', 'governing', None, None],
    # Negative: provisional or estimated amounts without a fixed ceiling.
    # Provisional and pending award: non-governing; the initial award condition is shown.
    ['e05_provisional_awaiting_award', 286410, 'Provisional contractor compensation under this agreement shall not exceed $286,410 pending award.', '', 'withheld', 'authorization_conditional', 'pending award'],
    ['e06_estimated_contract_value_no_maximum', 615830, 'The estimated contract value is $615,830.', 'Final compensation will be determined by the work performed.', 'withheld', None, None],
    ['e07_draft_financial_estimate', 148260, 'DRAFT FINANCIAL ESTIMATE\nContractor compensation under this agreement shall not exceed $148,260.', '', 'withheld', None, None],
    ['e08_preliminary_compensation', 93415, 'Preliminary contractor compensation under this agreement shall not exceed $93,415.', '', 'withheld', None, None],
    ['e19_denial_with_initial_condition', 158730, P1.format('158,730'), 'The stated ceiling is not an estimate but applies only after the Board approves the agreement.', 'withheld', 'authorization_conditional', 'only after the Board approves the agreement'],
    ['e16_indicative_fee', 205640, 'The indicative fee under this agreement shall not exceed $205,640.', '', 'withheld', None, None],
    # Ambiguous: another sentence calls the established ceiling itself nonbinding.
    ['e10_later_page_provisional', 354920, P1.format('354,920'), 'The ceiling stated above is provisional.', 'withheld', 'applicability_unresolved', 'The ceiling stated above is provisional'],
    ['e11_conflicting_estimate_predicate', 468105, P1.format('468,105'), 'This NTE is an estimate and may be adjusted by the parties.', 'withheld', 'applicability_unresolved', 'This NTE is an estimate'],
    ['e14_later_section_provisional_until_budget', 702640, P1.format('702,640'), 'Section 9. Budget. The stated NTE remains provisional until the Council adopts the final budget.', 'withheld', 'applicability_unresolved', 'remains provisional'],
    ['e17_approximate_ceiling_same_page', 931760, P1.format('931,760') + ' The foregoing NTE is approximate.', '', 'withheld', 'applicability_unresolved', 'The foregoing NTE is approximate'],
]
cases = base + ind + new
names = [c[0] for c in cases]; assert len(names) == len(set(names))
amts = [c[1] for c in cases]; assert len(amts) == len(set(amts)), [a for a in amts if amts.count(a) > 1]
(G / 'case-a-cases.json').write_text(json.dumps(cases, indent=1, ensure_ascii=False), encoding='utf-8')
print(len(cases))
