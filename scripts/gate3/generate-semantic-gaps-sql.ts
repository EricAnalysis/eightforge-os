/**
 * V1 remaining acceptance gaps (Codex corrected acceptance, 2026-11-25):
 * writes scripts/sql/verify-v1-semantic-gaps.sql.
 *
 * Same method as generate-semantic-acceptance-sql.ts (production producer
 * spans; the pre-F-3 digits-only artifact for every NTE case, so the database
 * rule is qualified even when the producer emits no candidate). Codex's 11 new
 * independent texts are included verbatim (keys prefixed gap_), plus further
 * variants and executed-contract positive controls:
 *   SG1  complete monetary tokens (tolerance bands)
 *   SG2  operative context: wrapped lines, previous page, anywhere in the document
 *   SG3  term scope: competing renewal / option-year caps anywhere
 *   SG4  dates and parties: planning-only, wrapped assumptions, capital-planning controls
 *
 * Usage: npx vite-node --config vitest.config.ts scripts/gate3/generate-semantic-gaps-sql.ts
 */
import { writeFileSync } from 'node:fs';
import { buildEvidenceV1 } from '@/lib/server/documentEvidencePipelineV1';

type Expect = 'verified' | 'withheld';
type Group = 'SG1' | 'SG2' | 'SG3' | 'SG4';
type Case = { group: Group; key: string; field: string; pages: string[]; expect: Expect; reason?: string };
const PRE_FIX_NTE_RE = new RegExp(
  /\b(?:not[\s\-]+(?:to[\s\-]+)?exceed|nte|maximum\s+(?:amount|contract|price))\b[\s\S]{0,120}?\$\s*([\d,]+(?:\.\d{1,2})?)/.source, 'id');

const TC = 'Total compensation under this Agreement shall not exceed';
const money = (key: string, amount: string, expect: Expect): Case =>
  ({ group: 'SG1', key, field: 'nte_amount', expect, pages: [`${TC} ${amount}.`] });
const nte = (group: Group, key: string, expect: Expect, ...pages: string[]): Case => ({ group, key, field: 'nte_amount', expect, pages });
const term = (key: string, field: string, expect: Expect, ...pages: string[]): Case => ({ group: 'SG4', key, field, expect, pages });

const CASES: readonly Case[] = [
  // ── Codex corrected acceptance probe, verbatim ──
  nte('SG2', 'gap_wrapped_board_condition_next_page', 'withheld', `${TC} $410,000.`, 'CONDITIONS OF PAYMENT\nThis cap requires a favorable vote of the Board\nbefore it becomes enforceable.'),
  nte('SG2', 'gap_preceding_page_approval', 'withheld', 'The cap below requires the City Council to vote in favor.', `${TC} $410,000.`),
  nte('SG2', 'gap_three_page_board_condition', 'withheld', `${TC} $410,000. Invoices shall be submitted monthly.`, 'City staff shall review invoices.', 'This cap requires a favorable vote of the Board.'),
  nte('SG2', 'gap_supplemental_renewal_cap', 'withheld', `${TC} $410,000. Monthly invoices are required. The City shall process them in thirty days.`, 'OPTION YEARS\nFor each option year, the compensation cap is $510,000.'),
  nte('SG2', 'gap_trailing_plus_minus', 'withheld', `${TC} $410,000 ± $8,000.`),
  nte('SG2', 'gap_fullwidth_plus_parity', 'withheld', `${TC} $410,000 ＋.`),
  nte('SG2', 'gap_legal_ceiling_signed_not_modified', 'verified', `${TC} $410,000. The Board voted to approve the terms of the finalized agreement.`),
  term('gap_executed_capital_planning_title', 'expiration_date', 'verified', 'EXECUTED AGREEMENT FOR CAPITAL PLANNING SERVICES\nExpiration date: September 9, 2030.'),
  term('gap_executed_planning_case_party', 'contractor_name', 'verified', 'Contractor: Birch Field Capital Planning LLC'),
  term('gap_contractor_budget_worksheet', 'contractor_name', 'withheld', 'BUDGET WORKSHEET FOR PROCUREMENT PURPOSES ONLY\nContractor: Birch Field Services LLC'),
  term('gap_date_working_assumption_wrapped', 'expiration_date', 'withheld', 'Expiration date: September 9, 2030. This date is a working\nassumption for the procurement calendar.'),
  // ── SG1 tolerance bands ──
  money('tolerance_slash', '$410,000 +/- $8,000', 'withheld'),
  money('tolerance_words', '$410,000 plus or minus $8,000', 'withheld'),
  money('control_plain', '$410,000', 'verified'),
  // ── SG2 operative context ──
  nte('SG2', 'wrapped_council_condition_same_page', 'withheld',
    `${TC} $410,000. This ceiling is subject\nto approval by the City Council.`),
  nte('SG2', 'previous_page_board_condition', 'withheld',
    'This ceiling takes effect only upon a vote of the Board of Supervisors.', `${TC} $410,000.`),
  nte('SG2', 'distant_condition_fourth_page', 'withheld', `${TC} $410,000.`, 'Scope of services is listed in Exhibit A.',
    'Invoices are due monthly.', 'The cap stated above requires approval by the City Council before it becomes enforceable.'),
  nte('SG2', 'control_distant_agreement_approval', 'verified', `${TC} $410,000.`,
    'The Board approved the Agreement on May 1, 2026.'),
  nte('SG2', 'control_distant_change_mechanism', 'verified', `${TC} $410,000.`,
    'Invoices are due monthly.', 'Any change to this amount requires Board approval.'),
  nte('SG2', 'control_capital_planning_scope', 'verified', `${TC} $410,000 for capital planning services.`),
  // ── SG3 term scope anywhere in the document ──
  nte('SG3', 'option_year_cap_far_away', 'withheld', `${TC} $410,000.`, 'Invoices are due monthly.',
    'The City shall pay within thirty days.', 'OPTION PERIODS\nDuring each option year the cap is $450,000.'),
  nte('SG3', 'renewal_cap_previous_page', 'withheld', 'If the Agreement is renewed, compensation is capped at $500,000.',
    `${TC} $410,000.`),
  nte('SG3', 'control_renewal_same_amount_far', 'verified', `${TC} $410,000.`, 'Invoices are due monthly.',
    'During any renewal the cap remains $410,000.'),
  nte('SG3', 'control_insurance_per_year_far', 'verified', `${TC} $410,000.`,
    'Contractor shall carry an aggregate limit of $2,000,000 per year.'),
  // ── SG4 dates and parties ──
  term('date_planning_purposes_sentence', 'expiration_date', 'withheld',
    'Expiration date: September 9, 2030. This date is shown for planning purposes only.'),
  term('date_purposes_only_heading', 'expiration_date', 'withheld', 'FOR REFERENCE PURPOSES ONLY\nExpiration date: September 9, 2030.'),
  term('party_procurement_worksheet', 'contractor_name', 'withheld', 'PROCUREMENT WORKSHEET\nContractor: Birch Field Services LLC'),
  term('control_date_capital_planning_heading', 'expiration_date', 'verified',
    'AGREEMENT FOR CAPITAL PLANNING SERVICES\nExpiration date: September 9, 2030.'),
  term('control_date_wrapped_operative', 'expiration_date', 'verified',
    'Expiration date: September 9, 2030. This date was agreed by\nboth parties at execution.'),
  term('control_party_planning_department', 'owner_name', 'verified', 'Owner: City of Example Planning Department'),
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

const sql = `-- GENERATED by scripts/gate3/generate-semantic-gaps-sql.ts (production evidence_v1 producer;
-- pre-F-3 NTE artifacts). V1 remaining acceptance gaps (Codex corrected acceptance).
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
    RAISE NOTICE 'SG % %/% expect=% verified=% reason=%', v.grp, v.k, v.variant, v.expect, v_verified, v_reason;
  END LOOP;
  IF v_fail <> '' THEN RAISE EXCEPTION 'SEMANTIC GAPS FAILED (% of % probes):%', v_bad, v_n, v_fail; END IF;
  RAISE NOTICE 'SG_SEMANTIC_GAPS=PASS (% probes)', v_n;
END $$;
ROLLBACK;
`;
writeFileSync(process.argv.at(-1)?.endsWith('.sql') ? process.argv.at(-1)! : 'scripts/sql/verify-v1-semantic-gaps.sql', sql, 'utf8');
console.log(producerSummary.join('\n'));
