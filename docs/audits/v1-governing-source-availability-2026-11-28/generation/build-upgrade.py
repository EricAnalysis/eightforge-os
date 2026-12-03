"""Writes the 207 -> 208 governing source availability upgrade control."""
from pathlib import Path
repo = Path('C:/Dev/eightforge-os-availability')
pre_src = (repo / 'scripts/sql/verify-v1-cross-document-upgrade-pre.sql').read_text(encoding='utf-8').replace('\r\n', '\n')
start = pre_src.index('CREATE FUNCTION pg_temp.publish_ceiling(')
helpers = pre_src[start:pre_src.index('-- Seeded at 20261127230000')]
prelude = ("\\set ON_ERROR_STOP 1\nBEGIN;\nUPDATE extraction_authority_private.canonical_authority_mode\n"
           "SET mode = 'authoritative', reason = 'disposable independent semantics';\n"
           "SELECT set_config('request.jwt.claim.role', 'service_role', true);\n\n")
ORG = 'a0d18000-0000-4000-8000-000000600001'
P_QUAL, P_STALE, P_FAIL = ('a0d18000-0000-4000-8000-000000600002', 'a0d18000-0000-4000-8000-000000600003',
                           'a0d18000-0000-4000-8000-000000600004')
docs = {  # project: (base id, amendment id)
    P_QUAL: ('a0d18000-0000-4000-8000-000000600011', 'a0d18000-0000-4000-8000-000000600012'),
    P_STALE: ('a0d18000-0000-4000-8000-000000600021', 'a0d18000-0000-4000-8000-000000600022'),
    P_FAIL: ('a0d18000-0000-4000-8000-000000600031', 'a0d18000-0000-4000-8000-000000600032'),
}
QUAL = ('Executed Amendment 2 to the base agreement. The base agreement ceiling of $833,640 is provisional; '
        'final compensation will be set in a later signed schedule.')
BASE = 'Contractor compensation under this agreement shall not exceed $833,640.'

seed = ["-- Seeded at 20261128010000 (207); then 20261128030000 and verify-v1-governing-availability-upgrade-post.sql.",
        f"INSERT INTO public.organizations(id,name) VALUES ('{ORG}','Governing availability upgrade audit');",
        "INSERT INTO public.projects(id,organization_id,name) VALUES " + ", ".join(
            f"('{p}','{ORG}','{n}')" for p, n in [(P_QUAL, 'Current qualifier'), (P_STALE, 'Stale qualifier'), (P_FAIL, 'Failed qualifier')]) + ";",
        "INSERT INTO public.documents(id,organization_id,project_id,name,storage_path,document_type,document_subtype,title,authority_status) VALUES"]
rows = []
for p, (b, a) in docs.items():
    rows.append(f" ('{b}','{ORG}','{p}','base.pdf','ceiling/{b}','contract','base_contract','Executed base','active')")
    rows.append(f" ('{a}','{ORG}','{p}','amend.pdf','ceiling/{a}','contract','amendment','Executed Amendment 2','active')")
seed.append(",\n".join(rows) + ";")
seed.append("INSERT INTO public.document_relationships(organization_id,project_id,source_document_id,target_document_id,relationship_type) VALUES\n" +
            ",\n".join(f" ('{ORG}','{p}','{a}','{b}','amends')" for p, (b, a) in docs.items()) + ";")
for p, (b, a) in docs.items():
    seed.append(f"SELECT pg_temp.publish_ceiling('{ORG}','{b}',0,833640,ARRAY['{BASE}'],'ga-upgrade-v1');")
    seed.append(f"SELECT pg_temp.publish_pages('{ORG}','{a}',0,ARRAY['{QUAL}'],'ga-upgrade-v1');")
sa, fa = docs[P_STALE][1], docs[P_FAIL][1]
seed.append("-- Lifecycle changes recorded before the upgrade: a revoked (stale) and a failed amendment generation.")
seed.append("INSERT INTO extraction_authority_private.a2_d1_revoked_generations(generation_id, field_keys, revoked_by_migration) "
            f"SELECT id, ARRAY['nte_amount'], 'availability-upgrade-revocation' FROM public.source_output_generations WHERE document_id = '{sa}';")
seed.append(f"UPDATE public.source_output_generations SET status = 'failed' WHERE document_id = '{fa}';")
seed.append(f"""CREATE TABLE public.availability_upgrade_evidence AS
  SELECT g.publication_id, c.generation_id, c.candidate_ordinal, c.fact, c.evidence_verdict, c.evidence_ref, c.source_path, g.status
    FROM public.source_output_generation_candidates c
    JOIN public.source_output_generations g ON g.id = c.generation_id
    JOIN public.document_extraction_publications p ON p.id = g.publication_id
   WHERE p.organization_id = '{ORG}';
CREATE TABLE public.availability_upgrade_generations AS
  SELECT g.id, g.status FROM public.source_output_generations g
    JOIN public.document_extraction_publications p ON p.id = g.publication_id WHERE p.organization_id = '{ORG}';
CREATE TABLE public.availability_upgrade_revocations AS
  SELECT generation_id, revoked_by_migration FROM extraction_authority_private.a2_d1_revoked_generations;
DO $$
BEGIN
  -- At 207 the defect: a stale or failed amendment reads exactly like a document with no qualification.
  IF EXISTS (SELECT 1 FROM public.read_contract_ceiling_qualifications('{ORG}','{P_STALE}'))
     OR EXISTS (SELECT 1 FROM public.read_contract_ceiling_qualifications('{ORG}','{P_FAIL}')) THEN
    RAISE EXCEPTION 'pre-upgrade read already distinguishes unavailable sources';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.read_contract_ceiling_qualifications('{ORG}','{P_QUAL}')
      WHERE document_id = '{docs[P_QUAL][1]}') THEN
    RAISE EXCEPTION 'current qualifier fixture not read at 20261128010000';
  END IF;
END $$;
COMMIT;
""")
pre = "-- Governing source availability upgrade control (pre).\n" + prelude + helpers + "\n".join(seed)

post = "-- Governing source availability upgrade control (post).\n" + prelude + helpers + f"""
DO $$
DECLARE q record;
BEGIN
  -- Nothing recorded changes: candidates, verdicts, generation status, revocations.
  IF EXISTS (SELECT 1 FROM public.availability_upgrade_evidence e
      LEFT JOIN public.source_output_generation_candidates c
        ON c.generation_id = e.generation_id AND c.candidate_ordinal = e.candidate_ordinal AND c.fact = e.fact
       AND c.evidence_verdict = e.evidence_verdict AND c.evidence_ref IS NOT DISTINCT FROM e.evidence_ref AND c.source_path = e.source_path
      WHERE c.generation_id IS NULL)
     OR EXISTS (SELECT 1 FROM public.availability_upgrade_generations o
      LEFT JOIN public.source_output_generations g ON g.id = o.id AND g.status = o.status WHERE g.id IS NULL) THEN
    RAISE EXCEPTION 'recorded history changed';
  END IF;
  IF (SELECT count(*) FROM extraction_authority_private.a2_d1_revoked_generations)
     <> (SELECT count(*) FROM public.availability_upgrade_revocations)
     OR EXISTS (SELECT 1 FROM public.availability_upgrade_revocations o LEFT JOIN extraction_authority_private.a2_d1_revoked_generations r
       ON r.generation_id = o.generation_id AND r.revoked_by_migration = o.revoked_by_migration WHERE r.generation_id IS NULL) THEN
    RAISE EXCEPTION 'the revocation ledger changed';
  END IF;
  -- The existing current qualifier stays current and keeps its sentence.
  IF NOT EXISTS (SELECT 1 FROM public.read_contract_ceiling_qualifications('{ORG}','{P_QUAL}')
      WHERE document_id = '{docs[P_QUAL][1]}' AND availability = 'current' AND strpos(sentence, 'is provisional') > 0)
     OR EXISTS (SELECT 1 FROM public.read_contract_ceiling_qualifications('{ORG}','{P_QUAL}') WHERE availability = 'unavailable') THEN
    RAISE EXCEPTION 'existing current qualifier changed';
  END IF;
  -- The existing stale and failed generations now read as unavailable, never absent.
  SELECT * INTO q FROM public.read_contract_ceiling_qualifications('{ORG}','{P_STALE}') WHERE document_id = '{sa}';
  IF q.availability IS DISTINCT FROM 'unavailable' OR q.generation_status IS DISTINCT FROM 'stale' OR q.sentence IS NOT NULL THEN
    RAISE EXCEPTION 'existing stale generation not unavailable: %', to_jsonb(q);
  END IF;
  SELECT * INTO q FROM public.read_contract_ceiling_qualifications('{ORG}','{P_FAIL}') WHERE document_id = '{fa}';
  IF q.availability IS DISTINCT FROM 'unavailable' OR q.generation_status IS DISTINCT FROM 'failed' OR q.sentence IS NOT NULL THEN
    RAISE EXCEPTION 'existing failed generation not unavailable: %', to_jsonb(q);
  END IF;
  -- Recovery is only through a fresh publication and promotion.
  PERFORM pg_temp.publish_pages('{ORG}','{sa}',1,ARRAY['{QUAL}'],'ga-upgrade-v2');
  IF NOT EXISTS (SELECT 1 FROM public.read_contract_ceiling_qualifications('{ORG}','{P_STALE}')
      WHERE document_id = '{sa}' AND availability = 'current')
     OR EXISTS (SELECT 1 FROM public.read_contract_ceiling_qualifications('{ORG}','{P_STALE}') WHERE availability = 'unavailable') THEN
    RAISE EXCEPTION 'fresh promotion did not recover the stale amendment';
  END IF;
  RAISE NOTICE 'GOVERNING_AVAILABILITY_UPGRADE=PASS';
END $$;
ROLLBACK;
"""
for name, text in [('pre', pre), ('post', post)]:
    (repo / f'scripts/sql/verify-v1-governing-availability-upgrade-{name}.sql').write_bytes(text.encode('utf-8'))
add = Path('C:/Dev/eightforge-availability-evidence/upgrade-list-additions.txt')
prior = Path('C:/Dev/eightforge-crossdoc-evidence/upgrade-list-additions.txt').read_bytes().replace(b'\r\n', b'\n')
if not prior.endswith(b'\n'):
    prior += b'\n'
add.write_bytes(prior + b'20261128010000 verify-v1-governing-availability-upgrade-pre.sql verify-v1-governing-availability-upgrade-post.sql\n')
print('ok')
