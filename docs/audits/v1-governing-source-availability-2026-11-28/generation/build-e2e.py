"""Builds e2e-availability.py and its probe from the cross-document harness."""
from pathlib import Path
src = Path(r'C:/Dev/eightforge-crossdoc-evidence/consumers')
dst = Path(r'C:/Dev/eightforge-availability-evidence/consumers')

b = (src / 'e2e-consumer-probe.cjs').read_text(encoding='utf-8')
o = "  if (expect === 'conflict') assert.equal(note ?? null, null);"
assert b.count(o) == 1
b = b.replace(o, "  if (expect === 'conflict' || expect === 'unavailable') assert.equal(note ?? null, null);")
(dst / 'e2e-consumer-probe.cjs').write_text(b, encoding='utf-8', newline='\n')

r = (src / 'e2e-crossdoc.py').read_text(encoding='utf-8')
def sub(o, n):
    global r
    assert r.count(o) == 1, o[:80]
    r = r.replace(o, n)

sub(r'ev = Path(r"C:\Dev\eightforge-crossdoc-evidence")', r'ev = Path(r"C:\Dev\eightforge-availability-evidence")')
sub(r'repo = Path(r"C:\Dev\eightforge-os-crossdoc")', 'repo = Path(os.environ["AUDIT_REPO"])')
sub(r'assert re.fullmatch(r"/var/tmp/ef-crossdoc(-final)?\.[A-Za-z0-9]+", scratch), scratch',
    r'assert re.fullmatch(r"/var/tmp/ef-availability(-final)?\.[A-Za-z0-9]+", scratch), scratch')
sub('h.DB_PORT = os.environ.get("AUDIT_DB_PORT", "55711")', 'h.DB_PORT = os.environ.get("AUDIT_DB_PORT", "55721")')
sub('database = "crossdoc_e2e"', 'database = "availability_e2e_" + template')
sub('producer = json.loads((ev / "gen" / "crossdoc-producer.json").read_text(encoding="utf-8"))',
    r'producer = json.loads((Path(r"C:\Dev\eightforge-crossdoc-evidence") / "gen" / "crossdoc-producer.json").read_text(encoding="utf-8"))')
i = r.index('S = [\n')
j = r.index('seed = head + f"INSERT INTO public.organizations')
scenarios = '''REP = ['Executed Amendment 2. Contractor compensation under this agreement shall not exceed $918,200.']
B = ("base", "base_contract", "active", ("ceiling", 833640, BASE_TEXT))
GOV = [("a1", "base", "amends")]
# label, expect, finance, amount, qualifying doc key, docs, edges, mutation on a1 (None|revoke|fail)
S = [
    ("base only", "governs", "loads", 833640, None, [B], [], None),
    ("governing qualifier", "unresolved", "refused", 833640, "a1", [B, ("a1", "amendment", "active", ("pages", QUAL))], GOV, None),
    ("stale qualifier", "unavailable", "refused", 833640, None, [B, ("a1", "amendment", "active", ("pages", QUAL))], GOV, "revoke"),
    ("failed qualifier", "unavailable", "refused", 833640, None,
     [B, ("a1", "amendment", "active", ("producer", "executed_amendment_nonnumeric"))], GOV, "fail"),
    ("unpublished governing amendment", "unavailable", "refused", 833640, None, [B, ("a1", "amendment", "active", ("none",))], GOV, None),
    ("stale replacement", "unavailable", "refused", 833640, None, [B, ("a1", "amendment", "active", ("ceiling", 918200, REP))], GOV, "revoke"),
    ("partial replacement", "unavailable", "refused", 833640, None,
     [B, ("a1", "amendment", "active", ("producer", "executed_amendment_numeric"))], GOV, None),
    ("governing replacement", "governs", "loads", 918200, None, [B, ("a1", "amendment", "active", ("ceiling", 918200, REP))], GOV, None),
    ("detached stale qualifier", "governs", "refused", 833640, None, [B, ("a1", "amendment", "active", ("pages", QUAL))], [], "revoke"),
    ("supplements qualifier", "governs", "refused", 833640, None, [B, ("a1", "amendment", "active", ("pages", QUAL))], [("a1", "base", "supplements")], None),
    ("archived qualifier", "governs", "refused", 833640, None, [B, ("a1", "amendment", "archived", ("pages", QUAL))], GOV, None),
    ("superseded qualifier", "governs", "refused", 833640, None, [B, ("a1", "amendment", "superseded", ("pages", QUAL))], GOV, None),
    ("reference-only qualifier", "governs", "refused", 833640, None, [B, ("a1", "amendment", "reference_only", ("pages", QUAL))], GOV, None),
    ("conflicting amendments", "conflict", "refused", 833640, None,
     [B, ("a1", "amendment", "active", ("pages", QUAL)), ("a2", "amendment", "active", ("ceiling", 918200, ["Executed Amendment 3. Contractor compensation under this agreement shall not exceed $918,200."]))],
     [("a1", "base", "amends"), ("a2", "base", "amends")], None),
    ("later replacement over stale qualifier", "governs", "refused", 905000, None,
     [B, ("a1", "amendment", "active", ("pages", QUAL)), ("a3", "amendment", "active", ("ceiling", 905000, ["Executed Amendment 3. Contractor compensation under this agreement shall not exceed $905,000."]))],
     [("a1", "base", "amends"), ("a3", "a1", "amends")], "revoke"),
]
'''
r = r[:i] + scenarios + r[j:]
sub('for n, (label, expect, finance, amount, qualkey, docs, edges) in enumerate(S, start=1):',
    'mutations = []\nfor n, (label, expect, finance, amount, qualkey, docs, edges, mutate) in enumerate(S, start=1):')
sub('''        else:
            seed += (f"SELECT pg_temp.publish_ceiling('{org}','{docid[key]}',0,0,ARRAY(SELECT p->>'text' FROM producer_inventory i, "''',
    '''        elif pub[0] == "none":
            pass  # uploaded, never published
        else:
            seed += (f"SELECT pg_temp.publish_ceiling('{org}','{docid[key]}',0,0,ARRAY(SELECT p->>'text' FROM producer_inventory i, "''')
sub('''    plan.append((label, project, docid["base"], expect, finance, amount, docid.get(qualkey) if qualkey else ""))''',
    '''    plan.append((label, project, docid["base"], expect, finance, amount, docid.get(qualkey) if qualkey else ""))
    if mutate:
        mutations.append((mutate, docid["a1"]))''')
marker = '(out / "seed.log").write_text(sql(seed), encoding="utf-8")'
sub(marker, marker + '''
# The independent audit's controlled lifecycle mutations: a revocation (guarded
# status stale) or a failed generation; publication and relationship unchanged.
mut = "SELECT set_config('request.jwt.claim.role','service_role',false);" + chr(10)
for kind, doc in mutations:
    if kind == "revoke":
        mut += ("INSERT INTO extraction_authority_private.a2_d1_revoked_generations(generation_id, field_keys, revoked_by_migration) "
                f"SELECT id, ARRAY['nte_amount'], 'availability-controlled-revocation' FROM public.source_output_generations "
                f"WHERE document_id='{doc}' ON CONFLICT DO NOTHING;" + chr(10))
    else:
        mut += f"UPDATE public.source_output_generations SET status='failed' WHERE document_id='{doc}';" + chr(10)
(out / "mutations.log").write_text(sql(mut), encoding="utf-8")''')
(dst / 'e2e-availability.py').write_text(r, encoding='utf-8', newline='\n')
print('ok')
