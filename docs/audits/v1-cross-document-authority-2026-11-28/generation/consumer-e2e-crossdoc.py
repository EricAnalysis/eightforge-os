"""Two-document cross-document authority E2E: actual A1 publication + A2
promotion, loopback PostgREST, actual governed-facts route, Project Truth,
Overview, Validator, three Ask routes and the strict financial loader.
Env: AUDIT_TEMPLATE (baseline206|after207), AUDIT_RECORD=1 for record-only."""
from pathlib import Path
import base64, hashlib, hmac, importlib.util, json, os, re, secrets, subprocess, time, urllib.parse, urllib.request

ev = Path(r"C:\Dev\eightforge-crossdoc-evidence")
template = os.environ["AUDIT_TEMPLATE"]
out = ev / "consumers" / ("out-" + template)
out.mkdir(parents=True, exist_ok=True)
repo = Path(r"C:\Dev\eightforge-os-crossdoc")
spec = importlib.util.spec_from_file_location("postgrest_fixture", repo / "scripts/qualify-gate3-postgrest-wsl.py")
h = importlib.util.module_from_spec(spec)
spec.loader.exec_module(h)
scratch = (ev / os.environ.get("AUDIT_SOCKET_FILE", "iter/socket.txt")).read_text().strip()
assert re.fullmatch(r"/var/tmp/ef-crossdoc(-final)?\.[A-Za-z0-9]+", scratch), scratch
h.DB_PORT = os.environ.get("AUDIT_DB_PORT", "55711")
database = "crossdoc_e2e"
pg = h.PGBIN
h.wsl(f"{pg}/dropdb -h {scratch} -p {h.DB_PORT} -U postgres --if-exists {database}")
h.wsl(f"{pg}/createdb -h {scratch} -p {h.DB_PORT} -U postgres -T {template} {database}")
def sql(body):
    return h.wsl(f"{pg}/psql -h {scratch} -p {h.DB_PORT} -U postgres -Xq -v ON_ERROR_STOP=1 -d {database}", body.encode("utf-8")).stdout.decode()
jwt_secret = secrets.token_hex(32)
sql("""DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ceiling_audit_authenticator') THEN
    CREATE ROLE ceiling_audit_authenticator LOGIN NOINHERIT;
  END IF;
END $$;
GRANT anon, authenticated, service_role TO ceiling_audit_authenticator;
CREATE OR REPLACE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$
 SELECT coalesce(nullif(current_setting('request.jwt.claim.role', true), ''),
    nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role')
$$;
CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
 SELECT coalesce(nullif(current_setting('request.jwt.claim.sub', true), ''),
    nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')::uuid
$$;
""")
live = (Path(r"C:\Dev\eightforge-estimated-206-audit-evidence") / "crossdoc-live.sql").read_text(encoding="utf-8").replace("\r\n", "\n").split("\n")
head = "\n".join(live[:84]).replace("\\set ON_ERROR_STOP 1\n", "") + "\n"   # BEGIN, mode, role, two publish helpers
producer = json.loads((ev / "gen" / "crossdoc-producer.json").read_text(encoding="utf-8"))
def q(s):
    return "'" + s.replace("'", "''") + "'"
head += f"""
-- A source-backed publication with no ceiling candidate: a complete generation
-- whose text is the amendment's own statement.
CREATE FUNCTION pg_temp.publish_pages(org uuid, doc uuid, prev integer, pages text[], revision text) RETURNS uuid
LANGUAGE plpgsql AS $$
DECLARE physical jsonb; source_art uuid := gen_random_uuid();
  source_sha text := encode(sha256(convert_to(array_to_string(pages, E'\\n') || revision, 'UTF8')), 'hex');
  reserved record; ids uuid[]; published record; promoted record; snapshot jsonb;
BEGIN
  SELECT jsonb_agg(jsonb_build_object('page_number', ord, 'text', page, 'source_method', 'pdf_text',
      'physical_page_mapping_origin', 'extractor_page') ORDER BY ord) INTO physical FROM unnest(pages) WITH ORDINALITY AS p(page, ord);
  snapshot := jsonb_build_object('extraction', jsonb_build_object('evidence_v1', jsonb_build_object(
    'parser_version', 'evidence_v1', 'page_text', physical, 'section_signals', '{{}}'::jsonb,
    'structured_fields', '{{}}'::jsonb, 'claim_spans', '[]'::jsonb)));
  INSERT INTO public.extraction_source_artifacts(id, organization_id, source_document_id, source_sha256,
    storage_object_version, media_type_sniffed, byte_length, storage_bucket, storage_path)
  VALUES (source_art, org, doc, source_sha, revision, 'application/pdf', 100, 'documents', 'ceiling/' || doc);
  SELECT * INTO reserved FROM public.reserve_blob_extraction_publication(doc, org, 'insert', snapshot, NULL, NULL);
  SELECT array_agg(id ORDER BY created_at DESC NULLS FIRST, id DESC) INTO ids FROM (
    SELECT id, created_at FROM public.document_extractions WHERE document_id = doc AND field_key IS NULL
    UNION ALL SELECT reserved.candidate_id, reserved.candidate_created_at) x;
  SELECT * INTO published FROM public.publish_verified_blob_extraction_reservation(reserved.reservation_id,
    prev, ids, reserved.candidate_id, source_art, source_sha, revision, revision, 'regression');
  SELECT * INTO promoted FROM public.promote_evidence_qualified_normalization(
    org, doc, published.publication_id, 'pages:' || doc || ':' || revision, '[]'::jsonb);
  RETURN promoted.generation_id;
END $$;
CREATE TEMP TABLE producer_inventory (name text, evidence jsonb, candidates jsonb);
INSERT INTO producer_inventory VALUES {",".join("(%s,%s::jsonb,%s::jsonb)" % (q(k), q(json.dumps(v['evidence'])), q(json.dumps(v['candidates']))) for k, v in producer.items())};
"""
org = "c705e000-0000-4000-8000-000000000001"
BASE_TEXT = ["Contractor compensation under this agreement shall not exceed $833,640."]
QUAL = ["Executed Amendment 2 to the base agreement. The base agreement ceiling of $833,640 is provisional; final compensation will be set in a later signed schedule."]
def ids(n):
    return ("c705e000-0000-4000-8000-0000000%02d%03d" % (n, 1), "c705e000-0000-4000-8000-0000000%02d%03d" % (n, 2),
            "c705e000-0000-4000-8000-0000000%02d%03d" % (n, 3), "c705e000-0000-4000-8000-0000000%02d%03d" % (n, 4))
# scenario: label, expect, finance, amount, qualifying doc key, docs[(key, subtype, status, publish)], edges[(src, tgt, type)]
S = [
    ("base only", "governs", "loads", 833640, None, [("base", "base_contract", "active", ("ceiling", 833640, BASE_TEXT))], []),
    ("governing qualifier", "unresolved", "refused", 833640, "a1",
     [("base", "base_contract", "active", ("ceiling", 833640, BASE_TEXT)), ("a1", "amendment", "active", ("pages", QUAL))], [("a1", "base", "amends")]),
    ("governing replacement", "governs", "loads", 918200, None,
     [("base", "base_contract", "active", ("ceiling", 833640, BASE_TEXT)),
      ("a1", "amendment", "active", ("ceiling", 918200, ["Executed Amendment 2. Contractor compensation under this agreement shall not exceed $918,200."]))],
     [("a1", "base", "amends")]),
    ("detached qualifier", "governs", "refused", 833640, None,
     [("base", "base_contract", "active", ("ceiling", 833640, BASE_TEXT)), ("a1", "amendment", "active", ("pages", QUAL))], []),
    ("supplements qualifier", "governs", "refused", 833640, None,
     [("base", "base_contract", "active", ("ceiling", 833640, BASE_TEXT)), ("a1", "amendment", "active", ("pages", QUAL))], [("a1", "base", "supplements")]),
    ("archived qualifier", "governs", "refused", 833640, None,
     [("base", "base_contract", "active", ("ceiling", 833640, BASE_TEXT)), ("a1", "amendment", "archived", ("pages", QUAL))], [("a1", "base", "amends")]),
    ("conflicting amendments", "conflict", "refused", 833640, None,
     [("base", "base_contract", "active", ("ceiling", 833640, BASE_TEXT)), ("a1", "amendment", "active", ("pages", QUAL)),
      ("a2", "amendment", "active", ("ceiling", 918200, ["Executed Amendment 3. Contractor compensation under this agreement shall not exceed $918,200."]))],
     [("a1", "base", "amends"), ("a2", "base", "amends")]),
    ("partial qualifier", "unresolved", "refused", 833640, "a1",
     [("base", "base_contract", "active", ("ceiling", 833640, BASE_TEXT)), ("a1", "amendment", "active", ("producer", "executed_amendment_nonnumeric"))],
     [("a1", "base", "amends")]),
    ("later replacement resolves", "governs", "refused", 905000, None,
     [("base", "base_contract", "active", ("ceiling", 833640, BASE_TEXT)), ("a1", "amendment", "active", ("pages", QUAL)),
      ("a3", "amendment", "active", ("ceiling", 905000, ["Executed Amendment 3. Contractor compensation under this agreement shall not exceed $905,000."]))],
     [("a1", "base", "amends"), ("a3", "a1", "amends")]),
]
seed = head + f"INSERT INTO public.organizations(id,name) VALUES ('{org}','Cross-document E2E');\n"
plan = []
for n, (label, expect, finance, amount, qualkey, docs, edges) in enumerate(S, start=1):
    project = "c705e000-0000-4000-8000-0000000%02d000" % n
    docid = {key: "c705e000-0000-4000-8000-0000000%02d%03d" % (n, k + 1) for k, (key, *_rest) in enumerate(docs)}
    seed += f"INSERT INTO public.projects(id,organization_id,name) VALUES ('{project}','{org}',{q(label)});\n"
    for k, (key, subtype, status, pub) in enumerate(docs):
        created = "2026-0%d-01" % (k + 1)
        # Executed amendments carry an effective date; equal-rank siblings share one.
        effective = "NULL" if subtype != "amendment" else ("'2026-02-01'" if label == "conflicting amendments" else f"'{created}'")
        seed += (f"INSERT INTO public.documents(id,organization_id,project_id,name,storage_path,document_type,document_subtype,title,authority_status,created_at,effective_date) "
                 f"VALUES ('{docid[key]}','{org}','{project}',{q(key + '.pdf')},'ceiling/{docid[key]}','contract','{subtype}',"
                 f"{q(label + ' ' + key)},'{status}','{created}',{effective});\n")
        if pub[0] == "ceiling":
            seed += f"SELECT pg_temp.publish_ceiling('{org}','{docid[key]}',0,{pub[1]},ARRAY[{','.join(q(p) for p in pub[2])}],'e2e-{n}-{key}');\n"
        elif pub[0] == "pages":
            seed += f"SELECT pg_temp.publish_pages('{org}','{docid[key]}',0,ARRAY[{','.join(q(p) for p in pub[1])}],'e2e-{n}-{key}');\n"
        else:
            seed += (f"SELECT pg_temp.publish_ceiling('{org}','{docid[key]}',0,0,ARRAY(SELECT p->>'text' FROM producer_inventory i, "
                     f"jsonb_array_elements(i.evidence->'page_text') p WHERE i.name={q(pub[1])}),'e2e-{n}-{key}',"
                     f"(SELECT evidence FROM producer_inventory WHERE name={q(pub[1])}),(SELECT candidates FROM producer_inventory WHERE name={q(pub[1])}));\n")
    for src, tgt, typ in edges:
        seed += (f"INSERT INTO public.document_relationships(organization_id,project_id,source_document_id,target_document_id,relationship_type) "
                 f"VALUES ('{org}','{project}','{docid[src]}','{docid[tgt]}','{typ}');\n")
    plan.append((label, project, docid["base"], expect, finance, amount, docid.get(qualkey) if qualkey else ""))
seed += "COMMIT;\n"
(out / "seed.log").write_text(sql(seed), encoding="utf-8")

tar = Path(r"C:\Dev\eightforge-os-v1-acceptance-evidence\postgrest-v14.7-linux-static-x86-64.tar.xz")
assert hashlib.sha256(tar.read_bytes()).hexdigest() == h.OFFICIAL_SHA256
h.wsl(f"tar -xJf '{h.to_wsl_path(tar)}' -C '{scratch}'")
port = h.REST_PORT
url = "http://127.0.0.1:" + port
env = (f"PGRST_DB_URI='postgresql://ceiling_audit_authenticator@/{database}?host={urllib.parse.quote(scratch, safe='')}&port={h.DB_PORT}' "
       f"PGRST_DB_SCHEMAS=public PGRST_DB_ANON_ROLE=anon PGRST_JWT_SECRET={jwt_secret} PGRST_SERVER_HOST=127.0.0.1 PGRST_SERVER_PORT={port}")
def token(role):
    b64 = lambda a: base64.urlsafe_b64encode(a).rstrip(b"=")
    msg = b".".join([b64(b'{"alg":"HS256","typ":"JWT"}'), b64(json.dumps({"role": role, "exp": int(time.time()) + 1800}).encode())])
    return (msg + b"." + b64(hmac.digest(jwt_secret.encode(), msg, "sha256"))).decode()
failures = 0
with (out / "rest-server.log").open("w", encoding="utf-8") as log:
    rest = subprocess.Popen(["wsl.exe", "-d", h.DISTRO, "--", "bash", "-c", f"exec env {env} {scratch}/postgrest"], stdout=log, stderr=subprocess.STDOUT)
    try:
        for _ in range(100):
            try:
                with urllib.request.urlopen(url + "/", timeout=2) as r:
                    if r.status == 200: break
            except OSError:
                if rest.poll() is not None: raise RuntimeError("PostgREST exited")
                time.sleep(.3)
        for label, project, doc, expect, finance, amount, qualdoc in plan:
            env2 = dict(os.environ, AUDIT_LOOPBACK_POSTGREST=url, AUDIT_LOOPBACK_SERVICE_JWT=token("service_role"), AUDIT_FIXTURE_ORG=org,
                        AUDIT_PROJECT=project, AUDIT_DOC=doc, AUDIT_LABEL=label, AUDIT_EXPECT=expect, AUDIT_FINANCE=finance,
                        AUDIT_EXPECTED_NTE=str(amount), AUDIT_QUALIFYING_DOC=qualdoc)
            name = label.replace(" ", "-")
            with (out / ("real-" + name + ".log")).open("w", encoding="utf-8") as output:
                code = subprocess.run(["node", str(ev / "consumers" / "e2e-consumer-probe.cjs")], cwd=repo, env=env2,
                                      stdout=output, stderr=subprocess.STDOUT).returncode
            failures += 1 if code else 0
            print(("FAIL" if code else "PASS") + " actual app probe " + label, flush=True)
    finally:
        h.wsl(f"pkill -f '^{scratch}/postgrest$' || true", check=False)
        try: rest.wait(timeout=15)
        except subprocess.TimeoutExpired: rest.kill(); rest.wait()
print("E2E failures=%d" % failures)
raise SystemExit(1 if failures else 0)
