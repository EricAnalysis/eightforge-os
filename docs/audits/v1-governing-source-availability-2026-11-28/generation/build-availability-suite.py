"""Writes scripts/sql/verify-v1-governing-source-availability.sql: the
availability rows of read_contract_ceiling_qualifications over actual A1
publication, A2 promotion, revocation and generation status."""
from pathlib import Path
repo = Path('C:/Dev/eightforge-os-availability')
cross = (repo / 'scripts/sql/verify-v1-cross-document-ceiling-qualification.sql').read_text(encoding='utf-8').replace('\r\n', '\n')
head = cross[:cross.index('DO $$\nDECLARE gen_base uuid;')]
for a, b in [("c7055000-0000-4000-8000-", "c7056000-0000-4000-8000-"), ("'Cross-document qualification'", "'Governing source availability'")]:
    head = head.replace(a, b)
ORG, PRJ = 'c7056000-0000-4000-8000-000000000001', 'c7056000-0000-4000-8000-000000000002'
BASE, AMEND, CTRL = 'c7056000-0000-4000-8000-000000000003', 'c7056000-0000-4000-8000-000000000004', 'c7056000-0000-4000-8000-000000000005'
body = f"""
DO $$
DECLARE gen_amend uuid; q record; checks integer := 0;
BEGIN
  PERFORM pg_temp.publish_ceiling('{ORG}','{BASE}',0,833640,ARRAY['Contractor compensation under this agreement shall not exceed $833,640.'],'av-base-1');
  gen_amend := pg_temp.publish_named('{AMEND}', 0, 'executed_amendment_nonnumeric', 'av-amend-1');
  -- The control document is uploaded and never published.
  -- Current qualifier: one current row, no unavailable row.
  IF (SELECT count(*) FROM public.read_contract_ceiling_qualifications('{ORG}','{PRJ}') r
       WHERE r.document_id = '{AMEND}' AND r.availability = 'current' AND r.generation_id = gen_amend AND r.sentence IS NOT NULL) <> 1
     OR EXISTS (SELECT 1 FROM public.read_contract_ceiling_qualifications('{ORG}','{PRJ}') r
       WHERE r.document_id = '{AMEND}' AND r.availability = 'unavailable') THEN
    RAISE EXCEPTION 'current qualifier not read as current';
  END IF;
  checks := checks + 1;
  -- The base (complete) is not unavailable; the never-published document is.
  IF EXISTS (SELECT 1 FROM public.read_contract_ceiling_qualifications('{ORG}','{PRJ}') r WHERE r.document_id = '{BASE}')
     OR NOT EXISTS (SELECT 1 FROM public.read_contract_ceiling_qualifications('{ORG}','{PRJ}') r
       WHERE r.document_id = '{CTRL}' AND r.availability = 'unavailable' AND r.sentence IS NULL AND r.generation_status = 'uninitialized') THEN
    RAISE EXCEPTION 'base or unpublished document availability wrong';
  END IF;
  checks := checks + 1;
  -- Revoked generation: unavailable with status, and its text is not offered.
  INSERT INTO extraction_authority_private.a2_d1_revoked_generations(generation_id, field_keys, revoked_by_migration)
    VALUES (gen_amend, ARRAY['nte_amount'], 'availability-suite-revocation');
  SELECT * INTO q FROM public.read_contract_ceiling_qualifications('{ORG}','{PRJ}') r WHERE r.document_id = '{AMEND}';
  IF q.availability IS DISTINCT FROM 'unavailable' OR q.sentence IS NOT NULL OR q.generation_status IS DISTINCT FROM 'stale'
     OR (SELECT count(*) FROM public.read_contract_ceiling_qualifications('{ORG}','{PRJ}') r WHERE r.document_id = '{AMEND}') <> 1 THEN
    RAISE EXCEPTION 'revoked amendment not unavailable: %', to_jsonb(q);
  END IF;
  checks := checks + 1;
  -- Recovery: a fresh publication and promotion makes it current again.
  gen_amend := pg_temp.publish_named('{AMEND}', 1, 'executed_amendment_nonnumeric', 'av-amend-2');
  IF NOT EXISTS (SELECT 1 FROM public.read_contract_ceiling_qualifications('{ORG}','{PRJ}') r
       WHERE r.document_id = '{AMEND}' AND r.availability = 'current' AND r.generation_id = gen_amend)
     OR EXISTS (SELECT 1 FROM public.read_contract_ceiling_qualifications('{ORG}','{PRJ}') r
       WHERE r.document_id = '{AMEND}' AND r.availability = 'unavailable') THEN
    RAISE EXCEPTION 'fresh publication did not restore a current read';
  END IF;
  checks := checks + 1;
  -- Failed generation: unavailable with status.
  UPDATE public.source_output_generations SET status = 'failed' WHERE id = gen_amend;
  SELECT * INTO q FROM public.read_contract_ceiling_qualifications('{ORG}','{PRJ}') r WHERE r.document_id = '{AMEND}';
  IF q.availability IS DISTINCT FROM 'unavailable' OR q.generation_status IS DISTINCT FROM 'failed' OR q.sentence IS NOT NULL THEN
    RAISE EXCEPTION 'failed amendment not unavailable: %', to_jsonb(q);
  END IF;
  checks := checks + 1;
  -- Source replacement after failure: the new text alone decides; nothing stale is imported.
  gen_amend := pg_temp.publish_named('{AMEND}', 2, 'executed_amendment_numeric', 'av-amend-3');
  IF EXISTS (SELECT 1 FROM public.read_contract_ceiling_qualifications('{ORG}','{PRJ}') r
       WHERE r.document_id = '{AMEND}' AND (r.availability = 'unavailable' OR r.sentence IS NOT NULL)) THEN
    RAISE EXCEPTION 'replacement source imported stale availability or text';
  END IF;
  checks := checks + 1;
  -- Scope: another organization reads nothing; only service_role reads at all.
  IF EXISTS (SELECT 1 FROM public.read_contract_ceiling_qualifications('c7056000-0000-4000-8000-000000000009','{PRJ}')) THEN
    RAISE EXCEPTION 'cross-organization read returned rows';
  END IF;
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  IF EXISTS (SELECT 1 FROM public.read_contract_ceiling_qualifications('{ORG}','{PRJ}')) THEN
    RAISE EXCEPTION 'non-service role read returned rows';
  END IF;
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  checks := checks + 1;
  RAISE NOTICE 'GOVERNING_SOURCE_AVAILABILITY_SQL checks=% pass=%', checks, checks;
END $$;
ROLLBACK;
"""
header = ('-- V1 governing source availability (20261128030000): availability rows of the\n'
          '-- qualification read over actual A1/A2 lifecycle. Generated; see\n'
          '-- docs/audits/v1-governing-source-availability-2026-11-28.\n')
(repo / 'scripts/sql/verify-v1-governing-source-availability.sql').write_text(header + head + body, encoding='utf-8', newline='\n')
print('ok')
