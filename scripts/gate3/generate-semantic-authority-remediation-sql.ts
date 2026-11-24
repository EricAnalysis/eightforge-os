/**
 * V1 authority remediation (Codex audit D-01, M-01, M-02, M-03): writes
 * scripts/sql/verify-gate3-semantic-authority-remediation.sql.
 *
 * Every case is text run through the PRODUCTION evidence_v1 producer. For
 * contract dates and parties the producer's own span is tested. For NTE cases
 * the producer's span is tested when it emits one, AND the pre-F-3 digits-only
 * artifact (the old NTE_RE) is always tested, so the database defense is
 * qualified independently of the producer. Each case asserts the span is
 * formally valid first, so a withholding is never a broken fixture.
 *
 *   SR1  nonbinding / inapplicable contract dates and party roles withheld;
 *        operative labelled values still verify;
 *   SR2  NTE amounts not bound to the agreement's compensation (other clause,
 *        following qualification, abbreviation sentence breaks, deposits,
 *        historical, estimated, penalties, limits) withheld; bound ceilings
 *        verify;
 *   SR3  incomplete monetary tokens (lowercase foreign marker, unknown
 *        attached suffix, ranges) withheld;
 *   SR4  competing eligible ceilings (including other grammars) withhold;
 *        ineligible amounts elsewhere (a statutory penalty) do not suppress a
 *        valid ceiling.
 *
 * Usage: npx vite-node --config vitest.config.ts scripts/gate3/generate-semantic-authority-remediation-sql.ts
 */
import { writeFileSync } from 'node:fs';
import { buildEvidenceV1 } from '@/lib/server/documentEvidencePipelineV1';

type Expect = 'verified' | 'withheld';
type Case = { key: string; field: string; pages: string[]; expect: Expect; group: 'SR1' | 'SR2' | 'SR3' | 'SR4' };
const PRE_FIX_NTE_RE = new RegExp(
  /\b(?:not[\s\-]+(?:to[\s\-]+)?exceed|nte|maximum\s+(?:amount|contract|price))\b[\s\S]{0,120}?\$\s*([\d,]+(?:\.\d{1,2})?)/.source, 'id');

const CASES: Case[] = [
  // SR1: D-01 (Codex probes first) and controls.
  { group: 'SR1', key: 'expiration_negated', field: 'expiration_date', expect: 'withheld', pages: ['Expiration date: March 14, 2030 does not apply.'] },
  { group: 'SR1', key: 'expiration_proposed', field: 'expiration_date', expect: 'withheld', pages: ['Proposed expiration date: March 14, 2030. This date is subject to council approval.'] },
  { group: 'SR1', key: 'expiration_prior', field: 'expiration_date', expect: 'withheld', pages: ['Previous expiration date: March 14, 2029.'] },
  { group: 'SR1', key: 'contractor_comparison', field: 'contractor_name', expect: 'withheld', pages: ['Contractor: Blue Example LLC\nThis is the bidder listed for comparison only.'] },
  { group: 'SR1', key: 'owner_tentative', field: 'owner_name', expect: 'withheld', pages: ['Tentative Owner: City of Example\nThis differs from the actual owner.'] },
  { group: 'SR1', key: 'owner_former', field: 'owner_name', expect: 'withheld', pages: ['Former Owner: City of Example'] },
  { group: 'SR1', key: 'effective_proposed', field: 'term_start_date', expect: 'withheld', pages: ['Proposed effective date: January 1, 2026, pending council approval.'] },
  { group: 'SR1', key: 'expiration_control', field: 'expiration_date', expect: 'verified', pages: ['Expiration date: March 14, 2030.'] },
  { group: 'SR1', key: 'effective_control', field: 'term_start_date', expect: 'verified', pages: ['Effective Date: January 1, 2026.\nThe Contractor shall perform the work.'] },
  { group: 'SR1', key: 'owner_control', field: 'owner_name', expect: 'verified', pages: ['Owner: City of Example\nContractor: Blue Example LLC'] },
  { group: 'SR1', key: 'contractor_control', field: 'contractor_name', expect: 'verified', pages: ['Contractor: Blue Example LLC\nOwner: City of Example'] },
  // SR2: M-01 (Codex probes) plus the required financial roles.
  { group: 'SR2', key: 'unrelated_subject', field: 'nte_amount', expect: 'withheld', pages: ['This Agreement sets compensation separately, and security deposits shall not exceed $50,000.'] },
  { group: 'SR2', key: 'proposed_after', field: 'nte_amount', expect: 'withheld', pages: ['Total compensation under this Agreement shall not exceed $500,000, if the proposed amendment is approved.'] },
  { group: 'SR2', key: 'proposed_scope', field: 'nte_amount', expect: 'withheld', pages: ['The quoted maximum contract price is not to exceed $500,000, subject to Board approval.'] },
  { group: 'SR2', key: 'penalty_abbreviation', field: 'nte_amount', expect: 'withheld', pages: ['Civil penalties under Sec. 4 include a payment under this Agreement not to exceed $10,000.'] },
  { group: 'SR2', key: 'statutory_penalty', field: 'nte_amount', expect: 'withheld', pages: ['A CIVIL PENALTY NOT TO EXCEED $10,000.00.'] },
  { group: 'SR2', key: 'insurance_limit', field: 'nte_amount', expect: 'withheld', pages: ['Insurance coverage under this Agreement shall not exceed $5,000,000.00.'] },
  { group: 'SR2', key: 'deductible', field: 'nte_amount', expect: 'withheld', pages: ['The Agreement requires insurance with a deductible not to exceed $25,000.00.'] },
  { group: 'SR2', key: 'retainage', field: 'nte_amount', expect: 'withheld', pages: ['Retainage held under this Contract shall not exceed $50,000.'] },
  { group: 'SR2', key: 'task_order_cap', field: 'nte_amount', expect: 'withheld', pages: ['The compensation for each task order under this Contract shall not exceed $120,000.'] },
  { group: 'SR2', key: 'per_day_limit', field: 'nte_amount', expect: 'withheld', pages: ['Compensation under this Agreement shall not exceed $2,000 per day.'] },
  { group: 'SR2', key: 'nonbinding_estimate', field: 'nte_amount', expect: 'withheld', pages: ['The estimated total compensation under this Agreement shall not exceed $750,000.'] },
  { group: 'SR2', key: 'historical_amount', field: 'nte_amount', expect: 'withheld', pages: ['The prior total compensation under the Agreement was not to exceed $100,000.'] },
  { group: 'SR2', key: 'security_deposit', field: 'nte_amount', expect: 'withheld', pages: ['The security deposit under this Agreement shall not exceed $40,000.'] },
  { group: 'SR2', key: 'ceiling_neenah_shape', field: 'nte_amount', expect: 'verified', pages: ['The payment obligation of the Owner under this Agreement shall not exceed $150,000 unless mutually agreed to in writing by both parties.'] },
  { group: 'SR2', key: 'ceiling_total_compensation', field: 'nte_amount', expect: 'verified', pages: ['The total compensation under this Contract shall not exceed $2,000,000.'] },
  { group: 'SR2', key: 'ceiling_scope_after', field: 'nte_amount', expect: 'verified', pages: ["Contractor's compensation shall not exceed $500,000 under this Agreement."] },
  { group: 'SR2', key: 'ceiling_maximum_contract_amount', field: 'nte_amount', expect: 'verified', pages: ['The maximum contract amount is $750,000.'] },
  { group: 'SR2', key: 'ceiling_after_comma', field: 'nte_amount', expect: 'verified', pages: ['In consideration of the services, the total compensation under this Agreement shall not exceed $900,000.'] },
  // SR3: M-02 incomplete monetary tokens.
  { group: 'SR3', key: 'currency_lowercase', field: 'nte_amount', expect: 'withheld', pages: ['Total compensation under this Agreement shall not exceed cad$500,000.'] },
  { group: 'SR3', key: 'unknown_suffix_T', field: 'nte_amount', expect: 'withheld', pages: ['Total compensation under this Agreement shall not exceed $1.5T.'] },
  { group: 'SR3', key: 'range_en_dash', field: 'nte_amount', expect: 'withheld', pages: ['Total compensation under this Agreement shall not exceed $10,000–$20,000 pending scope selection.'] },
  { group: 'SR3', key: 'range_to', field: 'nte_amount', expect: 'withheld', pages: ['Total compensation under this Agreement shall not exceed $10,000 to $20,000.'] },
  { group: 'SR3', key: 'range_between', field: 'nte_amount', expect: 'withheld', pages: ['Total compensation under this Agreement shall not exceed between $10,000 and $20,000.'] },
  // SR4: M-02 / M-03 conflicts.
  { group: 'SR4', key: 'conflict_alt_grammar', field: 'nte_amount', expect: 'withheld', pages: ['Total compensation under this Agreement shall not exceed $500,000.', 'The contract sum is capped at $600,000.'] },
  { group: 'SR4', key: 'conflicting_amendment', field: 'nte_amount', expect: 'withheld', pages: ['Total compensation under this Agreement shall not exceed $500,000.', 'As amended, total compensation under this Agreement shall not exceed $600,000.'] },
  { group: 'SR4', key: 'penalty_elsewhere_does_not_suppress', field: 'nte_amount', expect: 'verified', pages: ['Total compensation under this Agreement shall not exceed $500,000.', 'A general clause.', 'A civil penalty not to exceed $10,000.'] },
  { group: 'SR4', key: 'agreeing_repeat', field: 'nte_amount', expect: 'verified', pages: ['Total compensation under this Agreement shall not exceed $500,000.', 'In no event shall total payments under this Agreement exceed (NTE) $500,000.00.'] },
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
for (const c of CASES) {
  const ev = buildEvidenceV1({ documentTypeHint: 'contract', pageText: pagesOf(c.pages) });
  const path = ['extraction', 'evidence_v1', 'structured_fields', c.field];
  const span = (ev.claim_spans ?? []).find((s) => s.source_path.join('/') === path.join('/')) as { id: string } | undefined;
  const value = (ev.structured_fields as Record<string, unknown>)[c.field];
  producerSummary.push(`${c.key}: producer ${span ? `span value=${JSON.stringify(value)}` : 'no proof'}`);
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
const s = (v: string) => `'${v.replace(/'/g, "''")}'`;
const rows = probes.map(({ c, probe }) =>
  `  (${s(c.group)}, ${s(c.key)}, ${s(probe.variant)}, ${s(c.expect)}, ${q(probe.snapshot)}, ${q(probe.path)}, ${s(probe.ref)}, ${q(probe.fact)})`).join(',\n');

const sql = `-- GENERATED by scripts/gate3/generate-semantic-authority-remediation-sql.ts (production evidence_v1
-- producer; pre-F-3 NTE artifacts). V1 authority remediation (D-01, M-01, M-02, M-03).
-- Function-level replay of the A2 claim predicate; disposable databases only; rolls back.
\\set ON_ERROR_STOP 1
BEGIN;
CREATE TEMP TABLE sr (grp text, k text, variant text, expect text, snapshot jsonb, path jsonb, ref text, fact jsonb);
INSERT INTO sr VALUES
${rows};
DO $$
DECLARE v record; v_formal boolean; v_verified boolean; v_reason text; v_fail text := ''; v_n integer := 0;
  v_counts jsonb := '{}'::jsonb;
BEGIN
  FOR v IN SELECT * FROM sr ORDER BY grp, k, variant LOOP
    v_formal := coalesce(extraction_authority_private.a2_claim_span_proves_formal(v.snapshot, v.path, v.ref, v.fact), false);
    v_verified := coalesce(extraction_authority_private.a2_claim_span_proves(v.snapshot, v.path, v.ref, v.fact), false);
    v_reason := extraction_authority_private.a2_contract_claim_withholding(v.snapshot, v.path, v.ref, v.fact);
    IF NOT v_formal THEN
      -- A prefix artifact of an incomplete token may not even replay; it is then withheld by the formal proof.
      IF v.expect = 'verified' OR v.variant = 'producer' THEN v_fail := v_fail || format(' %s/%s(not formally valid)', v.k, v.variant); END IF;
    ELSIF (v.expect = 'verified') IS DISTINCT FROM v_verified THEN
      v_fail := v_fail || format(' %s/%s(expected %s, verified=%s reason=%s)', v.k, v.variant, v.expect, v_verified, v_reason);
    END IF;
    v_n := v_n + 1;
    RAISE NOTICE 'SR % %/% expect=% verified=% reason=%', v.grp, v.k, v.variant, v.expect, v_verified, v_reason;
  END LOOP;
  IF v_fail <> '' THEN RAISE EXCEPTION 'SEMANTIC AUTHORITY REMEDIATION FAILED:%', v_fail; END IF;
  RAISE NOTICE 'SR_SEMANTIC_AUTHORITY_REMEDIATION=PASS (% probes)', v_n;
END $$;
ROLLBACK;
`;
writeFileSync('scripts/sql/verify-gate3-semantic-authority-remediation.sql', sql, 'utf8');
console.log(producerSummary.join('\n'));
