"""Writes the 20261127230000 -> 20261128010000 upgrade control (pre/post)."""
from pathlib import Path
sql = Path('C:/Dev/eightforge-os-crossdoc/scripts/sql')
pre = (sql / 'verify-v1-case-a-adjustment-upgrade-pre.sql').read_text(encoding='utf-8').replace('\r\n', '\n')
i = pre.index('CREATE FUNCTION pg_temp.publish_ceiling(')
j = pre.index('END $$;', i) + len('END $$;')
head = pre[pre.index('\\set ON_ERROR_STOP 1'):j] + '\n'
ORG, PRJ, NOTE_PRJ = 'a0d17000-0000-4000-8000-000000500001', 'a0d17000-0000-4000-8000-000000500002', 'a0d17000-0000-4000-8000-000000500003'
BASE, AMEND, NOTE_DOC = 'a0d17000-0000-4000-8000-000000500011', 'a0d17000-0000-4000-8000-000000500012', 'a0d17000-0000-4000-8000-000000500013'
seed = f"""
-- Seeded at 20261127230000; then 20261128010000 and verify-v1-cross-document-upgrade-post.sql.
INSERT INTO public.organizations(id,name) VALUES ('{ORG}','Cross-document upgrade audit');
INSERT INTO public.projects(id,organization_id,name) VALUES ('{PRJ}','{ORG}','Amended base'), ('{NOTE_PRJ}','{ORG}','Lost note');
INSERT INTO public.documents(id,organization_id,project_id,name,storage_path,document_type,document_subtype,title,authority_status) VALUES
 ('{BASE}','{ORG}','{PRJ}','base.pdf','ceiling/{BASE}','contract','base_contract','Executed base','active'),
 ('{AMEND}','{ORG}','{PRJ}','amend.pdf','ceiling/{AMEND}','contract','amendment','Executed Amendment 2','active'),
 ('{NOTE_DOC}','{ORG}','{NOTE_PRJ}','note.pdf','ceiling/{NOTE_DOC}','contract','base_contract','Board approval agreement','active');
INSERT INTO public.document_relationships(organization_id,project_id,source_document_id,target_document_id,relationship_type)
 VALUES ('{ORG}','{PRJ}','{AMEND}','{BASE}','amends');
SELECT pg_temp.publish_ceiling('{ORG}','{BASE}',0,833640,ARRAY['Contractor compensation under this agreement shall not exceed $833,640.'],'xd-upgrade-v1');
-- The amendment as a ceiling-less publication: its own text, no NTE.
SELECT pg_temp.publish_pages('{ORG}','{AMEND}',0,ARRAY['Executed Amendment 2 to the base agreement. The base agreement ceiling of $833,640 is provisional; final compensation will be set in a later signed schedule.'],'xd-upgrade-v1');
SELECT pg_temp.publish_ceiling('{ORG}','{NOTE_DOC}',0,670450,ARRAY['Contractor compensation under this agreement shall not exceed $670,450.',
 'Any increase to this NTE and its estimated cost must be approved by the Board.'],'xd-upgrade-v1');
CREATE TABLE public.crossdoc_upgrade_evidence AS
  SELECT g.publication_id, c.generation_id, c.candidate_ordinal, c.fact, c.evidence_verdict, c.evidence_ref, c.source_path, g.status
    FROM public.source_output_generation_candidates c
    JOIN public.source_output_generations g ON g.id = c.generation_id
    JOIN public.document_extraction_publications p ON p.id = g.publication_id
   WHERE p.organization_id = '{ORG}';
CREATE TABLE public.crossdoc_upgrade_revocations AS
  SELECT generation_id, revoked_by_migration FROM extraction_authority_private.a2_d1_revoked_generations;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.read_a2_current_document_facts('{ORG}','{BASE}') WHERE field_key = 'nte_amount' AND field_value_number = 833640) THEN
    RAISE EXCEPTION 'base fixture does not govern at 20261127230000';
  END IF;
  IF EXISTS (SELECT 1 FROM public.read_contract_ceiling_presentation('{ORG}','{NOTE_PRJ}','{NOTE_DOC}')) THEN
    RAISE EXCEPTION 'the lost-note fixture already has a note at 20261127230000';
  END IF;
END $$;
COMMIT;
"""
pages_fn = (Path(__file__).parent / 'publish_pages.sql').read_text(encoding='utf-8')
(sql / 'verify-v1-cross-document-upgrade-pre.sql').write_text('-- Cross-document upgrade control (pre).\n' + head + pages_fn + seed, encoding='utf-8', newline='\n')
post = f"""
DO $$
DECLARE note record;
BEGIN
  -- Nothing recorded changes: candidates, verdicts, generation status, revocations.
  IF EXISTS (SELECT 1 FROM public.crossdoc_upgrade_evidence e
      LEFT JOIN public.source_output_generation_candidates c
        ON c.generation_id = e.generation_id AND c.candidate_ordinal = e.candidate_ordinal AND c.fact = e.fact
       AND c.evidence_verdict = e.evidence_verdict AND c.evidence_ref IS NOT DISTINCT FROM e.evidence_ref AND c.source_path = e.source_path
      LEFT JOIN public.source_output_generations g ON g.id = e.generation_id AND g.status = e.status
      WHERE c.generation_id IS NULL OR g.id IS NULL) THEN
    RAISE EXCEPTION 'recorded history changed';
  END IF;
  IF (SELECT count(*) FROM extraction_authority_private.a2_d1_revoked_generations)
     <> (SELECT count(*) FROM public.crossdoc_upgrade_revocations)
     OR EXISTS (SELECT 1 FROM public.crossdoc_upgrade_revocations o LEFT JOIN extraction_authority_private.a2_d1_revoked_generations r
       ON r.generation_id = o.generation_id AND r.revoked_by_migration = o.revoked_by_migration WHERE r.generation_id IS NULL) THEN
    RAISE EXCEPTION 'the revocation ledger changed';
  END IF;
  -- A2 is unchanged: the base still verifies on its own source; the decision is precedence's.
  IF NOT EXISTS (SELECT 1 FROM public.read_a2_current_document_facts('{ORG}','{BASE}') WHERE field_key = 'nte_amount' AND field_value_number = 833640) THEN
    RAISE EXCEPTION 'base verdict changed';
  END IF;
  -- The amendment's existing current publication supplies its qualification.
  IF NOT EXISTS (SELECT 1 FROM public.read_contract_ceiling_qualifications('{ORG}','{PRJ}')
      WHERE document_id = '{AMEND}' AND strpos(sentence, 'ceiling of $833,640 is provisional') > 0) THEN
    RAISE EXCEPTION 'existing amendment publication yields no qualification';
  END IF;
  -- The note is read-time presentation: the existing verified generation now shows it.
  SELECT * INTO note FROM public.read_contract_ceiling_presentation('{ORG}','{NOTE_PRJ}','{NOTE_DOC}');
  IF note.kind IS DISTINCT FROM 'future_increase' OR strpos(note.condition, 'must be approved by the Board') = 0 THEN
    RAISE EXCEPTION 'existing generation lacks its future-increase note: %', to_jsonb(note);
  END IF;
  RAISE NOTICE 'CROSS_DOCUMENT_UPGRADE=PASS';
END $$;
ROLLBACK;
"""
(sql / 'verify-v1-cross-document-upgrade-post.sql').write_text('-- Cross-document upgrade control (post).\n' + head + post, encoding='utf-8', newline='\n')
lines = (Path('C:/Dev/eightforge-estimated-nte-evidence/upgrade-list-additions.txt').read_text(encoding='utf-8').strip().split('\n')
         + ['20261127230000 verify-v1-cross-document-upgrade-pre.sql verify-v1-cross-document-upgrade-post.sql'])
Path('C:/Dev/eightforge-crossdoc-evidence/upgrade-list-additions.txt').write_bytes(('\n'.join(lines) + '\n').encode())
print('ok')
