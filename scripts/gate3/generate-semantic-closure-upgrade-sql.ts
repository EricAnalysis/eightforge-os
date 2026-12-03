/**
 * V1 final closure, historical generation safety: writes
 * scripts/sql/verify-gate3-semantic-closure-upgrade-{pre,post}.sql.
 *
 * The pre state is what earlier producers published and the 20261117240000
 * rules verified for the Codex re-audit counterexamples. Date, party and
 * NTE-role payloads come from the PRODUCTION evidence_v1 producer (it still
 * proposes them; the database refuses them). For an incomplete monetary token
 * or a competing ceiling the current producer proposes no proof, so the
 * payload carries the digits-only NTE span that pre-closure producers
 * published (the pre-F-3 NTE_RE capture, e.g. "not exceed $500" for
 * "$500 000"), with the producer's page text. Run with the existing harness:
 *   python scripts/verify-v1-sql-disposable.py upgrade 20261117240000 \
 *     verify-gate3-semantic-closure-upgrade-pre.sql verify-gate3-semantic-closure-upgrade-post.sql
 *
 * Usage: npx vite-node --config vitest.config.ts scripts/gate3/generate-semantic-closure-upgrade-sql.ts
 */
import { writeFileSync } from 'node:fs';
import { buildEvidenceV1 } from '@/lib/server/documentEvidencePipelineV1';

type Fixture = { k: string; field: string; pages: string[]; revoked: boolean; proof: 'producer' | 'digits_only' };
const TC = 'Total compensation under this Agreement shall not exceed';
const FIXTURES: Fixture[] = [
  { k: 'scu_contractor_disregard', field: 'contractor_name', revoked: true, proof: 'producer',
    pages: ['Contractor: Blue Example LLC\nPlease disregard the listed contractor.'] },
  { k: 'scu_effective_reference_only', field: 'term_start_date', revoked: true, proof: 'producer',
    pages: ['Effective date: March 14, 2030. The effective date is provided for reference only.'] },
  { k: 'scu_expiration_no_force', field: 'expiration_date', revoked: true, proof: 'producer',
    pages: ['Expiration date: March 14, 2030 has no force or effect.'] },
  { k: 'scu_nte_component_cap', field: 'nte_amount', revoked: true, proof: 'producer',
    pages: ['Compensation under this Agreement includes a storage charge not to exceed $50,000.'] },
  { k: 'scu_nte_conditional', field: 'nte_amount', revoked: true, proof: 'producer',
    pages: [`${TC} $500,000 if the board signs off.`] },
  { k: 'scu_nte_conflict_limited_to', field: 'nte_amount', revoked: true, proof: 'digits_only',
    pages: [`${TC} $500,000.`, 'The compensation under this Agreement is limited to $600,000.'] },
  { k: 'scu_nte_currency_spaced', field: 'nte_amount', revoked: true, proof: 'digits_only',
    pages: [`${TC} CAD $500,000.`] },
  { k: 'scu_nte_group_space', field: 'nte_amount', revoked: true, proof: 'digits_only',
    pages: [`${TC} $500 000.`] },
  { k: 'scu_nte_next_sentence_nonbinding', field: 'nte_amount', revoked: true, proof: 'producer',
    pages: [`${TC} $500,000. This figure is for illustration only and is not binding.`] },
  { k: 'scu_nte_signed', field: 'nte_amount', revoked: true, proof: 'digits_only',
    pages: [`${TC} −$500,000.`] },
  { k: 'scu_control_ceiling', field: 'nte_amount', revoked: false, proof: 'producer',
    pages: ['The payment obligation of the Owner under this Agreement shall not exceed $150,000 unless mutually agreed to in writing by both parties.'] },
  { k: 'scu_control_expiration', field: 'expiration_date', revoked: false, proof: 'producer',
    pages: ['Expiration date: March 14, 2030.'] },
  { k: 'scu_control_owner', field: 'owner_name', revoked: false, proof: 'producer',
    pages: ['Owner: City of Example\nContractor: Blue Example LLC'] },
  { k: 'scu_control_total_compensation', field: 'nte_amount', revoked: false, proof: 'producer',
    pages: ['The total compensation under this Contract shall not exceed $2,000,000.', 'A general clause.'] },
];
const PRE_FIX_NTE_RE = new RegExp(
  /\b(?:not[\s\-]+(?:to[\s\-]+)?exceed|nte|maximum\s+(?:amount|contract|price))\b[\s\S]{0,120}?\$\s*([\d,]+(?:\.\d{1,2})?)/.source, 'id');

const built = FIXTURES.map((f) => {
  const pageText = f.pages.map((text, i) => ({ page_number: i + 1, text, source_method: 'pdf_text' as const,
    physical_page_mapping_origin: 'extractor_page' as const }));
  const ev = buildEvidenceV1({ documentTypeHint: 'contract', pageText });
  const path = ['extraction', 'evidence_v1', 'structured_fields', f.field];
  let span: { id: string } | undefined;
  let value: unknown;
  if (f.proof === 'producer') {
    span = (ev.claim_spans ?? []).find((s) => s.source_path.join('/') === path.join('/')) as { id: string } | undefined;
    value = (ev.structured_fields as Record<string, unknown>)[f.field];
    if (!span || value === null || value === undefined) throw new Error(`${f.k}: the producer emitted no ${f.field} proof`);
  } else {
    if ((ev.claim_spans ?? []).some((s) => s.source_path.join('/') === path.join('/'))) {
      throw new Error(`${f.k}: the current producer still proposes this NTE (use proof 'producer')`);
    }
    const page = f.pages.findIndex((p) => PRE_FIX_NTE_RE.test(p));
    const text = f.pages[page]!;
    const m = PRE_FIX_NTE_RE.exec(text) as RegExpExecArray & { indices: Array<[number, number]> };
    const [cs, ce] = m.indices[1]!;
    span = { id: 'digits-only-nte', source_path: path, rule: 'evidence_v1.nte_amount@1', transform: 'decimal',
      layer: 'evidence_v1.page_text', page: page + 1, start: m.index, end: ce, quote: text.slice(m.index, ce),
      capture_start: cs - m.index, capture_end: ce - m.index } as unknown as { id: string };
    value = Number(text.slice(cs, ce).replace(/,/g, ''));
  }
  const type = typeof value === 'number' ? 'number' : f.field.endsWith('_date') ? 'date' : 'text';
  const cand = { source_path: path, evidence_ref: span.id, fact: {
    field_key: f.field, field_type: type,
    field_value_text: type === 'text' ? value : null, field_value_number: type === 'number' ? value : null,
    field_value_date: type === 'date' ? value : null, field_value_boolean: null,
    source: 'evidence_v1', confidence: 0.85, data: null, created_by: null } };
  // Only the field under test is published (the A2 inventory must match the
  // candidates exactly); its located proof and the page text are the producer's.
  const evidence = { ...ev, structured_fields: { [f.field]: value }, section_signals: {}, claim_spans: [span] };
  return { ...f, payload: { extraction: { evidence_v1: evidence } }, cands: [cand] };
});

const q = (v: unknown) => `'${JSON.stringify(v).replace(/'/g, "''")}'::jsonb`;
const s = (v: string) => `'${v.replace(/'/g, "''")}'`;
const header = (part: string) => `-- GENERATED by scripts/gate3/generate-semantic-closure-upgrade-sql.ts (production evidence_v1
-- producer; digits-only NTE proofs where the producer no longer proposes one).
-- V1 final semantic closure upgrade control, part ${part} of 2. DISPOSABLE databases only.
`;

const pre = `${header('1')}-- Run on a database migrated through 20261117240000 (before
-- 20261117250000_gate3_semantic_closure). Commits generations that the
-- pre-closure rules verify, for verify-gate3-semantic-closure-upgrade-post.sql.
\\set ON_ERROR_STOP 1
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'extraction_authority_private' AND p.proname = 'a2_nte_other_subject') THEN
    RAISE EXCEPTION 'upgrade pre-state must be built before 20261117250000';
  END IF;
END $$;
UPDATE extraction_authority_private.canonical_authority_mode SET mode = 'authoritative', reason = 'disposable semantic closure upgrade test';
CREATE TABLE public.sc_upgrade_fixture (k text PRIMARY KEY, id uuid NOT NULL, publication uuid, generation uuid,
  candidates jsonb, field text, revoked boolean);
INSERT INTO public.sc_upgrade_fixture(k, id) VALUES ('org', gen_random_uuid());
INSERT INTO public.organizations(id, name) SELECT id, 'semantic closure upgrade org' FROM public.sc_upgrade_fixture WHERE k = 'org';
SELECT set_config('request.jwt.claim.role', 'service_role', false);
CREATE FUNCTION pg_temp.org() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT id FROM public.sc_upgrade_fixture WHERE k = 'org' $$;
CREATE FUNCTION pg_temp.publish(p_key text, p_payload jsonb, p_cands jsonb, p_field text, p_revoked boolean) RETURNS text LANGUAGE plpgsql AS $$
DECLARE v_doc uuid := gen_random_uuid(); v_art uuid := gen_random_uuid(); v_r record; v_p record; v_g record;
BEGIN
  INSERT INTO public.documents(id, organization_id, name, storage_path, document_type)
    VALUES (v_doc, pg_temp.org(), p_key, 'scu/' || p_key, 'contract');
  INSERT INTO public.extraction_source_artifacts(id, organization_id, source_document_id, source_sha256,
      storage_object_version, media_type_sniffed, byte_length, storage_bucket, storage_path)
    VALUES (v_art, pg_temp.org(), v_doc, repeat('e', 64), 'v1', 'application/pdf', 1, 'documents', 'scu/' || p_key);
  SELECT * INTO v_r FROM public.reserve_blob_extraction_publication(v_doc, pg_temp.org(), 'insert', p_payload, NULL, NULL);
  SELECT * INTO v_p FROM public.publish_verified_blob_extraction_reservation(v_r.reservation_id, 0,
    ARRAY[v_r.candidate_id], v_r.candidate_id, v_art, repeat('e', 64), 'v1', 'scu:' || p_key, 'ci');
  SELECT * INTO v_g FROM public.promote_evidence_qualified_normalization(pg_temp.org(), v_doc, v_p.publication_id,
    'scu:promote:' || p_key, p_cands);
  INSERT INTO public.sc_upgrade_fixture(k, id, publication, generation, candidates, field, revoked)
    VALUES (p_key, v_doc, v_p.publication_id, v_g.generation_id, p_cands, p_field, p_revoked);
  RETURN v_g.generation_status;
END $$;
DO $$
DECLARE v_status text; v_served integer; v_n integer := 0;
BEGIN
${built.map((b) => `  v_status := pg_temp.publish(${s(b.k)}, ${q(b.payload)}, ${q(b.cands)}, ${s(b.field)}, ${b.revoked});
  IF v_status IS DISTINCT FROM 'complete' THEN RAISE EXCEPTION 'pre: % did not verify under the pre-closure rules: %', ${s(b.k)}, v_status; END IF;
  SELECT count(*) INTO v_served FROM public.read_a2_current_document_facts(pg_temp.org(),
    (SELECT id FROM public.sc_upgrade_fixture WHERE k = ${s(b.k)})) WHERE field_key = ${s(b.field)};
  IF v_served <> 1 THEN RAISE EXCEPTION 'pre: % not served (the control would pass for the wrong reason)', ${s(b.k)}; END IF;
  v_n := v_n + 1;`).join('\n')}
  RAISE NOTICE 'SCU0_PRE_CLOSURE_VALUES_SERVED=PASS (% generations complete and served)', v_n;
END $$;
`;

const post = `${header('2')}-- Run on the same database after the pre part and then 20261117250000.
-- SCU1 the upgrade scan revokes exactly the counterexample generations, history kept;
-- SCU2 revoked generations serve nothing, controls keep their authority;
-- SCU3 regeneration through a new A1 publication withholds the values;
-- SCU4 the ledger does not grow from post-upgrade writes.
\\set ON_ERROR_STOP 1
SELECT set_config('request.jwt.claim.role', 'service_role', false);
CREATE FUNCTION pg_temp.org() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT id FROM public.sc_upgrade_fixture WHERE k = 'org' $$;
CREATE FUNCTION pg_temp.f(p text) RETURNS public.sc_upgrade_fixture LANGUAGE sql STABLE AS $$ SELECT * FROM public.sc_upgrade_fixture WHERE k = p $$;
CREATE FUNCTION pg_temp.status(p text) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT max(publication_status) FROM public.read_a2_current_document_facts(pg_temp.org(), (pg_temp.f(p)).id) $$;
CREATE FUNCTION pg_temp.advance(p text) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE v_target public.document_extractions%ROWTYPE; v_version bigint; v_r record; v_p record; v_doc uuid := (pg_temp.f(p)).id;
BEGIN
  SELECT e.* INTO v_target FROM public.document_extractions e
    JOIN public.document_extraction_authority a ON a.preferred_extraction_id = e.id WHERE a.document_id = v_doc;
  SELECT authority_version INTO v_version FROM public.document_extraction_authority WHERE document_id = v_doc;
  SELECT * INTO v_r FROM public.reserve_blob_extraction_publication(v_doc, pg_temp.org(), 'update',
    jsonb_set(v_target.data, '{extraction,diagnostics}', '{"semantic_closure_regeneration":true}'), v_target.id, v_target.data);
  SELECT * INTO v_p FROM public.publish_verified_blob_extraction_reservation(v_r.reservation_id, v_version,
    (SELECT array_agg(e.id ORDER BY e.created_at DESC NULLS FIRST, e.id DESC) FROM public.document_extractions e
      WHERE e.document_id = v_doc AND e.field_key IS NULL),
    v_target.id, NULL, NULL, NULL, 'scu:advance:' || p, 'semantic_regeneration');
  RETURN v_p.publication_id;
END $$;
DO $$
DECLARE v_expected text; v_revoked text; v_f record; v_g record; v_pub uuid; v_reason text; v_verdict text; v_n integer;
BEGIN
  SELECT string_agg(k || '=' || field || '@20261117250000_gate3_semantic_closure', ',' ORDER BY k) INTO v_expected
    FROM public.sc_upgrade_fixture WHERE revoked;
  SELECT string_agg(f.k || '=' || array_to_string(r.field_keys, '+') || '@' || r.revoked_by_migration, ',' ORDER BY f.k) INTO v_revoked
    FROM extraction_authority_private.a2_d1_revoked_generations r JOIN public.sc_upgrade_fixture f ON f.generation = r.generation_id;
  IF v_revoked IS DISTINCT FROM v_expected THEN RAISE EXCEPTION 'SCU1 revoked set: % expected %', v_revoked, v_expected; END IF;
  IF EXISTS (SELECT 1 FROM public.sc_upgrade_fixture f WHERE f.revoked AND (SELECT count(*)
      FROM public.source_output_generation_candidates c WHERE c.generation_id = f.generation AND c.evidence_verdict = 'verified') <> 1) THEN
    RAISE EXCEPTION 'SCU1 pre-closure candidate history changed';
  END IF;
  RAISE NOTICE 'SCU1_UPGRADE_REVOKES_COUNTEREXAMPLE_GENERATIONS_HISTORY_KEPT=PASS %', v_revoked;

  FOR v_f IN SELECT * FROM public.sc_upgrade_fixture WHERE k <> 'org' ORDER BY k LOOP
    IF v_f.revoked THEN
      IF pg_temp.status(v_f.k) IS DISTINCT FROM 'stale'
         OR EXISTS (SELECT 1 FROM public.read_a2_scoped_document_facts(pg_temp.org(), v_f.id)
              WHERE fact_scope IS NOT NULL OR document_coverage <> 'nonserving') THEN
        RAISE EXCEPTION 'SCU2 % still served: %', v_f.k, pg_temp.status(v_f.k);
      END IF;
    ELSIF pg_temp.status(v_f.k) IS DISTINCT FROM 'complete'
       OR (SELECT count(*) FROM public.read_a2_current_document_facts(pg_temp.org(), v_f.id) WHERE field_key = v_f.field) <> 1 THEN
      RAISE EXCEPTION 'SCU2 control % lost its authority: %', v_f.k, pg_temp.status(v_f.k);
    END IF;
  END LOOP;
  RAISE NOTICE 'SCU2_REVOKED_NONSERVING_CONTROLS_KEEP_AUTHORITY=PASS';

  v_n := 0;
  FOR v_f IN SELECT * FROM public.sc_upgrade_fixture WHERE revoked ORDER BY k LOOP
    v_pub := pg_temp.advance(v_f.k);
    SELECT * INTO v_g FROM public.promote_evidence_qualified_normalization(pg_temp.org(), v_f.id, v_pub,
      'scu:regenerate:' || v_f.k, v_f.candidates);
    SELECT c.evidence_verdict, c.withholding_reason INTO v_verdict, v_reason
      FROM public.source_output_generation_candidates c WHERE c.generation_id = v_g.generation_id;
    IF v_verdict IS DISTINCT FROM 'pending' OR v_reason NOT IN ('claim_role_unproven', 'claim_value_incomplete')
       OR pg_temp.status(v_f.k) IN ('stale', 'complete')
       OR EXISTS (SELECT 1 FROM public.read_a2_current_document_facts(pg_temp.org(), v_f.id) WHERE field_key = v_f.field) THEN
      RAISE EXCEPTION 'SCU3 regeneration of %: verdict % reason % status %', v_f.k, v_verdict, v_reason, pg_temp.status(v_f.k);
    END IF;
    RAISE NOTICE 'SCU3 % regenerated: % % (status %)', v_f.k, v_verdict, v_reason, pg_temp.status(v_f.k);
    v_n := v_n + 1;
  END LOOP;
  RAISE NOTICE 'SCU3_REGENERATION_WITHHOLDS=PASS (% regenerated)', v_n;
  IF (SELECT count(*) FROM extraction_authority_private.a2_d1_revoked_generations)
     <> (SELECT count(*) FROM public.sc_upgrade_fixture WHERE revoked) THEN
    RAISE EXCEPTION 'SCU4 revocation ledger grew';
  END IF;
  RAISE NOTICE 'SCU4_LEDGER_STABLE_AFTER_UPGRADE=PASS';
END $$;
`;
writeFileSync('scripts/sql/verify-gate3-semantic-closure-upgrade-pre.sql', pre, 'utf8');
writeFileSync('scripts/sql/verify-gate3-semantic-closure-upgrade-post.sql', post, 'utf8');
console.log(built.map((b) => `${b.revoked ? 'revoke ' : 'control'} ${b.k} (${b.field}, ${b.proof})`).join('\n'));
