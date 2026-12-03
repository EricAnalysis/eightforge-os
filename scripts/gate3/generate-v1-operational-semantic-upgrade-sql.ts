/**
 * V1 operational blocker closure, historical semantic authority (V1-S1/S2/S3):
 * writes scripts/sql/verify-v1-operational-semantic-upgrade-<checkpoint>-{pre,post}.sql.
 *
 * The pre part publishes each case through the ordinary A1 publication and A2
 * promotion of the checkpoint database (production evidence_v1 producer
 * payloads) and records what the checkpoint verified and served, the
 * revocation ledger and the publication evidence. The post part, after the
 * remaining migrations through 20261117320400, proves:
 *   OU1 earlier ledger rows and publication evidence are unchanged;
 *   OU2 a conditional or competing ceiling the checkpoint served is revoked
 *       (by the migration named for the case) and serves nothing;
 *   OU3 a valid ceiling the checkpoint served keeps serving unless an earlier
 *       migration's recorded revocation holds it; a held one stays held;
 *   OU4 republication through a new A1 publication withholds every invalid
 *       ceiling and verifies and serves every valid one (the recovery path),
 *       leaving the original generation and its ledger row as recorded;
 *   OU5 post-upgrade writes add no ledger rows.
 * Checkpoints: 320300 (the readiness baseline 2beb045 / e9bc814) and 300000
 * (before 310000 and 320000, whose rules revoked some valid aggregates).
 *
 *   npx vite-node --config vitest.config.ts scripts/gate3/generate-v1-operational-semantic-upgrade-sql.ts
 *   python scripts/verify-v1-sql-disposable.py upgrade 20261117320300 \
 *     verify-v1-operational-semantic-upgrade-320300-pre.sql verify-v1-operational-semantic-upgrade-320300-post.sql
 *   python scripts/verify-v1-sql-disposable.py upgrade 20261117300000 \
 *     verify-v1-operational-semantic-upgrade-300000-pre.sql verify-v1-operational-semantic-upgrade-300000-post.sql
 */
import { writeFileSync } from 'node:fs';
import { buildEvidenceV1 } from '@/lib/server/documentEvidencePipelineV1';

const M320400 = '20261117320400_v1_operational_semantic_scope';
const CC = 'Contractor compensation under this agreement shall not exceed $410,000.';
type Fixture = {
  k: string; pages: string[];
  /** invalid: must never serve after the upgrade; valid: must keep or recover authority. */
  cls: 'invalid' | 'valid';
  /** Republication withholding reason for an invalid ceiling. */
  reason?: 'claim_role_unproven' | 'claim_value_incomplete' | 'claim_authorization_conditional';
  /** The migration expected to revoke it when the checkpoint served it (null: any later migration). */
  revokedBy?: string | null;
};
const FIXTURES: Fixture[] = [
  // Readiness audit (verbatim) — the two conditional ceilings, the valid restated aggregate.
  { k: 'ra_appropriation_in_later_article', cls: 'invalid', reason: 'claim_authorization_conditional', revokedBy: M320400,
    pages: [CC, 'The parties shall submit monthly invoices.',
      'No obligation to pay the contractor up to the stated ceiling arises unless the County appropriates funds for this agreement.'] },
  { k: 'ra_board_roll_call_in_later_article', cls: 'invalid', reason: 'claim_authorization_conditional', revokedBy: M320400,
    pages: [CC, 'The parties shall submit monthly invoices.',
      'THE CONTRACTOR MAY BILL UP TO THE STATED CEILING ONLY AFTER THE BOARD\nAPPROVES THIS AGREEMENT BY ROLL-CALL VOTE.'] },
  { k: 'ra_ancillary_limit_and_aggregate_restated', cls: 'valid',
    pages: [CC, 'During the renewal term, the warranty liability limit is $45,000, and the aggregate compensation ceiling remains $410,000.'] },
  { k: 'ra_renewal_has_different_compensation_cap', cls: 'invalid', reason: 'claim_value_incomplete', revokedBy: null,
    pages: [CC, 'During the renewal term, the contract compensation ceiling increases to $510,000.'] },
  { k: 'ra_signed_approval_evidence', cls: 'valid',
    pages: ['The Board approved this agreement by roll-call vote on March 2, 2026.\n\n' + CC] },
  // November 26 independent cases and adversarial variants.
  { k: 'n26_comptroller_certification', cls: 'invalid', reason: 'claim_role_unproven', revokedBy: null,
    pages: [CC, 'Invoicing and reporting instructions appear in Appendix B.', 'This cap applies only if the Comptroller certifies availability of funds.'] },
  { k: 'n26_warranty_sublimit_distinct', cls: 'valid',
    pages: [CC + ' Invoices are due monthly. Payment instructions are in Appendix B.', 'The extended warranty liability limit is $45,000 for equipment repairs.'] },
  { k: 'os_written_amendment_execution', cls: 'invalid', reason: 'claim_authorization_conditional', revokedBy: M320400,
    pages: [CC, 'Billing against the stated ceiling may begin only after a written amendment is executed by both parties.'] },
  { k: 'os_multiple_unrelated_limits_restated', cls: 'valid',
    pages: [CC, 'During the renewal term, the deductible is $5,000, the liability cap is $45,000, and the aggregate compensation ceiling remains $410,000.'] },
  { k: 'os_control_executed_cap', cls: 'valid',
    pages: [`The parties executed this Agreement on January 11, 2026. ${CC}`] },
  // Owner decision (NTE authority): an established ceiling whose increase is conditioned stays the
  // current ceiling; an unsupported proposed increase neither competes nor becomes authoritative.
  { k: 'own_increase_permitted_subject_to_funding', cls: 'valid',
    pages: [CC, 'The not-to-exceed amount may be increased by the parties, subject to the appropriation of additional funds by the City Council.'] },
  { k: 'own_base_with_unsupported_proposal', cls: 'valid',
    pages: [CC, 'The City has proposed to increase the not-to-exceed amount to $480,000; no amendment has been executed.'] },
];

const pagesOf = (texts: readonly string[]) => texts.map((text, i) => ({ page_number: i + 1, text, source_method: 'pdf_text' as const,
  physical_page_mapping_origin: 'extractor_page' as const }));
const path = ['extraction', 'evidence_v1', 'structured_fields', 'nte_amount'];
const built = FIXTURES.map((f) => {
  const ev = buildEvidenceV1({ documentTypeHint: 'contract', pageText: pagesOf(f.pages) }) as {
    claim_spans?: Array<{ id: string; source_path: string[] }>; structured_fields?: Record<string, unknown> };
  const span = (ev.claim_spans ?? []).find((s) => s.source_path.join('/') === path.join('/'));
  if (!span || ev.structured_fields?.nte_amount !== 410000) throw new Error(`${f.k}: producer emitted no $410,000 proof`);
  const fact = { field_key: 'nte_amount', field_type: 'number', field_value_text: null, field_value_number: 410000,
    field_value_date: null, field_value_boolean: null, source: 'evidence_v1', confidence: 0.85, data: null, created_by: null };
  // The NTE field alone (as generate-v1-gaps-semantic-upgrade-sql.ts): the A2 inventory is then exactly this claim.
  const evidence = { ...ev, structured_fields: { nte_amount: 410000 }, section_signals: {}, claim_spans: [span] };
  return { ...f, payload: { extraction: { evidence_v1: evidence } }, cands: [{ source_path: path, evidence_ref: span.id, fact }] };
});
const q = (v: unknown) => `'${JSON.stringify(v).replace(/'/g, "''")}'::jsonb`;
const s = (v: string | null | undefined) => (v == null ? 'NULL' : `'${v.replace(/'/g, "''")}'`);

function write(checkpoint: '320300' | '300000') {
  const guard = checkpoint === '320300'
    ? `  IF to_regprocedure('extraction_authority_private.a2_final_named_claim(text,text)') IS NULL
     OR to_regprocedure('extraction_authority_private.a2_final_ceiling_reference(text)') IS NOT NULL THEN
    RAISE EXCEPTION 'upgrade pre-state must be built through 20261117320300 and before 20261117320400';
  END IF;`
    : `  IF to_regprocedure('extraction_authority_private.a2_final_adjacent_sentences(jsonb,text)') IS NULL
     OR to_regprocedure('extraction_authority_private.a2_final_unwrap(text)') IS NOT NULL THEN
    RAISE EXCEPTION 'upgrade pre-state must be built through 20261117300000 and before 20261117310000';
  END IF;`;
  const header = (part: string) => `-- GENERATED by scripts/gate3/generate-v1-operational-semantic-upgrade-sql.ts (production
-- evidence_v1 producer). V1 operational blocker closure, historical semantic authority from
-- checkpoint 20261117${checkpoint}, part ${part} of 2. DISPOSABLE databases only.
`;
  const publishes = built.map((b) => `  PERFORM pg_temp.publish(${s(b.k)}, ${q(b.payload)}, ${q(b.cands)}, ${s(b.cls)}, ${s(b.reason)}, ${s(b.revokedBy ?? null)});`).join('\n');
  const pre = `${header('1')}-- Run on a database migrated through 20261117${checkpoint}. Commits (part 2 reads it).
\\set ON_ERROR_STOP 1
DO $$ BEGIN
${guard}
END $$;
UPDATE extraction_authority_private.canonical_authority_mode SET mode = 'authoritative', reason = 'disposable V1 operational semantic upgrade test';
CREATE TABLE public.ou_upgrade_fixture (k text PRIMARY KEY, id uuid NOT NULL, publication uuid, generation uuid, candidates jsonb,
  cls text, reason text, revoked_by text, pre_status text, pre_served integer, pre_digest text);
CREATE TABLE public.ou_ledger_before AS SELECT generation_id, field_keys, revoked_by_migration
  FROM extraction_authority_private.a2_d1_revoked_generations;
INSERT INTO public.ou_upgrade_fixture(k, id) VALUES ('org', gen_random_uuid());
INSERT INTO public.organizations(id, name) SELECT id, 'V1 operational semantic upgrade org' FROM public.ou_upgrade_fixture WHERE k = 'org';
SELECT set_config('request.jwt.claim.role', 'service_role', false);
CREATE FUNCTION pg_temp.org() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT id FROM public.ou_upgrade_fixture WHERE k = 'org' $$;
CREATE FUNCTION pg_temp.publish(p_key text, p_payload jsonb, p_cands jsonb, p_cls text, p_reason text, p_revoked_by text)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE v_doc uuid := gen_random_uuid(); v_art uuid := gen_random_uuid(); v_r record; v_p record; v_g record; v_served integer;
BEGIN
  INSERT INTO public.documents(id, organization_id, name, storage_path, document_type)
    VALUES (v_doc, pg_temp.org(), p_key, 'ou/' || p_key, 'contract');
  INSERT INTO public.extraction_source_artifacts(id, organization_id, source_document_id, source_sha256,
      storage_object_version, media_type_sniffed, byte_length, storage_bucket, storage_path)
    VALUES (v_art, pg_temp.org(), v_doc, repeat('e', 64), 'v1', 'application/pdf', 1, 'documents', 'ou/' || p_key);
  SELECT * INTO v_r FROM public.reserve_blob_extraction_publication(v_doc, pg_temp.org(), 'insert', p_payload, NULL, NULL);
  SELECT * INTO v_p FROM public.publish_verified_blob_extraction_reservation(v_r.reservation_id, 0,
    ARRAY[v_r.candidate_id], v_r.candidate_id, v_art, repeat('e', 64), 'v1', 'ou:' || p_key, 'ci');
  SELECT * INTO v_g FROM public.promote_evidence_qualified_normalization(pg_temp.org(), v_doc, v_p.publication_id,
    'ou:promote:' || p_key, p_cands);
  SELECT count(*) INTO v_served FROM public.read_a2_current_document_facts(pg_temp.org(), v_doc)
   WHERE field_key = 'nte_amount' AND field_value_number = 410000;
  INSERT INTO public.ou_upgrade_fixture(k, id, publication, generation, candidates, cls, reason, revoked_by, pre_status, pre_served, pre_digest)
    VALUES (p_key, v_doc, v_p.publication_id, v_g.generation_id, p_cands, p_cls, p_reason, p_revoked_by, v_g.generation_status, v_served,
      (SELECT payload_digest_sha256 FROM public.document_extraction_publications WHERE id = v_p.publication_id));
  RAISE NOTICE 'OU0 % (%) at 20261117${checkpoint}: %, served %', p_key, p_cls, v_g.generation_status, v_served;
END $$;
DO $$ BEGIN
${publishes}
  IF EXISTS (SELECT 1 FROM public.ou_upgrade_fixture WHERE k IN ('ra_appropriation_in_later_article', 'ra_board_roll_call_in_later_article')
      AND (pre_status IS DISTINCT FROM 'complete' OR pre_served <> 1)) THEN
    RAISE EXCEPTION 'OU0: the checkpoint should verify and serve the two conditional ceilings (the reported defect)';
  END IF;
  RAISE NOTICE 'OU0_CHECKPOINT_STATE_RECORDED=PASS';
END $$;
`;
  const post = `${header('2')}-- Run on the same database after the pre part and the migrations through 20261117320400.
\\set ON_ERROR_STOP 1
SELECT set_config('request.jwt.claim.role', 'service_role', false);
CREATE FUNCTION pg_temp.org() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT id FROM public.ou_upgrade_fixture WHERE k = 'org' $$;
CREATE FUNCTION pg_temp.f(p text) RETURNS public.ou_upgrade_fixture LANGUAGE sql STABLE AS $$ SELECT * FROM public.ou_upgrade_fixture WHERE k = p $$;
CREATE FUNCTION pg_temp.status(p text) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT max(publication_status) FROM public.read_a2_current_document_facts(pg_temp.org(), (pg_temp.f(p)).id) $$;
CREATE FUNCTION pg_temp.served(p text) RETURNS integer LANGUAGE sql STABLE AS $$
  SELECT count(*)::integer FROM public.read_a2_current_document_facts(pg_temp.org(), (pg_temp.f(p)).id)
   WHERE field_key = 'nte_amount' AND field_value_number = 410000 $$;
CREATE FUNCTION pg_temp.advance(p text) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE v_target public.document_extractions%ROWTYPE; v_version bigint; v_r record; v_p record; v_doc uuid := (pg_temp.f(p)).id;
BEGIN
  SELECT e.* INTO v_target FROM public.document_extractions e
    JOIN public.document_extraction_authority a ON a.preferred_extraction_id = e.id WHERE a.document_id = v_doc;
  SELECT authority_version INTO v_version FROM public.document_extraction_authority WHERE document_id = v_doc;
  SELECT * INTO v_r FROM public.reserve_blob_extraction_publication(v_doc, pg_temp.org(), 'update',
    jsonb_set(v_target.data, '{extraction,diagnostics}', '{"operational_semantic_regeneration_320400":true}'), v_target.id, v_target.data);
  SELECT * INTO v_p FROM public.publish_verified_blob_extraction_reservation(v_r.reservation_id, v_version,
    (SELECT array_agg(e.id ORDER BY e.created_at DESC NULLS FIRST, e.id DESC) FROM public.document_extractions e
      WHERE e.document_id = v_doc AND e.field_key IS NULL),
    v_target.id, NULL, NULL, NULL, 'ou:advance:' || p, 'semantic_regeneration');
  RETURN v_p.publication_id;
END $$;
DO $$
DECLARE f record; v_rev text; v_status text; v_served integer; v_pub uuid; v_g record; v_verdict text; v_reason text; v_ledger bigint;
BEGIN
  -- OU1 earlier ledger rows and the publication evidence are unchanged.
  IF EXISTS (SELECT generation_id, field_keys, revoked_by_migration FROM public.ou_ledger_before
             EXCEPT SELECT generation_id, field_keys, revoked_by_migration FROM extraction_authority_private.a2_d1_revoked_generations)
     OR EXISTS (SELECT 1 FROM public.ou_upgrade_fixture x JOIN public.document_extraction_publications p ON p.id = x.publication
                 WHERE p.payload_digest_sha256 IS DISTINCT FROM x.pre_digest) THEN
    RAISE EXCEPTION 'OU1 a ledger row or publication evidence changed';
  END IF;
  RAISE NOTICE 'OU1_LEDGER_AND_EVIDENCE_PRESERVED=PASS';
  FOR f IN SELECT * FROM public.ou_upgrade_fixture WHERE k <> 'org' ORDER BY k LOOP
    SELECT r.revoked_by_migration INTO v_rev FROM extraction_authority_private.a2_d1_revoked_generations r WHERE r.generation_id = f.generation;
    v_status := pg_temp.status(f.k); v_served := pg_temp.served(f.k);
    IF f.cls = 'invalid' THEN
      -- OU2
      IF v_served <> 0 OR (f.pre_served = 1 AND (v_rev IS NULL OR (f.revoked_by IS NOT NULL AND v_rev IS DISTINCT FROM f.revoked_by))) THEN
        RAISE EXCEPTION 'OU2 % still serves or was not revoked as expected: served % ledger % expected %', f.k, v_served, v_rev, f.revoked_by;
      END IF;
      RAISE NOTICE 'OU2 % held after upgrade (checkpoint served %, ledger %, status %)', f.k, f.pre_served, v_rev, v_status;
    ELSE
      -- OU3
      IF f.pre_served = 1 AND v_rev IS NULL AND (v_served <> 1 OR v_status IS DISTINCT FROM 'complete') THEN
        RAISE EXCEPTION 'OU3 % lost authority without a recorded revocation: served % status %', f.k, v_served, v_status;
      END IF;
      IF f.pre_served = 0 AND v_served <> 0 THEN RAISE EXCEPTION 'OU3 % acquired authority without republication', f.k; END IF;
      RAISE NOTICE 'OU3 % after upgrade: checkpoint %/served %, ledger %, served %', f.k, f.pre_status, f.pre_served, v_rev, v_served;
    END IF;
    -- OU4 republication under the corrected rules.
    SELECT count(*) INTO v_ledger FROM extraction_authority_private.a2_d1_revoked_generations;
    v_pub := pg_temp.advance(f.k);
    SELECT * INTO v_g FROM public.promote_evidence_qualified_normalization(pg_temp.org(), f.id, v_pub, 'ou:regenerate:' || f.k, f.candidates);
    SELECT c.evidence_verdict, c.withholding_reason INTO v_verdict, v_reason
      FROM public.source_output_generation_candidates c WHERE c.generation_id = v_g.generation_id;
    v_status := pg_temp.status(f.k); v_served := pg_temp.served(f.k);
    IF f.cls = 'invalid' AND (v_verdict IS DISTINCT FROM 'pending' OR v_reason IS DISTINCT FROM f.reason OR v_served <> 0) THEN
      RAISE EXCEPTION 'OU4 % regained authority on republication: %/%/served %', f.k, v_verdict, v_reason, v_served;
    END IF;
    IF f.cls = 'valid' AND (v_verdict IS DISTINCT FROM 'verified' OR v_status IS DISTINCT FROM 'complete' OR v_served <> 1) THEN
      RAISE EXCEPTION 'OU4 % did not recover on republication: %/%/%/served %', f.k, v_verdict, v_reason, v_status, v_served;
    END IF;
    IF (SELECT r.revoked_by_migration FROM extraction_authority_private.a2_d1_revoked_generations r WHERE r.generation_id = f.generation)
         IS DISTINCT FROM v_rev THEN
      RAISE EXCEPTION 'OU4 % republication changed the original ledger row', f.k;
    END IF;
    -- OU5
    IF (SELECT count(*) FROM extraction_authority_private.a2_d1_revoked_generations) <> v_ledger THEN
      RAISE EXCEPTION 'OU5 % a post-upgrade write grew the ledger', f.k;
    END IF;
    RAISE NOTICE 'OU4 % republished: % % (status %, served %; original ledger %)', f.k, v_verdict, coalesce(v_reason, ''), v_status, v_served, v_rev;
  END LOOP;
  RAISE NOTICE 'OU_OPERATIONAL_SEMANTIC_UPGRADE=PASS (% cases from 20261117${checkpoint})', (SELECT count(*) - 1 FROM public.ou_upgrade_fixture);
END $$;
`;
  writeFileSync(`scripts/sql/verify-v1-operational-semantic-upgrade-${checkpoint}-pre.sql`, pre, 'utf8');
  writeFileSync(`scripts/sql/verify-v1-operational-semantic-upgrade-${checkpoint}-post.sql`, post, 'utf8');
}
write('320300');
write('300000');
console.log(built.map((b) => `${b.cls.padEnd(7)} ${b.k}${b.revokedBy ? ` (revoked by ${b.revokedBy})` : ''}`).join('\n'));
