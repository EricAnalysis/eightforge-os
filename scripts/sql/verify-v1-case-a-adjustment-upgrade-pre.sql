-- Case A upgrade control: seed at 20261126152941; run 20261127041951 and
-- 20261127120000; then verify-v1-case-a-adjustment-upgrade-post.sql.
\set ON_ERROR_STOP 1
BEGIN;
UPDATE extraction_authority_private.canonical_authority_mode
SET mode = 'authoritative', reason = 'disposable independent semantics';
SELECT set_config('request.jwt.claim.role', 'service_role', true);

CREATE FUNCTION pg_temp.publish_ceiling(
  org uuid, doc uuid, previous_version integer, amount numeric, pages text[], revision text
) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE
  path text := 'ceiling/' || doc;
  source_sha text := encode(sha256(convert_to(array_to_string(pages, E'\n') || revision, 'UTF8')), 'hex');
  source_art uuid := gen_random_uuid();
  source_path jsonb := '["extraction","evidence_v1","structured_fields","nte_amount"]';
  physical_pages jsonb;
  quote text := substring(pages[1] FROM 'not exceed \$[0-9,]+(?:\.[0-9]{2})?');
  snapshot jsonb;
  candidate jsonb;
  reserved record;
  candidate_ids uuid[];
  published record;
  promoted record;
BEGIN
  SELECT jsonb_agg(jsonb_build_object('page_number', ord, 'text', page, 'source_method', 'pdf_text',
      'physical_page_mapping_origin', 'extractor_page') ORDER BY ord) INTO physical_pages
  FROM unnest(pages) WITH ORDINALITY AS p(page, ord);
  snapshot := jsonb_build_object('extraction', jsonb_build_object('evidence_v1', jsonb_build_object(
    'parser_version', 'evidence_v1', 'page_text', physical_pages, 'section_signals', '{}'::jsonb,
    'structured_fields', jsonb_build_object('nte_amount', amount),
    'claim_spans', jsonb_build_array(jsonb_build_object(
      'id', 'nte-span', 'source_path', source_path, 'rule', 'evidence_v1.nte_amount@1',
      'transform', 'decimal', 'layer', 'evidence_v1.page_text', 'page', 1,
      'start', strpos(pages[1], quote) - 1, 'end', strpos(pages[1], quote) - 1 + length(quote),
      'quote', quote, 'capture_start', strpos(quote, '$'), 'capture_end', length(quote))))));
  candidate := jsonb_build_array(jsonb_build_object('source_path', source_path, 'evidence_ref', 'nte-span',
    'fact', jsonb_build_object('field_key', 'nte_amount', 'field_type', 'number', 'field_value_number', amount,
      'source', 'evidence_v1', 'confidence', 0.85)));
  INSERT INTO public.extraction_source_artifacts(id, organization_id, source_document_id, source_sha256,
    storage_object_version, media_type_sniffed, byte_length, storage_bucket, storage_path)
  VALUES (source_art, org, doc, source_sha, revision, 'application/pdf', 100, 'documents', path);
  SELECT * INTO reserved FROM public.reserve_blob_extraction_publication(doc, org, 'insert', snapshot, NULL, NULL);
  SELECT array_agg(id ORDER BY created_at DESC NULLS FIRST, id DESC) INTO candidate_ids
  FROM (
    SELECT id, created_at FROM public.document_extractions WHERE document_id = doc AND field_key IS NULL
    UNION ALL SELECT reserved.candidate_id, reserved.candidate_created_at
  ) AS inventory;
  SELECT * INTO published FROM public.publish_verified_blob_extraction_reservation(reserved.reservation_id,
    previous_version, candidate_ids, reserved.candidate_id, source_art, source_sha, revision, revision, 'regression');
  SELECT * INTO promoted FROM public.promote_evidence_qualified_normalization(
    org, doc, published.publication_id, 'ceiling:' || doc || ':' || revision, candidate);
  RETURN promoted.generation_id;
END $$;

-- Seeded at migration 20261126152941 (before 20261127041951 and 20261127120000).
INSERT INTO public.organizations(id,name) VALUES ('a0d17000-0000-4000-8000-000000200001','Case A upgrade audit');
INSERT INTO public.projects(id,organization_id,name) VALUES
 ('a0d17000-0000-4000-8000-000000200011','a0d17000-0000-4000-8000-000000200001','Case B award'),
 ('a0d17000-0000-4000-8000-000000200012','a0d17000-0000-4000-8000-000000200001','Case A future amendment'),
 ('a0d17000-0000-4000-8000-000000200013','a0d17000-0000-4000-8000-000000200001','Unconditioned base');
INSERT INTO public.documents(id,organization_id,project_id,name,storage_path,document_type) VALUES
 ('a0d17000-0000-4000-8000-000000200021','a0d17000-0000-4000-8000-000000200001','a0d17000-0000-4000-8000-000000200011','Award cap','ceiling/a0d17000-0000-4000-8000-000000200021','contract'),
 ('a0d17000-0000-4000-8000-000000200022','a0d17000-0000-4000-8000-000000200001','a0d17000-0000-4000-8000-000000200012','Amendable cap','ceiling/a0d17000-0000-4000-8000-000000200022','contract'),
 ('a0d17000-0000-4000-8000-000000200023','a0d17000-0000-4000-8000-000000200001','a0d17000-0000-4000-8000-000000200013','Base cap','ceiling/a0d17000-0000-4000-8000-000000200023','contract');
SELECT pg_temp.publish_ceiling('a0d17000-0000-4000-8000-000000200001','a0d17000-0000-4000-8000-000000200021',0,57249.35,
 ARRAY['Contractor compensation under this agreement shall not exceed $57,249.35.',
 'The Agency shall incur no obligation to pay compensation under this agreement before the Procurement Committee issues a written award.'], 'case-a-upgrade-v1');
SELECT pg_temp.publish_ceiling('a0d17000-0000-4000-8000-000000200001','a0d17000-0000-4000-8000-000000200022',0,124900,
 ARRAY['Contractor compensation under this agreement shall not exceed $124,900.',
 'The parties may increase this NTE only after both parties execute a written amendment.'], 'case-a-upgrade-v1');
SELECT pg_temp.publish_ceiling('a0d17000-0000-4000-8000-000000200001','a0d17000-0000-4000-8000-000000200023',0,348560.75,
 ARRAY['Contractor compensation under this agreement shall not exceed $348,560.75.',
 'The Contractor shall submit monthly progress reports.'], 'case-a-upgrade-v1');
CREATE TABLE public.case_a_upgrade_evidence AS
  SELECT g.publication_id, c.generation_id, c.candidate_ordinal, c.fact, c.evidence_verdict, c.evidence_ref, c.source_path
    FROM public.source_output_generation_candidates c
    JOIN public.source_output_generations g ON g.id = c.generation_id
    JOIN public.document_extraction_publications p ON p.id = g.publication_id
   WHERE p.organization_id = 'a0d17000-0000-4000-8000-000000200001';
CREATE TABLE public.case_a_upgrade_revocations AS
  SELECT r.generation_id FROM extraction_authority_private.a2_d1_revoked_generations r
    JOIN public.case_a_upgrade_evidence e ON e.generation_id = r.generation_id;
DO $$
DECLARE org uuid := 'a0d17000-0000-4000-8000-000000200001';
BEGIN
 -- The pre-20261127041951 state this upgrade starts from.
 IF NOT EXISTS (SELECT 1 FROM public.read_a2_scoped_project_facts(org,'a0d17000-0000-4000-8000-000000200011')
     WHERE field_key='nte_amount' AND fact_scope IN ('governing','verified_scoped') AND field_value_number=57249.35) THEN
   RAISE EXCEPTION 'Case B award fixture no longer reproduces the pre-203 verified state';
 END IF;
 IF NOT EXISTS (SELECT 1 FROM public.read_a2_scoped_project_facts(org,'a0d17000-0000-4000-8000-000000200012')
     WHERE field_key='nte_amount' AND fact_scope='withheld' AND field_value_number IS NULL) THEN
   RAISE EXCEPTION 'Case A fixture no longer reproduces the pre-fix withheld state';
 END IF;
 IF NOT EXISTS (SELECT 1 FROM public.read_a2_scoped_project_facts(org,'a0d17000-0000-4000-8000-000000200013')
     WHERE field_key='nte_amount' AND fact_scope IN ('governing','verified_scoped') AND field_value_number=348560.75) THEN
   RAISE EXCEPTION 'Unconditioned base fixture is not verified';
 END IF;
 IF (SELECT count(*) FROM public.case_a_upgrade_evidence WHERE fact->>'field_key'='nte_amount') <> 3 THEN
   RAISE EXCEPTION 'expected three ceiling candidates';
 END IF;
END $$;
COMMIT;
