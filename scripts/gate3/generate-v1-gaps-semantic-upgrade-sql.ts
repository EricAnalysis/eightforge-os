/**
 * V1 remaining acceptance gaps, historical generation safety: writes
 * scripts/sql/verify-v1-gaps-semantic-upgrade-<checkpoint>-{pre,post}.sql for
 * the two checkpoints the corrected acceptance audit names:
 *   290000  the database before 20261117300000: generations the earlier rules
 *           verified, including the valid executed capital-planning expiration
 *           date that 20261117300000 revoked by mistake;
 *   300000  the database before 20261117310000 (de401328): generations the
 *           20261117300000 rules verified.
 * The post part proves each revocation is recorded by the migration that made
 * it (the ledger is immutable history, kept as written), revoked generations
 * serve nothing, controls keep their authority, and regeneration through a new
 * A1 publication (the supported recovery path) withholds the unsupported
 * claims and serves the valid date again.
 *
 *   npx vite-node --config vitest.config.ts scripts/gate3/generate-v1-gaps-semantic-upgrade-sql.ts
 *   python scripts/verify-v1-sql-disposable.py upgrade 20261117290000 \
 *     verify-v1-gaps-semantic-upgrade-290000-pre.sql verify-v1-gaps-semantic-upgrade-290000-post.sql
 *   python scripts/verify-v1-sql-disposable.py upgrade 20261117300000 \
 *     verify-v1-gaps-semantic-upgrade-300000-pre.sql verify-v1-gaps-semantic-upgrade-300000-post.sql
 */
import { writeFileSync } from 'node:fs';
import { buildEvidenceV1 } from '@/lib/server/documentEvidencePipelineV1';

type Fixture = { k: string; field: string; pages: string[]; revoked: boolean; proof: 'producer' | 'digits_only';
  /** The migration that revokes it (null: a control that keeps its authority). */
  revokedBy?: string | null;
  /** Regeneration under the corrected rules verifies it again (the valid date). */
  recovers?: boolean };
const M300 = '20261117300000_v1_acceptance_closure';
const M310 = '20261117310000_v1_acceptance_gaps';
const CC = 'Contractor compensation under this agreement shall not exceed';
const ALL_FIXTURES: Array<Fixture & { checkpoints: string[] }> = [
  // The corrected acceptance audit's four historical cases, verbatim.
  { k: 'sgu_wrapped_board_condition', field: 'nte_amount', revoked: true, revokedBy: M310, proof: 'producer', checkpoints: ['290000', '300000'],
    pages: [`${CC} $410,000.`, 'CONDITIONS OF PAYMENT\nThis cap requires a favorable vote of the Board\nbefore it becomes enforceable.'] },
  { k: 'sgu_predecessor_board_condition', field: 'nte_amount', revoked: true, revokedBy: M310, proof: 'producer', checkpoints: ['290000', '300000'],
    pages: ['The cap below requires the City Council to vote in favor.', `${CC} $410,000.`] },
  // The current producer proposes no proof for "± $8,000"; earlier producers' digits-only span is the historical shape.
  { k: 'sgu_plus_minus_amount', field: 'nte_amount', revoked: true, revokedBy: M310, proof: 'digits_only', checkpoints: ['290000', '300000'],
    pages: [`${CC} $410,000 ± $8,000.`] },
  { k: 'sgu_valid_capital_planning_date', field: 'expiration_date', revoked: true, revokedBy: M300, recovers: true, proof: 'producer',
    checkpoints: ['290000'], pages: ['EXECUTED AGREEMENT FOR CAPITAL PLANNING SERVICES\nExpiration date: September 9, 2030.'] },
  // Further variants.
  { k: 'sgu_three_page_board_condition', field: 'nte_amount', revoked: true, revokedBy: M310, proof: 'producer', checkpoints: ['300000'],
    pages: [`${CC} $410,000. Invoices shall be submitted monthly.`, 'City staff shall review invoices.',
      'This cap requires a favorable vote of the Board.'] },
  { k: 'sgu_option_year_cap_far', field: 'nte_amount', revoked: true, revokedBy: M310, proof: 'producer', checkpoints: ['300000'],
    pages: [`${CC} $410,000. Monthly invoices are required. The City shall process them in thirty days.`,
      'OPTION YEARS\nFor each option year, the compensation cap is $510,000.'] },
  { k: 'sgu_wrapped_working_assumption', field: 'expiration_date', revoked: true, revokedBy: M310, proof: 'producer', checkpoints: ['300000'],
    pages: ['Expiration date: September 9, 2030. This date is a working\nassumption for the procurement calendar.'] },
  // Executed-contract controls keep their authority.
  { k: 'sgu_control_executed_cap', field: 'nte_amount', revoked: false, proof: 'producer', checkpoints: ['290000', '300000'],
    pages: [`The parties executed this Agreement on January 11, 2026. ${CC} $410,000.`] },
  { k: 'sgu_control_signed_terms', field: 'nte_amount', revoked: false, proof: 'producer', checkpoints: ['290000', '300000'],
    pages: [`${CC} $410,000. The Board voted to approve the terms of the finalized agreement.`] },
  { k: 'sgu_control_expiration', field: 'expiration_date', revoked: false, proof: 'producer', checkpoints: ['290000', '300000'],
    pages: ['Expiration date: September 9, 2030. The parties approved the Agreement as written.'] },
  { k: 'sgu_control_capital_planning_party', field: 'contractor_name', revoked: false, proof: 'producer', checkpoints: ['290000', '300000'],
    pages: ['Contractor: Birch Field Capital Planning LLC'] },
];
const PRE_FIX_NTE_RE = new RegExp(
  /\b(?:not[\s\-]+(?:to[\s\-]+)?exceed|nte|maximum\s+(?:amount|contract|price))\b[\s\S]{0,120}?\$\s*([\d,]+(?:\.\d{1,2})?)/.source, 'id');

function write(checkpoint: string, FIXTURES: Fixture[]) {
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
const header = (part: string) => `-- GENERATED by scripts/gate3/generate-v1-gaps-semantic-upgrade-sql.ts (production evidence_v1
-- producer; digits-only NTE proofs where the producer no longer proposes one).
-- V1 remaining acceptance gaps, semantic upgrade control from ${checkpoint}, part ${part} of 2.
-- DISPOSABLE databases only.
`;
const guard = checkpoint === '290000'
  ? `  IF EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'extraction_authority_private' AND p.proname = 'a2_final_adjacent_sentences') THEN
    RAISE EXCEPTION 'upgrade pre-state must be built before 20261117300000';
  END IF;`
  : `  IF NOT EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'extraction_authority_private' AND p.proname = 'a2_final_adjacent_sentences')
     OR EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'extraction_authority_private' AND p.proname = 'a2_final_unwrap') THEN
    RAISE EXCEPTION 'upgrade pre-state must be built through 20261117300000 and before 20261117310000';
  END IF;`;

const pre = `${header('1')}-- Run on a database migrated through 20261117${checkpoint}. Commits generations
-- that the rules at that checkpoint verify, for the matching post part.
\\set ON_ERROR_STOP 1
DO $$ BEGIN
${guard}
END $$;
UPDATE extraction_authority_private.canonical_authority_mode SET mode = 'authoritative', reason = 'disposable V1 acceptance semantic upgrade test';
CREATE TABLE public.sg_upgrade_fixture (k text PRIMARY KEY, id uuid NOT NULL, publication uuid, generation uuid,
  candidates jsonb, field text, revoked boolean, revoked_by text, recovers boolean);
INSERT INTO public.sg_upgrade_fixture(k, id) VALUES ('org', gen_random_uuid());
INSERT INTO public.organizations(id, name) SELECT id, 'V1 acceptance semantic upgrade org' FROM public.sg_upgrade_fixture WHERE k = 'org';
SELECT set_config('request.jwt.claim.role', 'service_role', false);
CREATE FUNCTION pg_temp.org() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT id FROM public.sg_upgrade_fixture WHERE k = 'org' $$;
CREATE FUNCTION pg_temp.publish(p_key text, p_payload jsonb, p_cands jsonb, p_field text, p_revoked boolean,
  p_revoked_by text, p_recovers boolean) RETURNS text LANGUAGE plpgsql AS $$
DECLARE v_doc uuid := gen_random_uuid(); v_art uuid := gen_random_uuid(); v_r record; v_p record; v_g record;
BEGIN
  INSERT INTO public.documents(id, organization_id, name, storage_path, document_type)
    VALUES (v_doc, pg_temp.org(), p_key, 'sgu/' || p_key, 'contract');
  INSERT INTO public.extraction_source_artifacts(id, organization_id, source_document_id, source_sha256,
      storage_object_version, media_type_sniffed, byte_length, storage_bucket, storage_path)
    VALUES (v_art, pg_temp.org(), v_doc, repeat('e', 64), 'v1', 'application/pdf', 1, 'documents', 'sgu/' || p_key);
  SELECT * INTO v_r FROM public.reserve_blob_extraction_publication(v_doc, pg_temp.org(), 'insert', p_payload, NULL, NULL);
  SELECT * INTO v_p FROM public.publish_verified_blob_extraction_reservation(v_r.reservation_id, 0,
    ARRAY[v_r.candidate_id], v_r.candidate_id, v_art, repeat('e', 64), 'v1', 'sgu:' || p_key, 'ci');
  SELECT * INTO v_g FROM public.promote_evidence_qualified_normalization(pg_temp.org(), v_doc, v_p.publication_id,
    'sgu:promote:' || p_key, p_cands);
  INSERT INTO public.sg_upgrade_fixture(k, id, publication, generation, candidates, field, revoked, revoked_by, recovers)
    VALUES (p_key, v_doc, v_p.publication_id, v_g.generation_id, p_cands, p_field, p_revoked, p_revoked_by, p_recovers);
  RETURN v_g.generation_status;
END $$;
DO $$
DECLARE v_status text; v_served integer; v_n integer := 0;
BEGIN
${built.map((b) => `  v_status := pg_temp.publish(${s(b.k)}, ${q(b.payload)}, ${q(b.cands)}, ${s(b.field)}, ${b.revoked},
    ${b.revokedBy ? s(b.revokedBy) : 'NULL'}, ${b.recovers ? 'true' : 'false'});
  IF v_status IS DISTINCT FROM 'complete' THEN RAISE EXCEPTION 'pre: % did not verify under the pre-closure rules: %', ${s(b.k)}, v_status; END IF;
  SELECT count(*) INTO v_served FROM public.read_a2_current_document_facts(pg_temp.org(),
    (SELECT id FROM public.sg_upgrade_fixture WHERE k = ${s(b.k)})) WHERE field_key = ${s(b.field)};
  IF v_served <> 1 THEN RAISE EXCEPTION 'pre: % not served (the control would pass for the wrong reason)', ${s(b.k)}; END IF;
  v_n := v_n + 1;`).join('\n')}
  RAISE NOTICE 'SGU0_PRE_CLOSURE_VALUES_SERVED=PASS (% generations complete and served)', v_n;
END $$;
`;

const post = `${header('2')}-- Run on the same database after the pre part and the migrations through 20261117310000.
-- SGU1 each counterexample generation is revoked, recorded by the migration that revoked it (history kept);
-- SGU2 revoked generations serve nothing, controls keep their authority;
-- SGU3 regeneration through a new A1 publication withholds the unsupported claims and serves
--      the valid date again (the immutable ledger entry stays as written);
-- SGU4 the ledger does not grow from post-upgrade writes.
\\set ON_ERROR_STOP 1
SELECT set_config('request.jwt.claim.role', 'service_role', false);
CREATE FUNCTION pg_temp.org() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT id FROM public.sg_upgrade_fixture WHERE k = 'org' $$;
CREATE FUNCTION pg_temp.f(p text) RETURNS public.sg_upgrade_fixture LANGUAGE sql STABLE AS $$ SELECT * FROM public.sg_upgrade_fixture WHERE k = p $$;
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
    v_target.id, NULL, NULL, NULL, 'sgu:advance:' || p, 'semantic_regeneration');
  RETURN v_p.publication_id;
END $$;
DO $$
DECLARE v_expected text; v_revoked text; v_f record; v_g record; v_pub uuid; v_reason text; v_verdict text; v_n integer;
BEGIN
  SELECT string_agg(k || '=' || field || '@' || revoked_by, ',' ORDER BY k) INTO v_expected
    FROM public.sg_upgrade_fixture WHERE revoked;
  SELECT string_agg(f.k || '=' || array_to_string(r.field_keys, '+') || '@' || r.revoked_by_migration, ',' ORDER BY f.k) INTO v_revoked
    FROM extraction_authority_private.a2_d1_revoked_generations r JOIN public.sg_upgrade_fixture f ON f.generation = r.generation_id;
  IF v_revoked IS DISTINCT FROM v_expected THEN RAISE EXCEPTION 'SGU1 revoked set: % expected %', v_revoked, v_expected; END IF;
  IF EXISTS (SELECT 1 FROM public.sg_upgrade_fixture f WHERE f.revoked AND (SELECT count(*)
      FROM public.source_output_generation_candidates c WHERE c.generation_id = f.generation AND c.evidence_verdict = 'verified') <> 1) THEN
    RAISE EXCEPTION 'SGU1 pre-closure candidate history changed';
  END IF;
  RAISE NOTICE 'SGU1_UPGRADE_REVOKES_COUNTEREXAMPLE_GENERATIONS_HISTORY_KEPT=PASS %', v_revoked;

  FOR v_f IN SELECT * FROM public.sg_upgrade_fixture WHERE k <> 'org' ORDER BY k LOOP
    IF v_f.revoked THEN
      IF pg_temp.status(v_f.k) IS DISTINCT FROM 'stale'
         OR EXISTS (SELECT 1 FROM public.read_a2_scoped_document_facts(pg_temp.org(), v_f.id)
              WHERE fact_scope IS NOT NULL OR document_coverage <> 'nonserving') THEN
        RAISE EXCEPTION 'SGU2 % still served: %', v_f.k, pg_temp.status(v_f.k);
      END IF;
    ELSIF pg_temp.status(v_f.k) IS DISTINCT FROM 'complete'
       OR (SELECT count(*) FROM public.read_a2_current_document_facts(pg_temp.org(), v_f.id) WHERE field_key = v_f.field) <> 1 THEN
      RAISE EXCEPTION 'SGU2 control % lost its authority: %', v_f.k, pg_temp.status(v_f.k);
    END IF;
  END LOOP;
  RAISE NOTICE 'SGU2_REVOKED_NONSERVING_CONTROLS_KEEP_AUTHORITY=PASS';

  v_n := 0;
  FOR v_f IN SELECT * FROM public.sg_upgrade_fixture WHERE revoked ORDER BY k LOOP
    v_pub := pg_temp.advance(v_f.k);
    SELECT * INTO v_g FROM public.promote_evidence_qualified_normalization(pg_temp.org(), v_f.id, v_pub,
      'sgu:regenerate:' || v_f.k, v_f.candidates);
    SELECT c.evidence_verdict, c.withholding_reason INTO v_verdict, v_reason
      FROM public.source_output_generation_candidates c WHERE c.generation_id = v_g.generation_id;
    IF v_f.recovers THEN
      IF v_verdict IS DISTINCT FROM 'verified' OR pg_temp.status(v_f.k) IS DISTINCT FROM 'complete'
         OR (SELECT count(*) FROM public.read_a2_current_document_facts(pg_temp.org(), v_f.id) WHERE field_key = v_f.field) <> 1
         OR NOT EXISTS (SELECT 1 FROM extraction_authority_private.a2_d1_revoked_generations r
              WHERE r.generation_id = v_f.generation AND r.revoked_by_migration = v_f.revoked_by) THEN
        RAISE EXCEPTION 'SGU3 recovery of %: verdict % status % (ledger entry kept?)', v_f.k, v_verdict, pg_temp.status(v_f.k);
      END IF;
      RAISE NOTICE 'SGU3 % recovered by regeneration: % (status %; % ledger entry kept)', v_f.k, v_verdict, pg_temp.status(v_f.k), v_f.revoked_by;
      v_n := v_n + 1;
      CONTINUE;
    END IF;
    IF v_verdict IS DISTINCT FROM 'pending' OR v_reason NOT IN ('claim_role_unproven', 'claim_value_incomplete')
       OR pg_temp.status(v_f.k) IN ('stale', 'complete')
       OR EXISTS (SELECT 1 FROM public.read_a2_current_document_facts(pg_temp.org(), v_f.id) WHERE field_key = v_f.field) THEN
      RAISE EXCEPTION 'SGU3 regeneration of %: verdict % reason % status %', v_f.k, v_verdict, v_reason, pg_temp.status(v_f.k);
    END IF;
    RAISE NOTICE 'SGU3 % regenerated: % % (status %)', v_f.k, v_verdict, v_reason, pg_temp.status(v_f.k);
    v_n := v_n + 1;
  END LOOP;
  RAISE NOTICE 'SGU3_REGENERATION_WITHHOLDS_UNSUPPORTED_AND_RECOVERS_VALID=PASS (% regenerated)', v_n;
  IF (SELECT count(*) FROM extraction_authority_private.a2_d1_revoked_generations)
     <> (SELECT count(*) FROM public.sg_upgrade_fixture WHERE revoked) THEN
    RAISE EXCEPTION 'SGU4 revocation ledger grew';
  END IF;
  RAISE NOTICE 'SGU4_LEDGER_STABLE_AFTER_UPGRADE=PASS';
END $$;
`;
writeFileSync(`scripts/sql/verify-v1-gaps-semantic-upgrade-${checkpoint}-pre.sql`, pre, 'utf8');
writeFileSync(`scripts/sql/verify-v1-gaps-semantic-upgrade-${checkpoint}-post.sql`, post, 'utf8');
console.log(`checkpoint ${checkpoint}\n` + built.map((b) =>
  `${b.revoked ? `revoke  (${b.revokedBy}${b.recovers ? ', recovers' : ''})` : 'control'} ${b.k} (${b.field}, ${b.proof})`).join('\n'));
}
for (const checkpoint of ['290000', '300000']) {
  write(checkpoint, ALL_FIXTURES.filter((f) => f.checkpoints.includes(checkpoint)));
}
