"""Phase B engineering evidence reference acceptance on a disposable PG17: replay every migration,
seed synthetic tenants and a platform-owner grant, then check the sole writer, shape enforcement,
immutability, idempotency, organization binding and grants. Always torn down. Not for any shared database.
Usage: python -I run_evidence_refs.py <repo root> <acceptance-setup.sql> [--without <migration file name>]
--without replays every migration except the named one (used once to show a defect before its fix)."""
from pathlib import Path
import json, re, secrets, subprocess, sys, time, uuid

ROOT = Path(sys.argv[1]).resolve()
SETUP = Path(sys.argv[2]).resolve()
DB = f"ef_evref_db_{uuid.uuid4().hex[:8]}"
WITHOUT = sys.argv[4] if len(sys.argv) > 4 and sys.argv[3] == "--without" else None


def docker(*args, data=None, check=True):
    r = subprocess.run(["docker", *args], input=data, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, check=False)
    if check and r.returncode:
        raise RuntimeError(r.stdout.decode(errors="replace")[-4000:])
    return r


def psql(sql, strict=True):
    data = sql.encode() if isinstance(sql, str) else sql
    flags = ["-X", "-q", "-At", "-v", "ON_ERROR_STOP=1"] if strict else ["-X", "-q", "-At"]
    r = docker("exec", "-i", DB, "psql", *flags, "-U", "postgres", "-d", "postgres", data=data, check=False)
    out = r.stdout.decode(errors="replace").strip()
    if strict and r.returncode:
        raise RuntimeError(out[-4000:])
    return out


def bootstrap_sql(password):
    text = (ROOT / "scripts" / "qualify-gate3-contract-rate-rows.sh").read_text(encoding="utf-8").replace("\r\n", "\n")
    block = re.search(r"psql_db <<SQL\n(.*?)\nSQL\n", text, re.S)
    return block.group(1).replace("\\$", "$").replace("${authenticator_password}", password).encode()


ORG_A = "a0000000-0000-4000-8000-000000000001"
OWNER_A, MEMBER_A, OWNER_B = ("a0000000-0000-4000-8000-0000000000a1", "a0000000-0000-4000-8000-0000000000a3",
                              "b0000000-0000-4000-8000-0000000000b1")
PROJ_A = "a0000000-0000-4000-8000-000000000301"
PLATFORM = MEMBER_A  # the platform owner is an ordinary member of a customer org; its org role is irrelevant
SVC = '{"role":"service_role"}'
results = []


def check(name, ok, detail=""):
    results.append((name, ok, detail))
    print(f"{'PASS' if ok else 'FAIL'}  {name}  {detail}", flush=True)


def code(sql, claims=SVC):
    prefix = f"SELECT set_config('request.jwt.claims', $c${claims}$c$, false);\n" if claims else ""
    return psql(prefix + f"SELECT acc.code($q${sql}$q$);").splitlines()[-1]


def attach(reviewer, submission, kind, identity, digest, ref_id=None, claims=SVC):
    ref_id = ref_id or str(uuid.uuid4())
    return code(f"SELECT ref_id::text||'|'||inserted FROM public.attach_improvement_engineering_evidence_ref('{reviewer}','{submission}',"
                f"'{ref_id}','{kind}',$j${json.dumps(identity)}$j$::jsonb,'{digest}',now())", claims)


MANIFEST = {"manifestSha256": "a" * 64}
D1, D2 = "1" * 64, "2" * 64

try:
    docker("run", "-d", "--name", DB, "--memory", "1g", "-e", "POSTGRES_PASSWORD=postgres", "postgres:17-alpine")
    for _ in range(90):
        if docker("exec", DB, "pg_isready", "-U", "postgres", check=False).returncode == 0:
            break
        time.sleep(1)
    time.sleep(2)
    psql(bootstrap_sql(secrets.token_hex(16)))
    migrations = [m for m in sorted((ROOT / "supabase" / "migrations").glob("*.sql")) if m.name != WITHOUT]
    if WITHOUT:
        print(f"WITHOUT: {WITHOUT}", flush=True)
    for m in migrations:
        psql(m.read_bytes().replace(b"\r\n", b"\n"))
    print(f"FRESH REPLAY: PASS ({len(migrations)} migrations, last {migrations[-1].name})", flush=True)
    setup = "\n".join(SETUP.read_text(encoding="utf-8").replace("\r\n", "\n").split("\n")[:32])
    psql(setup.replace("\\set ON_ERROR_STOP 0", "") + f"""
CREATE FUNCTION acc.sha(t text) RETURNS text LANGUAGE sql AS $$ SELECT encode(extensions.digest(convert_to(t,'UTF8'),'sha256'),'hex') $$;
CREATE FUNCTION acc.code(q text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE r text;
BEGIN
  EXECUTE q INTO r;
  RETURN 'ok|' || coalesce(r, '');
EXCEPTION WHEN OTHERS THEN
  RETURN SQLSTATE || '|' || SQLERRM;
END $$;
INSERT INTO public.platform_owner_grant_events(subject_user_id, granted, recorded_by, reason)
  VALUES ('{PLATFORM}', true, '{OWNER_A}', 'disposable acceptance grant');
""")
    req, sub, key = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
    stmt = "Phase B synthetic: page 4 rate read as total."
    psql(f"""SELECT * FROM public.submit_operator_improvement_request('{ORG_A}','{MEMBER_A}','{PROJ_A}',ARRAY[]::uuid[],
      $s${stmt}$s$,'defect','{key}','{req}','{sub}',acc.payload('{req}','defect',$s${stmt}$s$,ARRAY[]::uuid[]),
      acc.sha(acc.payload('{req}','defect',$s${stmt}$s$,ARRAY[]::uuid[])::text));""")
    SUB = str(sub)

    a = attach(PLATFORM, SUB, "qualification_manifest", MANIFEST, D1)
    check("1 platform owner attaches a manifest reference", a.endswith("|true"), a)
    first_id = a.split("|")[1]
    b = attach(PLATFORM, SUB, "qualification_manifest", MANIFEST, D1)
    check("2 exact replay is idempotent: same row, inserted=false", b == f"ok|{first_id}|false", b)
    c = attach(PLATFORM, SUB, "qualification_manifest", {"manifestSha256": "b" * 64}, D1)
    check("3 same digest with different identity refused 23505", c.startswith("23505"), c[:80])
    for label, actor in [("customer owner", OWNER_A), ("other-org owner", OWNER_B)]:
        r = attach(actor, SUB, "qualification_manifest", MANIFEST, D2)
        check(f"4 {label} (not platform owner) refused 42501", r.startswith("42501") and "platform owner" in r, r[:80])
    r = attach(PLATFORM, SUB, "qualification_manifest", MANIFEST, D2, claims='{"role":"authenticated","sub":"' + PLATFORM + '"}')
    check("5 non-service-role caller refused 42501", r.startswith("42501") and "service_role" in r, r[:80])
    bad = [
        ("extra key (prose)", "qualification_manifest", {**MANIFEST, "excerpt": "customer text"}),
        ("path traversal", "acceptance_report", {"repository": "o/r", "commitSha": "c" * 40, "path": "docs/../x", "blobSha": "d" * 40}),
        ("absolute path", "acceptance_report", {"repository": "o/r", "commitSha": "c" * 40, "path": "/etc/passwd", "blobSha": "d" * 40}),
        ("backslash path", "acceptance_report", {"repository": "o/r", "commitSha": "c" * 40, "path": "a\\b", "blobSha": "d" * 40}),
        ("file name with slash", "run_artifact", {"runId": "r1", "fileName": "a/b", "sha256": "e" * 64, "byteLength": 1}),
        ("byteLength as string", "run_artifact", {"runId": "r1", "fileName": "a", "sha256": "e" * 64, "byteLength": "1"}),
        ("non-string id", "qualification_case", {"manifestSha256": "a" * 64, "caseId": 7}),
        ("uppercase hash", "qualification_manifest", {"manifestSha256": "A" * 64}),
        ("unknown kind (tenant document)", "tenant_document", {"documentId": SUB}),
    ]
    for label, kind, identity in bad:
        r = attach(PLATFORM, SUB, kind, identity, D2)
        check(f"6 invalid identity refused 22023: {label}", r.startswith("22023"), r[:80])
    r = attach(PLATFORM, SUB, "qualification_manifest", MANIFEST, "not-a-digest")
    check("7 malformed digest refused 22023", r.startswith("22023"), r[:80])
    r = attach(PLATFORM, str(uuid.uuid4()), "qualification_manifest", MANIFEST, D2)
    check("8 unknown submission refused P0002", r.startswith("P0002"), r[:80])
    good = [
        ("qualification_case", {"manifestSha256": "a" * 64, "caseId": "inv-02"}),
        ("verifier_assertion", {"manifestSha256": "a" * 64, "caseId": "inv-02", "dimension": "excerpt", "failClosedReason": "excerpt_not_verbatim"}),
        ("run_artifact", {"runId": "run-4", "fileName": "inv-02.json", "sha256": "e" * 64, "byteLength": 1234}),
        ("acceptance_report", {"repository": "EricAnalysis/eightforge-os", "commitSha": "c" * 40, "path": "docs/audits/x/README.md", "blobSha": "d" * 40}),
    ]
    for i, (kind, identity) in enumerate(good):
        r = attach(PLATFORM, SUB, kind, identity, f"{i + 3}" * 64)
        check(f"9 valid {kind} accepted", r.endswith("|true"), r[:80])
    row = psql(f"SELECT organization_id||'|'||signal_kind||'|'||attached_by||'|'||source FROM public.improvement_engineering_evidence_refs WHERE id='{first_id}';")
    check("10 org and kind derived from the submission; actor and source recorded", row == f"{ORG_A}|operator_reported_improvement|{PLATFORM}|reviewer_attached", row)
    for label, sql in [("UPDATE", f"UPDATE public.improvement_engineering_evidence_refs SET kind='qualification_case' WHERE id='{first_id}'"),
                       ("DELETE", f"DELETE FROM public.improvement_engineering_evidence_refs WHERE id='{first_id}'"),
                       ("TRUNCATE", "TRUNCATE public.improvement_engineering_evidence_refs")]:
        r = code(sql, None)
        check(f"11 {label} refused 55000 (append-only)", r.startswith("55000"), r[:80])
    r = code(f"""INSERT INTO public.improvement_engineering_evidence_refs(id, submission_id, organization_id, signal_kind, schema_version, kind,
      scope, identity, ref_digest_sha256, attached_by, attached_at, source) VALUES (gen_random_uuid(), '{SUB}', '{ORG_A}',
      'operator_reported_improvement', 'qualification_evidence_ref_v1', 'qualification_manifest', 'engineering_evidence',
      '{{"manifestSha256":"{'f' * 64}","note":"x"}}', '{'9' * 64}', '{PLATFORM}', now(), 'reviewer_attached') RETURNING id::text""", None)
    check("12 even a superuser insert cannot store a non-contract identity (CHECK 23514)", r.startswith("23514"), r[:80])
    r = code(f"""INSERT INTO public.improvement_engineering_evidence_refs(id, submission_id, organization_id, signal_kind, schema_version, kind,
      scope, identity, ref_digest_sha256, attached_by, attached_at, source) VALUES (gen_random_uuid(), '{SUB}',
      'b0000000-0000-4000-8000-000000000001', 'operator_reported_improvement', 'qualification_evidence_ref_v1', 'qualification_manifest',
      'engineering_evidence', '{{"manifestSha256":"{'f' * 64}"}}', '{'9' * 64}', '{PLATFORM}', now(), 'reviewer_attached') RETURNING id::text""", None)
    check("13 a row cannot claim another organization for the submission (FK 23503)", r.startswith("23503"), r[:80])
    grants = psql("""SELECT has_table_privilege('anon','public.improvement_engineering_evidence_refs','SELECT')
      ||'|'||has_table_privilege('authenticated','public.improvement_engineering_evidence_refs','SELECT')
      ||'|'||has_table_privilege('service_role','public.improvement_engineering_evidence_refs','INSERT')
      ||'|'||has_table_privilege('service_role','public.improvement_engineering_evidence_refs','SELECT')
      ||'|'||has_function_privilege('authenticated','public.attach_improvement_engineering_evidence_ref(uuid,uuid,uuid,text,jsonb,text,timestamptz)','EXECUTE')
      ||'|'||has_function_privilege('service_role','public.attach_improvement_engineering_evidence_ref(uuid,uuid,uuid,text,jsonb,text,timestamptz)','EXECUTE');""")
    check("14 browsers cannot read; service_role reads but writes only through the RPC", grants == "false|false|false|true|false|true", grants)
    def hold_started():
        """Wait until session A sits in pg_sleep inside its open transaction (its insert done, uncommitted)."""
        for _ in range(120):
            n = psql("SELECT count(*) FROM pg_stat_activity WHERE state = 'active' AND query LIKE 'SELECT pg_sleep(%' AND pid <> pg_backend_pid();")
            if n == "1":
                return True
            time.sleep(0.25)
        return False

    def held_attach(identity, digest, ref_id, hold=8):
        """Session A: attach inside an open transaction and hold it, so session B races the same unique key."""
        sql = (f"SELECT set_config('request.jwt.claims', $c${SVC}$c$, false);\nBEGIN;\n"
               f"SELECT ref_id FROM public.attach_improvement_engineering_evidence_ref('{PLATFORM}','{SUB}','{ref_id}',"
               f"'qualification_manifest',$j${json.dumps(identity)}$j$::jsonb,'{digest}',now());\n"
               f"SELECT pg_sleep({hold});\nCOMMIT;\n")
        return subprocess.Popen(["docker", "exec", "-i", DB, "psql", "-X", "-q", "-At", "-v", "ON_ERROR_STOP=1", "-U", "postgres",
                                 "-d", "postgres"], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.STDOUT), sql

    ida = str(uuid.uuid4())
    proc, sql = held_attach({"manifestSha256": "7" * 64}, "7" * 64, ida)
    proc.stdin.write(sql.encode()); proc.stdin.close()
    held = hold_started()
    r = attach(PLATFORM, SUB, "qualification_manifest", {"manifestSha256": "7" * 64}, "7" * 64)
    a_out = proc.communicate(timeout=60)[0].decode(errors="replace").strip()
    check("17a session A held its uncommitted insert while B ran", held and proc.returncode == 0 and ida in a_out, a_out[-80:])
    check("17a concurrent exact replay waits for the first writer and returns its row, inserted=false", r == f"ok|{ida}|false", r[:80])
    idb = str(uuid.uuid4())
    proc, sql = held_attach({"manifestSha256": "0" * 64}, "0" * 64, idb)  # digest 0 is unused (check 9 uses 3-6)
    proc.stdin.write(sql.encode()); proc.stdin.close()
    held = hold_started()
    r = attach(PLATFORM, SUB, "qualification_manifest", {"manifestSha256": "5" * 64}, "0" * 64)
    a_out = proc.communicate(timeout=60)[0].decode(errors="replace").strip()
    check("17b session A held its uncommitted insert while B ran", held and proc.returncode == 0 and idb in a_out, a_out[-80:])
    check("17b concurrent same digest with a different identity is still refused 23505", r.startswith("23505"), r[:80])
    psql(f"INSERT INTO public.platform_owner_grant_events(subject_user_id, granted, recorded_by, reason) VALUES ('{PLATFORM}', false, '{OWNER_A}', 'revoke');")
    r = attach(PLATFORM, SUB, "qualification_manifest", {"manifestSha256": "c" * 64}, "8" * 64)
    check("15 a revoked platform owner is refused 42501", r.startswith("42501"), r[:80])
    count = psql("SELECT count(*) FROM public.improvement_engineering_evidence_refs;")
    check("16 exactly the seven accepted references exist (five + one per concurrent pair)", count == "7", count)
finally:
    docker("rm", "-f", DB, check=False)

failed = [r for r in results if not r[1]]
print(f"\n{len(results) - len(failed)}/{len(results)} PASS", flush=True)
sys.exit(1 if failed else 0)
