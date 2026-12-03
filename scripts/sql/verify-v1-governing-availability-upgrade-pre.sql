-- Governing source availability upgrade control (pre).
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

-- Seeded at 20261128010000 (207); then 20261128030000 and verify-v1-governing-availability-upgrade-post.sql.
INSERT INTO public.organizations(id,name) VALUES ('a0d18000-0000-4000-8000-000000600001','Governing availability upgrade audit');
INSERT INTO public.projects(id,organization_id,name) VALUES ('a0d18000-0000-4000-8000-000000600002','a0d18000-0000-4000-8000-000000600001','Current qualifier'), ('a0d18000-0000-4000-8000-000000600003','a0d18000-0000-4000-8000-000000600001','Stale qualifier'), ('a0d18000-0000-4000-8000-000000600004','a0d18000-0000-4000-8000-000000600001','Failed qualifier');
INSERT INTO public.documents(id,organization_id,project_id,name,storage_path,document_type,document_subtype,title,authority_status) VALUES
 ('a0d18000-0000-4000-8000-000000600011','a0d18000-0000-4000-8000-000000600001','a0d18000-0000-4000-8000-000000600002','base.pdf','ceiling/a0d18000-0000-4000-8000-000000600011','contract','base_contract','Executed base','active'),
 ('a0d18000-0000-4000-8000-000000600012','a0d18000-0000-4000-8000-000000600001','a0d18000-0000-4000-8000-000000600002','amend.pdf','ceiling/a0d18000-0000-4000-8000-000000600012','contract','amendment','Executed Amendment 2','active'),
 ('a0d18000-0000-4000-8000-000000600021','a0d18000-0000-4000-8000-000000600001','a0d18000-0000-4000-8000-000000600003','base.pdf','ceiling/a0d18000-0000-4000-8000-000000600021','contract','base_contract','Executed base','active'),
 ('a0d18000-0000-4000-8000-000000600022','a0d18000-0000-4000-8000-000000600001','a0d18000-0000-4000-8000-000000600003','amend.pdf','ceiling/a0d18000-0000-4000-8000-000000600022','contract','amendment','Executed Amendment 2','active'),
 ('a0d18000-0000-4000-8000-000000600031','a0d18000-0000-4000-8000-000000600001','a0d18000-0000-4000-8000-000000600004','base.pdf','ceiling/a0d18000-0000-4000-8000-000000600031','contract','base_contract','Executed base','active'),
 ('a0d18000-0000-4000-8000-000000600032','a0d18000-0000-4000-8000-000000600001','a0d18000-0000-4000-8000-000000600004','amend.pdf','ceiling/a0d18000-0000-4000-8000-000000600032','contract','amendment','Executed Amendment 2','active');
INSERT INTO public.document_relationships(organization_id,project_id,source_document_id,target_document_id,relationship_type) VALUES
 ('a0d18000-0000-4000-8000-000000600001','a0d18000-0000-4000-8000-000000600002','a0d18000-0000-4000-8000-000000600012','a0d18000-0000-4000-8000-000000600011','amends'),
 ('a0d18000-0000-4000-8000-000000600001','a0d18000-0000-4000-8000-000000600003','a0d18000-0000-4000-8000-000000600022','a0d18000-0000-4000-8000-000000600021','amends'),
 ('a0d18000-0000-4000-8000-000000600001','a0d18000-0000-4000-8000-000000600004','a0d18000-0000-4000-8000-000000600032','a0d18000-0000-4000-8000-000000600031','amends');
SELECT pg_temp.publish_ceiling('a0d18000-0000-4000-8000-000000600001','a0d18000-0000-4000-8000-000000600011',0,833640,ARRAY['Contractor compensation under this agreement shall not exceed $833,640.'],'ga-upgrade-v1');
SELECT pg_temp.publish_pages('a0d18000-0000-4000-8000-000000600001','a0d18000-0000-4000-8000-000000600012',0,ARRAY['Executed Amendment 2 to the base agreement. The base agreement ceiling of $833,640 is provisional; final compensation will be set in a later signed schedule.'],'ga-upgrade-v1');
SELECT pg_temp.publish_ceiling('a0d18000-0000-4000-8000-000000600001','a0d18000-0000-4000-8000-000000600021',0,833640,ARRAY['Contractor compensation under this agreement shall not exceed $833,640.'],'ga-upgrade-v1');
SELECT pg_temp.publish_pages('a0d18000-0000-4000-8000-000000600001','a0d18000-0000-4000-8000-000000600022',0,ARRAY['Executed Amendment 2 to the base agreement. The base agreement ceiling of $833,640 is provisional; final compensation will be set in a later signed schedule.'],'ga-upgrade-v1');
SELECT pg_temp.publish_ceiling('a0d18000-0000-4000-8000-000000600001','a0d18000-0000-4000-8000-000000600031',0,833640,ARRAY['Contractor compensation under this agreement shall not exceed $833,640.'],'ga-upgrade-v1');
SELECT pg_temp.publish_pages('a0d18000-0000-4000-8000-000000600001','a0d18000-0000-4000-8000-000000600032',0,ARRAY['Executed Amendment 2 to the base agreement. The base agreement ceiling of $833,640 is provisional; final compensation will be set in a later signed schedule.'],'ga-upgrade-v1');
-- Lifecycle changes recorded before the upgrade: a revoked (stale) and a failed amendment generation.
INSERT INTO extraction_authority_private.a2_d1_revoked_generations(generation_id, field_keys, revoked_by_migration) SELECT id, ARRAY['nte_amount'], 'availability-upgrade-revocation' FROM public.source_output_generations WHERE document_id = 'a0d18000-0000-4000-8000-000000600022';
UPDATE public.source_output_generations SET status = 'failed' WHERE document_id = 'a0d18000-0000-4000-8000-000000600032';
CREATE TABLE public.availability_upgrade_evidence AS
  SELECT g.publication_id, c.generation_id, c.candidate_ordinal, c.fact, c.evidence_verdict, c.evidence_ref, c.source_path, g.status
    FROM public.source_output_generation_candidates c
    JOIN public.source_output_generations g ON g.id = c.generation_id
    JOIN public.document_extraction_publications p ON p.id = g.publication_id
   WHERE p.organization_id = 'a0d18000-0000-4000-8000-000000600001';
CREATE TABLE public.availability_upgrade_generations AS
  SELECT g.id, g.status FROM public.source_output_generations g
    JOIN public.document_extraction_publications p ON p.id = g.publication_id WHERE p.organization_id = 'a0d18000-0000-4000-8000-000000600001';
CREATE TABLE public.availability_upgrade_revocations AS
  SELECT generation_id, revoked_by_migration FROM extraction_authority_private.a2_d1_revoked_generations;
DO $$
BEGIN
  -- At 207 the defect: a stale or failed amendment reads exactly like a document with no qualification.
  IF EXISTS (SELECT 1 FROM public.read_contract_ceiling_qualifications('a0d18000-0000-4000-8000-000000600001','a0d18000-0000-4000-8000-000000600003'))
     OR EXISTS (SELECT 1 FROM public.read_contract_ceiling_qualifications('a0d18000-0000-4000-8000-000000600001','a0d18000-0000-4000-8000-000000600004')) THEN
    RAISE EXCEPTION 'pre-upgrade read already distinguishes unavailable sources';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.read_contract_ceiling_qualifications('a0d18000-0000-4000-8000-000000600001','a0d18000-0000-4000-8000-000000600002')
      WHERE document_id = 'a0d18000-0000-4000-8000-000000600012') THEN
    RAISE EXCEPTION 'current qualifier fixture not read at 20261128010000';
  END IF;
END $$;
COMMIT;
