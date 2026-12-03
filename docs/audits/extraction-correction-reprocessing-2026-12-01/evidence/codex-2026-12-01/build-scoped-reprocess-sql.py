"""Build one disposable same-document correction/reprocess probe from generated real-byte SQL."""
from pathlib import Path
import re

root = Path(__file__).resolve().parent
source = (root / "synthetic-msa-real-byte.sql").read_text(encoding="utf-8")
head = source[:source.index("-- Gate 3 P-C:")]
head = head.replace("-- Disposable databases only; rolls back.", "-- Disposable databases only; commits into a private cluster for a separate-session read.")
assert head.count("DO $q$") == 1
assert head.endswith("END $q$;\n\n")

org = "30000000-0000-4000-8000-000000000001"
project = "30000000-0000-4000-8000-000000000301"
doc = "30000000-0000-4000-8000-000000000101"
sha = "8844eb6245736f6a29b8bd19df049123f7f1f932cadeb6eb13e3fb3416ea07f9"
candidate_match = re.search(r"(\$json\$\[\{.*?\}\]\$json\$::jsonb)\);\n\n  SELECT g.status", head, re.S)
assert candidate_match, "normalization candidate payload not found"
candidate_payload = candidate_match.group(1)

probe = f"""
INSERT INTO auth.users(id) VALUES ('30000000-0000-4000-8000-000000000099');
INSERT INTO public.user_profiles(id, organization_id, role)
  VALUES ('30000000-0000-4000-8000-000000000099', '{org}', 'member');

DO $probe$
DECLARE v_c record; v_r record; v_p record; v_g record; v_target public.document_extractions%ROWTYPE;
  v_first_gen uuid; v_second_gen uuid; v_first_pub uuid; v_first_extraction uuid;
  v_second_extraction uuid; v_event uuid; v_version bigint; v_machine jsonb;
BEGIN
  SELECT a.current_publication_id, a.preferred_extraction_id INTO v_first_pub, v_first_extraction
    FROM public.document_extraction_authority a WHERE a.document_id = '{doc}';
  SELECT g.id INTO v_first_gen FROM public.source_output_generations g
    WHERE g.document_id = '{doc}' AND g.owner = 'normalization'
    ORDER BY g.attempt_ordinal DESC LIMIT 1;
  SELECT * INTO v_c FROM public.apply_document_fact_correction(
    '{org}', '{doc}', '30000000-0000-4000-8000-000000000099',
    gen_random_uuid(), 'audit:effective-date:1', 'effective_date', ARRAY['effective_date'],
    '"2026-03-01"'::jsonb, NULL, 'correct', 'Source page 1 says Effective date: March 1, 2026',
    false, '{{}}'::uuid[], NULL, '{{"source":"audit fixture page 1"}}'::jsonb, '{sha}');
  IF v_c.reviewed_source_sha256 IS DISTINCT FROM '{sha}' THEN
    RAISE EXCEPTION 'correction not source bound'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.activity_events WHERE entity_id = '{doc}'
      AND event_type = 'override_applied' AND new_value->>'reviewed_source_sha256' = '{sha}') THEN
    RAISE EXCEPTION 'correction journal missing'; END IF;
  SELECT id INTO v_event FROM public.activity_events WHERE entity_id = '{doc}'
    AND event_type = 'override_applied' AND new_value->>'override_id' = v_c.override_id::text
    ORDER BY created_at DESC LIMIT 1;
  IF v_event IS NULL THEN RAISE EXCEPTION 'correction event id missing'; END IF;
  RAISE NOTICE 'PROBE correction=%, event=%, reviewed_sha=%, first_publication=%, first_extraction=%, first_generation=%',
    v_c.override_id, v_event, v_c.reviewed_source_sha256, v_first_pub, v_first_extraction, v_first_gen;

  SELECT e.* INTO v_target FROM public.document_extractions e
    JOIN public.document_extraction_authority a ON a.preferred_extraction_id = e.id
    WHERE a.document_id = '{doc}';
  SELECT authority_version INTO v_version FROM public.document_extraction_authority
    WHERE document_id = '{doc}';
  SELECT * INTO v_r FROM public.reserve_blob_extraction_publication('{doc}', '{org}',
    'insert', v_target.data, NULL, NULL);
  SELECT * INTO v_p FROM public.publish_verified_blob_extraction_reservation(
    v_r.reservation_id, v_version,
    (SELECT array_agg(x.id ORDER BY x.created_at DESC NULLS FIRST, x.id DESC)
       FROM (SELECT e.id, e.created_at FROM public.document_extractions e
             WHERE e.document_id = '{doc}' AND e.field_key IS NULL
             UNION ALL SELECT v_r.candidate_id, v_r.candidate_created_at) x),
    v_r.candidate_id, '30000000-0000-4000-8000-000000000201', '{sha}', 'v1',
    'audit:pub:same-source:2', 'same-source reprocess');
  SELECT * INTO v_g FROM public.promote_evidence_qualified_normalization(
    '{org}', '{doc}', v_p.publication_id, 'audit:norm:same-source:2',
    {candidate_payload});
  SELECT g.id INTO v_second_gen FROM public.source_output_generations g
    WHERE g.document_id = '{doc}' AND g.owner = 'normalization'
    ORDER BY g.attempt_ordinal DESC LIMIT 1;
  IF v_second_gen IS NULL OR v_second_gen = v_first_gen THEN
    RAISE EXCEPTION 'same-source reprocess did not create generation'; END IF;
  SELECT a.preferred_extraction_id INTO v_second_extraction
    FROM public.document_extraction_authority a WHERE a.document_id = '{doc}';
  IF v_second_extraction IS NULL OR v_second_extraction = v_first_extraction THEN
    RAISE EXCEPTION 'same-source reprocess did not create preferred machine extraction'; END IF;
  IF (SELECT e.data #>> '{{fields,typed_fields,effective_date}}' FROM public.document_extractions e
      WHERE e.id = v_second_extraction) IS DISTINCT FROM 'February 28, 2027' THEN
    RAISE EXCEPTION 'new machine extraction lost its distinguishable wrong value'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.document_fact_overrides o WHERE o.id = v_c.override_id
      AND o.is_active AND o.value_json = '"2026-03-01"'::jsonb
      AND o.reviewed_source_sha256 = '{sha}') THEN
    RAISE EXCEPTION 'correction lost after reprocess'; END IF;
  IF (SELECT current_source_sha256 FROM public.documents WHERE id = '{doc}') IS DISTINCT FROM '{sha}' THEN
    RAISE EXCEPTION 'source identity changed on same-source reprocess'; END IF;
  SELECT coalesce(jsonb_agg(jsonb_build_object('field', r.field_key, 'scope', r.fact_scope,
    'text', r.field_value_text, 'date', r.field_value_date)) FILTER (WHERE r.field_key = 'effective_date'), '[]'::jsonb)
    INTO v_machine FROM public.read_a2_scoped_project_facts('{org}', '{project}') r;
  RAISE NOTICE 'PROBE second_publication=%, second_extraction=%, second_generation=%, machine_raw_effective_date=%, governed_machine_effective_date=%, correction_effective_date=%',
    v_p.publication_id, v_second_extraction, v_second_gen,
    (SELECT e.data #>> '{{fields,typed_fields,effective_date}}' FROM public.document_extractions e WHERE e.id = v_second_extraction),
    v_machine, (SELECT value_json FROM public.document_fact_overrides WHERE id = v_c.override_id);
  RAISE NOTICE 'PROBE_SAME_SOURCE_CORRECTION_PERSISTED=PASS';
END $probe$;
COMMIT;
"""
target = root / "scoped-same-source-reprocess.sql"
target.write_text(head + probe, encoding="utf-8")
print(target)
