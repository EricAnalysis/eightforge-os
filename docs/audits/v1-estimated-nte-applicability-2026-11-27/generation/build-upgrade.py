"""Writes the 20261127180000 -> 20261127230000 upgrade control (pre/post)."""
from pathlib import Path
sql = Path('C:/Dev/eightforge-os-estimated-nte/scripts/sql')
pre = (sql / 'verify-v1-case-a-adjustment-upgrade-pre.sql').read_text(encoding='utf-8').replace('\r\n', '\n')
i = pre.index('CREATE FUNCTION pg_temp.publish_ceiling(')
j = pre.index('END $$;', i) + len('END $$;')
head = pre[pre.index('\\set ON_ERROR_STOP 1'):j] + '\n'
ORG = 'a0d17000-0000-4000-8000-000000400001'
K = ['estimated', 'provisional', 'base', 'costs']
P = {k: 'a0d17000-0000-4000-8000-0000004000%d1' % (n + 1) for n, k in enumerate(K)}
D = {k: 'a0d17000-0000-4000-8000-0000004000%d2' % (n + 1) for n, k in enumerate(K)}
TXT = {
    'estimated': (833640, ['Contractor compensation under this agreement shall not exceed $833,640.',
                           'Increasing this estimated NTE requires Board approval.']),
    'provisional': (833644, ['Provisional contractor compensation under this agreement shall not exceed $833,644.',
                             'Increasing this NTE requires Board approval.']),
    'base': (348560.75, ['Contractor compensation under this agreement shall not exceed $348,560.75.',
                         'The Contractor shall submit monthly progress reports.']),
    'costs': (412375, ['Contractor compensation under this agreement shall not exceed $412,375.',
                       'The estimated project costs are summarized in Exhibit C.']),
}
CLARIFIED = ['Contractor compensation under this agreement shall not exceed $833,640.',
             'Increasing this NTE requires Board approval.']

def arr(ps):
    return 'ARRAY[' + ','.join("'" + p.replace("'", "''") + "'" for p in ps) + ']'

def publish(k, ver, prev, pages=None):
    return f"pg_temp.publish_ceiling('{ORG}','{D[k]}',{prev},{TXT[k][0]},{arr(pages or TXT[k][1])},'{ver}')"

def scoped(k, cond):
    return (f"EXISTS (SELECT 1 FROM public.read_a2_scoped_project_facts('{ORG}', '{P[k]}') "
            f"WHERE field_key = 'nte_amount' AND {cond})")

def current(k, cond):
    return (f"EXISTS (SELECT 1 FROM public.read_a2_current_document_facts('{ORG}', '{D[k]}') "
            f"WHERE field_key = 'nte_amount' AND {cond})")

seed = ['-- Seeded at 20261127180000; then 20261127230000 and verify-v1-estimated-nte-upgrade-post.sql.',
        f"INSERT INTO public.organizations(id,name) VALUES ('{ORG}','Estimated NTE upgrade audit');"]
for k in K:
    seed += [f"INSERT INTO public.projects(id,organization_id,name) VALUES ('{P[k]}','{ORG}','{k}');",
             f"INSERT INTO public.documents(id,organization_id,project_id,name,storage_path,document_type) "
             f"VALUES ('{D[k]}','{ORG}','{P[k]}','{k} cap','ceiling/{D[k]}','contract');",
             f"SELECT {publish(k, 'estimated-upgrade-v1', 0)};"]
checks = '\n'.join(
    f"  IF NOT {current(k, f'field_value_number = {TXT[k][0]}')} THEN\n"
    f"    RAISE EXCEPTION 'fixture {k} no longer reproduces the 20261127180000 governing state';\n  END IF;"
    for k in K)
seed.append(f"""CREATE TABLE public.estimated_nte_upgrade_evidence AS
  SELECT g.publication_id, c.generation_id, c.candidate_ordinal, c.fact, c.evidence_verdict, c.evidence_ref, c.source_path,
         p.document_id
    FROM public.source_output_generation_candidates c
    JOIN public.source_output_generations g ON g.id = c.generation_id
    JOIN public.document_extraction_publications p ON p.id = g.publication_id
   WHERE p.organization_id = '{ORG}';
CREATE TABLE public.estimated_nte_upgrade_revocations AS
  SELECT generation_id, revoked_by_migration FROM extraction_authority_private.a2_d1_revoked_generations;
DO $$
BEGIN
  -- The 20261127180000 state: all four complete ceilings govern, including the
  -- estimated (n06) and provisional ones the corrected rule does not support.
{checks}
END $$;
COMMIT;
""")
(sql / 'verify-v1-estimated-nte-upgrade-pre.sql').write_text(
    '-- Estimated/provisional NTE upgrade control (pre).\n' + head + '\n'.join(seed), encoding='utf-8', newline='\n')

post = f"""
DO $$
DECLARE note record; fresh uuid;
BEGIN
  IF EXISTS (SELECT 1 FROM public.estimated_nte_upgrade_evidence e
      LEFT JOIN public.source_output_generation_candidates c
        ON c.generation_id = e.generation_id AND c.candidate_ordinal = e.candidate_ordinal
       AND c.fact = e.fact AND c.evidence_verdict = e.evidence_verdict
       AND c.evidence_ref IS NOT DISTINCT FROM e.evidence_ref AND c.source_path = e.source_path
      WHERE c.generation_id IS NULL) THEN
    RAISE EXCEPTION 'recorded candidate history changed';
  END IF;
  IF EXISTS (SELECT 1 FROM public.estimated_nte_upgrade_revocations o
      LEFT JOIN extraction_authority_private.a2_d1_revoked_generations r
        ON r.generation_id = o.generation_id AND r.revoked_by_migration = o.revoked_by_migration
      WHERE r.generation_id IS NULL) THEN
    RAISE EXCEPTION 'a revocation was removed or reattributed';
  END IF;
  -- Unsupported governing generations are revoked by 20261127230000 and stop serving.
  IF (SELECT count(DISTINCT e.generation_id) FROM public.estimated_nte_upgrade_evidence e
        JOIN extraction_authority_private.a2_d1_revoked_generations r ON r.generation_id = e.generation_id
       WHERE r.revoked_by_migration = '20261127230000_v1_estimated_nte_applicability'
         AND e.document_id IN ('{D['estimated']}', '{D['provisional']}')) <> 2 THEN
    RAISE EXCEPTION 'unsupported estimated/provisional generations were not both revoked';
  END IF;
  IF {current('estimated', 'field_value_number IS NOT NULL')} OR {current('provisional', 'field_value_number IS NOT NULL')}
     OR {scoped('estimated', 'field_value_number IS NOT NULL')} OR {scoped('provisional', 'field_value_number IS NOT NULL')} THEN
    RAISE EXCEPTION 'an unsupported ceiling continues as current';
  END IF;
  -- Independently valid ceilings are preserved and not revoked.
  IF EXISTS (SELECT 1 FROM public.estimated_nte_upgrade_evidence e
      JOIN extraction_authority_private.a2_d1_revoked_generations r ON r.generation_id = e.generation_id
     WHERE e.document_id IN ('{D['base']}', '{D['costs']}')) THEN
    RAISE EXCEPTION 'a valid ceiling generation was revoked';
  END IF;
  IF NOT {current('base', 'field_value_number = 348560.75')} OR NOT {current('costs', 'field_value_number = 412375')} THEN
    RAISE EXCEPTION 'a valid ceiling stopped governing';
  END IF;
  -- Fresh publication of the same estimated source: held, unresolved, with its sentence.
  fresh := {publish('estimated', 'estimated-upgrade-v2', 1)};
  IF {scoped('estimated', 'field_value_number IS NOT NULL')} OR {current('estimated', 'field_value_number IS NOT NULL')}
     OR NOT {scoped('estimated', "fact_scope = 'withheld' AND withholding_reason = 'claim_applicability_unresolved'")} THEN
    RAISE EXCEPTION 'fresh estimated source gained authority or lost its reason';
  END IF;
  SELECT * INTO note FROM public.read_contract_ceiling_presentation('{ORG}', '{P['estimated']}', '{D['estimated']}');
  IF note.kind IS DISTINCT FROM 'applicability_unresolved' OR note.stated_amount IS DISTINCT FROM 833640
     OR note.generation_id IS DISTINCT FROM fresh OR strpos(note.condition, 'Increasing this estimated NTE') = 0 THEN
    RAISE EXCEPTION 'unresolved notice wrong: %', to_jsonb(note);
  END IF;
  -- Supporting documentation resolves it: a clarified source governs after fresh promotion.
  fresh := {publish('estimated', 'estimated-upgrade-v3', 2, CLARIFIED)};
  IF NOT {current('estimated', 'field_value_number = 833640')} THEN
    RAISE EXCEPTION 'clarified source does not govern after fresh promotion';
  END IF;
  SELECT * INTO note FROM public.read_contract_ceiling_presentation('{ORG}', '{P['estimated']}', '{D['estimated']}');
  IF note.kind IS DISTINCT FROM 'future_increase' OR note.generation_id IS DISTINCT FROM fresh THEN
    RAISE EXCEPTION 'clarified source lacks its future-increase notice: %', to_jsonb(note);
  END IF;
  -- A republished provisional source still cannot govern.
  fresh := {publish('provisional', 'estimated-upgrade-v2', 1)};
  IF {scoped('provisional', 'field_value_number IS NOT NULL')} OR {current('provisional', 'field_value_number IS NOT NULL')} THEN
    RAISE EXCEPTION 'republished provisional source gained authority';
  END IF;
  RAISE NOTICE 'ESTIMATED_NTE_UPGRADE=PASS';
END $$;
ROLLBACK;
"""
(sql / 'verify-v1-estimated-nte-upgrade-post.sql').write_text(
    '-- Estimated/provisional NTE upgrade control (post).\n' + head + post, encoding='utf-8', newline='\n')
Path('C:/Dev/eightforge-estimated-nte-evidence/upgrade-list-additions.txt').write_bytes(
    b'20261126152941 verify-v1-conditional-authority-upgrade-pre.sql verify-v1-conditional-authority-upgrade-post.sql\n'
    b'20261126152941 verify-v1-case-a-adjustment-upgrade-pre.sql verify-v1-case-a-adjustment-upgrade-post.sql\n'
    b'20261127120000 verify-v1-case-a-clause-upgrade-pre.sql verify-v1-case-a-clause-upgrade-post.sql\n'
    b'20261127180000 verify-v1-estimated-nte-upgrade-pre.sql verify-v1-estimated-nte-upgrade-post.sql\n')
print('ok')
