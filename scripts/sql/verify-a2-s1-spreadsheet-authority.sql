-- A2-S1 rollback-only database contract proof. Requires cumulative A2 schema.
BEGIN;
SET LOCAL request.jwt.claim.role = 'authenticated';
SET LOCAL request.jwt.claim.sub = 'a2510000-0000-4000-8000-000000000001';
SET LOCAL request.jwt.claims = '{"role":"authenticated","sub":"a2510000-0000-4000-8000-000000000001"}';

INSERT INTO public.organizations(id,name) VALUES
  ('a2510000-0000-4000-8000-000000000101','A2 S1 org A'),
  ('a2510000-0000-4000-8000-000000000102','A2 S1 org B');
INSERT INTO auth.users(id) VALUES ('a2510000-0000-4000-8000-000000000001');
INSERT INTO public.user_profiles(id,organization_id,role) VALUES
  ('a2510000-0000-4000-8000-000000000001','a2510000-0000-4000-8000-000000000101','owner');
INSERT INTO public.projects(id,organization_id,name) VALUES
  ('a2510000-0000-4000-8000-000000000201','a2510000-0000-4000-8000-000000000101','A2 S1 project'),
  ('a2510000-0000-4000-8000-000000000202','a2510000-0000-4000-8000-000000000102','A2 S1 foreign');
INSERT INTO public.documents(id,organization_id,project_id,name,storage_path,document_type) VALUES
  ('a2510000-0000-4000-8000-000000000301','a2510000-0000-4000-8000-000000000101','a2510000-0000-4000-8000-000000000201','jan.xlsx','a/jan.xlsx','transaction_data'),
  ('a2510000-0000-4000-8000-000000000302','a2510000-0000-4000-8000-000000000101','a2510000-0000-4000-8000-000000000201','jan-feb.xlsx','a/janfeb.xlsx','transaction_data'),
  ('a2510000-0000-4000-8000-000000000303','a2510000-0000-4000-8000-000000000102','a2510000-0000-4000-8000-000000000202','foreign.xlsx','b/foreign.xlsx','transaction_data');
INSERT INTO public.extraction_source_artifacts(
  id,organization_id,source_document_id,source_sha256,storage_object_version,
  media_type_sniffed,byte_length,storage_bucket,storage_path,identity_origin
) VALUES
  ('a2510000-0000-4000-8000-000000000401','a2510000-0000-4000-8000-000000000101','a2510000-0000-4000-8000-000000000301',repeat('a',64),'v1','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',100,'documents','a/jan.xlsx','upload'),
  ('a2510000-0000-4000-8000-000000000402','a2510000-0000-4000-8000-000000000101','a2510000-0000-4000-8000-000000000302',repeat('b',64),'v1','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',100,'documents','a/janfeb.xlsx','upload'),
  ('a2510000-0000-4000-8000-000000000403','a2510000-0000-4000-8000-000000000101','a2510000-0000-4000-8000-000000000302',repeat('c',64),'v2','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',100,'documents','a/janfeb.xlsx','processing'),
  ('a2510000-0000-4000-8000-000000000404','a2510000-0000-4000-8000-000000000102','a2510000-0000-4000-8000-000000000303',repeat('d',64),'v1','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',100,'documents','b/foreign.xlsx','upload');

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM public.spreadsheet_source_authority WHERE document_id='a2510000-0000-4000-8000-000000000301') THEN
    RAISE EXCEPTION 'upload created source authority'; END IF;
END $$;

SET LOCAL ROLE authenticated;
DO $$ DECLARE r record; BEGIN
  SELECT * INTO r FROM public.select_spreadsheet_source(
    'a2510000-0000-4000-8000-000000000301','a2510000-0000-4000-8000-000000000401',0,'select January','s1');
  IF r.authority_version<>1 OR r.replayed THEN RAISE EXCEPTION 'initial source selection failed'; END IF;
  SELECT * INTO r FROM public.select_spreadsheet_source(
    'a2510000-0000-4000-8000-000000000301','a2510000-0000-4000-8000-000000000401',0,'select January','s1');
  IF r.authority_version<>1 OR NOT r.replayed THEN RAISE EXCEPTION 'exact replay failed'; END IF;
  BEGIN
    PERFORM public.select_spreadsheet_source(
      'a2510000-0000-4000-8000-000000000301','a2510000-0000-4000-8000-000000000401',0,'changed reason','s1');
    RAISE EXCEPTION 'changed replay accepted';
  EXCEPTION WHEN unique_violation THEN NULL; END;
  BEGIN
    PERFORM public.select_spreadsheet_source(
      'a2510000-0000-4000-8000-000000000301','a2510000-0000-4000-8000-000000000404',1,'foreign','s2');
    RAISE EXCEPTION 'foreign artifact accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN
    PERFORM public.select_spreadsheet_source(
      'a2510000-0000-4000-8000-000000000301','a2510000-0000-4000-8000-000000000401',0,'stale','s3');
    RAISE EXCEPTION 'stale selection accepted';
  EXCEPTION WHEN object_not_in_prerequisite_state THEN NULL; END;
  SELECT * INTO r FROM public.select_spreadsheet_source(
    'a2510000-0000-4000-8000-000000000302','a2510000-0000-4000-8000-000000000402',0,'select January February','s4');
  IF r.authority_version<>1 THEN RAISE EXCEPTION 'second source selection failed'; END IF;
END $$;
RESET ROLE;

-- A2-S2 owns completion; superuser fixture stands in for that future atomic
-- finalizer. No application role can perform this insert.
INSERT INTO public.spreadsheet_transaction_generations(
  id,organization_id,project_id,document_id,source_artifact_id,
  source_authority_version,status,expected_row_count,published_row_count,
  content_digest_sha256,completed_at
) VALUES
  ('a2510000-0000-4000-8000-000000000501','a2510000-0000-4000-8000-000000000101','a2510000-0000-4000-8000-000000000201','a2510000-0000-4000-8000-000000000301','a2510000-0000-4000-8000-000000000401',1,'complete',1,1,repeat('e',64),now()),
  ('a2510000-0000-4000-8000-000000000502','a2510000-0000-4000-8000-000000000101','a2510000-0000-4000-8000-000000000201','a2510000-0000-4000-8000-000000000302','a2510000-0000-4000-8000-000000000402',1,'complete',2,2,repeat('f',64),now()),
  ('a2510000-0000-4000-8000-000000000503','a2510000-0000-4000-8000-000000000101','a2510000-0000-4000-8000-000000000201','a2510000-0000-4000-8000-000000000302','a2510000-0000-4000-8000-000000000402',1,'staging',2,NULL,NULL,NULL);

SET LOCAL ROLE authenticated;
DO $$ DECLARE r record; BEGIN
  SELECT * INTO r FROM public.decide_spreadsheet_contribution(
    'a2510000-0000-4000-8000-000000000201','a2510000-0000-4000-8000-000000000301','include',
    'a2510000-0000-4000-8000-000000000501',NULL,0,'include January','c1');
  IF r.membership_version<>1 OR r.replayed THEN RAISE EXCEPTION 'include failed'; END IF;
  BEGIN
    PERFORM public.decide_spreadsheet_contribution(
      'a2510000-0000-4000-8000-000000000201','a2510000-0000-4000-8000-000000000302','include',
      'a2510000-0000-4000-8000-000000000503',NULL,1,'incomplete','c2');
    RAISE EXCEPTION 'staging generation accepted';
  EXCEPTION WHEN object_not_in_prerequisite_state THEN NULL; END;
  SELECT * INTO r FROM public.decide_spreadsheet_contribution(
    'a2510000-0000-4000-8000-000000000201','a2510000-0000-4000-8000-000000000302','replace',
    'a2510000-0000-4000-8000-000000000502','a2510000-0000-4000-8000-000000000301',1,'replace January','c3');
  IF r.membership_version<>2 THEN RAISE EXCEPTION 'replacement failed'; END IF;
  SELECT * INTO r FROM public.decide_spreadsheet_contribution(
    'a2510000-0000-4000-8000-000000000201','a2510000-0000-4000-8000-000000000302','replace',
    'a2510000-0000-4000-8000-000000000502','a2510000-0000-4000-8000-000000000301',1,'replace January','c3');
  IF r.membership_version<>2 OR NOT r.replayed THEN RAISE EXCEPTION 'contribution replay failed'; END IF;
END $$;
RESET ROLE;

-- A newer source selection leaves the old project generation pinned. New
-- contribution decisions may not newly activate that superseded generation.
SET LOCAL ROLE authenticated;
DO $$ DECLARE r record; BEGIN
  SELECT * INTO r FROM public.select_spreadsheet_source(
    'a2510000-0000-4000-8000-000000000302','a2510000-0000-4000-8000-000000000403',1,
    'select corrected source','s5');
  IF r.authority_version<>2 THEN RAISE EXCEPTION 'new source selection failed'; END IF;
  SELECT * INTO r FROM public.decide_spreadsheet_contribution(
    'a2510000-0000-4000-8000-000000000201','a2510000-0000-4000-8000-000000000302','replace',
    'a2510000-0000-4000-8000-000000000502','a2510000-0000-4000-8000-000000000301',1,
    'replace January','c3');
  IF r.membership_version<>2 OR NOT r.replayed THEN
    RAISE EXCEPTION 'historical contribution replay failed after source change'; END IF;
  BEGIN
    PERFORM public.decide_spreadsheet_contribution(
      'a2510000-0000-4000-8000-000000000201','a2510000-0000-4000-8000-000000000302','replace',
      'a2510000-0000-4000-8000-000000000502','a2510000-0000-4000-8000-000000000301',1,
      'changed historical reason','c3');
    RAISE EXCEPTION 'changed contribution replay accepted';
  EXCEPTION WHEN unique_violation THEN NULL; END;
  BEGIN
    PERFORM public.decide_spreadsheet_contribution(
      'a2510000-0000-4000-8000-000000000201','a2510000-0000-4000-8000-000000000302','include',
      'a2510000-0000-4000-8000-000000000502',NULL,2,'reinclude stale','c4');
    RAISE EXCEPTION 'stale generation newly included';
  EXCEPTION WHEN object_not_in_prerequisite_state THEN NULL; END;
  BEGIN
    PERFORM public.decide_spreadsheet_contribution(
      'a2510000-0000-4000-8000-000000000202','a2510000-0000-4000-8000-000000000303','include',
      'a2510000-0000-4000-8000-000000000502',NULL,0,'foreign project','c5');
    RAISE EXCEPTION 'foreign project accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
RESET ROLE;
SET LOCAL request.jwt.claim.role = 'service_role';
SET LOCAL request.jwt.claims = '{"role":"service_role"}';
SET LOCAL ROLE service_role;
DO $$ DECLARE r record; BEGIN
  SELECT * INTO r FROM public.read_spreadsheet_contribution_authority(
    'a2510000-0000-4000-8000-000000000101','a2510000-0000-4000-8000-000000000201')
    WHERE document_id='a2510000-0000-4000-8000-000000000302';
  IF r.generation_id<>'a2510000-0000-4000-8000-000000000502'
    OR r.source_matches_selected IS DISTINCT FROM false
    OR r.coverage_state<>'unassessed' THEN
    RAISE EXCEPTION 'old contribution not exposed as source mismatched'; END IF;
  BEGIN
    UPDATE public.spreadsheet_source_authority_decisions SET reason='tampered';
    RAISE EXCEPTION 'direct decision mutation accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN
    INSERT INTO public.spreadsheet_transaction_generations(
      organization_id,project_id,document_id,source_artifact_id,
      source_authority_version,status,expected_row_count,published_row_count,
      content_digest_sha256,completed_at
    ) VALUES ('a2510000-0000-4000-8000-000000000101',
      'a2510000-0000-4000-8000-000000000201',
      'a2510000-0000-4000-8000-000000000302',
      'a2510000-0000-4000-8000-000000000403',2,'complete',0,0,repeat('a',64),now());
    RAISE EXCEPTION 'service role activated generation';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
RESET ROLE;

UPDATE public.user_profiles SET role='member'
WHERE id='a2510000-0000-4000-8000-000000000001';
SET LOCAL request.jwt.claims = '{"role":"authenticated","sub":"a2510000-0000-4000-8000-000000000001"}';
SET LOCAL ROLE authenticated;
DO $$ BEGIN
  BEGIN
    PERFORM public.select_spreadsheet_source(
      'a2510000-0000-4000-8000-000000000302',
      'a2510000-0000-4000-8000-000000000402',2,'member role','s-member');
    RAISE EXCEPTION 'member selected source';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
RESET ROLE;
UPDATE public.user_profiles SET role='owner'
WHERE id='a2510000-0000-4000-8000-000000000001';

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.spreadsheet_project_contributions
    WHERE document_id='a2510000-0000-4000-8000-000000000301' AND state='excluded')
    OR NOT EXISTS (SELECT 1 FROM public.spreadsheet_project_contributions
    WHERE document_id='a2510000-0000-4000-8000-000000000302' AND state='included'
      AND generation_id='a2510000-0000-4000-8000-000000000502'
      AND coverage_state='unassessed') THEN
    RAISE EXCEPTION 'replacement state invalid'; END IF;
  IF (SELECT count(*) FROM public.spreadsheet_source_authority_decisions
      WHERE organization_id='a2510000-0000-4000-8000-000000000101')<>3
    OR (SELECT count(*) FROM public.spreadsheet_project_contribution_decisions
      WHERE organization_id='a2510000-0000-4000-8000-000000000101')<>2 THEN
    RAISE EXCEPTION 'historical decisions changed'; END IF;
  BEGIN
    UPDATE public.spreadsheet_source_authority_decisions SET reason='forged';
    RAISE EXCEPTION 'source history updated';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN
    UPDATE public.spreadsheet_project_contribution_decisions SET reason='forged';
    RAISE EXCEPTION 'contribution history updated';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN
    UPDATE public.spreadsheet_transaction_generations SET status='failed'
      WHERE id='a2510000-0000-4000-8000-000000000502';
    RAISE EXCEPTION 'completed generation updated';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN
    UPDATE public.documents SET project_id=NULL
      WHERE id='a2510000-0000-4000-8000-000000000302';
    RAISE EXCEPTION 'included document moved';
  EXCEPTION WHEN object_not_in_prerequisite_state THEN NULL; END;
  BEGIN
    UPDATE public.documents SET deleted_at=now()
      WHERE id='a2510000-0000-4000-8000-000000000302';
    RAISE EXCEPTION 'included document soft deleted';
  EXCEPTION WHEN object_not_in_prerequisite_state THEN NULL; END;
  BEGIN
    UPDATE public.documents SET document_type='contract'
      WHERE id='a2510000-0000-4000-8000-000000000302';
    RAISE EXCEPTION 'included document reclassified';
  EXCEPTION WHEN object_not_in_prerequisite_state THEN NULL; END;
END $$;

ROLLBACK;
