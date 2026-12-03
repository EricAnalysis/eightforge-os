-- Gate 3 A2-S2 spreadsheets in the P-C governed project read (migration
-- 20261117170000). Rollback-only; authoritative mode is disposable. The A2-S2
-- fixture follows scripts/sql/verify-a2-s2-spreadsheet-publication.sql.
\set ON_ERROR_STOP 1
BEGIN;
UPDATE extraction_authority_private.canonical_authority_mode
  SET mode = 'authoritative', reason = 'disposable P-C spreadsheet coverage test';
INSERT INTO public.organizations(id,name) VALUES
  ('a2c00000-0000-4000-8000-000000000101','P-C spreadsheet org'),
  ('a2c00000-0000-4000-8000-000000000102','foreign org');
INSERT INTO auth.users(id) VALUES ('a2c00000-0000-4000-8000-000000000001');
INSERT INTO public.user_profiles(id,organization_id,role) VALUES
  ('a2c00000-0000-4000-8000-000000000001','a2c00000-0000-4000-8000-000000000101','owner');
INSERT INTO public.projects(id,organization_id,name) VALUES
  ('a2c00000-0000-4000-8000-000000000201','a2c00000-0000-4000-8000-000000000101','spreadsheet project');
-- 301: verified generation; 302: nothing published; 303: legacy dataset only; 304: failed generation.
INSERT INTO public.documents(id,organization_id,project_id,name,storage_path,document_type) VALUES
  ('a2c00000-0000-4000-8000-000000000301','a2c00000-0000-4000-8000-000000000101','a2c00000-0000-4000-8000-000000000201','verified.xlsx','s/verified.xlsx','transaction_data'),
  ('a2c00000-0000-4000-8000-000000000302','a2c00000-0000-4000-8000-000000000101','a2c00000-0000-4000-8000-000000000201','unpublished.xlsx','s/unpublished.xlsx','transaction_data'),
  ('a2c00000-0000-4000-8000-000000000303','a2c00000-0000-4000-8000-000000000101','a2c00000-0000-4000-8000-000000000201','legacy.xlsx','s/legacy.xlsx','transaction_data'),
  ('a2c00000-0000-4000-8000-000000000304','a2c00000-0000-4000-8000-000000000101','a2c00000-0000-4000-8000-000000000201','failed.xlsx','s/failed.xlsx','transaction_data');
INSERT INTO public.extraction_source_artifacts(id,organization_id,source_document_id,
  source_sha256,storage_object_version,media_type_sniffed,byte_length,storage_bucket,storage_path,identity_origin)
SELECT ('a2c00000-0000-4000-8000-00000000040' || n)::uuid, 'a2c00000-0000-4000-8000-000000000101',
  ('a2c00000-0000-4000-8000-00000000030' || n)::uuid, repeat(n::text, 64), 'v1',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 100, 'documents', 's/' || n, 'upload'
FROM generate_series(1, 4) n;
INSERT INTO public.transaction_data_datasets(document_id, project_id, row_count, total_extended_cost,
  total_transaction_quantity, summary_json)
VALUES ('a2c00000-0000-4000-8000-000000000303','a2c00000-0000-4000-8000-000000000201', 1, 0, 0, '{}');

SET LOCAL request.jwt.claims='{"role":"authenticated","sub":"a2c00000-0000-4000-8000-000000000001"}';
SET LOCAL request.jwt.claim.role='authenticated';
SET LOCAL ROLE authenticated;
SELECT * FROM public.select_spreadsheet_source('a2c00000-0000-4000-8000-000000000301',
  'a2c00000-0000-4000-8000-000000000401',0,'select source','pc-s-source-1');
SELECT * FROM public.select_spreadsheet_source('a2c00000-0000-4000-8000-000000000304',
  'a2c00000-0000-4000-8000-000000000404',0,'select source','pc-s-source-4');
RESET ROLE;
GRANT USAGE ON SCHEMA extensions TO service_role;
GRANT EXECUTE ON FUNCTION extensions.digest(bytea,text) TO service_role;
SET LOCAL request.jwt.claims='{"role":"service_role"}';
SET LOCAL request.jwt.claim.role='service_role';
SET LOCAL ROLE service_role;
DO $$
DECLARE
  v_org uuid := 'a2c00000-0000-4000-8000-000000000101';
  v_project uuid := 'a2c00000-0000-4000-8000-000000000201';
  v_row text := '[{"id":"transaction:sheet:2","evidence_ref":"sheet:sheet:row:2","source_sheet_name":"Sheet","source_row_number":2,"raw_row":{"A":"one"}}]';
  v_hash text; v_manifest text; v_gen uuid; v_failed uuid;
BEGIN
  v_hash := encode(extensions.digest(convert_to(v_row,'UTF8'),'sha256'),'hex');
  v_manifest := encode(extensions.digest(convert_to(v_hash,'UTF8'),'sha256'),'hex');
  SELECT generation_id INTO v_gen FROM public.begin_spreadsheet_transaction_generation(
    v_org,v_project,'a2c00000-0000-4000-8000-000000000301','a2c00000-0000-4000-8000-000000000401',1,1,1,v_manifest,'pc-s-gen-1');
  PERFORM public.stage_spreadsheet_transaction_batch(v_gen,0,v_row,v_hash);
  PERFORM public.complete_spreadsheet_transaction_generation(v_gen,v_manifest);
  SELECT generation_id INTO v_failed FROM public.begin_spreadsheet_transaction_generation(
    v_org,v_project,'a2c00000-0000-4000-8000-000000000304','a2c00000-0000-4000-8000-000000000404',1,1,1,v_manifest,'pc-s-gen-4');
  PERFORM public.fail_spreadsheet_transaction_generation(v_failed,'workbook coverage incomplete');
END $$;

CREATE FUNCTION pg_temp.coverage() RETURNS text LANGUAGE sql AS $$
  SELECT string_agg(right(r.document_id::text, 3) || '=' || r.publication_status || ':' || r.document_coverage
      || ':' || r.inventory_state || ':' || r.coverage_source, ',' ORDER BY r.document_id)
  FROM public.read_a2_scoped_project_facts('a2c00000-0000-4000-8000-000000000101',
    'a2c00000-0000-4000-8000-000000000201') r $$;

DO $$
DECLARE v_s text;
BEGIN
  -- SC1: before this migration every spreadsheet was 'uninitialized'; now A2-S2 decides.
  v_s := pg_temp.coverage();
  IF v_s IS DISTINCT FROM '301=complete:partial:incomplete:a2_s2_spreadsheet,302=pending:unproven:incomplete:a2_s2_spreadsheet,'
      || '303=legacy_unverified:unproven:incomplete:a2_s2_spreadsheet,304=failed:nonserving:unknown:a2_s2_spreadsheet' THEN
    RAISE EXCEPTION 'SC1 spreadsheet coverage: %', v_s;
  END IF;
  RAISE NOTICE 'SC1_SPREADSHEET_COVERAGE_FROM_A2_S2=PASS %', v_s;
  -- SC2: a spreadsheet serves no fact through this reader (no cutover).
  IF EXISTS (SELECT 1 FROM public.read_a2_scoped_project_facts('a2c00000-0000-4000-8000-000000000101',
      'a2c00000-0000-4000-8000-000000000201') WHERE field_key IS NOT NULL) THEN
    RAISE EXCEPTION 'SC2 spreadsheet served a fact';
  END IF;
  RAISE NOTICE 'SC2_SPREADSHEET_SERVES_NO_FACTS=PASS';
  -- SC3: tenancy.
  IF (SELECT max(project_status) FROM public.read_a2_scoped_project_facts('a2c00000-0000-4000-8000-000000000102',
      'a2c00000-0000-4000-8000-000000000201')) IS DISTINCT FROM 'not_found' THEN
    RAISE EXCEPTION 'SC3 cross-tenant read';
  END IF;
  RAISE NOTICE 'SC3_CROSS_TENANT_REFUSED=PASS';
END $$;
RESET ROLE;

-- SC4: an included contribution with unassessed coverage stays partial.
SET LOCAL request.jwt.claims='{"role":"authenticated","sub":"a2c00000-0000-4000-8000-000000000001"}';
SET LOCAL request.jwt.claim.role='authenticated';
SELECT id AS gen1 FROM public.spreadsheet_transaction_generations WHERE publication_request_key = 'pc-s-gen-1' \gset
SET LOCAL ROLE authenticated;
SELECT * FROM public.decide_spreadsheet_contribution('a2c00000-0000-4000-8000-000000000201',
  'a2c00000-0000-4000-8000-000000000301','include',:'gen1'::uuid,NULL,0,'include verified generation','pc-s-include-1');
RESET ROLE;
SET LOCAL request.jwt.claims='{"role":"service_role"}';
SET LOCAL request.jwt.claim.role='service_role';
SET LOCAL ROLE service_role;
DO $$ BEGIN
  IF split_part(split_part(pg_temp.coverage(), ',', 1), ':', 2) IS DISTINCT FROM 'partial' THEN
    RAISE EXCEPTION 'SC4 included but unassessed: %', pg_temp.coverage();
  END IF;
  RAISE NOTICE 'SC4_UNASSESSED_COVERAGE_STAYS_PARTIAL=PASS';
END $$;
RESET ROLE;

-- SC5: no RPC reviews coverage yet (A2-S2: "coverage is a separate gate"). The
-- owner simulates that future review here, test-only; serving eligibility,
-- decided by A2-S2's reader, then makes the document complete.
UPDATE public.spreadsheet_project_contributions SET coverage_state = 'reviewed'
  WHERE document_id = 'a2c00000-0000-4000-8000-000000000301';
SET LOCAL ROLE service_role;
DO $$ BEGIN
  IF split_part(pg_temp.coverage(), ',', 1) IS DISTINCT FROM '301=complete:complete:complete:a2_s2_spreadsheet' THEN
    RAISE EXCEPTION 'SC5 eligible generation: %', pg_temp.coverage();
  END IF;
  RAISE NOTICE 'SC5_SERVING_ELIGIBLE_IS_COMPLETE=PASS';
END $$;
RESET ROLE;

-- SC6: a newly selected source makes the included generation stale.
SET LOCAL request.jwt.claims='{"role":"authenticated","sub":"a2c00000-0000-4000-8000-000000000001"}';
SET LOCAL request.jwt.claim.role='authenticated';
INSERT INTO public.extraction_source_artifacts(id,organization_id,source_document_id,
  source_sha256,storage_object_version,media_type_sniffed,byte_length,storage_bucket,storage_path,identity_origin)
VALUES ('a2c00000-0000-4000-8000-000000000409','a2c00000-0000-4000-8000-000000000101',
  'a2c00000-0000-4000-8000-000000000301',repeat('9',64),'v2',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',100,'documents','s/1b','processing');
SET LOCAL ROLE authenticated;
SELECT * FROM public.select_spreadsheet_source('a2c00000-0000-4000-8000-000000000301',
  'a2c00000-0000-4000-8000-000000000409',1,'new source','pc-s-source-1b');
RESET ROLE;
SET LOCAL request.jwt.claims='{"role":"service_role"}';
SET LOCAL request.jwt.claim.role='service_role';
SET LOCAL ROLE service_role;
DO $$ BEGIN
  IF split_part(pg_temp.coverage(), ',', 1) IS DISTINCT FROM '301=stale:nonserving:unknown:a2_s2_spreadsheet' THEN
    RAISE EXCEPTION 'SC6 stale source: %', pg_temp.coverage();
  END IF;
  RAISE NOTICE 'SC6_STALE_SOURCE_NONSERVING=PASS';
END $$;
RESET ROLE;

-- SC7: shadow mode is nonserving for spreadsheets too.
UPDATE extraction_authority_private.canonical_authority_mode SET mode = 'shadow', reason = 'disposable shadow check';
SET LOCAL ROLE service_role;
DO $$ BEGIN
  IF (SELECT count(*) FROM public.read_a2_scoped_project_facts('a2c00000-0000-4000-8000-000000000101',
      'a2c00000-0000-4000-8000-000000000201') WHERE publication_status = 'shadow' AND document_coverage = 'nonserving') <> 4
     OR EXISTS (SELECT 1 FROM public.read_a2_scoped_project_facts('a2c00000-0000-4000-8000-000000000101',
      'a2c00000-0000-4000-8000-000000000201') WHERE publication_status IS DISTINCT FROM 'shadow'
        OR document_coverage IS DISTINCT FROM 'nonserving') THEN
    RAISE EXCEPTION 'SC7 shadow served: %', pg_temp.coverage();
  END IF;
  RAISE NOTICE 'SC7_SHADOW_NONSERVING=PASS';
END $$;
RESET ROLE;
ROLLBACK;
