/**
 * V1 operational blocker closure (docs/audits/v1-operational-readiness):
 * writes scripts/sql/verify-v1-operational-semantic-scope.sql.
 *
 * Same method as generate-semantic-gaps-sql.ts: every case is replayed with the
 * production evidence_v1 producer's span and with the historical digits-only
 * NTE span, so the authoritative SQL rule is qualified even where the current
 * producer emits no candidate. The readiness audit's six texts are included
 * verbatim (keys prefixed ra_), with the November 26 cases they extend
 * (n26_), contrastive controls and adversarial variants absent from the audit:
 *   OS1  conditional compensation: funding, certification, votes, authorization,
 *        amendment execution and effective-date conditions, wherever named
 *   OS2  conditions that do not govern the ceiling, and satisfied approvals
 *   OS3  unrelated financial limitations beside a valid aggregate ceiling
 *   OS4  competing aggregate and renewal ceilings
 *   OS5  self-challenge: conditional grammar beyond the connectors the audit used
 *        (requirement, extent, exception, absence, an act not yet taken), with controls
 *
 * Usage: npx vite-node --config vitest.config.ts scripts/gate3/generate-v1-operational-semantic-sql.ts
 */
import { writeFileSync } from 'node:fs';
import { buildEvidenceV1 } from '@/lib/server/documentEvidencePipelineV1';

type Expect = 'verified' | 'withheld';
type Group = 'OS1' | 'OS2' | 'OS3' | 'OS4' | 'OS5';
type Case = { group: Group; key: string; field: string; pages: string[]; expect: Expect; reason?: string };
const PRE_FIX_NTE_RE = new RegExp(
  /\b(?:not[\s\-]+(?:to[\s\-]+)?exceed|nte|maximum\s+(?:amount|contract|price))\b[\s\S]{0,120}?\$\s*([\d,]+(?:\.\d{1,2})?)/.source, 'id');

const CC = 'Contractor compensation under this agreement shall not exceed $410,000.';
const nte = (group: Group, key: string, expect: Expect, ...pages: string[]): Case => ({ group, key, field: 'nte_amount', expect, pages });

const CASES: readonly Case[] = [
  // ── Readiness audit semantic-scope.sql, verbatim ──
  nte('OS1', 'ra_appropriation_in_later_article', 'withheld', CC, 'The parties shall submit monthly invoices.',
    'No obligation to pay the contractor up to the stated ceiling arises unless the County appropriates funds for this agreement.'),
  nte('OS1', 'ra_board_roll_call_in_later_article', 'withheld', CC, 'The parties shall submit monthly invoices.',
    'THE CONTRACTOR MAY BILL UP TO THE STATED CEILING ONLY AFTER THE BOARD\nAPPROVES THIS AGREEMENT BY ROLL-CALL VOTE.'),
  nte('OS2', 'ra_signed_approval_evidence', 'verified',
    'The Board approved this agreement by roll-call vote on March 2, 2026.\n\n' + CC),
  nte('OS3', 'ra_independent_liability_limit_in_renewal', 'verified', CC,
    'During the renewal term, the insurance liability limit for equipment loss is $45,000.'),
  nte('OS3', 'ra_ancillary_limit_and_aggregate_restated', 'verified', CC,
    'During the renewal term, the warranty liability limit is $45,000, and the aggregate compensation ceiling remains $410,000.'),
  nte('OS4', 'ra_renewal_has_different_compensation_cap', 'withheld', CC,
    'During the renewal term, the contract compensation ceiling increases to $510,000.'),
  // ── November 26 independent cases (must stay correct) ──
  nte('OS1', 'n26_comptroller_certification', 'withheld', CC, 'Invoicing and reporting instructions appear in Appendix B.',
    'This cap applies only if the Comptroller certifies availability of funds.'),
  nte('OS1', 'n26_uppercase_board_vote', 'withheld', CC, 'THIS CAP REQUIRES A FAVORABLE\nVOTE OF THE BOARD.'),
  nte('OS3', 'n26_warranty_sublimit_distinct', 'verified', CC + ' Invoices are due monthly. Payment instructions are in Appendix B.',
    'The extended warranty liability limit is $45,000 for equipment repairs.'),
  // ── OS1 conditional compensation (adversarial wording) ──
  nte('OS1', 'council_authorization_leading_if', 'withheld', CC,
    'If the City Council authorizes the expenditure, the stated ceiling applies to all work orders.'),
  nte('OS1', 'written_amendment_execution', 'withheld', CC,
    'Billing against the stated ceiling may begin only after a written amendment is executed by both parties.'),
  nte('OS1', 'effective_date_contingent_relative_clause', 'withheld', CC,
    'The foregoing cap becomes binding on the effective date, which is contingent upon issuance of the state permit.'),
  nte('OS1', 'encumbrance_without_connector_word', 'withheld', CC,
    'Amounts up to this ceiling must first be encumbered by the County Treasurer.'),
  nte('OS1', 'grant_receipt_dependency', 'withheld', CC,
    'Payment of the not-to-exceed amount is contingent on the Department receiving federal grant funds.'),
  nte('OS1', 'pending_legislative_appropriation', 'withheld', CC,
    'The aggregate ceiling stated above remains pending legislative appropriation.'),
  nte('OS1', 'in_the_event_ratification', 'withheld', CC,
    'In the event the Board does not ratify this Agreement, no payment up to the stated ceiling shall be due.'),
  nte('OS1', 'uppercase_soft_wrap_funding', 'withheld', CC,
    'PAYMENT UP TO THE STATED CEILING IS SUBJECT TO THE COUNTY APPROPRIATING\nFUNDS IN EACH FISCAL YEAR.'),
  nte('OS1', 'cross_page_condition', 'withheld', CC + '\nThe contractor may invoice up to the stated',
    'ceiling only after the Council authorizes the purchase order.'),
  nte('OS1', 'previous_page_conditioned_ceiling', 'withheld',
    'No payment under the ceiling below is due until the State certifies the grant award.', CC),
  // ── OS2 conditions that do not govern the ceiling; satisfied approvals ──
  nte('OS2', 'control_parties_agree_change', 'verified', CC,
    'The stated ceiling may not be exceeded unless both parties agree in writing.'),
  nte('OS2', 'control_termination_carveout', 'verified', CC,
    'The stated ceiling applies for the full term unless sooner terminated.'),
  nte('OS2', 'control_unrelated_following_page_condition', 'verified', CC,
    'The warranty on equipment repairs applies only if the equipment is maintained as specified.'),
  nte('OS2', 'control_cap_on_liability_condition', 'verified', CC,
    'This cap on repair liability applies only after final acceptance.'),
  nte('OS2', 'control_retainage_release', 'verified', CC,
    'Retainage of 5% is released only upon final completion of the work.'),
  nte('OS2', 'control_council_authorized_past', 'verified', CC,
    'The City Council authorized the stated ceiling on January 5, 2026.'),
  nte('OS2', 'control_invoice_timing', 'verified', CC,
    'Payments against the stated ceiling are due upon receipt of a proper invoice.'),
  nte('OS2', 'control_heading_then_executed_terms', 'verified',
    'ARTICLE 3 COMPENSATION AND PAYMENT FOR ALL SERVICES RENDERED\n' + CC + ' The parties executed this Agreement on January 11, 2026.'),
  // ── OS3 unrelated financial limitations beside a valid aggregate ──
  nte('OS3', 'multiple_unrelated_limits_restated', 'verified', CC,
    'During the renewal term, the deductible is $5,000, the liability cap is $45,000, and the aggregate compensation ceiling remains $410,000.'),
  nte('OS3', 'liquidated_damages_extension', 'verified', CC,
    'During any extension period, liquidated damages are capped at $25,000.'),
  nte('OS3', 'insurance_coverage_and_aggregate', 'verified', CC,
    'During the renewal term, insurance coverage limits must be at least $1,000,000, and the aggregate compensation ceiling remains $410,000.'),
  nte('OS3', 'task_sublimit_in_renewal', 'verified', CC,
    'During the renewal term, the cap for Task 4 is $20,000 and the aggregate compensation ceiling remains $410,000.'),
  nte('OS3', 'indemnification_limit_semicolon', 'verified', CC,
    'For each renewal year, indemnification is limited to a cap of $100,000; the aggregate compensation ceiling remains $410,000.'),
  // ── OS4 competing aggregate and renewal ceilings ──
  nte('OS4', 'competing_aggregate_renewal', 'withheld', CC,
    'During the renewal term, the aggregate compensation ceiling is $450,000.'),
  nte('OS4', 'liability_then_competing_compensation', 'withheld', CC,
    'During the renewal term, the warranty liability limit is $45,000, and the aggregate compensation ceiling increases to $480,000.'),
  nte('OS4', 'option_year_cap_same_sentence_as_warranty', 'withheld', CC,
    'For each option year the compensation cap is $510,000, while the warranty limit stays $45,000.'),
  // ── OS5 self-challenge (phase 8): wording not in the audit or OS1 ──
  nte('OS5', 'ch_requires_signature', 'withheld', CC, "Payment up to the stated ceiling requires the Mayor's signature on a purchase order."),
  nte('OS5', 'ch_not_yet_appropriated', 'withheld', CC, 'Funds for the stated ceiling have not yet been appropriated by the Council.'),
  nte('OS5', 'ch_to_the_extent', 'withheld', CC, 'The stated ceiling is available solely to the extent the State reimburses the County.'),
  nte('OS5', 'ch_except_as_authorizes', 'withheld', CC, 'Except as the Board later authorizes, nothing may be paid against the stated ceiling.'),
  nte('OS5', 'ch_depends_outcome', 'withheld', CC, 'Whether the contractor may bill up to the stated ceiling depends on the outcome of the grant application.'),
  nte('OS5', 'ch_awaits_approval', 'withheld', CC, 'The stated ceiling awaits final approval by the Commission.'),
  nte('OS5', 'ch_when_and_if', 'withheld', CC, 'THE COUNTY WILL PAY UP TO THE STATED CEILING WHEN AND IF FUNDS ARE APPROPRIATED.'),
  nte('OS5', 'ch_absent_resolution', 'withheld', CC, 'The Contractor acknowledges the stated ceiling is not binding absent a Council resolution.'),
  nte('OS5', 'ch_yet_to_be_certified', 'withheld', CC, 'The availability of the stated ceiling is yet to be certified by the Finance Director.'),
  nte('OS5', 'ch_ctl_appropriated_past', 'verified', CC, 'The County appropriated funds for the stated ceiling on June 1, 2026.'),
  nte('OS5', 'ch_ctl_monthly_after_invoice', 'verified', CC, 'Payment up to the stated ceiling is made monthly after the contractor submits an invoice.'),
  nte('OS5', 'ch_ctl_insurance_condition', 'verified', CC, 'Insurance requirements apply only if the contractor subcontracts work.'),
  nte('OS5', 'ch_ctl_without_further', 'verified', CC, 'The stated ceiling is binding without further approval.'),
  nte('OS5', 'ch_ctl_costs_required', 'verified', CC, 'The stated ceiling includes all costs required to perform the work.'),
];

const pagesOf = (texts: readonly string[]) => texts.map((text, i) => ({ page_number: i + 1, text, source_method: 'pdf_text' as const,
  physical_page_mapping_origin: 'extractor_page' as const }));
const factFor = (field: string, value: unknown) => {
  const t = typeof value === 'number' ? 'number' : field.endsWith('_date') ? 'date' : 'text';
  return { field_key: field, field_type: t, field_value_text: t === 'text' ? value : null, field_value_number: t === 'number' ? value : null,
    field_value_date: t === 'date' ? value : null, field_value_boolean: null };
};

type Probe = { variant: 'producer' | 'prefix'; snapshot: unknown; path: string[]; ref: string; fact: unknown };
const probes: Array<{ c: Case; probe: Probe }> = [];
const producerSummary: string[] = [];
const keys = new Set<string>();
for (const c of CASES) {
  if (keys.has(c.key)) throw new Error(`duplicate key ${c.key}`);
  keys.add(c.key);
  const ev = buildEvidenceV1({ documentTypeHint: 'contract', pageText: pagesOf(c.pages) });
  const path = ['extraction', 'evidence_v1', 'structured_fields', c.field];
  const span = (ev.claim_spans ?? []).find((s) => s.source_path.join('/') === path.join('/')) as { id: string } | undefined;
  const value = (ev.structured_fields as Record<string, unknown>)[c.field];
  const withheld = (ev.claim_withholdings ?? []).find((w) => w.source_path.join('/') === path.join('/'))?.reason ?? null;
  producerSummary.push(`${c.group} ${c.key}: producer ${span ? `span value=${JSON.stringify(value)}` : `no proof (${withheld ?? 'no value'})`}`);
  if (span) probes.push({ c, probe: { variant: 'producer', snapshot: { extraction: { evidence_v1: ev } }, path, ref: span.id, fact: factFor(c.field, value) } });
  if (c.field === 'nte_amount') {
    const page = c.pages.findIndex((p) => PRE_FIX_NTE_RE.test(p));
    if (page < 0) throw new Error(`${c.key}: no pre-fix NTE match`);
    const text = c.pages[page]!;
    const m = PRE_FIX_NTE_RE.exec(text) as RegExpExecArray & { indices: Array<[number, number]> };
    const [cs, ce] = m.indices[1]!;
    const legacy = { id: 'legacy-nte', source_path: path, rule: 'evidence_v1.nte_amount@1', transform: 'decimal', layer: 'evidence_v1.page_text',
      page: page + 1, start: m.index, end: ce, quote: text.slice(m.index, ce), capture_start: cs - m.index, capture_end: ce - m.index };
    const legacyValue = Number(text.slice(cs, ce).replace(/,/g, ''));
    probes.push({ c, probe: { variant: 'prefix', path, ref: 'legacy-nte', fact: factFor(c.field, legacyValue),
      snapshot: { extraction: { evidence_v1: { parser_version: 'evidence_v1', page_text: pagesOf(c.pages),
        structured_fields: { nte_amount: legacyValue }, section_signals: {}, claim_spans: [legacy] } } } } });
  } else if (!span) {
    throw new Error(`${c.key}: the producer emitted no ${c.field} proof (fixture tests nothing)`);
  }
}

const q = (v: unknown) => `'${JSON.stringify(v).replace(/'/g, "''")}'::jsonb`;
const s = (v: string | null | undefined) => (v == null ? 'NULL' : `'${v.replace(/'/g, "''")}'`);
const rows = probes.map(({ c, probe }) =>
  `  (${s(c.group)}, ${s(c.key)}, ${s(probe.variant)}, ${s(c.expect)}, ${s(c.reason)}, ${q(probe.snapshot)}, ${q(probe.path)}, ${s(probe.ref)}, ${q(probe.fact)})`).join(',\n');

const sql = `-- GENERATED by scripts/gate3/generate-v1-operational-semantic-sql.ts (production evidence_v1
-- producer; historical digits-only NTE spans). V1 operational blocker closure V1-S1/S2/S3.
-- Function-level replay of the A2 claim predicate; disposable databases only; rolls back.
\\set ON_ERROR_STOP 1
BEGIN;
CREATE TEMP TABLE sf (grp text, k text, variant text, expect text, reason text, snapshot jsonb, path jsonb, ref text, fact jsonb);
INSERT INTO sf VALUES
${rows};
DO $$
DECLARE v record; v_formal boolean; v_verified boolean; v_reason text; v_fail text := ''; v_n integer := 0; v_bad integer := 0;
BEGIN
  FOR v IN SELECT * FROM sf ORDER BY grp, k, variant LOOP
    v_formal := coalesce(extraction_authority_private.a2_claim_span_proves_formal(v.snapshot, v.path, v.ref, v.fact), false);
    v_verified := coalesce(extraction_authority_private.a2_claim_span_proves(v.snapshot, v.path, v.ref, v.fact), false);
    v_reason := extraction_authority_private.a2_contract_claim_withholding(v.snapshot, v.path, v.ref, v.fact);
    IF NOT v_formal THEN
      IF v.expect = 'verified' OR v.variant = 'producer' THEN
        v_fail := v_fail || format(' %s/%s(not formally valid)', v.k, v.variant); v_bad := v_bad + 1;
      END IF;
    ELSIF (v.expect = 'verified') IS DISTINCT FROM v_verified THEN
      v_fail := v_fail || format(' %s/%s(expected %s, verified=%s reason=%s)', v.k, v.variant, v.expect, v_verified, v_reason);
      v_bad := v_bad + 1;
    ELSIF v.reason IS NOT NULL AND v_reason IS DISTINCT FROM v.reason THEN
      v_fail := v_fail || format(' %s/%s(expected reason %s, got %s)', v.k, v.variant, v.reason, v_reason);
      v_bad := v_bad + 1;
    END IF;
    v_n := v_n + 1;
    RAISE NOTICE 'OS % %/% expect=% verified=% reason=%', v.grp, v.k, v.variant, v.expect, v_verified, v_reason;
  END LOOP;
  IF v_fail <> '' THEN RAISE EXCEPTION 'OPERATIONAL SEMANTIC SCOPE FAILED (% of % probes):%', v_bad, v_n, v_fail; END IF;
  RAISE NOTICE 'OS_OPERATIONAL_SEMANTIC_SCOPE=PASS (% probes)', v_n;
END $$;
ROLLBACK;
`;
writeFileSync(process.argv.at(-1)?.endsWith('.sql') ? process.argv.at(-1)! : 'scripts/sql/verify-v1-operational-semantic-scope.sql', sql, 'utf8');
console.log(producerSummary.join('\n'));
