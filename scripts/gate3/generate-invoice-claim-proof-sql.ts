/**
 * Gate 3 invoice claim proofs: writes scripts/sql/verify-gate3-invoice-claim-proofs.sql.
 *
 * Each scenario is invoice page text run through the PRODUCTION path: the
 * typed invoice extractor (extractInvoiceTypedFields), the claim-proof
 * producer (attachTypedFieldClaimSpans) and the A2 candidate builder
 * (buildNormalizationCandidates). The SQL publishes each payload through
 * verified A1, promotes the normalization generation, and asserts every
 * invoice field's verdict and withholding reason. Tampering cases (forged
 * spans, labels, stored values, withholdings) are applied in SQL to the
 * producer's own output.
 *
 * Usage: npx vite-node --config vitest.config.ts scripts/gate3/generate-invoice-claim-proof-sql.ts
 * Never connects to a database.
 */
import { writeFileSync } from 'node:fs';
import { extractInvoiceTypedFields } from '@/lib/invoices/invoiceParser';
import { attachTypedFieldClaimSpans } from '@/lib/server/documentExtraction';
import { buildNormalizationCandidates } from '@/lib/server/sourceBoundNormalizationPublication';

const ORG = '40000000-0000-4000-8000-000000000001';
const DOC = '40000000-0000-4000-8000-000000000002';
const ART = '40000000-0000-4000-8000-000000000003';

type Expect = Record<string, readonly [verdict: string, reason: string | null]>;
type Scenario = { key: string; pages: Array<{ text: string; origin?: string }>; expect: Expect };

const V = ['verified', null] as const;
const P = (reason: string) => ['pending', reason] as const;
const U = (reason: string) => ['unsupported', reason] as const;

const HEADER = [
  'ACME DEBRIS SERVICES LLC',
  'Invoice No. INV-1047',
  'Invoice Date: 01/15/2026',
  'Service Period: 01/01/2026 through 01/31/2026',
  'Vendor: Acme Debris Services LLC',
  'Bill To: City of Springfield',
  'Status: Open',
].join('\n');

const LINES = [
  'Code Description Qty Unit Rate Amount',
  '1A Vegetative debris hauling 100 CY $50.00 $5,000.00',
  '1B Stump removal 50 EA $100.00 $5,000.00',
].join('\n');

const SCENARIOS: Scenario[] = [
  {
    // Subtotal, tax, retainage, prior payments, total and an explicit amount
    // due on one invoice: each proven only by its own label.
    key: 'complete',
    pages: [{ text: `${HEADER}\n${LINES}\nSubtotal: $10,000.00\nSales Tax: $500.00\nRetainage Total 1,000.00\n`
      + 'Previous Payments Total 2,000.00\nInvoice Total: $10,500.00\nAmount Due: $7,500.00' }],
    expect: {
      invoice_number: V, invoice_number_raw: V, invoice_number_normalized: V, invoice_date: V,
      period_start: V, period_end: V, period_through: V, service_period_start: V, service_period_end: V,
      vendor_name: V, client_name: V, invoice_status: V,
      subtotal_amount: V, total_amount: V, current_amount_due: V,
      line_item_count: P('claim_derived_value_unsupported'),
    },
  },
  {
    // No amount-due line: the extractor copies the total; never authority.
    key: 'due-copied',
    pages: [{ text: `${HEADER}\n${LINES}\nSubtotal: $10,000.00\nInvoice Total: $10,000.00` }],
    expect: { total_amount: V, current_amount_due: U('amount_due_not_explicit') },
  },
  {
    // Two totals that disagree: neither is proven.
    key: 'total-conflict',
    pages: [{ text: `${HEADER}\n${LINES}\nInvoice Total: $10,000.00\nGrand Total: $12,000.00\nAmount Due: $10,000.00` }],
    expect: { total_amount: P('claim_label_conflict'), current_amount_due: V },
  },
  {
    // A total across pages that disagrees with the first page.
    key: 'page-conflict',
    pages: [{ text: `${HEADER}\n${LINES}\nInvoice Total: $10,000.00\nAmount Due: $10,000.00` },
      { text: 'Continuation\nInvoice Total: $9,000.00' }],
    expect: { total_amount: P('claim_label_conflict') },
  },
  {
    // Previous balance due, credit and payment lines are other quantities.
    key: 'other-quantities',
    pages: [{ text: `${HEADER}\n${LINES}\nInvoice Total: $10,000.00\nPrevious Balance Due: $3,000.00\n`
      + 'Credits Total 250.00\nPayments Total 1,000.00\nBalance Due: $10,000.00' }],
    expect: { total_amount: V, current_amount_due: V },
  },
  {
    // Numeric invoice number: a lossless number fact; a different number on
    // another page withholds every invoice-number field.
    key: 'number-numeric',
    pages: [{ text: 'Invoice # 1047\nInvoice Date: 01/15/2026\nInvoice Total: $500.00' }],
    expect: { invoice_number: V, invoice_number_raw: V, invoice_number_normalized: V, total_amount: V },
  },
  {
    key: 'number-conflict',
    pages: [{ text: 'Invoice # 1047\nInvoice Total: $500.00' }, { text: 'Invoice # 1048\nremittance copy' }],
    expect: { invoice_number: P('claim_label_conflict'), invoice_number_raw: P('claim_label_conflict') },
  },
  {
    // "Unpaid" is never PAID: the extractor's substring status is withheld.
    key: 'status-unpaid',
    pages: [{ text: 'Invoice # 1047\nStatus: Unpaid\nInvoice Total: $500.00' }],
    expect: { invoice_status: P('claim_value_differs_from_label') },
  },
  {
    // A date without the "Invoice Date" label is not an invoice date.
    key: 'date-unlabeled',
    pages: [{ text: 'Invoice # 1047\nPrinted 02/01/2026\nInvoice Total: $500.00' }],
    expect: { invoice_date: P('claim_label_not_found') },
  },
  {
    // A party name cut short by the next field on its line is never proof.
    key: 'party-truncated',
    pages: [{ text: 'Invoice # 1047\nBill To: City of Springfield Contract #: 89633\nInvoice Total: $500.00' }],
    expect: { client_name: P('claim_value_incomplete'), total_amount: V },
  },
  {
    // Text on an unlocated page proves nothing.
    key: 'unlocated',
    pages: [{ text: 'Invoice # 1047\nInvoice Total: $500.00', origin: 'synthetic_unlocated' }],
    expect: { total_amount: P('claim_page_unlocated'), invoice_number: P('claim_page_unlocated') },
  },
];

function build(scenario: Scenario) {
  const pageText = scenario.pages.map((page, i) => ({ page_number: i + 1, text: page.text, source_method: 'pdf_text',
    ...(page.origin ? { physical_page_mapping_origin: page.origin } : {}) }));
  const typed = extractInvoiceTypedFields({ text: scenario.pages.map((page) => page.text).join('\n\n') });
  const payload = {
    fields: { detected_document_type: 'invoice', typed_fields: typed },
    extraction: { evidence_v1: { parser_version: 'evidence_v1', page_text: pageText, structured_fields: {}, section_signals: {} } },
  };
  attachTypedFieldClaimSpans(payload as never);
  const candidates = buildNormalizationCandidates({ organizationId: ORG, documentId: DOC, sourceArtifactId: ART,
    payload: payload as unknown as Record<string, unknown> });
  return { payload, candidates };
}

const q = (value: unknown) => `'${JSON.stringify(value).replace(/'/g, "''")}'::jsonb`;
const fixtures = SCENARIOS.map((scenario) => {
  const { payload, candidates } = build(scenario);
  return `  ('${scenario.key}', ${q(payload)}, ${q(candidates)}, ${q(scenario.expect)})`;
}).join(',\n');

const sql = `-- GENERATED by scripts/gate3/generate-invoice-claim-proof-sql.ts (production extractor,
-- claim-proof producer and A2 candidate builder). Disposable databases only; rolls back.
-- Gate 3 invoice typed-field claim proofs (migration 20261117130000) through
-- verified A1 publication and A2 normalization promotion.
\\set ON_ERROR_STOP 1
BEGIN;
UPDATE extraction_authority_private.canonical_authority_mode SET mode = 'authoritative', reason = 'disposable invoice proof test';
INSERT INTO public.organizations(id, name) VALUES ('${ORG}', 'invoice proof org');
CREATE TEMP TABLE inv_docs (k text PRIMARY KEY, id uuid NOT NULL);
CREATE TEMP TABLE inv_fixture (k text PRIMARY KEY, payload jsonb NOT NULL, cands jsonb NOT NULL, expect jsonb NOT NULL);
INSERT INTO inv_fixture(k, payload, cands, expect) VALUES
${fixtures};
SELECT set_config('request.jwt.claim.role', 'service_role', false);

-- Publish the payload through verified A1 and promote normalization on it.
CREATE FUNCTION pg_temp.run(p_key text, p_payload jsonb, p_cands jsonb) RETURNS record LANGUAGE plpgsql AS $$
DECLARE v_doc uuid := gen_random_uuid(); v_art uuid := gen_random_uuid(); v_r record; v_p record; v_g record;
BEGIN
  INSERT INTO inv_docs(k, id) VALUES (p_key, v_doc);
  INSERT INTO public.documents(id, organization_id, name, storage_path, document_type)
    VALUES (v_doc, '${ORG}', p_key, 'inv/' || p_key, 'invoice');
  INSERT INTO public.extraction_source_artifacts(id, organization_id, source_document_id, source_sha256,
      storage_object_version, media_type_sniffed, byte_length, storage_bucket, storage_path)
    VALUES (v_art, '${ORG}', v_doc, repeat('b', 64), 'v1', 'application/pdf', 1, 'documents', 'inv/' || p_key);
  SELECT * INTO v_r FROM public.reserve_blob_extraction_publication(v_doc, '${ORG}', 'insert', p_payload, NULL, NULL);
  SELECT * INTO v_p FROM public.publish_verified_blob_extraction_reservation(v_r.reservation_id, 0,
    ARRAY[v_r.candidate_id], v_r.candidate_id, v_art, repeat('b', 64), 'v1', 'inv:' || p_key, 'ci');
  SELECT * INTO v_g FROM public.promote_evidence_qualified_normalization('${ORG}', v_doc, v_p.publication_id,
    'inv:promote:' || p_key, p_cands);
  RETURN v_g;
END $$;
-- field_key -> [verdict, reason] for the generation.
CREATE FUNCTION pg_temp.verdicts(p_generation uuid) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT coalesce(jsonb_object_agg(c.fact->>'field_key', jsonb_build_array(c.evidence_verdict, c.withholding_reason)), '{}')
  FROM public.source_output_generation_candidates c WHERE c.generation_id = p_generation $$;
CREATE FUNCTION pg_temp.span_index(p_payload jsonb, p_key text) RETURNS integer LANGUAGE sql IMMUTABLE AS $$
  SELECT (n - 1)::integer FROM jsonb_array_elements(p_payload #> '{extraction,evidence_v1,claim_spans}') WITH ORDINALITY s(v, n)
  WHERE s.v->'source_path' = jsonb_build_array('fields', 'typed_fields', p_key) $$;

DO $$
DECLARE v_f record; v_g record; v_got jsonb; v_k text; v_p jsonb; v_i integer; v_case record;
BEGIN
  -- INV1: each scenario, as produced, gives exactly the expected per-field outcome.
  FOR v_f IN SELECT * FROM inv_fixture ORDER BY k LOOP
    v_g := pg_temp.run(v_f.k, v_f.payload, v_f.cands);
    v_got := pg_temp.verdicts(v_g.generation_id);
    FOR v_k IN SELECT jsonb_object_keys(v_f.expect) LOOP
      IF v_got->v_k IS DISTINCT FROM v_f.expect->v_k THEN
        RAISE EXCEPTION 'INV1 % %: got % expected % (all: %)', v_f.k, v_k, v_got->v_k, v_f.expect->v_k, v_got;
      END IF;
    END LOOP;
    RAISE NOTICE 'INV1 % %', v_f.k, v_got;
  END LOOP;
  -- A withheld field keeps the invoice generation partial (P-A): nothing is
  -- activated until every field is proven; a copied amount due is never verified.
  IF (SELECT g.status FROM public.source_output_generations g JOIN inv_docs d ON d.id = g.document_id
      WHERE d.k = 'complete' AND g.owner = 'normalization') IS DISTINCT FROM 'evidence_qualified_partial'
     OR EXISTS (SELECT 1 FROM public.source_output_generation_candidates c
       JOIN public.source_output_generations g ON g.id = c.generation_id JOIN inv_docs d ON d.id = g.document_id
       WHERE d.k = 'due-copied' AND c.fact->>'field_key' = 'current_amount_due' AND c.evidence_verdict = 'verified') THEN
    RAISE EXCEPTION 'INV1 generation status or copied amount due';
  END IF;
  RAISE NOTICE 'INV1_PRODUCTION_INVOICE_PROOFS_AND_WITHHOLDINGS=PASS';

  -- INV2: tampering with the producer's own output is refused.
  SELECT payload INTO v_p FROM inv_fixture WHERE k = 'complete';
  FOR v_case IN SELECT * FROM (VALUES
    -- the stored total no longer equals its labelled source value
    ('stored-total', 'total_amount', jsonb_set(v_p, '{fields,typed_fields,total_amount}', '11000'), 'claim_span_invalid'),
    -- the total's proof shifted onto the tax line
    ('label-tax', 'total_amount', (SELECT jsonb_set(v_p, ARRAY['extraction','evidence_v1','claim_spans', pg_temp.span_index(v_p, 'total_amount')::text, 'quote'],
       '"Sales Tax: $500.00"')), 'claim_span_invalid'),
    -- the amount-due basis says copied: never an amount due, proof or not
    ('basis-copied', 'current_amount_due', jsonb_set(v_p, '{fields,typed_fields,raw_sections,current_amount_due_basis}', '"total_fallback"'),
       'amount_due_not_explicit'),
    -- a second, different amount-due line added to the page text
    ('page-edit', 'current_amount_due', jsonb_set(v_p, '{extraction,evidence_v1,page_text,0,text}',
       to_jsonb((v_p #>> '{extraction,evidence_v1,page_text,0,text}') || E'\\nTotal Due: $8,000.00')), 'claim_span_invalid'),
    -- a vendor proof whose label is the client's
    ('vendor-label', 'vendor_name', (SELECT jsonb_set(v_p, ARRAY['extraction','evidence_v1','claim_spans', pg_temp.span_index(v_p, 'vendor_name')::text],
       (v_p #> ARRAY['extraction','evidence_v1','claim_spans', pg_temp.span_index(v_p, 'client_name')::text])
         || jsonb_build_object('source_path', '["fields","typed_fields","vendor_name"]'::jsonb,
              'id', v_p #> ARRAY['extraction','evidence_v1','claim_spans', pg_temp.span_index(v_p, 'vendor_name')::text, 'id']))), 'claim_span_invalid')
  ) t(k, field, payload, reason) LOOP
    v_g := pg_temp.run('tamper-' || v_case.k, v_case.payload, (SELECT cands FROM inv_fixture WHERE k = 'complete'));
    v_got := pg_temp.verdicts(v_g.generation_id);
    IF v_got->v_case.field IS DISTINCT FROM jsonb_build_array('unsupported', v_case.reason) THEN
      RAISE EXCEPTION 'INV2 %: % (expected unsupported %)', v_case.k, v_got->v_case.field, v_case.reason;
    END IF;
    RAISE NOTICE 'INV2 % refused: %', v_case.k, v_case.reason;
  END LOOP;
  -- A withholding can explain, never verify: a forged withholding on a proven
  -- field changes nothing; one outside the closed set is ignored.
  v_g := pg_temp.run('withholding-forged', jsonb_set(v_p, '{extraction,evidence_v1,claim_withholdings}', jsonb_build_array(
      jsonb_build_object('source_path', '["fields","typed_fields","total_amount"]'::jsonb, 'reason', 'claim_label_conflict'),
      jsonb_build_object('source_path', '["fields","typed_fields","line_item_count"]'::jsonb, 'reason', 'verified'))),
    (SELECT cands FROM inv_fixture WHERE k = 'complete'));
  v_got := pg_temp.verdicts(v_g.generation_id);
  IF v_got->'total_amount' IS DISTINCT FROM '["verified", null]'::jsonb
     OR v_got->'line_item_count' IS DISTINCT FROM '["pending", "claim_evidence_missing"]'::jsonb THEN
    RAISE EXCEPTION 'INV2 forged withholding: %', v_got;
  END IF;
  RAISE NOTICE 'INV2_TAMPERED_INVOICE_PROOFS_REFUSED=PASS';

  -- INV3: the SQL mirrors match the TypeScript normalizers (shared vectors).
  FOR v_case IN SELECT * FROM (VALUES ('INV-1047', 'INV-1047'), ('inv 0047', 'INV-47'), ('2026-7', '2026-007'),
      ('20260007', '2026-007'), ('2026-1234', '2026-1234'), ('A/B 12', 'A-B-12'), ('  ', NULL), ('1047', '1047'),
      ('INV000', 'INV-0')) t(input, expected) LOOP
    IF extraction_authority_private.a2_invoice_number_v1(v_case.input) IS DISTINCT FROM v_case.expected THEN
      RAISE EXCEPTION 'INV3 invoice number % -> %', v_case.input, extraction_authority_private.a2_invoice_number_v1(v_case.input);
    END IF;
  END LOOP;
  FOR v_case IN SELECT * FROM (VALUES ('Acme Debris Services LLC', 'Acme Debris Services LLC'),
      ('ACME DEBRIS SERVICES, INC', 'Acme Debris Services, Inc.'), ('Vendor: City of Springfield', 'City of Springfield'),
      ('Acme Co Invoice No 12', 'Acme Co'), ('Acme 555-123-4567 Co', 'Acme Co'), ('AB', NULL), ('$1,000.00', NULL),
      ('ROADWAYS LLC', 'Roadways LLC')) t(input, expected) LOOP
    IF extraction_authority_private.a2_invoice_party_name_v1(v_case.input) IS DISTINCT FROM v_case.expected THEN
      RAISE EXCEPTION 'INV3 party % -> %', v_case.input, extraction_authority_private.a2_invoice_party_name_v1(v_case.input);
    END IF;
  END LOOP;
  RAISE NOTICE 'INV3_SQL_INVOICE_NORMALIZERS_MIRROR_EXTRACTOR=PASS';
END $$;
ROLLBACK;
`;

writeFileSync('scripts/sql/verify-gate3-invoice-claim-proofs.sql', sql, 'utf8');
console.log(JSON.stringify(SCENARIOS.map((s) => s.key)));
