-- Focused Gate 3 A2 claim-binding regression on a disposable, fully migrated DB.
\set ON_ERROR_STOP 1
BEGIN;
-- Disposable test only: exercise the authoritative path under its explicit mode.
UPDATE extraction_authority_private.canonical_authority_mode
  SET mode = 'authoritative', reason = 'disposable authoritative-path test';
CREATE SCHEMA gate3_claim_test;
GRANT USAGE ON SCHEMA gate3_claim_test TO service_role;
CREATE TABLE gate3_claim_test.ids (k text PRIMARY KEY, id uuid NOT NULL DEFAULT gen_random_uuid());
GRANT SELECT ON gate3_claim_test.ids TO service_role;
INSERT INTO gate3_claim_test.ids(k) VALUES ('org'),('other_org'),('doc'),('other_doc'),
  ('duplicate_doc'),('foreign_doc'),('artifact'),('other_artifact'),
  ('duplicate_artifact'),('foreign_artifact');
CREATE FUNCTION gate3_claim_test.id(p_key text) RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT id FROM gate3_claim_test.ids WHERE k = p_key
$$;
GRANT EXECUTE ON FUNCTION gate3_claim_test.id(text) TO service_role;
INSERT INTO public.organizations(id,name) VALUES
  (gate3_claim_test.id('org'),'Gate 3 claim test'),
  (gate3_claim_test.id('other_org'),'Gate 3 claim other tenant');
INSERT INTO public.documents(id,organization_id,name,storage_path) VALUES
  (gate3_claim_test.id('doc'),gate3_claim_test.id('org'),'claim','claim/test'),
  (gate3_claim_test.id('duplicate_doc'),gate3_claim_test.id('org'),'duplicate','claim/duplicate'),
  (gate3_claim_test.id('foreign_doc'),gate3_claim_test.id('org'),'foreign','claim/foreign'),
  (gate3_claim_test.id('other_doc'),gate3_claim_test.id('other_org'),'other','other/test');
INSERT INTO public.extraction_source_artifacts(
  id,organization_id,source_document_id,source_sha256,storage_object_version,
  media_type_sniffed,byte_length,storage_bucket,storage_path)
VALUES
  (gate3_claim_test.id('artifact'),gate3_claim_test.id('org'),gate3_claim_test.id('doc'),
   repeat('a',64),'v1','application/pdf',1,'documents','claim/test'),
  (gate3_claim_test.id('duplicate_artifact'),gate3_claim_test.id('org'),gate3_claim_test.id('duplicate_doc'),
   repeat('b',64),'v1','application/pdf',1,'documents','claim/duplicate'),
  (gate3_claim_test.id('foreign_artifact'),gate3_claim_test.id('org'),gate3_claim_test.id('foreign_doc'),
   repeat('d',64),'v1','application/pdf',1,'documents','claim/foreign'),
  (gate3_claim_test.id('other_artifact'),gate3_claim_test.id('other_org'),gate3_claim_test.id('other_doc'),
   repeat('c',64),'v1','application/pdf',1,'documents','other/test');

CREATE FUNCTION gate3_claim_test.form(p_id text,p_doc uuid,p_artifact uuid,p_label text,p_value text)
RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_build_object('id',p_id,'kind','form_field','source_document_id',p_doc::text,
    'source_artifact_id',p_artifact::text,'weak',false,'value',p_value,
    'location',jsonb_build_object('page',1,'label',p_label))
$$;
CREATE FUNCTION gate3_claim_test.payload(p_doc uuid,p_artifact uuid,p_duplicate boolean DEFAULT false)
RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object('fields',jsonb_build_object('typed_fields',
      CASE WHEN p_duplicate THEN '{"a":"C-1"}'::jsonb ELSE '{"a":"C-1","b":"100"}'::jsonb END),
    'extraction',jsonb_build_object(
      'evidence_v1',CASE WHEN p_duplicate THEN '{"structured_fields":{"a":"C-1"}}'::jsonb ELSE '{}'::jsonb END,
      'content_layers_v1',jsonb_build_object('pdf',jsonb_build_object('evidence',
        jsonb_build_array(gate3_claim_test.form('ev-a',p_doc,p_artifact,'A','C-1'),
                          gate3_claim_test.form('ev-b',p_doc,p_artifact,'B','100'),
                          gate3_claim_test.form('ev-other',gate3_claim_test.id('other_doc'),
                            gate3_claim_test.id('other_artifact'),'A','C-1'))))))
$$;
GRANT EXECUTE ON FUNCTION gate3_claim_test.form(text,uuid,uuid,text,text),
  gate3_claim_test.payload(uuid,uuid,boolean) TO service_role;

CREATE FUNCTION gate3_claim_test.publish(p_doc uuid,p_artifact uuid,p_sha text,p_duplicate boolean DEFAULT false)
RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE v_reservation record; v_publication record; v_payload jsonb;
BEGIN
  v_payload := gate3_claim_test.payload(p_doc,p_artifact,p_duplicate);
  SELECT * INTO v_reservation FROM public.reserve_blob_extraction_publication(
    p_doc,gate3_claim_test.id('org'),'insert',v_payload,NULL,NULL);
  SELECT * INTO v_publication FROM public.publish_verified_blob_extraction_reservation(
    v_reservation.reservation_id,v_reservation.authority_version,
    ARRAY[v_reservation.candidate_id],v_reservation.candidate_id,
    p_artifact,p_sha,'v1',p_doc::text,'extraction_processing');
  RETURN v_publication.publication_id;
END;
$$;
GRANT EXECUTE ON FUNCTION gate3_claim_test.publish(uuid,uuid,text,boolean) TO service_role;

CREATE FUNCTION gate3_claim_test.candidate(p_path jsonb,p_key text,p_type text,p_value text,
  p_ref text,p_extra jsonb DEFAULT '{}'::jsonb)
RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_build_object('source_path',p_path,'evidence_ref',p_ref,'fact',
    jsonb_build_object('field_key',p_key,'field_type',p_type,
      'field_value_text',CASE WHEN p_type='text' THEN p_value END,
      'field_value_number',CASE WHEN p_type='number' THEN p_value::numeric END,
      'field_value_date',CASE WHEN p_type='date' THEN p_value END,
      'field_value_boolean',CASE WHEN p_type='boolean' THEN p_value::boolean END,
      'source',CASE WHEN p_path #>> '{0}'='extraction' THEN 'evidence_v1' ELSE 'heuristic_extraction' END,
      'confidence',CASE WHEN p_path #>> '{0}'='extraction' THEN 0.85 ELSE 0.7 END,
      'data',NULL,'created_by',NULL) || p_extra)
$$;
GRANT EXECUTE ON FUNCTION gate3_claim_test.candidate(jsonb,text,text,text,text,jsonb) TO service_role;

SET ROLE service_role;
SELECT set_config('request.jwt.claim.role','service_role',false),
  set_config('request.jwt.claims','{"role":"service_role"}',false);
CREATE TEMP TABLE gate3_claim_ids(k text PRIMARY KEY,id uuid);
INSERT INTO gate3_claim_ids VALUES
  ('publication',gate3_claim_test.publish(gate3_claim_test.id('doc'),gate3_claim_test.id('artifact'),repeat('a',64))),
  ('duplicate_publication',gate3_claim_test.publish(gate3_claim_test.id('duplicate_doc'),
    gate3_claim_test.id('duplicate_artifact'),repeat('b',64),true)),
  ('foreign_publication',gate3_claim_test.publish(gate3_claim_test.id('foreign_doc'),
    gate3_claim_test.id('foreign_artifact'),repeat('d',64)));

DO $$
DECLARE v_pub uuid; v_dup uuid; v_foreign uuid; v_rows jsonb; v_result record; v_rejected boolean; v_status text;
BEGIN
  SELECT id INTO v_pub FROM gate3_claim_ids WHERE k='publication';
  SELECT id INTO v_dup FROM gate3_claim_ids WHERE k='duplicate_publication';
  SELECT id INTO v_foreign FROM gate3_claim_ids WHERE k='foreign_publication';
  v_rows := jsonb_build_array(
    gate3_claim_test.candidate('["fields","typed_fields","a"]','a','text','C-1','ev-a'),
    gate3_claim_test.candidate('["fields","typed_fields","b"]','b','number','100','ev-b'));

  -- The original A2-5 bypass: a correct text value concealed a forged number.
  v_rejected := false;
  BEGIN
    PERFORM public.promote_evidence_qualified_normalization(gate3_claim_test.id('org'),
      gate3_claim_test.id('doc'),v_pub,'forged-number',
      jsonb_set(v_rows,'{1,fact}',(v_rows #> '{1,fact}')
        || '{"field_value_text":"100","field_value_number":999999}'::jsonb));
  EXCEPTION WHEN others THEN v_rejected := true; END;
  IF NOT v_rejected THEN RAISE EXCEPTION 'forged number accepted'; END IF;
  RAISE NOTICE 'A2_CLAIM_FORGED_NUMBER_REFUSED=PASS';

  v_rejected := false;
  BEGIN
    PERFORM public.promote_evidence_qualified_normalization(gate3_claim_test.id('org'),
      gate3_claim_test.id('doc'),v_pub,'forged-json',
      jsonb_set(v_rows,'{0,fact}',(v_rows #> '{0,fact}') || '{"data":{"forged":true}}'::jsonb));
  EXCEPTION WHEN others THEN v_rejected := true; END;
  IF NOT v_rejected THEN RAISE EXCEPTION 'forged JSON accepted'; END IF;
  RAISE NOTICE 'A2_CLAIM_FORGED_JSON_REFUSED=PASS';

  v_rejected := false;
  BEGIN
    PERFORM public.promote_evidence_qualified_normalization(gate3_claim_test.id('org'),
      gate3_claim_test.id('doc'),v_pub,'wrong-key',
      jsonb_set(v_rows,'{0,fact,field_key}','"not_a"'::jsonb));
  EXCEPTION WHEN others THEN v_rejected := true; END;
  IF NOT v_rejected THEN RAISE EXCEPTION 'wrong key accepted'; END IF;
  RAISE NOTICE 'A2_CLAIM_WRONG_KEY_REFUSED=PASS';

  v_rejected := false;
  BEGIN
    PERFORM public.promote_evidence_qualified_normalization(gate3_claim_test.id('org'),
      gate3_claim_test.id('doc'),v_pub,'wrong-path',
      jsonb_set(v_rows,'{0,source_path}','["fields","typed_fields","not_a"]'::jsonb));
  EXCEPTION WHEN others THEN v_rejected := true; END;
  IF NOT v_rejected THEN RAISE EXCEPTION 'wrong path accepted'; END IF;
  RAISE NOTICE 'A2_CLAIM_WRONG_PATH_REFUSED=PASS';

  -- P-1: a key claimed by two source paths is recorded, every observation kept,
  -- and neither becomes authoritative (no family precedence).
  SELECT * INTO v_result FROM public.promote_evidence_qualified_normalization(gate3_claim_test.id('org'),
      gate3_claim_test.id('duplicate_doc'),v_dup,'duplicate-key',jsonb_build_array(
        gate3_claim_test.candidate('["fields","typed_fields","a"]','a','text','C-1','ev-a'),
        gate3_claim_test.candidate('["extraction","evidence_v1","structured_fields","a"]',
          'a','text','C-1',NULL)));
  IF v_result.generation_status IS DISTINCT FROM 'pending_evidence_review'
     OR (SELECT count(*) FROM public.source_output_generation_candidates c
         WHERE c.generation_id=v_result.generation_id AND c.evidence_verdict='unsupported'
           AND c.withholding_reason='duplicate_field_key_unresolved') <> 2
     OR (SELECT evidence_ref FROM public.source_output_generation_candidates c
         WHERE c.generation_id=v_result.generation_id AND c.candidate_ordinal=0) IS DISTINCT FROM 'ev-a'
     OR EXISTS (SELECT 1 FROM public.document_extractions e WHERE e.document_id=gate3_claim_test.id('duplicate_doc')
         AND e.status='active' AND e.field_key IS NOT NULL) THEN
    RAISE EXCEPTION 'duplicate key was not retained as a nonserving generation';
  END IF;
  RAISE NOTICE 'A2_CLAIM_DUPLICATE_KEY_RETAINED_NONSERVING=PASS';

  -- The reference exists in the payload, but names a different tenant's source.
  v_rows := jsonb_build_array(
    gate3_claim_test.candidate('["fields","typed_fields","a"]','a','text','C-1','ev-other'),
    gate3_claim_test.candidate('["fields","typed_fields","b"]','b','number','100','ev-b'));
  SELECT * INTO v_result FROM public.promote_evidence_qualified_normalization(
    gate3_claim_test.id('org'),gate3_claim_test.id('foreign_doc'),v_foreign,'foreign-evidence',v_rows);
  IF v_result.generation_status = 'complete' THEN
    RAISE EXCEPTION 'cross-tenant evidence became complete';
  END IF;
  RAISE NOTICE 'A2_CLAIM_CROSS_TENANT_REF_NONAUTHORITATIVE=PASS';
  SELECT count(*)::text INTO v_status FROM public.document_extractions
    WHERE document_id=gate3_claim_test.id('doc') AND status='active' AND field_key IS NOT NULL;
  IF v_status <> '0' THEN RAISE EXCEPTION 'negative controls published active facts'; END IF;
  SELECT * INTO v_result FROM public.promote_evidence_qualified_normalization(
    gate3_claim_test.id('org'),gate3_claim_test.id('doc'),v_pub,'legitimate-claim',jsonb_build_array(
    gate3_claim_test.candidate('["fields","typed_fields","a"]','a','text','C-1','ev-a'),
    gate3_claim_test.candidate('["fields","typed_fields","b"]','b','number','100','ev-b')));
  IF v_result.generation_status IS DISTINCT FROM 'complete' OR
     (SELECT count(*) FROM public.document_extractions WHERE document_id=gate3_claim_test.id('doc')
       AND status='active' AND field_key IS NOT NULL) <> 2 THEN
    RAISE EXCEPTION 'legitimate claim was not accepted';
  END IF;
  RAISE NOTICE 'A2_CLAIM_LEGITIMATE_TEXT_AND_NUMBER_ACCEPTED=PASS';
END;
$$;

RESET ROLE;
ROLLBACK;
