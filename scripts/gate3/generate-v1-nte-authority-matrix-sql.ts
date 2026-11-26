/**
 * Owner decision, contract NTE semantic authority (2026-11-26): writes
 * scripts/sql/verify-v1-nte-authority-matrix.sql.
 *
 * Two separate judgments per case, never collapsed into one outcome:
 *   amount         what the production evidence_v1 producer extracts, and what the
 *                  A2 candidate keeps as source evidence (asserted here and in SQL);
 *   authorization  what A1 publication + A2 promotion + the guarded reader make of it:
 *                    authorized            verified and served as the current ceiling
 *                    conditional           claim_authorization_conditional: stated, but its
 *                                          initial authorization waits on a condition
 *                    unresolved_scope      claim_value_incomplete: which amount governs
 *                                          (initial vs renewal, or a competing ceiling) is
 *                                          not established by the text
 *                    not_authoritative     claim_role_unproven: proposed, draft, nonbinding
 * Cases (the owner's ten, numbered): 1 established NTE, increase permitted subject to
 * funding; 2 established NTE, increase requires an executed amendment; 3 initial NTE
 * conditional on approval; 4 initial NTE conditional on funding; 5 executed amendment
 * establishing an increased NTE; 6 unsupported proposed increase (base, and a draft
 * amendment); 7 unrelated warranty limitation; 8 genuine competing ceiling; 9
 * renewal-specific ceiling; 10 unresolved initial-versus-renewal scope.
 *
 * Usage: npx vite-node --config vitest.config.ts scripts/gate3/generate-v1-nte-authority-matrix-sql.ts
 */
import { writeFileSync } from 'node:fs';
import { buildEvidenceV1 } from '@/lib/server/documentEvidencePipelineV1';

type Authorization = 'authorized' | 'conditional' | 'unresolved_scope' | 'not_authoritative';
const REASON: Record<Authorization, string | null> = {
  authorized: null, conditional: 'claim_authorization_conditional',
  unresolved_scope: 'claim_value_incomplete', not_authoritative: 'claim_role_unproven',
};
type Case = { n: number; k: string; amount: number; authorization: Authorization; pages: string[];
  /** The producer itself withholds the amount (two readable ceilings): the SQL replays the historical digits-only span. */
  producerWithheld?: 'claim_value_incomplete' };
const CC = 'Contractor compensation under this agreement shall not exceed $410,000.';
const CASES: Case[] = [
  { n: 1, k: 'm01_increase_permitted_subject_to_funding', amount: 410000, authorization: 'authorized',
    pages: [CC, 'The not-to-exceed amount may be increased by the parties, subject to the appropriation of additional funds by the City Council.'] },
  { n: 1, k: 'm01b_additional_funding_may_be_authorized', amount: 410000, authorization: 'authorized',
    pages: [CC, 'Additional funding may be authorized subject to the applicable contractual approval requirements.'] },
  { n: 2, k: 'm02_increase_requires_executed_amendment', amount: 410000, authorization: 'authorized',
    pages: [CC, 'Any increase in the stated ceiling requires a written amendment executed by both parties.'] },
  { n: 2, k: 'm02b_ceiling_may_not_be_exceeded_without_amendment', amount: 410000, authorization: 'authorized',
    pages: [CC, 'The stated ceiling may not be exceeded unless an amendment is executed and funds are appropriated.'] },
  { n: 3, k: 'm03_initial_conditional_on_approval', amount: 410000, authorization: 'conditional',
    pages: [CC, 'The contractor may bill up to the stated ceiling only after the Board approves this agreement by roll-call vote.'] },
  { n: 4, k: 'm04_initial_conditional_on_funding', amount: 410000, authorization: 'conditional',
    pages: [CC, 'The parties shall submit monthly invoices.',
      'No obligation to pay the contractor up to the stated ceiling arises unless the County appropriates funds for this agreement.'] },
  { n: 5, k: 'm05_base_before_amendment', amount: 410000, authorization: 'authorized', pages: [CC] },
  { n: 5, k: 'm05_executed_amendment_increase', amount: 480000, authorization: 'authorized',
    pages: ['AMENDMENT NO. 1\nThe parties executed this Amendment on March 3, 2026. Contractor compensation under the agreement shall not exceed $480,000.'] },
  { n: 6, k: 'm06_base_with_unsupported_proposal', amount: 410000, authorization: 'authorized',
    pages: [CC, 'The City has proposed to increase the not-to-exceed amount to $480,000; no amendment has been executed.'] },
  { n: 6, k: 'm06b_draft_proposed_amendment', amount: 480000, authorization: 'not_authoritative',
    pages: ['DRAFT PROPOSED AMENDMENT FOR DISCUSSION ONLY\nContractor compensation under the agreement shall not exceed $480,000.'] },
  { n: 7, k: 'm07_unrelated_warranty_limitation', amount: 410000, authorization: 'authorized',
    pages: [CC, 'During the renewal term, the warranty liability limit is $45,000, and the aggregate compensation ceiling remains $410,000.'] },
  { n: 7, k: 'm07b_equipment_repair_warranty_separate_page', amount: 410000, authorization: 'authorized',
    pages: [CC, 'The extended warranty liability limit is $45,000 for equipment repairs.'] },
  { n: 8, k: 'm08_competing_maximum_payable', amount: 410000, authorization: 'unresolved_scope', producerWithheld: 'claim_value_incomplete',
    pages: [CC, 'The maximum amount payable under this agreement is $450,000.'] },
  { n: 9, k: 'm09_renewal_specific_ceiling', amount: 410000, authorization: 'unresolved_scope',
    pages: [CC, 'During the renewal term, the contract compensation ceiling increases to $510,000.'] },
  { n: 10, k: 'm10_initial_term_scope_unresolved', amount: 410000, authorization: 'unresolved_scope',
    pages: ['Contractor compensation under this agreement for the initial term shall not exceed $410,000.'] },
];

const pagesOf = (texts: readonly string[]) => texts.map((text, i) => ({ page_number: i + 1, text, source_method: 'pdf_text' as const,
  physical_page_mapping_origin: 'extractor_page' as const }));
const path = ['extraction', 'evidence_v1', 'structured_fields', 'nte_amount'];
const q = (v: unknown) => `'${JSON.stringify(v).replace(/'/g, "''")}'::jsonb`;
const s = (v: string | null) => (v == null ? 'NULL' : `'${v.replace(/'/g, "''")}'`);
const summary: string[] = [];
const rows = CASES.map((c) => {
  const ev = buildEvidenceV1({ documentTypeHint: 'contract', pageText: pagesOf(c.pages) }) as {
    claim_spans?: Array<{ id: string; source_path: string[] }>; structured_fields?: Record<string, unknown> };
  let span = (ev.claim_spans ?? []).find((x) => x.source_path.join('/') === path.join('/')) as
    { id: string; source_path: string[] } | undefined;
  const extracted = ev.structured_fields?.nte_amount;
  if (c.producerWithheld) {
    const w = (ev as { claim_withholdings?: Array<{ source_path: string[]; reason: string }> }).claim_withholdings
      ?.find((x) => x.source_path.join('/') === path.join('/'));
    if (span || extracted != null || w?.reason !== c.producerWithheld) {
      throw new Error(c.k + ': producer should withhold the conflicting amount, got ' + String(extracted) + '/' + String(w?.reason));
    }
    // The historical digits-only span a pre-closure producer emitted for the first ceiling.
    const page = c.pages.findIndex((p) => p.includes('$410,000'));
    const text = c.pages[page]!;
    const start = text.indexOf('not exceed $410,000');
    const quote = 'not exceed $410,000';
    span = { id: 'historical-nte', source_path: path, ...{ rule: 'evidence_v1.nte_amount@1', transform: 'decimal',
      layer: 'evidence_v1.page_text', page: page + 1, start, end: start + quote.length, quote,
      capture_start: quote.indexOf('410,000'), capture_end: quote.length } } as unknown as { id: string; source_path: string[] };
    (ev as { structured_fields?: Record<string, unknown> }).structured_fields = { nte_amount: c.amount };
  }
  // Judgment 1: the amount is extracted from the source (independently of its authorization).
  if (!span || (!c.producerWithheld && extracted !== c.amount)) throw new Error(`${c.k}: producer extracted ${String(extracted)} (span ${Boolean(span)}), expected ${c.amount}`);
  summary.push(`case ${String(c.n).padStart(2)} ${c.k}: amount ${c.producerWithheld ? 'withheld by producer (' + c.producerWithheld + '); historical span ' : ''}${c.amount} -> ${c.authorization}`);
  const fact = { field_key: 'nte_amount', field_type: 'number', field_value_text: null, field_value_number: c.amount,
    field_value_date: null, field_value_boolean: null, source: 'evidence_v1', confidence: 0.85, data: null, created_by: null };
  const evidence = { ...ev, structured_fields: { nte_amount: c.amount }, section_signals: {}, claim_spans: [span] };
  return `  (${c.n}, ${s(c.k)}, ${c.amount}, ${s(c.authorization)}, ${s(REASON[c.authorization])}, ${q({ extraction: { evidence_v1: evidence } })}, `
    + `${q([{ source_path: path, evidence_ref: span.id, fact }])})`;
});

const sql = `-- GENERATED by scripts/gate3/generate-v1-nte-authority-matrix-sql.ts (production evidence_v1 producer).
-- Owner decision, contract NTE semantic authority: the extracted amount and its authorization
-- status, through A1 publication, A2 promotion and the guarded reader. DISPOSABLE databases only; rolls back.
\\set ON_ERROR_STOP 1
BEGIN;
UPDATE extraction_authority_private.canonical_authority_mode SET mode = 'authoritative', reason = 'disposable NTE authority matrix';
SELECT set_config('request.jwt.claim.role', 'service_role', true);
INSERT INTO public.organizations(id, name) VALUES ('ef261126-0000-4000-8000-000000000001', 'NTE authority matrix');
CREATE TEMP TABLE nm (n integer, k text, amount numeric, authorization_status text, reason text, payload jsonb, cands jsonb);
INSERT INTO nm VALUES
${rows.join(',\n')};
DO $$
DECLARE c record; v_doc uuid; v_art uuid; v_r record; v_p record; v_g record; v_cand record; v_served integer; v_bad integer := 0;
  v_org constant uuid := 'ef261126-0000-4000-8000-000000000001'; v_status text; v_ok boolean;
BEGIN
  FOR c IN SELECT * FROM nm ORDER BY n, k LOOP
    v_doc := gen_random_uuid(); v_art := gen_random_uuid();
    INSERT INTO public.documents(id, organization_id, name, storage_path, document_type) VALUES (v_doc, v_org, c.k, 'nm/' || c.k, 'contract');
    INSERT INTO public.extraction_source_artifacts(id, organization_id, source_document_id, source_sha256, storage_object_version,
        media_type_sniffed, byte_length, storage_bucket, storage_path)
      VALUES (v_art, v_org, v_doc, repeat('e', 64), 'v1', 'application/pdf', 1, 'documents', 'nm/' || c.k);
    SELECT * INTO v_r FROM public.reserve_blob_extraction_publication(v_doc, v_org, 'insert', c.payload, NULL, NULL);
    SELECT * INTO v_p FROM public.publish_verified_blob_extraction_reservation(v_r.reservation_id, 0, ARRAY[v_r.candidate_id],
      v_r.candidate_id, v_art, repeat('e', 64), 'v1', 'nm:' || c.k, 'ci');
    SELECT * INTO v_g FROM public.promote_evidence_qualified_normalization(v_org, v_doc, v_p.publication_id, 'nm:promote:' || c.k, c.cands);
    SELECT x.evidence_verdict, x.withholding_reason, (x.fact->>'field_value_number')::numeric AS kept, x.evidence_ref INTO v_cand
      FROM public.source_output_generation_candidates x WHERE x.generation_id = v_g.generation_id;
    SELECT count(*) INTO v_served FROM public.read_a2_current_document_facts(v_org, v_doc)
     WHERE field_key = 'nte_amount' AND field_value_number = c.amount;
    v_status := CASE WHEN v_cand.evidence_verdict = 'verified' AND v_served = 1 THEN 'authorized'
      WHEN v_cand.withholding_reason = 'claim_authorization_conditional' THEN 'conditional'
      WHEN v_cand.withholding_reason = 'claim_value_incomplete' THEN 'unresolved_scope'
      WHEN v_cand.withholding_reason = 'claim_role_unproven' THEN 'not_authoritative' ELSE 'other' END;
    -- Judgment 1 (amount kept as evidence) and judgment 2 (authorization), separately.
    v_ok := v_cand.kept = c.amount AND v_cand.evidence_ref IS NOT NULL
      AND v_status = c.authorization_status AND v_cand.withholding_reason IS NOT DISTINCT FROM c.reason
      AND (c.authorization_status = 'authorized') = (v_served = 1);
    RAISE NOTICE 'NM case % %: amount kept % (expected %), authorization % (expected %), reason %, served % %', c.n, c.k,
      v_cand.kept, c.amount, v_status, c.authorization_status, coalesce(v_cand.withholding_reason, '-'), v_served,
      CASE WHEN v_ok THEN 'ok' ELSE 'MISMATCH' END;
    IF NOT v_ok THEN v_bad := v_bad + 1; END IF;
  END LOOP;
  IF v_bad > 0 THEN RAISE EXCEPTION 'NTE_AUTHORITY_MATRIX=FAIL (% mismatches)', v_bad; END IF;
  RAISE NOTICE 'NTE_AUTHORITY_MATRIX=PASS (% cases)', (SELECT count(*) FROM nm);
END $$;
ROLLBACK;
`;
writeFileSync('scripts/sql/verify-v1-nte-authority-matrix.sql', sql, 'utf8');
console.log(summary.join('\n'));
