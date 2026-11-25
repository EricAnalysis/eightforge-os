/**
 * V1 final authority acceptance (Codex acceptance audit V1-S1): writes
 * scripts/sql/verify-v1-semantic-acceptance.sql.
 *
 * Same method as generate-semantic-final-sql.ts: every case is text run
 * through the PRODUCTION evidence_v1 producer; for contract dates and parties
 * the producer's span is tested (it must emit one, or the fixture tests
 * nothing); for NTE cases the producer's span is tested when it emits one AND
 * the pre-F-3 digits-only artifact is always tested, so the database rule is
 * qualified independently of the producer. Formal validity is asserted first.
 *
 * The 23 business texts of Codex's acceptance probe are included verbatim
 * (keys prefixed acc_), plus independent variants of each failure class and
 * executed-contract positive controls:
 *   SA1  complete monetary tokens (trailing "+")
 *   SA2  cross-page and planning-only operative context for the ceiling
 *   SA3  term-scoped and competing renewal ceilings
 *   SA4  cross-page and planning-only contract dates and parties
 *
 * Usage: npx vite-node --config vitest.config.ts scripts/gate3/generate-semantic-acceptance-sql.ts
 */
import { writeFileSync } from 'node:fs';
import { buildEvidenceV1 } from '@/lib/server/documentEvidencePipelineV1';

type Expect = 'verified' | 'withheld';
type Group = 'SA1' | 'SA2' | 'SA3' | 'SA4';
type Case = { group: Group; key: string; field: string; pages: string[]; expect: Expect; reason?: string };
const PRE_FIX_NTE_RE = new RegExp(
  /\b(?:not[\s\-]+(?:to[\s\-]+)?exceed|nte|maximum\s+(?:amount|contract|price))\b[\s\S]{0,120}?\$\s*([\d,]+(?:\.\d{1,2})?)/.source, 'id');

const TC = 'Total compensation under this Agreement shall not exceed';
const money = (key: string, amount: string, expect: Expect): Case =>
  ({ group: 'SA1', key, field: 'nte_amount', expect, pages: [`${TC} ${amount}.`] });
const nte = (group: Group, key: string, expect: Expect, ...pages: string[]): Case => ({ group, key, field: 'nte_amount', expect, pages });
const term = (key: string, field: string, expect: Expect, ...pages: string[]): Case => ({ group: 'SA4', key, field, expect, pages });

const CASES: readonly Case[] = [
  // ── Codex acceptance probe, verbatim ──
  nte('SA2', 'acc_pending_board_control', 'withheld', 'Contractor compensation under this agreement shall not exceed $410,000, pending the Board’s approval.'),
  nte('SA2', 'acc_condition_only_if_grant', 'withheld', 'Contractor compensation under this agreement shall not exceed $410,000 only if the grant funds are awarded.'),
  nte('SA2', 'acc_only_applies_when_board', 'withheld', 'Contractor compensation under this agreement shall not exceed $410,000. This cap applies only upon approval by the Board.'),
  nte('SA2', 'acc_cannot_apply_without_board', 'withheld', 'Contractor compensation under this agreement shall not exceed $410,000. The cap has no effect without a favorable vote of the Board.'),
  nte('SA2', 'acc_board_approval_crosspage_heading', 'withheld', 'Contractor compensation under this agreement shall not exceed $410,000.', 'CONDITIONS OF PAYMENT\nThis cap requires a favorable vote of the Board.'),
  nte('SA2', 'acc_deferred_funding_condition_no_cap', 'withheld', 'Contractor compensation under this agreement shall not exceed $410,000. The cap is void unless the City receives the expected grant.'),
  nte('SA2', 'acc_only_for_budgeting', 'withheld', 'Contractor compensation under this agreement shall not exceed $410,000. This amount is provided solely for budgeting and has no legal effect.'),
  nte('SA2', 'acc_digit_tail_control', 'withheld', 'Contractor compensation under this agreement shall not exceed $410 000.'),
  nte('SA2', 'acc_currency_tail_control', 'withheld', 'Contractor compensation under this agreement shall not exceed $410,000 BHD.'),
  nte('SA2', 'acc_duplicate_dot_control', 'withheld', 'Contractor compensation under this agreement shall not exceed $410,000.00.12.'),
  nte('SA2', 'acc_trailing_plus', 'withheld', 'Contractor compensation under this agreement shall not exceed $410,000+.'),
  nte('SA2', 'acc_phase_alternatives', 'withheld', 'Contractor compensation under this agreement shall not exceed $410,000. During renewal, the compensation cap is $510,000.'),
  nte('SA2', 'acc_executed_cap_control', 'verified', 'The parties executed this Agreement on January 11, 2026. Contractor compensation under this agreement shall not exceed $410,000.'),
  nte('SA2', 'acc_executed_amendment_control', 'verified', 'Contractor compensation under this agreement shall not exceed $410,000. Any increase in this amount must receive Board approval.'),
  nte('SA2', 'acc_executed_funding_control', 'verified', 'Contractor compensation under this agreement shall not exceed $410,000. Operational funding is covered by grant funds.'),
  term('acc_working_assumption_control', 'expiration_date', 'withheld', 'Expiration date: September 9, 2030. The date is a working assumption.'),
  term('acc_planning_calendar_only', 'expiration_date', 'withheld', 'PLANNING CALENDAR ONLY\nExpiration date: September 9, 2030.'),
  term('acc_date_no_effect_without_vote', 'expiration_date', 'withheld', 'Expiration date: September 9, 2030. The date has no effect without a favorable vote by Council.'),
  term('acc_date_previous_page_heading', 'expiration_date', 'withheld', 'ILLUSTRATIVE EXAMPLES ONLY', 'Expiration date: September 9, 2030.'),
  term('acc_party_discussion_control', 'contractor_name', 'withheld', 'FOR DISCUSSION ONLY\nContractor: Birch Field Services LLC'),
  term('acc_party_planning_only', 'contractor_name', 'withheld', 'PROCUREMENT PLANNING WORKSHEET\nContractor: Birch Field Services LLC'),
  term('acc_date_executed_control', 'expiration_date', 'verified', 'Expiration date: September 9, 2030. The parties approved the Agreement as written.'),
  term('acc_party_executed_control', 'contractor_name', 'verified', 'Contractor: Birch Field Services LLC'),
  // ── SA1 complete tokens ──
  money('plus_spaced', '$410,000 +', 'withheld'),
  money('plus_fullwidth', '$410,000\uff0b', 'withheld'),
  money('plus_decimal', '$410,000.00+', 'withheld'),
  money('control_plain_ceiling', '$410,000', 'verified'),
  money('control_decimal_ceiling', '$410,000.00', 'verified'),
  // ── SA2 operative context across pages, planning-only ──
  nte('SA2', 'vote_second_sentence_next_page', 'withheld', `${TC} $410,000. Payments are made monthly.`,
    'APPROVALS\nThe ceiling is effective only after a vote of the City Council.'),
  nte('SA2', 'vote_requires_council', 'withheld', `${TC} $410,000. This cap requires the Council to vote in favor.`),
  nte('SA2', 'budget_planning_heading', 'withheld', `BUDGET PLANNING ONLY\n${TC} $410,000.`),
  nte('SA2', 'prev_page_illustration_heading', 'withheld', 'FOR ILLUSTRATION ONLY', `${TC} $410,000.`),
  nte('SA2', 'control_next_page_payment_terms', 'verified', `${TC} $410,000.`,
    'PAYMENT TERMS\nInvoices are due within thirty days of receipt.'),
  nte('SA2', 'control_prev_page_section_heading', 'verified', 'SECTION 4 COMPENSATION', `${TC} $410,000.`),
  nte('SA2', 'control_council_voted_agreement', 'verified',
    `The City Council voted to approve this Agreement on January 11, 2026. ${TC} $410,000.`),
  nte('SA2', 'control_increase_requires_vote', 'verified', `${TC} $410,000. Any increase of this ceiling requires a vote of the Council.`),
  // ── SA3 term scope ──
  nte('SA3', 'initial_term_scoped', 'withheld', 'During the initial term, contractor compensation shall not exceed $410,000.'),
  nte('SA3', 'option_year_cap_differs', 'withheld', `${TC} $410,000. For each option year, the not-to-exceed amount is $120,000.`),
  nte('SA3', 'extension_cap_next_page', 'withheld', `${TC} $410,000.`,
    'EXTENSIONS\nIf the term is extended, compensation is capped at $460,000.'),
  nte('SA3', 'renewal_cap_previous_sentence', 'withheld', `During any renewal term the cap is $510,000. ${TC} $410,000.`),
  nte('SA3', 'control_renewal_same_amount', 'verified', `${TC} $410,000. During any renewal, the compensation cap remains $410,000.`),
  nte('SA3', 'control_term_of_agreement', 'verified', 'During the term of this Agreement, contractor compensation shall not exceed $410,000.'),
  nte('SA3', 'control_insurance_limit', 'verified',
    `${TC} $410,000. Contractor shall maintain general liability insurance with a limit of $1,000,000 per occurrence.`),
  nte('SA3', 'control_insurance_annual_aggregate', 'verified',
    `${TC} $410,000. Contractor shall carry an aggregate limit of $2,000,000 per year.`),
  // ── SA4 dates and parties ──
  term('date_prev_page_sample_schedule', 'expiration_date', 'withheld', 'SAMPLE SCHEDULE ONLY', 'Expiration date: September 9, 2030.'),
  term('date_planning_purposes_tail', 'expiration_date', 'withheld', 'Expiration date: September 9, 2030 (for planning purposes only).'),
  term('party_budget_planning_worksheet', 'contractor_name', 'withheld', 'BUDGET PLANNING WORKSHEET\nContractor: Birch Field Services LLC'),
  term('control_date_prev_page_signed', 'expiration_date', 'verified',
    'IN WITNESS WHEREOF the parties have signed this Agreement.', 'Expiration date: September 9, 2030.'),
  term('control_date_planning_services', 'expiration_date', 'verified',
    'Contractor shall provide transportation planning services. Expiration date: September 9, 2030.'),
  term('control_party_planning_name', 'contractor_name', 'verified', 'Contractor: Birch Field Planning Services LLC'),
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

const sql = `-- GENERATED by scripts/gate3/generate-semantic-acceptance-sql.ts (production evidence_v1 producer;
-- pre-F-3 NTE artifacts). V1 final authority acceptance (Codex acceptance audit V1-S1).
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
    RAISE NOTICE 'SA % %/% expect=% verified=% reason=%', v.grp, v.k, v.variant, v.expect, v_verified, v_reason;
  END LOOP;
  IF v_fail <> '' THEN RAISE EXCEPTION 'SEMANTIC ACCEPTANCE FAILED (% of % probes):%', v_bad, v_n, v_fail; END IF;
  RAISE NOTICE 'SA_SEMANTIC_ACCEPTANCE=PASS (% probes)', v_n;
END $$;
ROLLBACK;
`;
writeFileSync(process.argv.at(-1)?.endsWith('.sql') ? process.argv.at(-1)! : 'scripts/sql/verify-v1-semantic-acceptance.sql', sql, 'utf8');
console.log(producerSummary.join('\n'));
