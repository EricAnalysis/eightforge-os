"""Writes scripts/sql/verify-v1-cross-document-ceiling-qualification.sql: the
read_contract_ceiling_qualifications RPC over actual A1 publication and A2
promotion, with real producer output for each amendment text. Which document
governs is the application resolver's (lib/documentPrecedence.ts tests); this
suite proves the source read it consumes."""
import json
from pathlib import Path
ind = Path('C:/Dev/eightforge-estimated-206-audit-evidence')
repo = Path('C:/Dev/eightforge-os-crossdoc')
gen = Path('C:/Dev/eightforge-crossdoc-evidence/gen')
live = (ind / 'crossdoc-live.sql').read_text(encoding='utf-8').replace('\r\n', '\n').split('\n')
helpers = '\n'.join(live[:84]) + '\n'           # BEGIN, mode, role, the two publish helpers
producer = json.loads((gen / 'crossdoc-producer.json').read_text(encoding='utf-8'))

def lit(v):
    return "'" + v.replace("'", "''") + "'"

ORG, OTHER = 'c7055000-0000-4000-8000-000000000001', 'c7055000-0000-4000-8000-000000000009'
PRJ = 'c7055000-0000-4000-8000-000000000002'
BASE, AMEND, CTRL = ('c7055000-0000-4000-8000-0000000000%02d' % n for n in (3, 4, 5))
rows = ',\n'.join('(%s,%s::jsonb,%s::jsonb)' % (lit(k), lit(json.dumps(v['evidence'], ensure_ascii=False)),
                                                lit(json.dumps(v['candidates'], ensure_ascii=False)))
                  for k, v in producer.items())
body = f"""
CREATE TEMP TABLE producer_inventory (name text, evidence jsonb, candidates jsonb);
INSERT INTO producer_inventory VALUES
{rows};
CREATE FUNCTION pg_temp.publish_named(doc uuid, prev integer, name text, revision text) RETURNS uuid LANGUAGE sql AS $$
  SELECT pg_temp.publish_ceiling('{ORG}', doc, prev, 0,
    ARRAY(SELECT p->>'text' FROM producer_inventory i, jsonb_array_elements(i.evidence->'page_text') p WHERE i.name = publish_named.name),
    revision, (SELECT evidence FROM producer_inventory WHERE producer_inventory.name = publish_named.name),
    (SELECT candidates FROM producer_inventory WHERE producer_inventory.name = publish_named.name))
$$;
INSERT INTO public.organizations(id,name) VALUES ('{ORG}','Cross-document qualification'), ('{OTHER}','Other organization');
INSERT INTO public.projects(id,organization_id,name) VALUES ('{PRJ}','{ORG}','Cross-document qualification');
INSERT INTO public.documents(id,organization_id,project_id,name,storage_path,document_type,document_subtype,title,authority_status) VALUES
 ('{BASE}','{ORG}','{PRJ}','base.pdf','ceiling/{BASE}','contract','base_contract','Executed base','active'),
 ('{AMEND}','{ORG}','{PRJ}','amend.pdf','ceiling/{AMEND}','contract','amendment','Executed Amendment 2','active'),
 ('{CTRL}','{ORG}','{PRJ}','letter.pdf','ceiling/{CTRL}','contract','amendment','Control amendment','active');
INSERT INTO public.document_relationships(organization_id,project_id,source_document_id,target_document_id,relationship_type) VALUES
 ('{ORG}','{PRJ}','{AMEND}','{BASE}','amends'), ('{ORG}','{PRJ}','{CTRL}','{BASE}','amends');

DO $$
DECLARE gen_base uuid; gen_amend uuid; gen_ctrl uuid; q record; n integer; pub uuid; checks integer := 0;
BEGIN
  gen_base := pg_temp.publish_ceiling('{ORG}','{BASE}',0,833640,ARRAY['Contractor compensation under this agreement shall not exceed $833,640.'],'cq-base-1');
  gen_amend := pg_temp.publish_named('{AMEND}', 0, 'executed_amendment_nonnumeric', 'cq-amend-1');
  gen_ctrl := pg_temp.publish_named('{CTRL}', 0, 'executed_amendment_numeric', 'cq-ctrl-1');

  -- A2 is per document: the base ceiling itself still verifies and governs.
  IF NOT EXISTS (SELECT 1 FROM public.read_a2_current_document_facts('{ORG}','{BASE}')
      WHERE field_key = 'nte_amount' AND field_value_number = 833640) THEN
    RAISE EXCEPTION 'base ceiling no longer verifies on its own source';
  END IF;
  checks := checks + 1;
  -- The amendment's current publication yields exactly its qualifying sentence, bound to the served generation.
  SELECT count(*) INTO n FROM public.read_contract_ceiling_qualifications('{ORG}','{PRJ}') r WHERE r.document_id = '{AMEND}';
  SELECT * INTO q FROM public.read_contract_ceiling_qualifications('{ORG}','{PRJ}') r WHERE r.document_id = '{AMEND}';
  SELECT DISTINCT publication_id INTO pub FROM public.read_a2_scoped_project_facts('{ORG}','{PRJ}') WHERE document_id = '{AMEND}';
  IF n <> 1 OR q.generation_id IS DISTINCT FROM gen_amend OR q.publication_id IS DISTINCT FROM pub OR q.page_number <> 1
     OR strpos(q.sentence, 'ceiling of $833,640 is provisional') = 0 THEN
    RAISE EXCEPTION 'amendment qualification not read from its current publication: % %', n, to_jsonb(q);
  END IF;
  checks := checks + 1;
  -- The base and a replacement-amount amendment contribute none.
  IF EXISTS (SELECT 1 FROM public.read_contract_ceiling_qualifications('{ORG}','{PRJ}') r WHERE r.document_id IN ('{BASE}','{CTRL}')) THEN
    RAISE EXCEPTION 'a non-qualifying document produced a qualification';
  END IF;
  checks := checks + 1;
  -- Same-byte republication: only the new current publication is read.
  gen_amend := pg_temp.publish_named('{AMEND}', 1, 'executed_amendment_nonnumeric', 'cq-amend-2');
  IF (SELECT count(*) FROM public.read_contract_ceiling_qualifications('{ORG}','{PRJ}') r
       WHERE r.document_id = '{AMEND}' AND r.generation_id = gen_amend) <> 1
     OR EXISTS (SELECT 1 FROM public.read_contract_ceiling_qualifications('{ORG}','{PRJ}') r
       WHERE r.document_id = '{AMEND}' AND r.generation_id <> gen_amend) THEN
    RAISE EXCEPTION 'republication did not replace the qualification read';
  END IF;
  checks := checks + 1;
  -- Source replacement without the provisional statement: nothing remains.
  gen_amend := pg_temp.publish_named('{AMEND}', 2, 'executed_amendment_numeric', 'cq-amend-3');
  IF EXISTS (SELECT 1 FROM public.read_contract_ceiling_qualifications('{ORG}','{PRJ}') r WHERE r.document_id = '{AMEND}') THEN
    RAISE EXCEPTION 'a replaced source still qualifies the ceiling';
  END IF;
  checks := checks + 1;
  -- Scope: another organization reads nothing; only service_role reads at all.
  gen_amend := pg_temp.publish_named('{AMEND}', 3, 'executed_amendment_nonnumeric', 'cq-amend-4');
  IF EXISTS (SELECT 1 FROM public.read_contract_ceiling_qualifications('{OTHER}','{PRJ}')) THEN
    RAISE EXCEPTION 'cross-organization read returned rows';
  END IF;
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  IF EXISTS (SELECT 1 FROM public.read_contract_ceiling_qualifications('{ORG}','{PRJ}')) THEN
    RAISE EXCEPTION 'non-service role read returned rows';
  END IF;
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  checks := checks + 1;
  -- Wording that does not describe a contract ceiling as nonbinding.
  FOR q IN SELECT * FROM (VALUES
      ('An estimated increase in this NTE requires Board approval.', false),
      ('The estimated project costs are summarized in Exhibit C.', false),
      ('The stated ceiling is not an estimate.', false),
      ('Any increase to this NTE and its estimated cost must be approved by the Board.', false),
      ('The base agreement ceiling of $833,640 is provisional; final compensation will be set in a later signed schedule.', true),
      ('The ceiling in the original agreement remains provisional.', true),
      ('This NTE is an estimate.', true)) AS t(sentence, expected) LOOP
    IF extraction_authority_private.a2_final_base_ceiling_qualification(q.sentence) IS DISTINCT FROM q.expected THEN
      RAISE EXCEPTION 'qualification predicate wrong for: %', q.sentence;
    END IF;
    checks := checks + 1;
  END LOOP;
  RAISE NOTICE 'CROSS_DOCUMENT_QUALIFICATION_SQL checks=% pass=%', checks, checks;
END $$;
ROLLBACK;
"""
header = ('-- V1 cross-document ceiling qualification (20261128010000): the qualification\n'
          '-- read over actual A1 publication and A2 promotion. Generated; see\n'
          '-- docs/audits/v1-cross-document-authority-2026-11-28.\n')
(repo / 'scripts/sql/verify-v1-cross-document-ceiling-qualification.sql').write_text(header + helpers + body, encoding='utf-8', newline='\n')
print('ok')
