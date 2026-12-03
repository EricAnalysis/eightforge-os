-- Estimated/provisional NTE upgrade control (pre).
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
-- Seeded at 20261127180000; then 20261127230000 and verify-v1-estimated-nte-upgrade-post.sql.
INSERT INTO public.organizations(id,name) VALUES ('a0d17000-0000-4000-8000-000000400001','Estimated NTE upgrade audit');
INSERT INTO public.projects(id,organization_id,name) VALUES ('a0d17000-0000-4000-8000-000000400011','a0d17000-0000-4000-8000-000000400001','estimated');
INSERT INTO public.documents(id,organization_id,project_id,name,storage_path,document_type) VALUES ('a0d17000-0000-4000-8000-000000400012','a0d17000-0000-4000-8000-000000400001','a0d17000-0000-4000-8000-000000400011','estimated cap','ceiling/a0d17000-0000-4000-8000-000000400012','contract');
SELECT pg_temp.publish_ceiling('a0d17000-0000-4000-8000-000000400001','a0d17000-0000-4000-8000-000000400012',0,833640,ARRAY['Contractor compensation under this agreement shall not exceed $833,640.','Increasing this estimated NTE requires Board approval.'],'estimated-upgrade-v1');
INSERT INTO public.projects(id,organization_id,name) VALUES ('a0d17000-0000-4000-8000-000000400021','a0d17000-0000-4000-8000-000000400001','provisional');
INSERT INTO public.documents(id,organization_id,project_id,name,storage_path,document_type) VALUES ('a0d17000-0000-4000-8000-000000400022','a0d17000-0000-4000-8000-000000400001','a0d17000-0000-4000-8000-000000400021','provisional cap','ceiling/a0d17000-0000-4000-8000-000000400022','contract');
SELECT pg_temp.publish_ceiling('a0d17000-0000-4000-8000-000000400001','a0d17000-0000-4000-8000-000000400022',0,833644,ARRAY['Provisional contractor compensation under this agreement shall not exceed $833,644.','Increasing this NTE requires Board approval.'],'estimated-upgrade-v1');
INSERT INTO public.projects(id,organization_id,name) VALUES ('a0d17000-0000-4000-8000-000000400031','a0d17000-0000-4000-8000-000000400001','base');
INSERT INTO public.documents(id,organization_id,project_id,name,storage_path,document_type) VALUES ('a0d17000-0000-4000-8000-000000400032','a0d17000-0000-4000-8000-000000400001','a0d17000-0000-4000-8000-000000400031','base cap','ceiling/a0d17000-0000-4000-8000-000000400032','contract');
SELECT pg_temp.publish_ceiling('a0d17000-0000-4000-8000-000000400001','a0d17000-0000-4000-8000-000000400032',0,348560.75,ARRAY['Contractor compensation under this agreement shall not exceed $348,560.75.','The Contractor shall submit monthly progress reports.'],'estimated-upgrade-v1');
INSERT INTO public.projects(id,organization_id,name) VALUES ('a0d17000-0000-4000-8000-000000400041','a0d17000-0000-4000-8000-000000400001','costs');
INSERT INTO public.documents(id,organization_id,project_id,name,storage_path,document_type) VALUES ('a0d17000-0000-4000-8000-000000400042','a0d17000-0000-4000-8000-000000400001','a0d17000-0000-4000-8000-000000400041','costs cap','ceiling/a0d17000-0000-4000-8000-000000400042','contract');
SELECT pg_temp.publish_ceiling('a0d17000-0000-4000-8000-000000400001','a0d17000-0000-4000-8000-000000400042',0,412375,ARRAY['Contractor compensation under this agreement shall not exceed $412,375.','The estimated project costs are summarized in Exhibit C.'],'estimated-upgrade-v1');
CREATE TABLE public.estimated_nte_upgrade_evidence AS
  SELECT g.publication_id, c.generation_id, c.candidate_ordinal, c.fact, c.evidence_verdict, c.evidence_ref, c.source_path,
         p.document_id
    FROM public.source_output_generation_candidates c
    JOIN public.source_output_generations g ON g.id = c.generation_id
    JOIN public.document_extraction_publications p ON p.id = g.publication_id
   WHERE p.organization_id = 'a0d17000-0000-4000-8000-000000400001';
CREATE TABLE public.estimated_nte_upgrade_revocations AS
  SELECT generation_id, revoked_by_migration FROM extraction_authority_private.a2_d1_revoked_generations;
DO $$
BEGIN
  -- The 20261127180000 state: all four complete ceilings govern, including the
  -- estimated (n06) and provisional ones the corrected rule does not support.
  IF NOT EXISTS (SELECT 1 FROM public.read_a2_current_document_facts('a0d17000-0000-4000-8000-000000400001', 'a0d17000-0000-4000-8000-000000400012') WHERE field_key = 'nte_amount' AND field_value_number = 833640) THEN
    RAISE EXCEPTION 'fixture estimated no longer reproduces the 20261127180000 governing state';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.read_a2_current_document_facts('a0d17000-0000-4000-8000-000000400001', 'a0d17000-0000-4000-8000-000000400022') WHERE field_key = 'nte_amount' AND field_value_number = 833644) THEN
    RAISE EXCEPTION 'fixture provisional no longer reproduces the 20261127180000 governing state';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.read_a2_current_document_facts('a0d17000-0000-4000-8000-000000400001', 'a0d17000-0000-4000-8000-000000400032') WHERE field_key = 'nte_amount' AND field_value_number = 348560.75) THEN
    RAISE EXCEPTION 'fixture base no longer reproduces the 20261127180000 governing state';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.read_a2_current_document_facts('a0d17000-0000-4000-8000-000000400001', 'a0d17000-0000-4000-8000-000000400042') WHERE field_key = 'nte_amount' AND field_value_number = 412375) THEN
    RAISE EXCEPTION 'fixture costs no longer reproduces the 20261127180000 governing state';
  END IF;
END $$;
COMMIT;
