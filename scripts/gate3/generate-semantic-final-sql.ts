/**
 * V1 final authority closure (Codex final re-audit, M-01, D-01, M-02, M-03):
 * writes scripts/sql/verify-gate3-semantic-final.sql.
 *
 * Same method as generate-semantic-closure-sql.ts: every case is text run
 * through the PRODUCTION evidence_v1 producer; for contract dates and parties
 * the producer's span is tested (it must emit one, or the fixture tests
 * nothing); for NTE cases the producer's span is tested when it emits one AND
 * the pre-F-3 digits-only artifact is always tested, so the database rule is
 * qualified independently of the producer. Formal validity is asserted first.
 *
 * The 36 inputs of Codex's new-variants probe are included verbatim (keys
 * prefixed codex_), plus further variants of each failure class and positive
 * controls, so the classes are closed and not only the strings:
 *   SF1  complete monetary tokens (M-02)
 *   SF2  conditional / nonbinding / approval-dependent ceilings (M-01)
 *   SF3  competing or unresolved ceiling scope (M-03)
 *   SF4  nonbinding contract dates and parties (D-01)
 *
 * Usage: npx vite-node --config vitest.config.ts scripts/gate3/generate-semantic-final-sql.ts
 */
import { writeFileSync } from 'node:fs';
import { buildEvidenceV1 } from '@/lib/server/documentEvidencePipelineV1';

type Expect = 'verified' | 'withheld';
type Group = 'SF1' | 'SF2' | 'SF3' | 'SF4';
type Case = { group: Group; key: string; field: string; pages: string[]; expect: Expect; reason?: string };
const PRE_FIX_NTE_RE = new RegExp(
  /\b(?:not[\s\-]+(?:to[\s\-]+)?exceed|nte|maximum\s+(?:amount|contract|price))\b[\s\S]{0,120}?\$\s*([\d,]+(?:\.\d{1,2})?)/.source, 'id');

const TC = 'Total compensation under this Agreement shall not exceed';
const money = (key: string, amount: string, expect: Expect): Case =>
  ({ group: 'SF1', key, field: 'nte_amount', expect, pages: [`${TC} ${amount}.`] });
const nte = (group: Group, key: string, expect: Expect, ...pages: string[]): Case => ({ group, key, field: 'nte_amount', expect, pages });
const term = (key: string, field: string, expect: Expect, ...pages: string[]): Case => ({ group: 'SF4', key, field, expect, pages });

const CASES: Case[] = [
  // ── SF1 M-02: the complete token, or nothing ──
  money('codex_currency_unknown_aed_before', 'AED $500,000', 'withheld'),
  money('codex_currency_unknown_aed_after', '$500,000 AED', 'withheld'),
  money('codex_currency_unknown_thb_after', '$500,000 THB', 'withheld'),
  money('codex_currency_usd_after', '$500,000 USD', 'verified'),
  money('codex_currency_positive_control', 'US$500,000', 'verified'),
  money('codex_currency_sign_space', '− $500,000', 'withheld'),
  money('codex_currency_sign_trailing', '$500,000−', 'withheld'),
  money('codex_currency_fraction_ocr', '$500,000 00', 'withheld'),
  money('codex_currency_four_position', '$50 0000', 'withheld'),
  money('currency_iso_code_before', 'NGN $500,000', 'withheld'),
  money('currency_iso_code_after', '$500,000 BHD', 'withheld'),
  money('control_caps_word_after', '$500,000 FOR ALL WORK', 'verified'),
  money('currency_jpy_before', 'JPY $500,000', 'withheld'),
  money('sign_spaced_hyphen', '- $500,000', 'withheld'),
  money('sign_trailing_hyphen', '$500,000-', 'withheld'),
  money('group_space_single_digit', '$500,000 0', 'withheld'),
  money('group_space_short', '$500 0', 'withheld'),
  money('group_misplaced_comma', '$5 00,000', 'withheld'),
  money('control_plain_grouped', '$750,000', 'verified'),
  money('control_cents', '$500,000.00', 'verified'),
  // ── SF2 M-01: an approval-dependent, conditional or discussion ceiling ──
  nte('SF2', 'codex_board_approval_forward', 'withheld', `Board approval is required before the cap becomes effective. ${TC} $500,000.`),
  nte('SF2', 'codex_board_approval_next', 'withheld', `${TC} $500,000. Council approval is required for this ceiling to take effect.`),
  nte('SF2', 'codex_board_approval_colon', 'withheld', `Subject to Board approval: ${TC} $500,000.`),
  nte('SF2', 'codex_board_first_in_clause', 'withheld', 'When the Board has approved this agreement, total compensation under this Agreement shall not exceed $500,000.'),
  nte('SF2', 'codex_board_unless_approval', 'withheld', `${TC} $500,000 unless the Board requires approval.`),
  nte('SF2', 'codex_cap_post_heading_dep_next', 'withheld', `${TC} $500,000.`, 'FINANCIAL TERMS\nThis ceiling is only effective following approval by Council.'),
  nte('SF2', 'codex_cap_discussion', 'withheld', `DISCUSSION ONLY\n${TC} $500,000.`),
  nte('SF2', 'codex_cap_two_sentences_later', 'withheld', `${TC} $500,000. The terms above cover the full scope. This ceiling is for discussion purposes only.`),
  nte('SF2', 'codex_cap_prefix_discussion', 'withheld', `For discussion purposes only: ${TC} $500,000.`),
  nte('SF2', 'codex_board_confirm_prefix', 'withheld', 'If the Board approves the draft budget, total compensation under this Agreement shall not exceed $500,000.'),
  nte('SF2', 'codex_board_unless', 'withheld', `${TC} $500,000 unless the Board rejects the proposed terms.`),
  nte('SF2', 'written_authorization_lead', 'withheld', `Subject to written authorization by the Owner, total compensation under this Agreement shall not exceed $500,000.`),
  nte('SF2', 'future_execution_lead', 'withheld', 'Upon future execution of this Agreement, total compensation under this Agreement shall not exceed $500,000.'),
  nte('SF2', 'amendment_execution_next', 'withheld', `${TC} $500,000. This ceiling takes effect upon execution of Amendment No. 2.`),
  nte('SF2', 'pending_council_approval_tail', 'withheld', `${TC} $500,000, pending Council approval.`),
  nte('SF2', 'amendment_approval_next', 'withheld', `${TC} $500,000. The ceiling requires approval of the amendment by Council.`),
  nte('SF2', 'tentative_heading', 'withheld', `TENTATIVE TERMS\n${TC} $500,000.`),
  nte('SF2', 'control_increase_requires_approval', 'verified', `${TC} $500,000. Any increase of this ceiling requires Council approval.`),
  nte('SF2', 'control_agreement_approved_before', 'verified', `This Agreement was approved by the City Council on March 1, 2026. ${TC} $500,000.`),
  nte('SF2', 'control_unrelated_next', 'verified', `${TC} $500,000. The Contractor shall submit invoices monthly.`),
  nte('SF2', 'control_unless_mutually_agreed', 'verified', 'The payment obligation of the Owner under this Agreement shall not exceed $150,000 unless mutually agreed to in writing by both parties.'),
  nte('SF2', 'control_heading_compensation', 'verified', `ARTICLE 4 - COMPENSATION\n${TC} $500,000.`),
  // ── SF3 M-03: competing or unresolved ceiling scope ──
  nte('SF3', 'codex_currency_then', 'withheld', `${TC} $500,000 in year 1, or $750,000 in year 2.`),
  nte('SF3', 'codex_alt_amount_grammar', 'withheld', `${TC} $500,000.`, 'Under this Agreement the maximum payable is $700,000.'),
  nte('SF3', 'maximum_amount_payable', 'withheld', `${TC} $500,000.`, 'The maximum amount payable under this Agreement is $700,000.'),
  nte('SF3', 'alternative_and_amount', 'withheld', `${TC} $500,000 and $650,000 for the extended term.`),
  nte('SF3', 'control_same_maximum_payable', 'verified', `${TC} $500,000.`, 'The maximum payable under this Agreement is $500,000.'),
  nte('SF3', 'control_equipment_rental_cap', 'verified', `${TC} $500,000.`, 'Equipment rental is capped at $600,000.'),
  // ── SF4 D-01: nonbinding contract dates and parties ──
  term('codex_date_estimate_after', 'expiration_date', 'withheld', 'Expiration date: March 14, 2030 (working assumption).'),
  term('codex_date_plan_display', 'expiration_date', 'withheld', 'Expiration date: March 14, 2030. Timing shown is approximate.'),
  term('codex_date_consent', 'expiration_date', 'withheld', 'Expiration date: March 14, 2030. Effect of the date requires Council approval.'),
  term('codex_d1_format_discussion', 'expiration_date', 'withheld', 'EXPIRATION DATE — DISCUSSION ONLY\nExpiration date: March 14, 2030.'),
  term('codex_d1_owner_discussion', 'owner_name', 'withheld', 'LIST OF POSSIBLE PARTIES\nOwner: City of Example'),
  term('date_tentative_tail', 'expiration_date', 'withheld', 'Expiration date: March 14, 2030 (tentative).'),
  term('date_draft_schedule_heading', 'expiration_date', 'withheld', 'DRAFT SCHEDULE\nExpiration date: March 14, 2030.'),
  term('date_illustrative_next', 'expiration_date', 'withheld', 'Expiration date: March 14, 2030. This date is an illustrative example.'),
  term('date_proposed_tail', 'term_start_date', 'withheld', 'Effective date: January 1, 2026 (proposed).'),
  term('date_subject_to_approval_next', 'expiration_date', 'withheld', 'Expiration date: March 14, 2030. The date is subject to Board approval.'),
  term('party_potential_heading', 'contractor_name', 'withheld', 'POTENTIAL CONTRACTORS\nContractor: Blue Example LLC'),
  term('control_expiration', 'expiration_date', 'verified', 'Expiration date: March 14, 2030.'),
  term('control_extension_requires_approval', 'expiration_date', 'verified', 'Expiration date: March 14, 2030. Any extension of this date requires Council approval.'),
  term('control_agreement_approved_next', 'term_start_date', 'verified', 'Effective Date: January 1, 2026.\nThis Agreement was approved by Council on December 15, 2025.'),
  term('control_article_heading', 'expiration_date', 'verified', 'ARTICLE 2 - TERM\nExpiration date: March 14, 2030.'),
  term('control_owner', 'owner_name', 'verified', 'Owner: City of Example\nContractor: Blue Example LLC'),
  term('control_contractor', 'contractor_name', 'verified', 'Contractor: Blue Example LLC\nOwner: City of Example'),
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

const sql = `-- GENERATED by scripts/gate3/generate-semantic-final-sql.ts (production evidence_v1 producer;
-- pre-F-3 NTE artifacts). V1 final authority closure of the Codex final re-audit (M-01, D-01, M-02, M-03).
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
    RAISE NOTICE 'SF % %/% expect=% verified=% reason=%', v.grp, v.k, v.variant, v.expect, v_verified, v_reason;
  END LOOP;
  IF v_fail <> '' THEN RAISE EXCEPTION 'SEMANTIC FINAL CLOSURE FAILED (% of % probes):%', v_bad, v_n, v_fail; END IF;
  RAISE NOTICE 'SF_SEMANTIC_FINAL_CLOSURE=PASS (% probes)', v_n;
END $$;
ROLLBACK;
`;
writeFileSync('scripts/sql/verify-gate3-semantic-final.sql', sql, 'utf8');
console.log(producerSummary.join('\n'));
