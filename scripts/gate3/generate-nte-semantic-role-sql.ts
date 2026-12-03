/**
 * DRAFT (owner decision pending). Gate 3 NTE semantic role (migration
 * 20261117230000): writes scripts/sql/verify-gate3-nte-semantic-role.sql.
 *
 * Every payload is the PRODUCTION evidence_v1 producer's output for the text
 * (buildEvidenceV1, narrowed to nte_amount), so each case first proves the
 * producer emits a located proof and that the proof replays and passes the
 * monetary rule; the role rule is then the only thing deciding the verdict.
 *
 *   NR1  ceilings bound to the agreement's compensation verify and are served;
 *   NR2  amounts that bound something else (penalty, deductible, liability,
 *        approval threshold, task order, expenses, ...) or that have no subject
 *        or no agreement scope are withheld claim_role_unproven, never served;
 *   NR3  the monetary reason still comes first (a scaled amount stays
 *        claim_derived_value_unsupported);
 *   NR4  the binding trigger refuses a forged verified penalty amount.
 *
 * Usage: npx vite-node --config vitest.config.ts scripts/gate3/generate-nte-semantic-role-sql.ts
 * Never connects to a database.
 */
import { writeFileSync } from 'node:fs';
import { buildEvidenceV1 } from '@/lib/server/documentEvidencePipelineV1';

const ORG = '43000000-0000-4000-8000-000000000001';
const NTE_PATH = ['extraction', 'evidence_v1', 'structured_fields', 'nte_amount'];
const isNte = (s: { source_path: readonly string[] }) => JSON.stringify(s.source_path) === JSON.stringify(NTE_PATH);

function producer(text: string) {
  const ev = buildEvidenceV1({ documentTypeHint: 'contract',
    pageText: [{ page_number: 1, text, source_method: 'pdf_text' as const, physical_page_mapping_origin: 'extractor_page' as const }] });
  const span = (ev.claim_spans ?? []).find((s) => isNte(s)) as { id: string } | undefined;
  const withholdings = (ev.claim_withholdings ?? []).filter(isNte);
  const value = ev.structured_fields.nte_amount as number | null;
  return {
    payload: { extraction: { evidence_v1: { parser_version: 'evidence_v1', page_text: ev.page_text,
      structured_fields: { nte_amount: value }, section_signals: {},
      ...(span ? { claim_spans: [span] } : {}), ...(withholdings.length ? { claim_withholdings: withholdings } : {}) } } },
    cands: value === null ? [] : [{ source_path: NTE_PATH, evidence_ref: span?.id ?? null, fact: { field_key: 'nte_amount',
      field_type: 'number', field_value_text: null, field_value_number: value, field_value_date: null,
      field_value_boolean: null, source: 'evidence_v1', confidence: 0.85, data: null, created_by: null } }],
    proves: span !== undefined,
  };
}

const V = ['verified', null] as const;
const R = ['pending', 'claim_role_unproven'] as const;
const CASES: Array<{ key: string; text: string; expect: readonly [string, string | null] }> = [
  // NR1: bound ceilings (the Neenah sentence shape first).
  { key: 'p_payment_obligation', expect: V, text: 'LGS shall receive the fees set forth on Exhibit A. The payment obligation of the Owner under this Agreement shall not exceed $150,000 unless mutually agreed to in writing by both parties.' },
  { key: 'p_total_compensation', expect: V, text: 'The total compensation under this Contract shall not exceed $2,000,000.' },
  { key: 'p_compensation_scope_after', expect: V, text: "Contractor's compensation shall not exceed $500,000 under this Agreement." },
  { key: 'p_maximum_contract_amount', expect: V, text: 'The maximum contract amount is $750,000.' },
  { key: 'p_nte_amount_of_agreement', expect: V, text: 'This Agreement has a not-to-exceed amount of $1,200,000.' },
  { key: 'p_total_payments', expect: V, text: 'Total payments under the Contract shall not exceed $900,000.00.' },
  { key: 'p_contract_price_amendment', expect: V, text: 'The Contract Price shall not exceed $3,000,000 without a written amendment.' },
  // NR2: amounts that bound something else, or are not bound to the agreement.
  { key: 'n_statutory_penalty_lee', expect: R, text: 'A FAILURE TO MAKE ANY REQUIRED DISCLOSURE CONSTITUTES GROUNDS FOR, AND MAY BE PUNISHED BY, ONE OR MORE OF THE FOLLOWING: IMPEACHMENT, REMOVAL OR SUSPENSION FROM OFFICE OR EMPLOYMENT, DEMOTION, REDUCTION IN SALARY, REPRIMAND, OR A CIVIL PENALTY NOT TO EXCEED $10,000.00.' },
  { key: 'n_bare_no_subject', expect: R, text: 'The not to exceed $5,000,000.00 for all work.' },
  { key: 'n_insurance_deductible', expect: R, text: "The deductible under the Contractor's insurance for this Agreement shall not exceed $25,000." },
  { key: 'n_change_order_threshold', expect: R, text: 'Change orders not to exceed $50,000 may be approved by the City Manager under this Agreement.' },
  { key: 'n_task_order_cap', expect: R, text: 'The compensation for each task order under this Contract shall not exceed $120,000.' },
  { key: 'n_liability_cap', expect: R, text: "The Contractor's total liability under this Agreement shall not exceed $1,000,000." },
  { key: 'n_travel_expenses', expect: R, text: 'Travel expenses reimbursable under this Agreement shall not exceed $5,000.' },
  { key: 'n_procurement_threshold', expect: R, text: 'Purchases not to exceed $35,000 under the Contract do not require competitive bids.' },
  { key: 'n_liquidated_damages', expect: R, text: 'Liquidated damages under this Agreement shall not exceed $100,000.' },
  { key: 'n_fine_ordinance', expect: R, text: 'A fine not to exceed $500 may be imposed under the City ordinance.' },
  { key: 'n_statute_citation', expect: R, text: 'Pursuant to Section 287.057, F.S., contracts not to exceed $35,000 may be awarded without competitive solicitation.' },
  { key: 'n_interest', expect: R, text: 'Interest on late payments under this Agreement shall not exceed $1,000.' },
  { key: 'n_retainage', expect: R, text: 'Retainage held under this Contract shall not exceed $50,000.' },
  { key: 'n_mobilization', expect: R, text: 'Mobilization under the Contract shall not exceed $25,000.' },
  { key: 'n_subject_without_scope', expect: R, text: 'Fees shall not exceed $40,000.' },
  { key: 'n_scope_in_previous_sentence', expect: R, text: 'Payments under this Agreement are made monthly. The amount shall not exceed $80,000.' },
];

const built = CASES.map((c) => {
  const p = producer(c.text);
  if (!p.proves) throw new Error(`${c.key}: the producer emitted no NTE proof (fixture would test nothing)`);
  return { ...c, ...p };
});
const q = (v: unknown) => `'${JSON.stringify(v).replace(/'/g, "''")}'::jsonb`;
const s = (v: string) => `'${v.replace(/'/g, "''")}'`;
const rows = built.map((c) => `  (${s(c.key)}, ${q(c.payload)}, ${q(c.cands)}, ${q(c.expect)})`).join(',\n');

// NR3: the pre-F-3 artifact for "$1.5 million" in a bound sentence: monetary reason first.
const scaledText = 'The total compensation under this Agreement shall not exceed $1.5 million.';
const cs = scaledText.indexOf('1.5');
const ks = scaledText.indexOf('not exceed');
const scaledPayload = { extraction: { evidence_v1: { parser_version: 'evidence_v1',
  page_text: [{ page_number: 1, text: scaledText, source_method: 'pdf_text', physical_page_mapping_origin: 'extractor_page' }],
  structured_fields: { nte_amount: 1.5 }, section_signals: {}, claim_spans: [{ id: 'legacy-scaled', source_path: NTE_PATH,
    rule: 'evidence_v1.nte_amount@1', transform: 'decimal', layer: 'evidence_v1.page_text', page: 1, start: ks, end: cs + 3,
    quote: scaledText.slice(ks, cs + 3), capture_start: cs - ks, capture_end: cs - ks + 3 }] } } };
const scaledCands = [{ source_path: NTE_PATH, evidence_ref: 'legacy-scaled', fact: { field_key: 'nte_amount', field_type: 'number',
  field_value_text: null, field_value_number: 1.5, field_value_date: null, field_value_boolean: null, source: 'evidence_v1',
  confidence: 0.85, data: null, created_by: null } }];

const sql = `-- GENERATED by scripts/gate3/generate-nte-semantic-role-sql.ts (production evidence_v1 producer).
-- DRAFT (owner decision pending): Gate 3 NTE semantic role, migration 20261117230000.
-- Disposable databases only; rolls back.
\\set ON_ERROR_STOP 1
BEGIN;
UPDATE extraction_authority_private.canonical_authority_mode SET mode = 'authoritative', reason = 'disposable NTE role test';
INSERT INTO public.organizations(id, name) VALUES ('${ORG}', 'nte role org');
CREATE TEMP TABLE nr_docs (k text PRIMARY KEY, id uuid NOT NULL, generation uuid);
CREATE TEMP TABLE nr (k text PRIMARY KEY, payload jsonb NOT NULL, cands jsonb NOT NULL, expect jsonb NOT NULL);
INSERT INTO nr(k, payload, cands, expect) VALUES
${rows};
SELECT set_config('request.jwt.claim.role', 'service_role', false);

CREATE FUNCTION pg_temp.run(p_key text, p_payload jsonb, p_cands jsonb) RETURNS record LANGUAGE plpgsql AS $$
DECLARE v_doc uuid := gen_random_uuid(); v_art uuid := gen_random_uuid(); v_r record; v_p record; v_g record;
BEGIN
  INSERT INTO public.documents(id, organization_id, name, storage_path, document_type)
    VALUES (v_doc, '${ORG}', p_key, 'nr/' || p_key, 'contract');
  INSERT INTO public.extraction_source_artifacts(id, organization_id, source_document_id, source_sha256,
      storage_object_version, media_type_sniffed, byte_length, storage_bucket, storage_path)
    VALUES (v_art, '${ORG}', v_doc, repeat('e', 64), 'v1', 'application/pdf', 1, 'documents', 'nr/' || p_key);
  SELECT * INTO v_r FROM public.reserve_blob_extraction_publication(v_doc, '${ORG}', 'insert', p_payload, NULL, NULL);
  SELECT * INTO v_p FROM public.publish_verified_blob_extraction_reservation(v_r.reservation_id, 0,
    ARRAY[v_r.candidate_id], v_r.candidate_id, v_art, repeat('e', 64), 'v1', 'nr:' || p_key, 'ci');
  SELECT * INTO v_g FROM public.promote_evidence_qualified_normalization('${ORG}', v_doc, v_p.publication_id,
    'nr:promote:' || p_key, p_cands);
  INSERT INTO nr_docs(k, id, generation) VALUES (p_key, v_doc, v_g.generation_id);
  RETURN v_g;
END $$;
CREATE FUNCTION pg_temp.verdict(p_generation uuid) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_array(c.evidence_verdict, c.withholding_reason) FROM public.source_output_generation_candidates c
   WHERE c.generation_id = p_generation AND c.fact->>'field_key' = 'nte_amount' $$;

DO $$
DECLARE v_c record; v_g record; v_got jsonb; v_served boolean; v_err text; v_refused boolean; v_pos integer := 0; v_neg integer := 0;
BEGIN
  FOR v_c IN SELECT * FROM nr ORDER BY k LOOP
    -- The producer's proof replays and is monetarily complete: only the role rule can decide.
    IF NOT coalesce(extraction_authority_private.a2_claim_span_proves_formal(v_c.payload, v_c.cands->0->'source_path',
         v_c.cands->0->>'evidence_ref', v_c.cands->0->'fact'), false)
       OR extraction_authority_private.a2_monetary_claim_withholding(v_c.payload, v_c.cands->0->>'evidence_ref',
         v_c.cands->0->'fact') IS NOT NULL THEN
      RAISE EXCEPTION 'NR % fixture is not a formally valid, monetarily complete proof', v_c.k;
    END IF;
    v_g := pg_temp.run(v_c.k, v_c.payload, v_c.cands);
    v_got := pg_temp.verdict(v_g.generation_id);
    IF v_got IS DISTINCT FROM v_c.expect THEN RAISE EXCEPTION 'NR %: got % expected %', v_c.k, v_got, v_c.expect; END IF;
    v_served := EXISTS (SELECT 1 FROM public.read_a2_scoped_document_facts('${ORG}', (SELECT id FROM nr_docs WHERE k = v_c.k))
      WHERE field_key = 'nte_amount' AND fact_scope IN ('governing', 'verified_scoped'));
    IF v_served <> (v_c.expect->>0 = 'verified') THEN RAISE EXCEPTION 'NR % serving disagrees with %', v_c.k, v_got; END IF;
    IF v_c.expect->>0 = 'verified' THEN v_pos := v_pos + 1; ELSE v_neg := v_neg + 1; END IF;
    RAISE NOTICE 'NR % %', v_c.k, v_got;
  END LOOP;
  RAISE NOTICE 'NR1_BOUND_CEILINGS_VERIFY_AND_SERVE=PASS (% cases)', v_pos;
  RAISE NOTICE 'NR2_UNBOUND_OR_OTHER_AMOUNTS_WITHHELD_NONSERVING=PASS (% cases)', v_neg;

  v_g := pg_temp.run('scaled_bound', ${q(scaledPayload)}, ${q(scaledCands)});
  v_got := pg_temp.verdict(v_g.generation_id);
  IF v_got IS DISTINCT FROM '["pending", "claim_derived_value_unsupported"]'::jsonb THEN
    RAISE EXCEPTION 'NR3 scaled bound amount: %', v_got;
  END IF;
  RAISE NOTICE 'NR3_MONETARY_REASON_FIRST=PASS %', v_got;

  v_refused := false;
  BEGIN
    INSERT INTO public.source_output_generation_candidates(generation_id, candidate_ordinal, candidate_id, source_path,
        fact, evidence_ref, evidence_verdict, withholding_reason)
      SELECT d.generation, 9, repeat('d', 64), n.cands->0->'source_path', n.cands->0->'fact', n.cands->0->>'evidence_ref', 'verified', NULL
        FROM nr n JOIN nr_docs d ON d.k = n.k WHERE n.k = 'n_statutory_penalty_lee';
  EXCEPTION WHEN OTHERS THEN
    v_err := SQLSTATE || ' ' || SQLERRM;
    v_refused := v_err = '55000 A2 verified claim span does not prove the candidate';
  END;
  IF NOT v_refused THEN RAISE EXCEPTION 'NR4 forged verified penalty amount not refused: %', v_err; END IF;
  RAISE NOTICE 'NR4_FORGED_VERIFIED_PENALTY_REFUSED=PASS (%)', v_err;
END $$;
ROLLBACK;
`;
writeFileSync('scripts/sql/verify-gate3-nte-semantic-role.sql', sql, 'utf8');
console.log(built.map((c) => `${c.expect[0].padEnd(8)} ${c.key}`).join('\n'));
