
-- Seeded at migration 20261126152941 (before 20261127041951 and 20261127120000).
INSERT INTO public.organizations(id,name) VALUES ('a0d17000-0000-4000-8000-000000200001','Case A upgrade audit');
INSERT INTO public.projects(id,organization_id,name) VALUES
 ('a0d17000-0000-4000-8000-000000200011','a0d17000-0000-4000-8000-000000200001','Case B award'),
 ('a0d17000-0000-4000-8000-000000200012','a0d17000-0000-4000-8000-000000200001','Case A future amendment'),
 ('a0d17000-0000-4000-8000-000000200013','a0d17000-0000-4000-8000-000000200001','Unconditioned base');
INSERT INTO public.documents(id,organization_id,project_id,name,storage_path,document_type) VALUES
 ('a0d17000-0000-4000-8000-000000200021','a0d17000-0000-4000-8000-000000200001','a0d17000-0000-4000-8000-000000200011','Award cap','ceiling/a0d17000-0000-4000-8000-000000200021','contract'),
 ('a0d17000-0000-4000-8000-000000200022','a0d17000-0000-4000-8000-000000200001','a0d17000-0000-4000-8000-000000200012','Amendable cap','ceiling/a0d17000-0000-4000-8000-000000200022','contract'),
 ('a0d17000-0000-4000-8000-000000200023','a0d17000-0000-4000-8000-000000200001','a0d17000-0000-4000-8000-000000200013','Base cap','ceiling/a0d17000-0000-4000-8000-000000200023','contract');
SELECT pg_temp.publish_ceiling('a0d17000-0000-4000-8000-000000200001','a0d17000-0000-4000-8000-000000200021',0,57249.35,
 ARRAY['Contractor compensation under this agreement shall not exceed $57,249.35.',
 'The Agency shall incur no obligation to pay compensation under this agreement before the Procurement Committee issues a written award.'], 'case-a-upgrade-v1');
SELECT pg_temp.publish_ceiling('a0d17000-0000-4000-8000-000000200001','a0d17000-0000-4000-8000-000000200022',0,124900,
 ARRAY['Contractor compensation under this agreement shall not exceed $124,900.',
 'The parties may increase this NTE only after both parties execute a written amendment.'], 'case-a-upgrade-v1');
SELECT pg_temp.publish_ceiling('a0d17000-0000-4000-8000-000000200001','a0d17000-0000-4000-8000-000000200023',0,348560.75,
 ARRAY['Contractor compensation under this agreement shall not exceed $348,560.75.',
 'The Contractor shall submit monthly progress reports.'], 'case-a-upgrade-v1');
CREATE TABLE public.case_a_upgrade_evidence AS
  SELECT g.publication_id, c.generation_id, c.candidate_ordinal, c.fact, c.evidence_verdict, c.evidence_ref, c.source_path
    FROM public.source_output_generation_candidates c
    JOIN public.source_output_generations g ON g.id = c.generation_id
    JOIN public.document_extraction_publications p ON p.id = g.publication_id
   WHERE p.organization_id = 'a0d17000-0000-4000-8000-000000200001';
CREATE TABLE public.case_a_upgrade_revocations AS
  SELECT r.generation_id FROM extraction_authority_private.a2_d1_revoked_generations r
    JOIN public.case_a_upgrade_evidence e ON e.generation_id = r.generation_id;
DO $$
DECLARE org uuid := 'a0d17000-0000-4000-8000-000000200001';
BEGIN
 -- The pre-20261127041951 state this upgrade starts from.
 IF NOT EXISTS (SELECT 1 FROM public.read_a2_scoped_project_facts(org,'a0d17000-0000-4000-8000-000000200011')
     WHERE field_key='nte_amount' AND fact_scope IN ('governing','verified_scoped') AND field_value_number=57249.35) THEN
   RAISE EXCEPTION 'Case B award fixture no longer reproduces the pre-203 verified state';
 END IF;
 IF NOT EXISTS (SELECT 1 FROM public.read_a2_scoped_project_facts(org,'a0d17000-0000-4000-8000-000000200012')
     WHERE field_key='nte_amount' AND fact_scope='withheld' AND field_value_number IS NULL) THEN
   RAISE EXCEPTION 'Case A fixture no longer reproduces the pre-fix withheld state';
 END IF;
 IF NOT EXISTS (SELECT 1 FROM public.read_a2_scoped_project_facts(org,'a0d17000-0000-4000-8000-000000200013')
     WHERE field_key='nte_amount' AND fact_scope IN ('governing','verified_scoped') AND field_value_number=348560.75) THEN
   RAISE EXCEPTION 'Unconditioned base fixture is not verified';
 END IF;
 IF (SELECT count(*) FROM public.case_a_upgrade_evidence WHERE fact->>'field_key'='nte_amount') <> 3 THEN
   RAISE EXCEPTION 'expected three ceiling candidates';
 END IF;
END $$;
COMMIT;
