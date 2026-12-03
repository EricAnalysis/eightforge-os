"""Writes the 20261127120000 -> 20261127180000 upgrade control (pre/post)."""
from pathlib import Path
sql = Path('C:/Dev/eightforge-os-case-a-clauses/scripts/sql')
pre = (sql / 'verify-v1-case-a-adjustment-upgrade-pre.sql').read_text(encoding='utf-8')
i = pre.index('CREATE FUNCTION pg_temp.publish_ceiling(')
j = pre.index('END $$;', i) + len('END $$;')
head = pre[pre.index('\\set ON_ERROR_STOP 1'):j] + '\n'
ORG = 'a0d17000-0000-4000-8000-000000300001'
P = {'same': 'a0d17000-0000-4000-8000-000000300011', 'gerund': 'a0d17000-0000-4000-8000-000000300012',
     'award': 'a0d17000-0000-4000-8000-000000300013'}
D = {'same': 'a0d17000-0000-4000-8000-000000300021', 'gerund': 'a0d17000-0000-4000-8000-000000300022',
     'award': 'a0d17000-0000-4000-8000-000000300023'}
TXT = {
    'same': (284650, ['Contractor compensation under this agreement shall not exceed $284,650, but the parties may increase this NTE only after both parties sign a written amendment.']),
    'gerund': (364580, ['Contractor compensation under this agreement shall not exceed $364,580.',
                        'Increasing this NTE requires prior written Board approval of the increase.']),
    'award': (57249.35, ['Contractor compensation under this agreement shall not exceed $57,249.35.',
                         'The Agency shall incur no obligation to pay compensation under this agreement before the Procurement Committee issues a written award.']),
}

def arr(ps):
    return 'ARRAY[' + ','.join("'" + p.replace("'", "''") + "'" for p in ps) + ']'

def publish(k, ver, prev):
    return f"pg_temp.publish_ceiling('{ORG}','{D[k]}',{prev},{TXT[k][0]},{arr(TXT[k][1])},'{ver}')"

projects = "ARRAY['" + "','".join(P.values()) + "']::uuid[]"
seed = [f"-- Seeded at 20261127120000; then 20261127180000 and verify-v1-case-a-clause-upgrade-post.sql.",
        f"INSERT INTO public.organizations(id,name) VALUES ('{ORG}','Case A clause upgrade audit');"]
for k in P:
    seed += [f"INSERT INTO public.projects(id,organization_id,name) VALUES ('{P[k]}','{ORG}','{k}');",
             f"INSERT INTO public.documents(id,organization_id,project_id,name,storage_path,document_type) "
             f"VALUES ('{D[k]}','{ORG}','{P[k]}','{k} cap','ceiling/{D[k]}','contract');",
             f"SELECT {publish(k, 'clause-upgrade-v1', 0)};"]
seed.append(f"""CREATE TABLE public.case_a_clause_upgrade_evidence AS
  SELECT g.publication_id, c.generation_id, c.candidate_ordinal, c.fact, c.evidence_verdict, c.evidence_ref, c.source_path
    FROM public.source_output_generation_candidates c
    JOIN public.source_output_generations g ON g.id = c.generation_id
    JOIN public.document_extraction_publications p ON p.id = g.publication_id
   WHERE p.organization_id = '{ORG}';
CREATE TABLE public.case_a_clause_upgrade_revocations AS
  SELECT generation_id, revoked_by_migration FROM extraction_authority_private.a2_d1_revoked_generations;
DO $$
DECLARE prj uuid;
BEGIN
  -- The 20261127120000 state: all three ceilings withheld.
  FOREACH prj IN ARRAY {projects} LOOP
    IF NOT EXISTS (SELECT 1 FROM public.read_a2_scoped_project_facts('{ORG}', prj)
        WHERE field_key = 'nte_amount' AND fact_scope = 'withheld' AND field_value_number IS NULL) THEN
      RAISE EXCEPTION 'fixture % no longer reproduces the 20261127120000 withheld state', prj;
    END IF;
  END LOOP;
END $$;
COMMIT;
""")
(sql / 'verify-v1-case-a-clause-upgrade-pre.sql').write_text(
    '-- Case A clause-scope upgrade control (pre).\n' + head + '\n'.join(seed), encoding='utf-8', newline='\n')

post = f"""
DO $$
DECLARE note record; fresh uuid;
BEGIN
  IF EXISTS (SELECT 1 FROM public.case_a_clause_upgrade_evidence e
      LEFT JOIN public.source_output_generation_candidates c
        ON c.generation_id = e.generation_id AND c.candidate_ordinal = e.candidate_ordinal
       AND c.fact = e.fact AND c.evidence_verdict = e.evidence_verdict
       AND c.evidence_ref IS NOT DISTINCT FROM e.evidence_ref AND c.source_path = e.source_path
      WHERE c.generation_id IS NULL) THEN
    RAISE EXCEPTION 'recorded candidate history changed';
  END IF;
  IF EXISTS (SELECT 1 FROM public.case_a_clause_upgrade_revocations o
      LEFT JOIN extraction_authority_private.a2_d1_revoked_generations r
        ON r.generation_id = o.generation_id AND r.revoked_by_migration = o.revoked_by_migration
      WHERE r.generation_id IS NULL) THEN
    RAISE EXCEPTION 'a revocation was removed or reattributed';
  END IF;
  IF EXISTS (SELECT 1 FROM extraction_authority_private.a2_d1_revoked_generations r
      JOIN public.case_a_clause_upgrade_evidence e ON e.generation_id = r.generation_id) THEN
    RAISE EXCEPTION 'a fixture generation was revoked';
  END IF;
  -- Recorded generations stay as recorded: nothing is served without fresh promotion.
  IF EXISTS (SELECT 1 FROM unnest({projects}) prj
      CROSS JOIN LATERAL public.read_a2_scoped_project_facts('{ORG}', prj) f
      WHERE f.field_key = 'nte_amount' AND f.field_value_number IS NOT NULL) THEN
    RAISE EXCEPTION 'a recorded withheld generation regained authority';
  END IF;
  -- Fresh publication and promotion supply corrected current evidence.
  fresh := {publish('same', 'clause-upgrade-v2', 1)};
  IF NOT EXISTS (SELECT 1 FROM public.read_a2_current_document_facts('{ORG}', '{D['same']}')
      WHERE field_key = 'nte_amount' AND field_value_number = 284650) THEN
    RAISE EXCEPTION 'fresh same-sentence promotion does not govern';
  END IF;
  SELECT * INTO note FROM public.read_contract_ceiling_presentation('{ORG}', '{P['same']}', '{D['same']}');
  IF note.kind IS DISTINCT FROM 'future_increase' OR note.generation_id IS DISTINCT FROM fresh
     OR strpos(note.condition, 'both parties sign a written amendment') = 0 THEN
    RAISE EXCEPTION 'same-sentence notice missing: %', to_jsonb(note);
  END IF;
  fresh := {publish('gerund', 'clause-upgrade-v2', 1)};
  IF NOT EXISTS (SELECT 1 FROM public.read_a2_current_document_facts('{ORG}', '{D['gerund']}')
      WHERE field_key = 'nte_amount' AND field_value_number = 364580) THEN
    RAISE EXCEPTION 'fresh gerund promotion does not govern';
  END IF;
  SELECT * INTO note FROM public.read_contract_ceiling_presentation('{ORG}', '{P['gerund']}', '{D['gerund']}');
  IF note.kind IS DISTINCT FROM 'future_increase' OR note.stated_amount IS NOT NULL
     OR note.generation_id IS DISTINCT FROM fresh
     OR strpos(note.condition, 'Increasing this NTE requires prior written Board approval') = 0 THEN
    RAISE EXCEPTION 'gerund notice wrong: %', to_jsonb(note);
  END IF;
  -- A republished Case B source still cannot govern.
  fresh := {publish('award', 'clause-upgrade-v2', 1)};
  IF EXISTS (SELECT 1 FROM public.read_a2_scoped_project_facts('{ORG}', '{P['award']}')
      WHERE field_key = 'nte_amount' AND field_value_number IS NOT NULL)
     OR EXISTS (SELECT 1 FROM public.read_a2_current_document_facts('{ORG}', '{D['award']}')
      WHERE field_key = 'nte_amount' AND field_value_number IS NOT NULL) THEN
    RAISE EXCEPTION 'republished Case B gained authority';
  END IF;
  SELECT * INTO note FROM public.read_contract_ceiling_presentation('{ORG}', '{P['award']}', '{D['award']}');
  IF note.kind IS DISTINCT FROM 'authorization_conditional' OR note.stated_amount IS DISTINCT FROM 57249.35 THEN
    RAISE EXCEPTION 'republished Case B lost its conditional presentation: %', to_jsonb(note);
  END IF;
  RAISE NOTICE 'CASE_A_CLAUSE_UPGRADE=PASS';
END $$;
ROLLBACK;
"""
(sql / 'verify-v1-case-a-clause-upgrade-post.sql').write_text(
    '-- Case A clause-scope upgrade control (post).\n' + head + post, encoding='utf-8', newline='\n')
Path('C:/Dev/eightforge-case-a-clauses-evidence/upgrade-list-additions.txt').write_text(
    '20261126152941 verify-v1-conditional-authority-upgrade-pre.sql verify-v1-conditional-authority-upgrade-post.sql\n'
    '20261126152941 verify-v1-case-a-adjustment-upgrade-pre.sql verify-v1-case-a-adjustment-upgrade-post.sql\n'
    '20261127120000 verify-v1-case-a-clause-upgrade-pre.sql verify-v1-case-a-clause-upgrade-post.sql\n', encoding='utf-8')
print('ok')
