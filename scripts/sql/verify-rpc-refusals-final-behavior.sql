\set ON_ERROR_STOP on
-- R3: final-version refusal SQLSTATEs, executed against the COMPLETE migration
-- chain (after 20261109120000 and every later migration). The historical B8.2
-- and B3 fixtures intentionally assert 40001 at their pre-RPC checkpoint; this
-- replays the same refusal-triggering calls, with the same call shapes, on the
-- state those fixtures committed, and requires the final, non-retryable 55000.
-- Refusals raise before any write; nothing here commits a row or disables a
-- guard. B4.2's non-head supersede reaches the same single refusal site of
-- record_region_bound_human_fact_assertion that the B3 call below exercises.

CREATE FUNCTION pg_temp.final_refusal(label text, statement text) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  BEGIN
    EXECUTE statement;
  EXCEPTION WHEN OTHERS THEN
    IF SQLSTATE = '55000' THEN RETURN; END IF;
    RAISE EXCEPTION 'R3 FAIL: % refused with % (%), expected final 55000', label, SQLSTATE, SQLERRM;
  END;
  RAISE EXCEPTION 'R3 FAIL: % was accepted on the final schema', label;
END $$;

-- B8.2 helpers, identical to verify-customer-header-mapping-lifecycle.sql.
CREATE FUNCTION pg_temp.b8_envelope(n integer,predecessor integer DEFAULT NULL) RETURNS text LANGUAGE sql SECURITY DEFINER AS $$
 SELECT public.customer_header_mapping_canonical_json(jsonb_build_object(
  'domain','eightforge.reviewed-customer-header-mapping','schemaVersion',2,'organizationId','b8200000-0000-4000-8000-000000000001',
  'revisionId',('b8200000-0000-4000-8000-'||lpad(n::text,12,'0')),
  'scope',jsonb_build_object('interpretationBoundary','priced_schedule_assembly_header','documentType','contract','sourceSchemaIdentity','customer-header-schema-v1:'||repeat('d',64)),
  'mappings',jsonb_build_array(jsonb_build_object('sourceLabel','Billing Rate','targetRole','rate','supportingEvidence',jsonb_build_object(
    'organizationId','b8200000-0000-4000-8000-000000000001','projectId','b8200000-0000-4000-8000-000000000021',
    'documentId','b8200000-0000-4000-8000-000000000031','extractionId','b8200000-0000-4000-8000-000000000041',
    'sourceArtifactId','b8200000-0000-4000-8000-000000000051','sourceSha256',repeat('a',64),'physicalPageNumber',1,
    'pageRepresentationDigest',repeat('b',64),'headerIndex',0,'columnIndex',0,'documentType','contract','observedHeaderLabel','Billing Rate',
    'orderedObservationIds',jsonb_build_array('pdf:layout-token:v1:'||repeat('c',64)),'sourceSchemaIdentity','customer-header-schema-v1:'||repeat('d',64)))),
  'humanApproval',jsonb_build_object('actorId','b8200000-0000-4000-8000-000000000011','approvedAt','2026-10-13T01:00:00Z'),
  'supersedesRevisionId',CASE WHEN predecessor IS NOT NULL THEN 'b8200000-0000-4000-8000-'||lpad(predecessor::text,12,'0') END)) $$;
CREATE FUNCTION pg_temp.b8_approve(n integer,predecessor integer DEFAULT NULL) RETURNS void LANGUAGE sql SECURITY DEFINER AS $$
 SELECT public.approve_customer_header_mapping('b8200000-0000-4000-8000-000000000001','b8200000-0000-4000-8000-000000000011',pg_temp.b8_envelope(n,predecessor),
  (SELECT data FROM public.document_extractions WHERE id='b8200000-0000-4000-8000-000000000041')) $$;
CREATE FUNCTION pg_temp.b8_action(n integer, action text) RETURNS void LANGUAGE sql AS $$
 SELECT public.transition_customer_header_mapping('b8200000-0000-4000-8000-000000000001','b8200000-0000-4000-8000-000000000011',
  ('b8200000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,
  (SELECT digest FROM public.customer_header_mapping_revisions WHERE revision_id=('b8200000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid),action) $$;

-- B3 helpers, identical to verify-region-bound-human-fact-assertions.sql.
CREATE FUNCTION pg_temp.rec(
  p_value jsonb, p_status text, p_supersedes uuid, p_request text,
  p_org uuid DEFAULT 'b3000000-0000-4000-8000-000000000001',
  p_actor uuid DEFAULT 'b3000000-0000-4000-8000-0000000000a1',
  p_origin text DEFAULT 'operator_entered',
  p_page_digest text DEFAULT repeat('a', 64))
RETURNS TABLE(assertion_id uuid, inserted boolean) LANGUAGE sql AS $$
  SELECT * FROM public.record_region_bound_human_fact_assertion(
    p_org, p_actor, 'b3000000-0000-4000-8000-0000000000d1', 'contract_rate_row', p_value, p_status,
    'Rate cell OCR damaged; value read from source', 'b3000000-0000-4000-8000-0000000000f1', 8,
    '{"coordinate_space":"source","boxes":[{"x_min":440,"x_max":520,"y_min":300,"y_max":312}]}',
    p_page_digest, 'priced_schedule_reconstruction_v2', ARRAY['obs-1', 'obs-2'], 'sia 50', 'p8:line:300',
    p_origin, NULL, p_supersedes, p_request, NULL,
    'b3000000-0000-4000-8000-0000000000e1') $$;
CREATE FUNCTION pg_temp.req(p_char text) RETURNS uuid LANGUAGE sql AS $$
  SELECT id FROM public.human_fact_assertions WHERE request_digest_sha256 = repeat(p_char, 64) $$;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA pg_temp TO service_role;

-- Preconditions: the historical fixtures' committed state is present.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.customer_header_mapping_revisions
                 WHERE revision_id = 'b8200000-0000-4000-8000-000000000101')
     OR pg_temp.req('1') IS NULL OR pg_temp.req('6') IS NULL THEN
    RAISE EXCEPTION 'R3 FAIL: historical B8.2/B3 state missing';
  END IF;
END $$;

SET ROLE service_role;
SELECT set_config('request.jwt.claim.role', 'service_role', false);
SELECT pg_temp.final_refusal('B8.2 approve against a changed verified extraction',
  $$SELECT public.approve_customer_header_mapping('b8200000-0000-4000-8000-000000000001','b8200000-0000-4000-8000-000000000011',pg_temp.b8_envelope(110),'{}')$$);
-- Revision 104 is approved later by the historical fixture (superseding 103),
-- so an unused revision 120 supersedes the long-replaced non-head 101.
SELECT pg_temp.final_refusal('B8.2 approve superseding a non-head revision',
  $$SELECT pg_temp.b8_approve(120,101)$$);
SELECT pg_temp.final_refusal('B8.2 withdraw a revision that is not active',
  $$SELECT pg_temp.b8_action(101,'withdraw')$$);
SELECT pg_temp.final_refusal('B3 region assertion superseding a non-head',
  $$SELECT * FROM pg_temp.rec('{"rate_amount":16}', 'active', pg_temp.req('1'), repeat('7', 64))$$);
RESET ROLE;

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM public.customer_header_mapping_revisions
             WHERE revision_id IN ('b8200000-0000-4000-8000-000000000120',
                                   'b8200000-0000-4000-8000-000000000110'))
     OR pg_temp.req('7') IS NOT NULL THEN
    RAISE EXCEPTION 'R3 FAIL: a refused call left a row';
  END IF;
END $$;
\echo 'R3 FINAL RPC REFUSALS (B8.2 approve/transition, B3/B4.2 region assertion): 55000 PASS'
