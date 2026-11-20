/**
 * Gate 3 F-3 database hardening (migration 20261117220000): writes
 * scripts/sql/verify-gate3-monetary-claim-completeness.sql.
 *
 * Every payload is either the PRODUCTION evidence_v1 producer's output
 * (buildEvidenceV1, narrowed to its nte_amount field, proof and withholding),
 * or the exact artifact the pre-F-3 producer emitted for the same text (the
 * old NTE_RE: digits only, a `decimal` proof over the digits). The SQL
 * publishes each through verified A1 and promotes A2 normalization.
 *
 *   MC1  mandatory controls end to end (verdict and reason per case);
 *   MC2  TS/SQL parity: for every reading of the shared TS reader
 *        (monetary_expression@1) the SQL withholding class agrees, and every
 *        proof the producer emits is still verified by SQL;
 *   MC3  the binding trigger refuses a forged verified truncated amount;
 *   MC4  the invoice labeled_amount proof gets the same magnitude guard.
 *
 * Usage: npx vite-node --config vitest.config.ts scripts/gate3/generate-monetary-claim-completeness-sql.ts
 * Never connects to a database.
 */
import { writeFileSync } from 'node:fs';
import { buildEvidenceV1 } from '@/lib/server/documentEvidencePipelineV1';
import { readMonetaryExpressionAt } from '@/lib/extraction/money/monetaryExpression';

const ORG = '42000000-0000-4000-8000-000000000001';
const NTE_PATH = ['extraction', 'evidence_v1', 'structured_fields', 'nte_amount'];
// The pre-F-3 evidence_v1 NTE pattern (3a8d557), digits-only capture.
// (Built with the `d` flag at runtime: the repo's TS target predates it.)
const PRE_FIX_NTE_RE = new RegExp(
  /\b(?:not[\s\-]+(?:to[\s\-]+)?exceed|nte|maximum\s+(?:amount|contract|price))\b[\s\S]{0,120}?\$\s*([\d,]+(?:\.\d{1,2})?)/.source,
  'id');

type Page = { page_number: number; text: string; source_method: 'pdf_text'; physical_page_mapping_origin: 'extractor_page' };
type Built = { payload: unknown; value: number | null; ref: string | null };
type Expect = readonly [verdict: string, reason: string | null];

const pagesOf = (texts: readonly string[]): Page[] => texts.map((text, i) => ({
  page_number: i + 1, text, source_method: 'pdf_text' as const, physical_page_mapping_origin: 'extractor_page' as const }));

const isNte = (s: { source_path: readonly string[] }) => JSON.stringify(s.source_path) === JSON.stringify(NTE_PATH);

function producer(texts: readonly string[]): Built {
  const ev = buildEvidenceV1({ documentTypeHint: 'contract', pageText: pagesOf(texts) });
  const span = (ev.claim_spans ?? []).find((s) => isNte(s)) as { id: string } | undefined;
  const withholdings = (ev.claim_withholdings ?? []).filter(isNte);
  return {
    payload: { extraction: { evidence_v1: {
      parser_version: 'evidence_v1', page_text: ev.page_text,
      structured_fields: { nte_amount: ev.structured_fields.nte_amount }, section_signals: {},
      ...(span ? { claim_spans: [span] } : {}),
      ...(withholdings.length ? { claim_withholdings: withholdings } : {}),
    } } },
    value: ev.structured_fields.nte_amount as number | null,
    ref: span?.id ?? null,
  };
}

/** The pre-F-3 producer's artifact: first NTE_RE match on the first page that has one. */
function preFix(texts: readonly string[], forcedValue?: number): Built & { capture: string; page: number; cs: number; ce: number } {
  for (const [i, text] of texts.entries()) {
    const m = PRE_FIX_NTE_RE.exec(text) as (RegExpExecArray & { indices: Array<[number, number]> }) | null;
    if (!m) continue;
    const [cs, ce] = m.indices[1]!;
    const capture = text.slice(cs, ce);
    const value = forcedValue ?? Number(capture.replace(/,/g, ''));
    const span = {
      id: `prefix-${i + 1}-${cs}`, source_path: NTE_PATH, rule: 'evidence_v1.nte_amount@1', transform: 'decimal',
      layer: 'evidence_v1.page_text', page: i + 1, start: m.index, end: ce, quote: text.slice(m.index, ce),
      capture_start: cs - m.index, capture_end: ce - m.index,
    };
    return {
      payload: { extraction: { evidence_v1: {
        parser_version: 'evidence_v1', page_text: pagesOf(texts),
        structured_fields: { nte_amount: value }, section_signals: {}, claim_spans: [span] } } },
      value, ref: span.id, capture, page: i + 1, cs, ce,
    };
  }
  throw new Error(`no pre-fix NTE match in ${JSON.stringify(texts)}`);
}

const V: Expect = ['verified', null];
const P = (reason: string): Expect => ['pending', reason];
const U = (reason: string): Expect => ['unsupported', reason];
const SCALED = 'claim_derived_value_unsupported';
const INCOMPLETE = 'claim_value_incomplete';

// MC1: the mandatory control table (V1 brief section 3) plus the residual
// shapes. `formal` = the pre-fix proof replays formally (so a withholding is
// the new rule, not a broken fixture).
const MC1: Array<{ key: string; built: Built; expect: Expect; formal?: boolean }> = [
  { key: 'exact_producer', built: producer(['The total contract amount shall not exceed $1,500,000 for all work.']), expect: V },
  { key: 'exact_prefix', built: preFix(['The total contract amount shall not exceed $1,500,000 for all work.']), expect: V, formal: true },
  { key: 'exact_cents_prefix', built: preFix(['Compensation shall not exceed $150,000.00 under this Agreement.']), expect: V, formal: true },
  { key: 'million_claim_1_5', built: preFix(['The not-to-exceed amount of this Agreement is $1.5 million.']), expect: P(SCALED), formal: true },
  { key: 'million_producer_1500000', built: producer(['The not-to-exceed amount of this Agreement is $1.5 million.']), expect: P(SCALED) },
  { key: 'million_forged_1500000', built: preFix(['The not-to-exceed amount of this Agreement is $1.5 million.'], 1500000),
    expect: U('claim_span_invalid') },
  { key: 'thousand_claim_750', built: preFix(['Fees shall not exceed $750 thousand in total.']), expect: P(SCALED), formal: true },
  { key: 'thousand_producer_750000', built: producer(['Fees shall not exceed $750 thousand in total.']), expect: P(SCALED) },
  { key: 'abbrev_claim_2_25', built: preFix(['Not to exceed $2.25M for the term.']), expect: P(SCALED), formal: true },
  { key: 'abbrev_producer_2250000', built: producer(['Not to exceed $2.25M for the term.']), expect: P(SCALED) },
  { key: 'ambiguous_truncated', built: preFix(['The contract shall not exceed $1.505 million.']), expect: P(INCOMPLETE), formal: true },
  { key: 'ambiguous_grouping', built: preFix(['The contract shall not exceed $1,50,000 in total.']), expect: P(INCOMPLETE), formal: true },
  { key: 'ambiguous_currency_prefix', built: preFix(['The contract shall not exceed CA$1,500,000 in total.']), expect: P(INCOMPLETE), formal: true },
  { key: 'ambiguous_currency_code', built: preFix(['The contract shall not exceed $1,500,000 CAD in total.']), expect: P(INCOMPLETE), formal: true },
  { key: 'ambiguous_producer', built: producer(['The contract shall not exceed CA$1,500,000 in total.']), expect: P(INCOMPLETE) },
  { key: 'proposed_prefix', built: preFix(['The proposed not-to-exceed amount is $1,500,000 for the term.']), expect: P(INCOMPLETE), formal: true },
  { key: 'proposed_between_prefix', built: preFix(['Not to exceed approximately $1,500,000 for the term.']), expect: P(INCOMPLETE), formal: true },
  { key: 'proposed_producer', built: producer(['The proposed not-to-exceed amount is $1,500,000 for the term.']), expect: P(INCOMPLETE) },
  { key: 'conflicting_prefix', built: preFix(['The contract amount shall not exceed $150,000. Compensation shall not exceed $1,500,000.']),
    expect: P(INCOMPLETE), formal: true },
  { key: 'conflicting_cross_page_prefix', built: preFix(['The contract amount shall not exceed $150,000.',
    'Section 3.1. Compensation shall not exceed $1,500,000.']), expect: P(INCOMPLETE), formal: true },
  { key: 'conflicting_producer', built: producer(['The contract amount shall not exceed $150,000. Compensation shall not exceed $1,500,000.']),
    expect: P(INCOMPLETE) },
  { key: 'agreeing_ceilings_prefix', built: preFix(['The contract amount shall not exceed $150,000. In no case shall payment exceed (NTE) $150,000.00.']),
    expect: V, formal: true },
  { key: 'unit_rate_prefix', built: preFix(['Labor shall not exceed $25.00 per hour.']), expect: P(INCOMPLETE), formal: true },
  { key: 'trillion_prefix', built: preFix(['The program shall not exceed $1.5 trillion.']), expect: P(INCOMPLETE), formal: true },
  { key: 'page_break_magnitude_prefix', built: preFix(['The contract amount shall not exceed $1.5', 'million for all work.']),
    expect: P(SCALED), formal: true },
  { key: 'percent_prefix', built: preFix(['Markup shall not exceed $15 % of cost.']), expect: P(INCOMPLETE), formal: true },
];

// MC2: TS/SQL parity over the shared reader's closed sets. For each text the TS
// reading of the NTE match decides the expected SQL class of the pre-fix proof.
const MC2_TEXTS: readonly string[] = [
  'shall not exceed $1,500,000.', 'shall not exceed $ 1,500,000.00 total', 'not to exceed US$1,500,000.',
  'not-to-exceed amount of $150,000 under this Agreement', 'maximum contract amount of $2,000,000.',
  'NTE $500,000 for Phase 1.', 'not to exceed $1.5 million.', 'not to exceed $1.5 Million dollars',
  'not to exceed $750 thousand', 'not to exceed $2.25M', 'not to exceed $750K', 'not to exceed $3 billion',
  'not to exceed $1.5 mil', 'not to exceed $1.5MM', 'not to exceed $2.25m', 'not to exceed $1.5 bn', 'not to exceed $750k',
  'not to exceed $1.5 trillion', 'not to exceed $1.505 million', 'not to exceed $1,50,000 total', 'not to exceed CA$1,500,000',
  'not to exceed NZ$1,500,000', 'not to exceed $1,500,000 CAD', 'not to exceed $25.00 per hour', 'not to exceed $4/ton',
  'not to exceed $25 each', 'not to exceed $30 days', 'not to exceed $5 tons of debris', 'the proposed not to exceed amount is $1,500,000',
  'not to exceed approximately $1,500,000', 'not to exceed about $1,500,000', 'the estimated maximum amount of $90,000 applies',
  'an increase of the not to exceed amount to $1,500,000', 'not to exceed $500 M/WBE participation',
];

type ParityClass = 'verified' | 'scaled' | 'withheld';
const parity = MC2_TEXTS.map((text) => {
  const built = preFix([text]);
  const reading = readMonetaryExpressionAt(text, built.cs, built.ce, {
    keywordStart: PRE_FIX_NTE_RE.exec(text)!.index, withholdQualified: true, withholdUnitRate: true });
  const tsClass: ParityClass = reading.status === 'exact' ? 'verified' : reading.status === 'scaled' ? 'scaled' : 'withheld';
  const prod = producer([text]);
  return { text, built, tsClass, tsReason: reading.reason, producerProves: prod.ref !== null, producer: prod };
});

const q = (value: unknown) => `'${JSON.stringify(value).replace(/'/g, "''")}'::jsonb`;
const s = (value: string) => `'${value.replace(/'/g, "''")}'`;
// A withheld (null) producer value is not an A2 candidate; its reason stays in
// claim_withholdings.
const cand = (b: Built) => b.value === null ? [] : [{ source_path: NTE_PATH, evidence_ref: b.ref, fact: {
  field_key: 'nte_amount', field_type: 'number',
  field_value_text: null, field_value_number: b.value, field_value_date: null, field_value_boolean: null,
  source: 'evidence_v1', confidence: 0.85, data: null, created_by: null } }];
const producerWithholding = (b: Built) => ((b.payload as { extraction: { evidence_v1: {
  claim_withholdings?: Array<{ reason: string }> } } }).extraction.evidence_v1.claim_withholdings ?? []).map((w) => w.reason);
for (const c of MC1) {
  // The producer withheld the field: no candidate, and the producer itself records the expected reason.
  if (c.built.value === null && !producerWithholding(c.built).includes(c.expect[1] ?? '')) {
    throw new Error(`${c.key}: producer withholding ${JSON.stringify(producerWithholding(c.built))} lacks ${c.expect[1]}`);
  }
}

const mc1Rows = MC1.map((c) => `  (${s(c.key)}, ${q(c.built.payload)}, ${q(cand(c.built))}, `
  + `${q(c.built.value === null ? null : c.expect)}, ${c.formal ? 'true' : 'false'})`).join(',\n');
const mc2Rows = parity.map((p, i) => `  (${i}, ${s(p.text)}, ${q(p.built.payload)}, ${q(cand(p.built))}, ${s(p.tsClass)}, ${p.tsReason ? s(p.tsReason) : 'NULL'}, `
  + `${q(p.producer.payload)}, ${q(cand(p.producer))}, ${p.producerProves ? 'true' : 'false'})`).join(',\n');

// MC4: an invoice total proof whose capture is followed by a magnitude word.
const invoiceText = 'ACME DEBRIS SERVICES LLC\nInvoice Total: $1.5 million\n';
const invQuote = 'Invoice Total: $1.5';
const invStart = invoiceText.indexOf(invQuote);
const invoicePayload = {
  fields: { detected_document_type: 'invoice', typed_fields: { schema_type: 'invoice', total_amount: 1.5 } },
  extraction: { evidence_v1: { parser_version: 'evidence_v1', page_text: pagesOf([invoiceText]), structured_fields: {}, section_signals: {},
    claim_spans: [{ id: 'inv-total', source_path: ['fields', 'typed_fields', 'total_amount'], rule: 'typed.invoice.total_amount@1',
      transform: 'labeled_amount', layer: 'evidence_v1.page_text', page: 1, start: invStart, end: invStart + invQuote.length,
      quote: invQuote, capture_start: invQuote.indexOf('1.5'), capture_end: invQuote.length }] } },
};
const invoiceCand = [{ source_path: ['fields', 'typed_fields', 'total_amount'], evidence_ref: 'inv-total', fact: {
  field_key: 'total_amount', field_type: 'number', field_value_text: null, field_value_number: 1.5, field_value_date: null,
  field_value_boolean: null, source: 'heuristic_extraction', confidence: 0.7, data: null, created_by: null } }];

const sql = `-- GENERATED by scripts/gate3/generate-monetary-claim-completeness-sql.ts (production
-- evidence_v1 producer, shared monetary reader, pre-F-3 NTE artifacts). Disposable
-- databases only; rolls back. Gate 3 F-3 database hardening (migration 20261117220000).
\\set ON_ERROR_STOP 1
BEGIN;
UPDATE extraction_authority_private.canonical_authority_mode SET mode = 'authoritative', reason = 'disposable monetary completeness test';
INSERT INTO public.organizations(id, name) VALUES ('${ORG}', 'monetary completeness org');
CREATE TEMP TABLE mc_docs (k text PRIMARY KEY, id uuid NOT NULL, generation uuid);
CREATE TEMP TABLE mc1 (k text PRIMARY KEY, payload jsonb NOT NULL, cands jsonb NOT NULL, expect jsonb NOT NULL, formal boolean NOT NULL);
INSERT INTO mc1(k, payload, cands, expect, formal) VALUES
${mc1Rows};
CREATE TEMP TABLE mc2 (n integer PRIMARY KEY, text text NOT NULL, payload jsonb NOT NULL, cands jsonb NOT NULL, ts_class text NOT NULL,
  ts_reason text, producer_payload jsonb NOT NULL, producer_cands jsonb NOT NULL, producer_proves boolean NOT NULL);
INSERT INTO mc2(n, text, payload, cands, ts_class, ts_reason, producer_payload, producer_cands, producer_proves) VALUES
${mc2Rows};
SELECT set_config('request.jwt.claim.role', 'service_role', false);

CREATE FUNCTION pg_temp.run(p_key text, p_payload jsonb, p_cands jsonb, p_type text DEFAULT 'contract') RETURNS record LANGUAGE plpgsql AS $$
DECLARE v_doc uuid := gen_random_uuid(); v_art uuid := gen_random_uuid(); v_r record; v_p record; v_g record;
BEGIN
  INSERT INTO public.documents(id, organization_id, name, storage_path, document_type)
    VALUES (v_doc, '${ORG}', p_key, 'mc/' || p_key, p_type);
  INSERT INTO public.extraction_source_artifacts(id, organization_id, source_document_id, source_sha256,
      storage_object_version, media_type_sniffed, byte_length, storage_bucket, storage_path)
    VALUES (v_art, '${ORG}', v_doc, repeat('c', 64), 'v1', 'application/pdf', 1, 'documents', 'mc/' || p_key);
  SELECT * INTO v_r FROM public.reserve_blob_extraction_publication(v_doc, '${ORG}', 'insert', p_payload, NULL, NULL);
  SELECT * INTO v_p FROM public.publish_verified_blob_extraction_reservation(v_r.reservation_id, 0,
    ARRAY[v_r.candidate_id], v_r.candidate_id, v_art, repeat('c', 64), 'v1', 'mc:' || p_key, 'ci');
  SELECT * INTO v_g FROM public.promote_evidence_qualified_normalization('${ORG}', v_doc, v_p.publication_id,
    'mc:promote:' || p_key, p_cands);
  INSERT INTO mc_docs(k, id, generation) VALUES (p_key, v_doc, v_g.generation_id);
  RETURN v_g;
END $$;
CREATE FUNCTION pg_temp.verdict(p_generation uuid, p_key text DEFAULT 'nte_amount') RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_array(c.evidence_verdict, c.withholding_reason) FROM public.source_output_generation_candidates c
   WHERE c.generation_id = p_generation AND c.fact->>'field_key' = p_key $$;

DO $$
DECLARE v_c record; v_g record; v_got jsonb; v_formal boolean; v_sql text; v_err text; v_refused boolean;
  v_n integer := 0; v_div integer := 0;
BEGIN
  -- MC1: mandatory controls.
  FOR v_c IN SELECT * FROM mc1 ORDER BY k LOOP
    IF v_c.formal THEN
      v_formal := extraction_authority_private.a2_claim_span_proves_formal(v_c.payload,
        v_c.cands->0->'source_path', v_c.cands->0->>'evidence_ref', v_c.cands->0->'fact');
      IF NOT coalesce(v_formal, false) THEN RAISE EXCEPTION 'MC1 % fixture is not formally valid', v_c.k; END IF;
    END IF;
    v_g := pg_temp.run(v_c.k, v_c.payload, v_c.cands);
    -- A producer-withheld field has no candidate (expect = JSON null).
    v_got := coalesce(pg_temp.verdict(v_g.generation_id), 'null'::jsonb);
    IF v_got IS DISTINCT FROM v_c.expect THEN
      RAISE EXCEPTION 'MC1 %: got % expected %', v_c.k, v_got, v_c.expect;
    END IF;
    -- A withheld amount is never served; a verified one is.
    IF coalesce(v_c.expect->>0 = 'verified', false) <> EXISTS (SELECT 1 FROM public.read_a2_scoped_document_facts('${ORG}',
          (SELECT id FROM mc_docs WHERE k = v_c.k)) WHERE field_key = 'nte_amount' AND fact_scope IN ('governing', 'verified_scoped')) THEN
      RAISE EXCEPTION 'MC1 % scoped serving disagrees with verdict %', v_c.k, v_got;
    END IF;
    v_n := v_n + 1;
    RAISE NOTICE 'MC1 % %', v_c.k, v_got;
  END LOOP;
  RAISE NOTICE 'MC1_MANDATORY_MONETARY_CONTROLS=PASS (% cases)', v_n;

  -- MC2: TS/SQL parity on the shared reader's closed sets, function level.
  v_n := 0;
  FOR v_c IN SELECT * FROM mc2 ORDER BY n LOOP
    v_sql := extraction_authority_private.a2_monetary_claim_withholding(v_c.payload, v_c.cands->0->>'evidence_ref', v_c.cands->0->'fact');
    IF (v_c.ts_class = 'verified' AND v_sql IS NOT NULL)
       OR (v_c.ts_class = 'scaled' AND v_sql IS DISTINCT FROM 'claim_derived_value_unsupported')
       OR (v_c.ts_class = 'withheld' AND v_sql IS NULL) THEN
      RAISE EXCEPTION 'MC2 parity %: TS % (%) SQL %', v_c.text, v_c.ts_class, v_c.ts_reason, v_sql;
    END IF;
    -- Every proof the producer emits is still complete for the database: it replays formally and
    -- passes the monetary rule. [20261117230000] Monetary completeness only; whether the
    -- sentence makes the amount the contract ceiling is verify-gate3-nte-semantic-role.sql.
    IF v_c.producer_proves AND NOT (coalesce(extraction_authority_private.a2_claim_span_proves_formal(v_c.producer_payload,
        v_c.producer_cands->0->'source_path', v_c.producer_cands->0->>'evidence_ref', v_c.producer_cands->0->'fact'), false)
        AND extraction_authority_private.a2_monetary_claim_withholding(v_c.producer_payload,
          v_c.producer_cands->0->>'evidence_ref', v_c.producer_cands->0->'fact') IS NULL) THEN
      RAISE EXCEPTION 'MC2 producer proof for % not verified by SQL', v_c.text;
    END IF;
    -- A pre-fix proof the reader rejects never verifies through the wrapper.
    IF v_c.ts_class <> 'verified' AND extraction_authority_private.a2_claim_span_proves(v_c.payload,
        v_c.cands->0->'source_path', v_c.cands->0->>'evidence_ref', v_c.cands->0->'fact') THEN
      RAISE EXCEPTION 'MC2 pre-fix proof for % verified', v_c.text;
    END IF;
    v_n := v_n + 1;
  END LOOP;
  RAISE NOTICE 'MC2_TS_SQL_MONETARY_PARITY=PASS (% readings; % producer proofs still verified)', v_n,
    (SELECT count(*) FROM mc2 WHERE producer_proves);

  -- MC3: the binding trigger refuses a forged verified truncated amount.
  v_refused := false;
  BEGIN
    INSERT INTO public.source_output_generation_candidates(generation_id, candidate_ordinal, candidate_id, source_path,
        fact, evidence_ref, evidence_verdict, withholding_reason)
      SELECT d.generation, 9, repeat('e', 64), m.cands->0->'source_path', m.cands->0->'fact', m.cands->0->>'evidence_ref', 'verified', NULL
        FROM mc1 m JOIN mc_docs d ON d.k = m.k WHERE m.k = 'million_claim_1_5';
  EXCEPTION WHEN OTHERS THEN
    v_err := SQLSTATE || ' ' || SQLERRM;
    v_refused := v_err = '55000 A2 verified claim span does not prove the candidate';
  END;
  IF NOT v_refused THEN RAISE EXCEPTION 'MC3 forged verified truncated amount not refused: %', v_err; END IF;
  RAISE NOTICE 'MC3_FORGED_VERIFIED_TRUNCATED_AMOUNT_REFUSED=PASS (%)', v_err;

  -- MC4: the invoice labeled_amount proof gets the magnitude guard.
  IF NOT extraction_authority_private.a2_claim_span_proves_formal(${q(invoicePayload)},
      '["fields","typed_fields","total_amount"]', 'inv-total', ${q(invoiceCand[0]!.fact)}) THEN
    RAISE EXCEPTION 'MC4 invoice fixture is not formally valid';
  END IF;
  v_g := pg_temp.run('invoice_total_million', ${q(invoicePayload)}, ${q(invoiceCand)}, 'invoice');
  v_got := pg_temp.verdict(v_g.generation_id, 'total_amount');
  IF v_got IS DISTINCT FROM '["pending", "claim_derived_value_unsupported"]'::jsonb THEN
    RAISE EXCEPTION 'MC4 invoice total over "$1.5 million": %', v_got;
  END IF;
  RAISE NOTICE 'MC4_INVOICE_LABELED_AMOUNT_MAGNITUDE_WITHHELD=PASS %', v_got;
END $$;
ROLLBACK;
`;

writeFileSync('scripts/sql/verify-gate3-monetary-claim-completeness.sql', sql, 'utf8');
const summary = parity.map((p) => `${p.tsClass.padEnd(8)} ${String(p.tsReason ?? '-').padEnd(22)} producer_proof=${p.producerProves} ${p.text}`);
console.log(summary.join('\n'));
