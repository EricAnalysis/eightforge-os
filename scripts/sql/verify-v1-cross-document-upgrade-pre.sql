-- Cross-document upgrade control (pre).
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
CREATE FUNCTION pg_temp.publish_pages(org uuid, doc uuid, prev integer, pages text[], revision text) RETURNS uuid
LANGUAGE plpgsql AS $$
DECLARE physical jsonb; source_art uuid := gen_random_uuid();
  source_sha text := encode(sha256(convert_to(array_to_string(pages, E'\n') || revision, 'UTF8')), 'hex');
  reserved record; ids uuid[]; published record; promoted record; snapshot jsonb;
BEGIN
  SELECT jsonb_agg(jsonb_build_object('page_number', ord, 'text', page, 'source_method', 'pdf_text',
      'physical_page_mapping_origin', 'extractor_page') ORDER BY ord) INTO physical FROM unnest(pages) WITH ORDINALITY AS p(page, ord);
  snapshot := jsonb_build_object('extraction', jsonb_build_object('evidence_v1', jsonb_build_object(
    'parser_version', 'evidence_v1', 'page_text', physical, 'section_signals', '{}'::jsonb,
    'structured_fields', '{}'::jsonb, 'claim_spans', '[]'::jsonb)));
  INSERT INTO public.extraction_source_artifacts(id, organization_id, source_document_id, source_sha256,
    storage_object_version, media_type_sniffed, byte_length, storage_bucket, storage_path)
  VALUES (source_art, org, doc, source_sha, revision, 'application/pdf', 100, 'documents', 'ceiling/' || doc);
  SELECT * INTO reserved FROM public.reserve_blob_extraction_publication(doc, org, 'insert', snapshot, NULL, NULL);
  SELECT array_agg(id ORDER BY created_at DESC NULLS FIRST, id DESC) INTO ids FROM (
    SELECT id, created_at FROM public.document_extractions WHERE document_id = doc AND field_key IS NULL
    UNION ALL SELECT reserved.candidate_id, reserved.candidate_created_at) x;
  SELECT * INTO published FROM public.publish_verified_blob_extraction_reservation(reserved.reservation_id,
    prev, ids, reserved.candidate_id, source_art, source_sha, revision, revision, 'regression');
  SELECT * INTO promoted FROM public.promote_evidence_qualified_normalization(
    org, doc, published.publication_id, 'pages:' || doc || ':' || revision, '[]'::jsonb);
  RETURN promoted.generation_id;
END $$;

-- Seeded at 20261127230000; then 20261128010000 and verify-v1-cross-document-upgrade-post.sql.
INSERT INTO public.organizations(id,name) VALUES ('a0d17000-0000-4000-8000-000000500001','Cross-document upgrade audit');
INSERT INTO public.projects(id,organization_id,name) VALUES ('a0d17000-0000-4000-8000-000000500002','a0d17000-0000-4000-8000-000000500001','Amended base'), ('a0d17000-0000-4000-8000-000000500003','a0d17000-0000-4000-8000-000000500001','Lost note');
INSERT INTO public.documents(id,organization_id,project_id,name,storage_path,document_type,document_subtype,title,authority_status) VALUES
 ('a0d17000-0000-4000-8000-000000500011','a0d17000-0000-4000-8000-000000500001','a0d17000-0000-4000-8000-000000500002','base.pdf','ceiling/a0d17000-0000-4000-8000-000000500011','contract','base_contract','Executed base','active'),
 ('a0d17000-0000-4000-8000-000000500012','a0d17000-0000-4000-8000-000000500001','a0d17000-0000-4000-8000-000000500002','amend.pdf','ceiling/a0d17000-0000-4000-8000-000000500012','contract','amendment','Executed Amendment 2','active'),
 ('a0d17000-0000-4000-8000-000000500013','a0d17000-0000-4000-8000-000000500001','a0d17000-0000-4000-8000-000000500003','note.pdf','ceiling/a0d17000-0000-4000-8000-000000500013','contract','base_contract','Board approval agreement','active');
INSERT INTO public.document_relationships(organization_id,project_id,source_document_id,target_document_id,relationship_type)
 VALUES ('a0d17000-0000-4000-8000-000000500001','a0d17000-0000-4000-8000-000000500002','a0d17000-0000-4000-8000-000000500012','a0d17000-0000-4000-8000-000000500011','amends');
SELECT pg_temp.publish_ceiling('a0d17000-0000-4000-8000-000000500001','a0d17000-0000-4000-8000-000000500011',0,833640,ARRAY['Contractor compensation under this agreement shall not exceed $833,640.'],'xd-upgrade-v1');
-- The amendment as a ceiling-less publication: its own text, no NTE.
SELECT pg_temp.publish_pages('a0d17000-0000-4000-8000-000000500001','a0d17000-0000-4000-8000-000000500012',0,ARRAY['Executed Amendment 2 to the base agreement. The base agreement ceiling of $833,640 is provisional; final compensation will be set in a later signed schedule.'],'xd-upgrade-v1');
SELECT pg_temp.publish_ceiling('a0d17000-0000-4000-8000-000000500001','a0d17000-0000-4000-8000-000000500013',0,670450,ARRAY['Contractor compensation under this agreement shall not exceed $670,450.',
 'Any increase to this NTE and its estimated cost must be approved by the Board.'],'xd-upgrade-v1');
CREATE TABLE public.crossdoc_upgrade_evidence AS
  SELECT g.publication_id, c.generation_id, c.candidate_ordinal, c.fact, c.evidence_verdict, c.evidence_ref, c.source_path, g.status
    FROM public.source_output_generation_candidates c
    JOIN public.source_output_generations g ON g.id = c.generation_id
    JOIN public.document_extraction_publications p ON p.id = g.publication_id
   WHERE p.organization_id = 'a0d17000-0000-4000-8000-000000500001';
CREATE TABLE public.crossdoc_upgrade_revocations AS
  SELECT generation_id, revoked_by_migration FROM extraction_authority_private.a2_d1_revoked_generations;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.read_a2_current_document_facts('a0d17000-0000-4000-8000-000000500001','a0d17000-0000-4000-8000-000000500011') WHERE field_key = 'nte_amount' AND field_value_number = 833640) THEN
    RAISE EXCEPTION 'base fixture does not govern at 20261127230000';
  END IF;
  IF EXISTS (SELECT 1 FROM public.read_contract_ceiling_presentation('a0d17000-0000-4000-8000-000000500001','a0d17000-0000-4000-8000-000000500003','a0d17000-0000-4000-8000-000000500013')) THEN
    RAISE EXCEPTION 'the lost-note fixture already has a note at 20261127230000';
  END IF;
END $$;
COMMIT;
