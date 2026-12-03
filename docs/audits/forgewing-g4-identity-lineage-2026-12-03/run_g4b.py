"""G-4 implementation acceptance on a disposable PG17: replay every migration, seed synthetic tenants,
then sequential and truly concurrent checks of identity, lineage and recurrence. Always torn down.
Not for any shared database. Usage: python -I run_g4b.py <repo root> <acceptance.sql>"""
from pathlib import Path
import re, secrets, subprocess, sys, threading, time, uuid

ROOT = Path(sys.argv[1]).resolve()
SETUP = Path(sys.argv[2]).resolve()
DB = f"ef_g4b_db_{uuid.uuid4().hex[:8]}"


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
OWNER_A, ADMIN_A, MEMBER_A, OWNER_B = ("a0000000-0000-4000-8000-0000000000a1", "a0000000-0000-4000-8000-0000000000a2",
                                       "a0000000-0000-4000-8000-0000000000a3", "b0000000-0000-4000-8000-0000000000b1")
PROJ_A, PROJ_A2, PROJ_B = ("a0000000-0000-4000-8000-000000000301", "a0000000-0000-4000-8000-000000000302",
                           "b0000000-0000-4000-8000-000000000301")
DOC_A = "a0000000-0000-4000-8000-000000000101"
STMT = "G4 synthetic: the unit price is read as the line total on page 2."
results = []


def check(name, ok, detail=""):
    results.append((name, ok, detail))
    print(f"{'PASS' if ok else 'FAIL'}  {name}  {detail}", flush=True)


def submit(org, actor, proj, stmt, key=None, docs="ARRAY[]::uuid[]", kind="defect", hold=0.0):
    key = key or str(uuid.uuid4())
    req, sub = str(uuid.uuid4()), str(uuid.uuid4())
    sql = (f"BEGIN; SELECT request_id||'|'||submission_id||'|'||inserted||'|'||outcome||'|'||coalesce(recurrence_of_submission_id::text,'-')"
           f" FROM acc.submit('{org}','{actor}','{proj}',{docs}, $s${stmt}$s$, '{key}','{req}','{sub}','{kind}');"
           + (f" SELECT pg_sleep({hold});" if hold else "") + " COMMIT;")
    out = psql(sql, strict=False)
    return out.splitlines()[0] if out and not out.startswith("ERROR") and "|" in out.splitlines()[0] else out


def f(row, i):
    return row.split("|")[i] if "|" in row else None


def err(out):
    return " / ".join(l for l in out.splitlines() if l.startswith("ERROR"))


def counts():
    r, s, d = psql("SELECT (SELECT count(*) FROM public.improvement_conversation_requests),"
                   " (SELECT count(*) FROM public.improvement_signal_submissions WHERE operator_request_id IS NOT NULL),"
                   " (SELECT count(*) FROM public.improvement_request_disclosures);").split("|")
    return int(r), int(s), int(d)


def approve(org, actor, req, text):
    return psql(f"SELECT disclosure_id||'|'||revision||'|'||inserted FROM public.approve_operator_improvement_disclosure('{org}','{actor}','{req}',"
                f"'{uuid.uuid4()}', $t${text}$t$, acc.sha($t${text}$t$));", strict=False)


def replace(org, actor, proj, req, supersedes, text, digest=None):
    return psql(f"SELECT disclosure_id||'|'||revision||'|'||inserted FROM public.replace_operator_improvement_disclosure('{org}','{actor}','{proj}','{req}',"
                f"'{supersedes}','{uuid.uuid4()}', $t${text}$t$, {digest or f'acc.sha($t${text}$t$)'});", strict=False)


def triage(sub, version, disposition, digest=None, summary=None, org=ORG_A):
    scope = "'reusable_platform_capability'" if disposition in ("route_to_engineering", "customer_config_or_mapping") else "NULL"
    return psql(
        "INSERT INTO public.improvement_signal_triage_reviews(id, submission_id, organization_id, signal_kind, triage_version,"
        " disposition, capability_scope, semantics_defect_class, plan_classification, rationale, reviewer_actor_id,"
        " reviewed_summary, reviewed_disclosure_digest_sha256) VALUES (gen_random_uuid(), "
        f"'{sub}','{org}','operator_reported_improvement',{version},'{disposition}',{scope},NULL,"
        f"{'$$VERIFY$$' if disposition == 'route_to_engineering' else 'NULL'},'acceptance G-4','{OWNER_A}',"
        f"{('$$' + summary + '$$') if summary else 'NULL'},{(chr(39) + digest + chr(39)) if digest else 'NULL'}) RETURNING id;", strict=False)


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
INSERT INTO public.projects(id, organization_id, name) VALUES ('{PROJ_A2}', '{ORG_A}', 'org A second project');
CREATE FUNCTION acc.sha(t text) RETURNS text LANGUAGE sql AS $$ SELECT encode(extensions.digest(convert_to(t,'UTF8'),'sha256'),'hex') $$;
CREATE FUNCTION acc.submit(org uuid, actor uuid, proj uuid, docs uuid[], stmt text, key uuid, req uuid, sub uuid, kind text)
RETURNS TABLE(request_id uuid, submission_id uuid, inserted boolean, outcome text, recurrence_of_submission_id uuid) LANGUAGE sql AS $$
  SELECT * FROM public.submit_operator_improvement_request(org, actor, proj, docs, stmt, kind, key, req, sub,
    acc.payload(req, kind, stmt, docs), acc.sha(acc.payload(req, kind, stmt, docs)::text));
$$;
""")

    # 1. Same-key idempotency; 2. same key with a different payload.
    k1 = str(uuid.uuid4())
    a = submit(ORG_A, OWNER_A, PROJ_A, STMT, k1)
    b = submit(ORG_A, OWNER_A, PROJ_A, STMT, k1)
    check("1 same key replays the first row (outcome replayed)", f(a, 3) == "inserted" and f(b, 3) == "replayed"
          and f(a, 0) == f(b, 0) and f(a, 1) == f(b, 1), f"{a} / {b}")
    before = counts()
    c = submit(ORG_A, OWNER_A, PROJ_A, STMT + " changed", k1)
    check("2 same key, changed payload refused 23505, nothing partial", "replay conflict" in c and counts() == before, err(c))

    # 3. Equivalent active submissions with different keys: sequential and concurrent.
    s2 = submit(ORG_A, ADMIN_A, PROJ_A, "  " + STMT.upper().replace(" ", "   ") + " ", kind="enhancement")
    check("3a equivalent (case/whitespace, other kind, other actor, new key) returns the active request",
          f(s2, 3) == "existing_active" and f(s2, 0) == f(a, 0) and f(s2, 2) == "false", s2)
    check("3b nothing written for the equivalent submission", counts() == before, str(counts()))
    stmt3 = STMT + " concurrent"
    out = {}
    t1 = threading.Thread(target=lambda: out.__setitem__("one", submit(ORG_A, OWNER_A, PROJ_A, stmt3, hold=2)))
    t2 = threading.Thread(target=lambda: out.__setitem__("two", submit(ORG_A, ADMIN_A, PROJ_A, stmt3)))
    t1.start(); time.sleep(0.7); started = time.time(); t2.start(); t1.join(); t2.join(); waited = time.time() - started
    outcomes = sorted(f(o, 3) for o in out.values())
    rows = psql(f"SELECT count(*) FROM public.improvement_conversation_requests WHERE statement = $s${stmt3}$s$;")
    check("3c concurrent equivalent, different keys: one insert, the other gets the same request after the lock",
          outcomes == ["existing_active", "inserted"] and f(out["one"], 0) == f(out["two"], 0) and rows == "1" and waited > 0.8,
          f"{outcomes} rows={rows} waited={waited:.1f}s")

    # 4. Different legitimate requests: different text; same text with a different document scope.
    d1 = submit(ORG_A, OWNER_A, PROJ_A, "G4 distinct one")
    d2 = submit(ORG_A, OWNER_A, PROJ_A, "G4 distinct two")
    d3 = submit(ORG_A, OWNER_A, PROJ_A, STMT, docs=f"ARRAY['{DOC_A}']::uuid[]")
    check("4 different text and different document scope are separate requests",
          f(d1, 3) == f(d2, 3) == f(d3, 3) == "inserted" and f(d3, 0) != f(a, 0), f"{d3}")

    # 5. Different project; 6. different organization (same text, same key).
    p2 = submit(ORG_A, OWNER_A, PROJ_A2, STMT)
    check("5 same text in another project of the same org is its own request", f(p2, 3) == "inserted" and f(p2, 0) != f(a, 0), p2)
    x = submit(ORG_B, OWNER_B, PROJ_B, STMT, k1)
    check("6 other org, same text and same key: independent insert", f(x, 3) == "inserted" and f(x, 0) != f(a, 0), x)
    xa = submit(ORG_B, OWNER_B, PROJ_A, STMT)
    check("6b org B cannot submit against org A's project (42501)", "scope unavailable" in xa, err(xa))

    # 7. Replacement proposals: first approval, explicit replacement, refusals.
    r1, sub1 = f(a, 0), f(a, 1)
    p1 = approve(ORG_A, OWNER_A, r1, "Proposal one")
    rev1 = f(p1, 0)
    check("7a first approval inserts revision 1", f(p1, 1) == "1" and f(p1, 2) == "true", p1)
    pdiff = approve(ORG_A, OWNER_A, r1, "Proposal two")
    check("7b different text through the first-approval writer is refused (no implicit replacement)",
          "already approved with different text" in pdiff, err(pdiff))
    t_route = triage(sub1, 1, "route_to_engineering", digest=psql(f"SELECT acc.sha($t$Proposal one$t$)"), summary="reviewer summary v1")
    check("11a triage v1 routes bound to revision 1's digest", "ERROR" not in t_route, err(t_route))
    pr = replace(ORG_A, ADMIN_A, PROJ_A, r1, rev1, "Proposal two")
    rev2 = f(pr, 0)
    check("7c explicit replacement by another member of the org inserts revision 2 linked to revision 1",
          f(pr, 1) == "2" and f(pr, 2) == "true"
          and psql(f"SELECT supersedes_disclosure_id = '{rev1}' AND approved_by = '{ADMIN_A}' FROM public.improvement_request_disclosures WHERE id = '{rev2}'") == "t", pr)
    rp = replace(ORG_A, ADMIN_A, PROJ_A, r1, rev1, "Proposal two")
    check("7d replaying the same replacement acknowledges it", f(rp, 0) == rev2 and f(rp, 2) == "false", rp)
    before = counts()
    stale = replace(ORG_A, OWNER_A, PROJ_A, r1, rev1, "Proposal three")
    check("7e a replacement of a superseded revision is refused (23505), nothing written",
          "already replaced with different text" in stale and counts() == before, err(stale))
    same = replace(ORG_A, OWNER_A, PROJ_A, r1, rev2, "Proposal two")
    check("7f an unchanged replacement is refused (22023)", "unchanged" in same, err(same))
    mism = replace(ORG_A, OWNER_A, PROJ_A, r1, rev2, "Proposal three", digest="acc.sha('something else')")
    check("7g a replacement whose digest is not of the shown text is refused (22023)", "content mismatch" in mism, err(mism))
    wrongproj = replace(ORG_A, OWNER_A, PROJ_A2, r1, rev2, "Proposal three")
    check("7h a replacement named under another project is refused (42501)", "scope unavailable" in wrongproj, err(wrongproj))
    crossorg = replace(ORG_B, OWNER_B, PROJ_A, r1, rev2, "Proposal three")
    check("13a org B cannot replace org A's proposal (42501)", "scope unavailable" in crossorg, err(crossorg))

    # 8. Immutable prior approvals.
    mut = psql(f"UPDATE public.improvement_request_disclosures SET approved_text = 'edited' WHERE id = '{rev1}';", strict=False)
    dele = psql(f"DELETE FROM public.improvement_request_disclosures WHERE id = '{rev1}';", strict=False)
    keep = psql(f"SELECT approved_text || '|' || revision FROM public.improvement_request_disclosures WHERE id = '{rev1}'")
    check("8 revision 1 cannot be updated or deleted and is unchanged", "append-only" in mut and "append-only" in dele
          and keep == "Proposal one|1", keep)

    # 11. Reviewer and plan digest preservation.
    psql(f"INSERT INTO public.organization_forgewing_data_policy_events(organization_id, provider, content_class, approved, terms_reference, reason, recorded_by)"
         f" VALUES ('{ORG_A}','anthropic','text_excerpts',true,'acceptance','G-4 acceptance','{OWNER_A}');")
    t1id = psql(f"SELECT id FROM public.improvement_signal_triage_reviews WHERE submission_id='{sub1}' AND triage_version=1")
    pinned = psql(f"SELECT reviewed_disclosure_digest_sha256 = acc.sha($t$Proposal one$t$) FROM public.improvement_signal_triage_reviews WHERE id='{t1id}'")
    auth1 = psql(f"SELECT public.operator_improvement_plan_source_authorized('{t1id}')")
    check("11b triage v1 keeps revision 1's digest; it can no longer start planning after the replacement",
          pinned == "t" and auth1 == "f", f"pinned={pinned} authorized={auth1}")
    stale_route = triage(sub1, 2, "route_to_engineering", digest=psql("SELECT acc.sha($t$Proposal one$t$)"), summary="stale")
    check("11c routing a new triage version on the superseded digest is refused (23514)", "current customer-approved" in stale_route, err(stale_route))
    new_route = triage(sub1, 2, "route_to_engineering", digest=psql("SELECT acc.sha($t$Proposal two$t$)"), summary="reviewer summary v2")
    t2id = psql(f"SELECT id FROM public.improvement_signal_triage_reviews WHERE submission_id='{sub1}' AND triage_version=2")
    check("11d a new triage version bound to the current revision routes and can plan",
          "ERROR" not in new_route and psql(f"SELECT public.operator_improvement_plan_source_authorized('{t2id}')") == "t", err(new_route))

    # 10. Closed-request handling; 9. historical recurrence.
    closed = triage(sub1, 3, "reject")
    check("10a a reject triage closes the request", psql(f"SELECT public.operator_improvement_submission_state('{sub1}')") == "closed", err(closed))
    cl = replace(ORG_A, OWNER_A, PROJ_A, r1, rev2, "Proposal after close")
    check("10b a closed request's proposal can no longer be replaced (55000)", "no longer active" in cl, err(cl))
    again = submit(ORG_A, MEMBER_A if False else OWNER_A, PROJ_A, STMT)
    check("9a re-reporting the closed request's text creates a recurrence linked to it",
          f(again, 3) == "recurrence" and f(again, 4) == sub1 and f(again, 0) != r1, again)
    again2 = submit(ORG_A, ADMIN_A, PROJ_A, STMT)
    check("9b while the recurrence is active, a further equivalent report returns it",
          f(again2, 3) == "existing_active" and f(again2, 0) == f(again, 0), again2)
    defer_sub = f(d1, 1)
    triage(defer_sub, 1, "defer")
    dd = submit(ORG_A, OWNER_A, PROJ_A, "G4 distinct one")
    check("10c a deferred request is still active (no recurrence)", f(dd, 3) == "existing_active" and f(dd, 0) == f(d1, 0), dd)
    cfg_sub = f(d2, 1)
    triage(cfg_sub, 1, "customer_config_or_mapping")
    cc = submit(ORG_A, OWNER_A, PROJ_A, "G4 distinct two")
    check("10d customer_config_or_mapping is terminal: new request linked as recurrence",
          f(cc, 3) == "recurrence" and f(cc, 4) == cfg_sub, cc)
    # Resolved: a 'deployed' lifecycle event. Its full engineering chain is out of scope here, so the
    # event is inserted with foreign-key triggers suspended in this disposable database only.
    rs_sub = f(p2, 1)
    psql("SET session_replication_role = replica;"
         "INSERT INTO public.improvement_lifecycle_events(id, event_kind, engineering_review_id, engineering_review_version,"
         " engineering_request_digest_sha256, plan_v2_run_id, organization_id, submission_id, triage_review_id, triage_version,"
         " fix_commit_sha, implemented_event_id, production_revision, ancestry_method, verifier_checkout_commit,"
         " deployment_observation_source, deployment_observation_id, deployment_observed_at) VALUES (gen_random_uuid(),'deployed',"
         f" gen_random_uuid(),1,repeat('a',64),gen_random_uuid(),'{ORG_A}','{rs_sub}',gen_random_uuid(),1,repeat('b',40),"
         " gen_random_uuid(),repeat('c',40),'git_merge_base_is_ancestor',repeat('d',40),'project_validation_run',gen_random_uuid(),now());"
         "SET session_replication_role = origin;")
    rr = submit(ORG_A, OWNER_A, PROJ_A2, STMT)
    check("9c a deployed (resolved) request is terminal: re-report is a recurrence (possible regression)",
          psql(f"SELECT public.operator_improvement_submission_state('{rs_sub}')") == "resolved"
          and f(rr, 3) == "recurrence" and f(rr, 4) == rs_sub, rr)

    # 12. Integrity; 14. no raw statement in the platform-visible projection.
    orphan = psql("SELECT count(*) FROM public.improvement_conversation_requests r WHERE NOT EXISTS "
                  "(SELECT 1 FROM public.improvement_signal_submissions s WHERE s.operator_request_id = r.id);")
    multi = psql("SELECT count(*) FROM (SELECT operator_request_id FROM public.improvement_signal_submissions "
                 "WHERE operator_request_id IS NOT NULL GROUP BY 1 HAVING count(*) > 1) z;")
    check("12 no request without a submission, none with two", orphan == "0" and multi == "0", f"orphans={orphan} multi={multi}")
    leaks = psql("SELECT count(*) FROM public.improvement_signal_submissions s JOIN public.improvement_conversation_requests r"
                 " ON r.id = s.operator_request_id WHERE s.payload::text ILIKE '%' || r.statement || '%'"
                 " OR s.payload::text ILIKE '%unit price%' OR s.read_bounds::text ILIKE '%unit price%';")
    check("14 no submission payload or read bounds contain statement text", leaks == "0", leaks)
    cross = psql(f"SELECT count(*) FROM public.improvement_signal_submissions WHERE recurrence_of_submission_id IS NOT NULL"
                 f" AND organization_id <> (SELECT organization_id FROM public.improvement_signal_submissions p WHERE p.id = recurrence_of_submission_id)")
    check("13b no recurrence link crosses organizations", cross == "0", cross)
    fk = psql(f"INSERT INTO public.improvement_signal_submissions(id, organization_id, schema_version, signal_kind, signal_code, payload,"
              f" payload_digest_sha256, read_bounds, submitted_by, recurrence_of_submission_id) SELECT gen_random_uuid(), '{ORG_B}',"
              f" schema_version, signal_kind, signal_code, payload, payload_digest_sha256, read_bounds, '{OWNER_B}', '{sub1}'"
              f" FROM public.improvement_signal_submissions WHERE id = '{sub1}';", strict=False)
    check("13c the database refuses a recurrence link to another organization's submission", "ERROR" in fk, err(fk)[:160])
    grants = psql("SELECT count(*) FROM information_schema.routine_privileges WHERE grantee IN ('anon','authenticated')"
                  " AND routine_name IN ('submit_operator_improvement_request','approve_operator_improvement_disclosure',"
                  "'replace_operator_improvement_disclosure','operator_improvement_submission_state','operator_improvement_logical_identity',"
                  "'current_operator_improvement_disclosure_digest');")
    check("13d no anon/authenticated execute grant on any G-4 function", grants == "0", grants)
finally:
    docker("rm", "-f", DB, check=False)
    print("DISPOSABLE DB REMOVED", flush=True)
    failed = [r for r in results if not r[1]]
    print(f"SUMMARY: {len(results) - len(failed)}/{len(results)} checks passed", flush=True)
