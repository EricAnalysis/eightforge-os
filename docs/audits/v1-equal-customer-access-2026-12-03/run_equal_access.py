"""V1 equal customer access acceptance on a disposable PG17: replay every migration, seed synthetic
tenants, then prove every organization member (whatever the stored role) can use the five
customer-facing SQL writers, while cross-organization, profile-less and organization-less actors
are still refused and the execute grants are unchanged. Always torn down. Not for any shared database.
Usage: python -I run_equal_access.py <repo root> <acceptance-setup.sql>"""
from pathlib import Path
import re, secrets, subprocess, sys, time, uuid

ROOT = Path(sys.argv[1]).resolve()
SETUP = Path(sys.argv[2]).resolve()
DB = f"ef_v1ea_db_{uuid.uuid4().hex[:8]}"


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


ORG_A, ORG_B = "a0000000-0000-4000-8000-000000000001", "b0000000-0000-4000-8000-000000000001"
OWNER_A, MEMBER_A, OWNER_B = ("a0000000-0000-4000-8000-0000000000a1", "a0000000-0000-4000-8000-0000000000a3",
                              "b0000000-0000-4000-8000-0000000000b1")
VIEWER_A, NULLROLE_A = "a0000000-0000-4000-8000-0000000000a4", "a0000000-0000-4000-8000-0000000000a5"
NO_PROFILE, NO_ORG = "c0000000-0000-4000-8000-0000000000c1", "c0000000-0000-4000-8000-0000000000c2"
PROJ_A = "a0000000-0000-4000-8000-000000000301"
results = []


def check(name, ok, detail=""):
    results.append((name, ok, detail))
    print(f"{'PASS' if ok else 'FAIL'}  {name}  {detail}", flush=True)


def code(sql, claims=None):
    """SQLSTATE of running sql, or ok|<first column>. Optional JWT claims for the session."""
    prefix = f"SELECT set_config('request.jwt.claims', $c${claims}$c$, false);\n" if claims else ""
    out = psql(prefix + f"SELECT acc.code($q${sql}$q$);")
    return out.splitlines()[-1]


def submit(actor, stmt, org=ORG_A, proj=PROJ_A):
    req, sub, key = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
    return code(f"SELECT request_id::text||'|'||outcome FROM acc.submit('{org}','{actor}','{proj}',ARRAY[]::uuid[],"
                f"$s${stmt}$s$,'{key}','{req}','{sub}','defect')")


def approve(actor, req, text, org=ORG_A):
    return code(f"SELECT disclosure_id::text||'|'||revision FROM public.approve_operator_improvement_disclosure('{org}','{actor}',"
                f"'{req}','{uuid.uuid4()}',$t${text}$t$,acc.sha($t${text}$t$))")


def replace(actor, req, supersedes, text, org=ORG_A, proj=PROJ_A):
    return code(f"SELECT disclosure_id::text||'|'||revision FROM public.replace_operator_improvement_disclosure('{org}','{actor}',"
                f"'{proj}','{req}','{supersedes}','{uuid.uuid4()}',$t${text}$t$,acc.sha($t${text}$t$))")


def ok_part(result, i):
    return result.split("|")[i + 1] if result.startswith("ok|") else None


try:
    docker("run", "-d", "--name", DB, "--memory", "1g", "-e", "POSTGRES_PASSWORD=postgres", "postgres:17-alpine")
    for _ in range(90):
        if docker("exec", DB, "pg_isready", "-U", "postgres", check=False).returncode == 0:
            break
        time.sleep(1)
    time.sleep(2)
    psql(bootstrap_sql(secrets.token_hex(16)))
    migrations = sorted((ROOT / "supabase" / "migrations").glob("*.sql"))
    for m in migrations:
        psql(m.read_bytes().replace(b"\r\n", b"\n"))
    print(f"FRESH REPLAY: PASS ({len(migrations)} migrations, last {migrations[-1].name})", flush=True)
    setup = "\n".join(SETUP.read_text(encoding="utf-8").replace("\r\n", "\n").split("\n")[:32])
    psql(setup.replace("\\set ON_ERROR_STOP 0", "") + f"""
INSERT INTO auth.users(id) VALUES ('{VIEWER_A}'), ('{NULLROLE_A}'), ('{NO_PROFILE}'), ('{NO_ORG}');
INSERT INTO public.user_profiles(id, organization_id, role) VALUES
  ('{VIEWER_A}', '{ORG_A}', 'viewer'), ('{NULLROLE_A}', '{ORG_A}', NULL), ('{NO_ORG}', NULL, 'owner');
CREATE FUNCTION acc.sha(t text) RETURNS text LANGUAGE sql AS $$ SELECT encode(extensions.digest(convert_to(t,'UTF8'),'sha256'),'hex') $$;
CREATE FUNCTION acc.submit(org uuid, actor uuid, proj uuid, docs uuid[], stmt text, key uuid, req uuid, sub uuid, kind text)
RETURNS TABLE(request_id uuid, submission_id uuid, inserted boolean, outcome text, recurrence_of_submission_id uuid) LANGUAGE sql AS $$
  SELECT * FROM public.submit_operator_improvement_request(org, actor, proj, docs, stmt, kind, key, req, sub,
    acc.payload(req, kind, stmt, docs), acc.sha(acc.payload(req, kind, stmt, docs)::text));
$$;
CREATE FUNCTION acc.code(q text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE r text;
BEGIN
  EXECUTE q INTO r;
  RETURN 'ok|' || coalesce(r, '');
EXCEPTION WHEN OTHERS THEN
  RETURN SQLSTATE || '|' || SQLERRM;
END $$;
""")

    # Improvement submission, approval and revision: equal for every stored role.
    for i, (label, actor) in enumerate([("member", MEMBER_A), ("viewer", VIEWER_A), ("null role", NULLROLE_A), ("owner", OWNER_A)]):
        res = submit(actor, f"V1 equal access synthetic statement {i}: rate read as total on page {i + 2}.")
        check(f"1.{i} {label} submits an improvement request", ok_part(res, 1) == "inserted", res)
        req = ok_part(res, 0)
        a = approve(actor, req, f"Proposal {i} for review")
        check(f"2.{i} {label} explicitly approves the proposal (revision 1)", ok_part(a, 1) == "1", a)
        r = replace(actor, req, ok_part(a, 0), f"Proposal {i} revised for review")
        check(f"3.{i} {label} revises the proposal (revision 2, separate approval)", ok_part(r, 1) == "2", r)
    member_req = ok_part(submit(MEMBER_A, "V1 equal access: second member statement about page 9."), 0)
    # Org isolation and identity still enforced.
    check("4 org B owner cannot submit into org A", code(
        f"SELECT outcome FROM acc.submit('{ORG_A}','{OWNER_B}','{PROJ_A}',ARRAY[]::uuid[],$s$cross org$s$,"
        f"'{uuid.uuid4()}','{uuid.uuid4()}','{uuid.uuid4()}','defect')").startswith("42501"), "")
    check("5 org B owner cannot approve org A's request", approve(OWNER_B, member_req, "x").startswith("42501"))
    check("6 org B owner using its own org id cannot reach org A's request",
          not approve(OWNER_B, member_req, "x", org=ORG_B).startswith("ok"), approve(OWNER_B, member_req, "y", org=ORG_B)[:80])
    check("7 actor with no profile is refused", submit(NO_PROFILE, "no profile statement").startswith("42501"))
    check("8 profile without an organization is refused", submit(NO_ORG, "no org statement").startswith("42501"))

    # Customer header mappings: role no longer decides; membership and service_role still do.
    svc = '{"role":"service_role"}'
    for label, actor in [("member", MEMBER_A), ("viewer", VIEWER_A), ("null role", NULLROLE_A)]:
        a = code(f"SELECT revision_id::text FROM public.approve_customer_header_mapping('{ORG_A}','{actor}','{{}}',NULL)", svc)
        check(f"9 header approval passes the actor check for {label} (fails later, not 42501)", not a.startswith("42501") and not a.startswith("ok"), a[:90])
        t = code(f"SELECT event_id::text FROM public.transition_customer_header_mapping('{ORG_A}','{actor}','{uuid.uuid4()}','{'a' * 64}','activate')", svc)
        check(f"10 header transition passes the actor check for {label} (P0002 no revision)", t.startswith("P0002"), t[:90])
    for label, actor in [("org B owner", OWNER_B), ("no profile", NO_PROFILE)]:
        a = code(f"SELECT revision_id::text FROM public.approve_customer_header_mapping('{ORG_A}','{actor}','{{}}',NULL)", svc)
        check(f"11 header approval refuses {label} with 42501", a.startswith("42501") and "member required" in a, a[:90])
    check("12 header approval still requires service_role",
          code(f"SELECT revision_id::text FROM public.approve_customer_header_mapping('{ORG_A}','{MEMBER_A}','{{}}',NULL)",
               '{"role":"authenticated","sub":"' + MEMBER_A + '"}').startswith("42501"))

    # Spreadsheet authority actor: any member; never anon, profile-less or organization-less.
    for label, actor in [("member", MEMBER_A), ("viewer", VIEWER_A), ("null role", NULLROLE_A), ("owner", OWNER_A)]:
        r = code("SELECT spreadsheet_authority_private.operator_actor()::text", '{"role":"authenticated","sub":"' + actor + '"}')
        check(f"13 spreadsheet operator_actor accepts {label}", r == f"ok|{actor}", r)
    for label, claims in [("anon", '{"role":"anon","sub":"' + MEMBER_A + '"}'),
                          ("no profile", '{"role":"authenticated","sub":"' + NO_PROFILE + '"}'),
                          ("no organization", '{"role":"authenticated","sub":"' + NO_ORG + '"}')]:
        r = code("SELECT spreadsheet_authority_private.operator_actor()::text", claims)
        check(f"14 spreadsheet operator_actor refuses {label} with 42501", r.startswith("42501"), r[:90])

    # Grants unchanged: browser roles still cannot call the writers directly.
    grants = psql("""SELECT string_agg(p.oid::regprocedure::text || '=' || has_function_privilege(r, p.oid, 'EXECUTE'), ',' ORDER BY 1)
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace CROSS JOIN (VALUES ('anon'), ('authenticated')) g(r)
      WHERE (n.nspname, p.proname) IN (('public','submit_operator_improvement_request'),('public','approve_operator_improvement_disclosure'),
        ('public','replace_operator_improvement_disclosure'),('public','approve_customer_header_mapping'),
        ('public','transition_customer_header_mapping'));""")
    check("15 anon/authenticated still cannot execute the five writers", "true" not in grants and grants.count("false") == 10, grants[:160])
    secdef = psql("""SELECT bool_and(prosecdef) AND bool_and(proconfig::text LIKE '%search_path=%') FROM pg_proc
      WHERE proname IN ('submit_operator_improvement_request','approve_operator_improvement_disclosure','replace_operator_improvement_disclosure',
        'approve_customer_header_mapping','transition_customer_header_mapping','operator_actor');""")
    check("16 all six remain SECURITY DEFINER with a pinned search_path", secdef == "t", secdef)
    actors = psql(f"SELECT count(DISTINCT approved_by) FROM public.improvement_request_disclosures WHERE request_id IN "
                  f"(SELECT id FROM public.improvement_conversation_requests WHERE organization_id = '{ORG_A}');", strict=False)
    check("17 every approval records its own actor identity", actors.strip() == "4", actors)
finally:
    docker("rm", "-f", DB, check=False)

failed = [r for r in results if not r[1]]
print(f"\n{len(results) - len(failed)}/{len(results)} PASS", flush=True)
sys.exit(1 if failed else 0)
