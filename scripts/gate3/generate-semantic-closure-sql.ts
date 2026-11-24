/**
 * V1 final closure (Codex independent re-audit, Audit A: D-01, M-01, M-02,
 * M-03): writes scripts/sql/verify-gate3-semantic-closure.sql.
 *
 * Same method as generate-semantic-authority-remediation-sql.ts. Every case is
 * text run through the PRODUCTION evidence_v1 producer. For contract dates and
 * parties the producer's own span is tested (the producer must emit one, or the
 * fixture tests nothing). For NTE cases the producer's span is tested when it
 * emits one, AND the pre-F-3 digits-only artifact (the old NTE_RE) is always
 * tested, so the database rule is qualified independently of the producer.
 * Each probe asserts formal validity first, so a withholding is never a broken
 * fixture. A case may also pin the database withholding reason.
 *
 *   SC1  monetary token integrity (M-02): grouping, sign, currency, magnitude,
 *        unit and suffix boundaries; supported tokens still verify and scaled
 *        tokens stay unreplayable;
 *   SC2  conditional / nonbinding / component ceilings (M-01) withheld; bound
 *        operative ceilings verify;
 *   SC3  competing compensation ceilings (M-03) withhold; amounts bounding
 *        something else do not suppress a valid ceiling;
 *   SC4  inapplicable contract dates and parties (D-01) withheld; operative
 *        labelled values verify.
 *
 * Usage: npx vite-node --config vitest.config.ts scripts/gate3/generate-semantic-closure-sql.ts
 */
import { writeFileSync } from 'node:fs';
import { buildEvidenceV1 } from '@/lib/server/documentEvidencePipelineV1';

type Expect = 'verified' | 'withheld';
type Group = 'SC1' | 'SC2' | 'SC3' | 'SC4';
type Case = { group: Group; key: string; field: string; pages: string[]; expect: Expect; reason?: string };
const PRE_FIX_NTE_RE = new RegExp(
  /\b(?:not[\s\-]+(?:to[\s\-]+)?exceed|nte|maximum\s+(?:amount|contract|price))\b[\s\S]{0,120}?\$\s*([\d,]+(?:\.\d{1,2})?)/.source, 'id');

const TC = 'Total compensation under this Agreement shall not exceed';
const nte = (key: string, amount: string, expect: Expect, reason?: string): Case =>
  ({ group: 'SC1', key, field: 'nte_amount', expect, reason, pages: [`${TC} ${amount}.`] });

const CASES: Case[] = [
  // SC1: M-02 token integrity (Codex monetary-delimiter probe and probe.mjs).
  nte('group_space', '$500 000', 'withheld'),
  nte('group_nbsp', '$500 000', 'withheld'),
  nte('group_narrow_nbsp', '$500 000', 'withheld'),
  nte('group_thin_space', '$500 000', 'withheld'),
  nte('group_apostrophe', "$500'000", 'withheld'),
  nte('group_space_millions', '$1 500 000', 'withheld'),
  nte('sign_unicode_minus', '−$500,000', 'withheld'),
  nte('sign_hyphen_minus', '-$500,000', 'withheld'),
  nte('sign_accounting_parentheses', '($500,000)', 'withheld'),
  nte('currency_spaced_upper', 'CAD $500,000', 'withheld'),
  nte('currency_spaced_lower', 'cad $500,000', 'withheld'),
  nte('currency_spaced_name', 'euro $500,000', 'withheld'),
  nte('currency_attached_chf', 'chf$500,000', 'withheld'),
  nte('currency_attached_cad', 'cad$500,000', 'withheld'),
  nte('currency_suffix_sek', '$500,000 SEK', 'withheld'),
  nte('currency_usd_suffix_digit', '$500,000USD0', 'withheld'),
  nte('magnitude_spaced_T', '$1.5 T', 'withheld'),
  nte('magnitude_spaced_M', '$1.5 M', 'withheld'),
  nte('magnitude_attached_T', '$1.5T', 'withheld'),
  nte('unit_a_cubic_yard', '$500 a cubic yard', 'withheld'),
  nte('unit_slash', '$500/unit', 'withheld'),
  nte('unit_per_hour', '$25 per hour', 'withheld'),
  nte('malformed_grouping', '$10,00', 'withheld'),
  nte('truncated_cents', '$10.123', 'withheld'),
  nte('range_en_dash', '$10,000–$20,000 pending scope selection', 'withheld'),
  nte('percent', '$25%', 'withheld'),
  nte('scaled_million_word', '$1.5 million', 'withheld', 'claim_derived_value_unsupported'),
  nte('scaled_M', '$1.5M', 'withheld', 'claim_derived_value_unsupported'),
  nte('scaled_K', '$750K', 'withheld', 'claim_derived_value_unsupported'),
  nte('control_grouped', '$500,000', 'verified'),
  nte('control_plain', '$500000', 'verified'),
  nte('control_cents', '$500.00', 'verified'),
  nte('control_grouped_cents', '$1,500,000.00', 'verified'),
  nte('control_us_prefix', 'US$500,000', 'verified'),
  nte('control_usd_suffix', '$500,000 USD', 'verified'),
  nte('control_written_restatement', 'Five Hundred Thousand Dollars ($500,000)', 'verified'),
  // SC2: M-01 conditional, nonbinding and component ceilings.
  { group: 'SC2', key: 'conditional_board_signoff', field: 'nte_amount', expect: 'withheld', pages: [`${TC} $500,000 if the board signs off.`] },
  { group: 'SC2', key: 'next_sentence_effective_only_after', field: 'nte_amount', expect: 'withheld', pages: [`${TC} $500,000. This ceiling is effective only after the board signs.`] },
  { group: 'SC2', key: 'next_sentence_illustration_nonbinding', field: 'nte_amount', expect: 'withheld', pages: [`${TC} $500,000. This figure is for illustration only and is not binding.`] },
  { group: 'SC2', key: 'next_paragraph_illustration_nonbinding', field: 'nte_amount', expect: 'withheld', pages: [`${TC} $500,000.\n\nThis figure is for illustration only and is not binding.`] },
  { group: 'SC2', key: 'next_page_illustration_nonbinding', field: 'nte_amount', expect: 'withheld', pages: [`${TC} $500,000.`, 'This figure is for illustration only and is not binding.'] },
  { group: 'SC2', key: 'no_force_or_effect', field: 'nte_amount', expect: 'withheld', pages: [`${TC} $500,000, but this ceiling has no force or effect.`] },
  { group: 'SC2', key: 'estimate_only', field: 'nte_amount', expect: 'withheld', pages: [`${TC} $500,000, which is an estimate only.`] },
  { group: 'SC2', key: 'component_storage_charge', field: 'nte_amount', expect: 'withheld', pages: ['Compensation under this Agreement includes a storage charge not to exceed $50,000.'] },
  { group: 'SC2', key: 'component_fuel_surcharge', field: 'nte_amount', expect: 'withheld', pages: ['The compensation payable under this Agreement includes a fuel surcharge not to exceed $5,000.'] },
  { group: 'SC2', key: 'control_neenah_shape', field: 'nte_amount', expect: 'verified', pages: ['The payment obligation of the Owner under this Agreement shall not exceed $150,000 unless mutually agreed to in writing by both parties.'] },
  { group: 'SC2', key: 'control_total_compensation', field: 'nte_amount', expect: 'verified', pages: ['The total compensation under this Contract shall not exceed $2,000,000.'] },
  { group: 'SC2', key: 'control_maximum_contract_amount', field: 'nte_amount', expect: 'verified', pages: ['The maximum contract amount is $750,000.'] },
  { group: 'SC2', key: 'control_including_travel_and_expenses', field: 'nte_amount', expect: 'verified', pages: [`${TC} $500,000 including travel and expenses.`] },
  { group: 'SC2', key: 'control_unrelated_next_sentence', field: 'nte_amount', expect: 'verified', pages: [`${TC} $500,000. The Contractor shall submit invoices monthly.`] },
  { group: 'SC2', key: 'control_if_any', field: 'nte_amount', expect: 'verified', pages: [`${TC} $500,000, including reimbursable expenses, if any.`] },
  { group: 'SC2', key: 'control_numbered_paragraph_after', field: 'nte_amount', expect: 'verified', pages: ['The payment obligation of the Owner under this Agreement shall not exceed $150,000 unless mutually agreed to in writing by\nboth parties.\n3.2 If the Contractor fails to submit invoices, payment may be delayed.'] },
  // SC3: M-03 competing ceilings and availability.
  { group: 'SC3', key: 'conflict_limited_to', field: 'nte_amount', expect: 'withheld', pages: [`${TC} $500,000.`, 'The compensation under this Agreement is limited to $600,000.'] },
  { group: 'SC3', key: 'conflict_capped_including_expenses', field: 'nte_amount', expect: 'withheld', pages: [`${TC} $500,000.`, 'The contract sum is capped at $600,000 including all expenses.'] },
  { group: 'SC3', key: 'conflict_capped_at', field: 'nte_amount', expect: 'withheld', pages: [`${TC} $500,000.`, 'The contract sum is capped at $600,000.'] },
  { group: 'SC3', key: 'conflict_same_grammar', field: 'nte_amount', expect: 'withheld', pages: [`${TC} $500,000.`, `${TC} $600,000.`] },
  { group: 'SC3', key: 'conflict_owner_pays_no_more_than', field: 'nte_amount', expect: 'withheld', pages: [`${TC} $500,000.`, 'The Owner shall pay no more than $600,000.'] },
  { group: 'SC3', key: 'conflict_pronoun_subject', field: 'nte_amount', expect: 'withheld', pages: [`${TC} $500,000.`, 'It is capped at $600,000.'] },
  { group: 'SC3', key: 'conflict_bare_nte', field: 'nte_amount', expect: 'withheld', pages: [`${TC} $500,000.`, 'Not to exceed $600,000.'] },
  { group: 'SC3', key: 'conflict_section_reference_subject', field: 'nte_amount', expect: 'withheld', pages: [`${TC} $500,000.`, 'Under Sec. 4 it is capped at $600,000.'] },
  { group: 'SC3', key: 'available_equipment_rental_cap', field: 'nte_amount', expect: 'verified', pages: [`${TC} $500,000.`, 'Equipment rental is capped at $600,000.'] },
  { group: 'SC3', key: 'available_statutory_penalty_page_two', field: 'nte_amount', expect: 'verified', pages: [`${TC} $500,000.`, 'Separate statutory penalty not to exceed $10,000.'] },
  { group: 'SC3', key: 'available_bid_responses', field: 'nte_amount', expect: 'verified', pages: [`${TC} $500,000.`, 'Bid responses may propose compensation not to exceed $10,000.'] },
  { group: 'SC3', key: 'available_penalty_page_three', field: 'nte_amount', expect: 'verified', pages: [`${TC} $500,000.`, 'A general clause.', 'A civil penalty not to exceed $10,000.'] },
  { group: 'SC3', key: 'available_agreeing_repeat', field: 'nte_amount', expect: 'verified', pages: [`${TC} $500,000.`, 'In no event shall total payments under this Agreement exceed (NTE) $500,000.00.'] },
  // SC4: D-01 contract dates and parties.
  { group: 'SC4', key: 'd1_nonoperative_date', field: 'expiration_date', expect: 'withheld', pages: ['Expiration date: March 14, 2030 has no force or effect.'] },
  { group: 'SC4', key: 'd1_expiry_candidate', field: 'expiration_date', expect: 'withheld', pages: ['Candidate expiration date: March 14, 2030.'] },
  { group: 'SC4', key: 'd1_expiry_named_adjacent', field: 'expiration_date', expect: 'withheld', pages: ['Expiration date: March 14, 2030. The expiration date is for comparison only.'] },
  { group: 'SC4', key: 'd1_expiry_pagebreak', field: 'expiration_date', expect: 'withheld', pages: ['Expiration date: March 14, 2030.', 'This date is for comparison only.'] },
  { group: 'SC4', key: 'd1_expiry_disclaimer_split_line', field: 'expiration_date', expect: 'withheld', pages: ['Expiration date: March 14, 2030\nFor comparison only'] },
  { group: 'SC4', key: 'd1_hypothetical_scope_above', field: 'expiration_date', expect: 'withheld', pages: ['HYPOTHETICAL SCENARIO\nExpiration date: March 14, 2030.'] },
  { group: 'SC4', key: 'd1_owner_context_inapplicable', field: 'owner_name', expect: 'withheld', pages: ['Owner: City of Example\nThe City of Example is used for comparison only.'] },
  { group: 'SC4', key: 'd1_contractor_named_inapplicable', field: 'contractor_name', expect: 'withheld', pages: ['Contractor: Blue Example LLC\nThe contractor above was used for comparison only.'] },
  { group: 'SC4', key: 'd1_contractor_draft_role', field: 'contractor_name', expect: 'withheld', pages: ['Provisional Contractor: Blue Example LLC.'] },
  { group: 'SC4', key: 'd1_contractor_error_after', field: 'contractor_name', expect: 'withheld', pages: ['Contractor: Blue Example LLC\nPlease disregard the listed contractor.'] },
  { group: 'SC4', key: 'd1_same_line_null_and_void', field: 'expiration_date', expect: 'withheld', pages: ['Expiration date: March 14, 2030 is null and void.'] },
  { group: 'SC4', key: 'd1_effective_reference_only', field: 'term_start_date', expect: 'withheld', pages: ['Effective date: March 14, 2030. The effective date is provided for reference only.'] },
  { group: 'SC4', key: 'd1_expiration_negated', field: 'expiration_date', expect: 'withheld', pages: ['Expiration date: March 14, 2030 does not apply.'] },
  { group: 'SC4', key: 'control_expiration', field: 'expiration_date', expect: 'verified', pages: ['Expiration date: March 14, 2030.'] },
  { group: 'SC4', key: 'control_effective', field: 'term_start_date', expect: 'verified', pages: ['Effective date: March 14, 2030.'] },
  { group: 'SC4', key: 'control_effective_next_line', field: 'term_start_date', expect: 'verified', pages: ['Effective Date: January 1, 2026.\nThe Contractor shall perform the work.'] },
  { group: 'SC4', key: 'control_owner', field: 'owner_name', expect: 'verified', pages: ['Owner: City of Example\nContractor: Blue Example LLC'] },
  { group: 'SC4', key: 'control_contractor', field: 'contractor_name', expect: 'verified', pages: ['Contractor: Blue Example LLC\nOwner: City of Example'] },
  { group: 'SC4', key: 'control_heading_above', field: 'expiration_date', expect: 'verified', pages: ['ARTICLE 2 - TERM\nExpiration date: March 14, 2030.'] },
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

const sql = `-- GENERATED by scripts/gate3/generate-semantic-closure-sql.ts (production evidence_v1 producer;
-- pre-F-3 NTE artifacts). V1 final closure of the Codex re-audit (D-01, M-01, M-02, M-03).
-- Function-level replay of the A2 claim predicate; disposable databases only; rolls back.
\\set ON_ERROR_STOP 1
BEGIN;
CREATE TEMP TABLE sc (grp text, k text, variant text, expect text, reason text, snapshot jsonb, path jsonb, ref text, fact jsonb);
INSERT INTO sc VALUES
${rows};
DO $$
DECLARE v record; v_formal boolean; v_verified boolean; v_reason text; v_fail text := ''; v_n integer := 0; v_bad integer := 0;
BEGIN
  FOR v IN SELECT * FROM sc ORDER BY grp, k, variant LOOP
    v_formal := coalesce(extraction_authority_private.a2_claim_span_proves_formal(v.snapshot, v.path, v.ref, v.fact), false);
    v_verified := coalesce(extraction_authority_private.a2_claim_span_proves(v.snapshot, v.path, v.ref, v.fact), false);
    v_reason := extraction_authority_private.a2_contract_claim_withholding(v.snapshot, v.path, v.ref, v.fact);
    IF NOT v_formal THEN
      -- A prefix artifact of an incomplete token may not even replay; it is then withheld by the formal proof.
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
    RAISE NOTICE 'SC % %/% expect=% verified=% reason=%', v.grp, v.k, v.variant, v.expect, v_verified, v_reason;
  END LOOP;
  IF v_fail <> '' THEN RAISE EXCEPTION 'SEMANTIC CLOSURE FAILED (% of % probes):%', v_bad, v_n, v_fail; END IF;
  RAISE NOTICE 'SC_SEMANTIC_CLOSURE=PASS (% probes)', v_n;
END $$;
ROLLBACK;
`;
writeFileSync('scripts/sql/verify-gate3-semantic-closure.sql', sql, 'utf8');
console.log(producerSummary.join('\n'));
console.log(`${probes.length} probes from ${CASES.length} cases`);
