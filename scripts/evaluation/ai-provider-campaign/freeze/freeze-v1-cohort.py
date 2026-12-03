"""Freeze capture for the independently adjudicated 7-case cohort (zero provider calls).

Builds a disposable PostgreSQL 17 + PostgREST 14.7 stack the same way as
scripts/qualify-gate3-contract-rate-rows.sh (its bootstrap block is read from
that harness, every migration is replayed), then loads each founder-approved
2026-11-18 replay (D-7) into its own database, committed instead of rolled back,
and runs capture.postgrest.test.ts against it. The test drives the real Ask and
investigation routes with the Claude client stubbed to record-and-throw.

  python scripts/evaluation/ai-provider-campaign/freeze/freeze-v1-cohort.py <absolute-new-output-dir> [--guarded-ask]

--guarded-ask enables the exact guarded A2 serving flag only for the Golden
contract replay, so Ask can read its published facts. The captured context
must be independently re-adjudicated before freezing a qualification case.

Writes <out>/captures.json. Disposable only: containers and the network are
always removed; nothing else is touched (no prune, no shared database).
"""
from pathlib import Path
import json
import os
import re
import secrets
import subprocess
import sys
import time
import urllib.request
import uuid

ROOT = Path(__file__).resolve().parents[4]
HARNESS = ROOT / "scripts" / "qualify-gate3-contract-rate-rows.sh"
QUAL = ROOT / "docs" / "audits" / "gate3-existing-project-cohort-2026-11-18" / "qualification"
PROPOSED = ROOT / "scripts" / "evaluation" / "ai-provider-campaign" / "proposed"
CONFIG = "scripts/evaluation/ai-provider-campaign/freeze/vitest.freeze.config.ts"
ORG = "30000000-0000-4000-8000-000000000001"
PROJECT = "30000000-0000-4000-8000-000000000301"
DOCUMENT = "30000000-0000-4000-8000-000000000101"
ACTOR = "30000000-0000-4000-8000-000000000999"
# replay file -> cases captured against it (D-7: these replays are the frozen context source)
GROUPS = {
    "golden-contract.sql": ["ask-williamson-01-correct-fact", "ask-williamson-02-missing-information",
                            "ask-williamson-06-unsupported-question", "inv-01-correct-contractor"],
    "goodlettsville-contract.sql": ["inv-02-incorrect-contractor", "inv-04-missing-evidence-nte"],
    "goodlettsville-inv-H01.sql": ["inv-07-unsupported-citation"],
}
SUFFIX = uuid.uuid4().hex[:8]
NET, DB = f"ef_freeze_net_{SUFFIX}", f"ef_freeze_db_{SUFFIX}"
RESTS = []


def docker(*args, data=None, check=True):
    result = subprocess.run(["docker", *args], input=data, stdout=subprocess.PIPE,
                            stderr=subprocess.STDOUT, check=False)
    if check and result.returncode:
        raise RuntimeError(result.stdout.decode(errors="replace")[-6000:])
    return result


def psql(sql: bytes, database="postgres"):
    result = docker("exec", "-i", DB, "psql", "-X", "-q", "-v", "ON_ERROR_STOP=1", "-U", "postgres",
                    "-d", database, data=sql, check=False)
    out = result.stdout.decode(errors="replace")
    if result.returncode:
        raise RuntimeError(out[-6000:])
    return out


def bootstrap_sql(password: str) -> bytes:
    text = HARNESS.read_text(encoding="utf-8").replace("\r\n", "\n")
    block = re.search(r"psql_db <<SQL\n(.*?)\nSQL\n", text, re.S)
    if not block or text.index(block.group(0)) > text.index("mapfile -t migrations"):
        raise RuntimeError("harness layout changed: bootstrap block not found before the replay")
    body = block.group(1)
    if re.search(r"\$\(|`", body):
        raise RuntimeError("harness layout changed: command substitution in bootstrap")
    return body.replace("\\$", "$").replace("${authenticator_password}", password).encode()


def plan_items():
    ask = {c["id"]: c for c in json.loads((PROPOSED / "project-ask.cases.json").read_text(encoding="utf-8"))["cases"]}
    inv = {c["id"]: c for c in json.loads((PROPOSED / "extraction-investigator.cases.json").read_text(encoding="utf-8"))["cases"]}
    for replay, ids in GROUPS.items():
        items = []
        for case_id in ids:
            if case_id in ask:
                items.append({"caseId": case_id, "kind": "ask", "projectId": PROJECT, "question": ask[case_id]["question"]})
            else:
                items.append({"caseId": case_id, "kind": "investigate", "projectId": PROJECT,
                              "documentId": DOCUMENT, "fieldKey": inv[case_id]["fieldKey"]})
        yield replay, items


def main(out: Path, guarded_ask: bool = False):
    if not out.is_absolute() or out.exists():
        raise SystemExit("usage: freeze-v1-cohort.py <absolute-new-output-dir>")
    out.mkdir(parents=True)
    password, jwt_secret = secrets.token_hex(16), secrets.token_hex(32)
    docker("network", "create", NET)
    docker("run", "-d", "--name", DB, "--network", NET, "--memory", "1g", "--memory-swap", "1g",
           "-e", "POSTGRES_PASSWORD=postgres", "postgres:17-alpine", "-c", "shared_buffers=64MB", "-c", "max_connections=40")
    for _ in range(90):
        if docker("exec", DB, "pg_isready", "-U", "postgres", check=False).returncode == 0:
            break
        time.sleep(1)
    else:
        raise RuntimeError("PG17 did not become ready")
    time.sleep(2)
    psql(bootstrap_sql(password))
    migrations = sorted((ROOT / "supabase" / "migrations").glob("*.sql"))
    for migration in migrations:
        psql(migration.read_bytes().replace(b"\r\n", b"\n"))
    print(f"FRESH REPLAY: PASS ({len(migrations)} migrations, last {migrations[-1].name})", flush=True)

    captures, provenance = [], []
    for index, (replay, items) in enumerate(plan_items()):
        guarded_serving = guarded_ask and replay == "golden-contract.sql"
        database = f"q{index}"
        psql(f"CREATE DATABASE {database} TEMPLATE postgres;".encode())
        sql = (QUAL / replay).read_bytes().replace(b"\r\n", b"\n").decode("utf-8")
        if sql.count("\nROLLBACK;") != 1 or not sql.rstrip().endswith("ROLLBACK;"):
            raise RuntimeError(f"{replay}: expected exactly one trailing ROLLBACK")
        committed = sql.rstrip()[: -len("ROLLBACK;")] + "COMMIT;\n"
        notices = psql(committed.encode(), database)
        if "QUALIFY_DONE" not in notices:
            raise RuntimeError(f"{replay}: replay did not complete")
        print(f"REPLAY LOADED: {replay} -> {database}", flush=True)
        rest = f"ef_freeze_rest_{SUFFIX}_{index}"
        RESTS.append(rest)
        docker("run", "-d", "--name", rest, "--network", NET, "-p", "127.0.0.1::3000",
               "-e", f"PGRST_DB_URI=postgres://authenticator:{password}@{DB}:5432/{database}",
               "-e", "PGRST_DB_SCHEMAS=public", "-e", "PGRST_DB_ANON_ROLE=anon",
               "-e", f"PGRST_JWT_SECRET={jwt_secret}", "public.ecr.aws/supabase/postgrest:v14.7")
        port = docker("port", rest, "3000/tcp").stdout.decode().splitlines()[0].rsplit(":", 1)[1]
        url = f"http://127.0.0.1:{port}"
        for _ in range(60):
            try:
                urllib.request.urlopen(url + "/", timeout=2)
                break
            except Exception:
                time.sleep(1)
        else:
            raise RuntimeError("PostgREST did not become ready")
        plan_path, capture_path = out / f"plan-{index}.json", out / f"capture-{index}.json"
        plan_path.write_text(json.dumps({"organizationId": ORG, "actorId": ACTOR, "items": items}, indent=2), encoding="utf-8")
        env = {k: v for k, v in os.environ.items() if not k.startswith(("ANTHROPIC_", "FORGEWING_", "EIGHTFORGE_", "SUPABASE_", "NEXT_PUBLIC_SUPABASE"))}
        env.update({
            "FREEZE_URL": url, "FREEZE_JWT_SECRET": jwt_secret, "FREEZE_PLAN": str(plan_path), "FREEZE_OUT": str(capture_path),
            # Not a key: the Claude client is stubbed. Unroutable base URL as a second guard.
            "ANTHROPIC_API_KEY": "freeze-capture-not-a-key", "ANTHROPIC_BASE_URL": "http://127.0.0.1:9",
            "ANTHROPIC_MODEL": "claude-sonnet-4-6", "NODE_OPTIONS": "--max-old-space-size=4096",
        })
        if guarded_serving:
            env["EIGHTFORGE_A2_GUARDED_SERVING_ENABLED"] = "true"
        result = subprocess.run(["node", str(ROOT / "node_modules" / "vitest" / "vitest.mjs"), "run", "--config", CONFIG,
                                 "--reporter", "verbose"], cwd=ROOT, env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
        log = result.stdout.decode(errors="replace")
        (out / f"vitest-{index}.log").write_text(log, encoding="utf-8")
        if result.returncode or not capture_path.exists():
            raise RuntimeError(f"capture failed for {replay}:\n{log[-6000:]}")
        captures.extend(json.loads(capture_path.read_text(encoding="utf-8"))["captures"])
        provenance.append({"replay": f"docs/audits/gate3-existing-project-cohort-2026-11-18/qualification/{replay}",
                           "database": database, "cases": [i["caseId"] for i in items],
                           "guardedA2Serving": guarded_serving})
        docker("rm", "-f", rest, check=False)
        print(f"CAPTURED: {[i['caseId'] for i in items]}", flush=True)
    (out / "captures.json").write_text(json.dumps({
        "schema": "eightforge_ai_freeze_capture_v1", "providerCalls": 0,
        "migrations": len(migrations), "lastMigration": migrations[-1].name,
        "env": {"ANTHROPIC_MODEL": "claude-sonnet-4-6",
                "EIGHTFORGE_A2_GUARDED_SERVING_ENABLED": "true for Golden replay only" if guarded_ask else "unset",
                "other ANTHROPIC_/FORGEWING_/EIGHTFORGE_ flags": "unset"},
        "stubbed": ["getClaudeClient (record-and-throw)", "getActorContext", "getSupabaseAdmin (disposable PostgREST, service_role)",
                    "forgewingGates activation/eligibility/reservation", "forgewingProviderTelemetry"],
        "groups": provenance, "captures": captures}, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(f"FREEZE CAPTURE PASS: {len(captures)} cases, 0 provider calls", flush=True)


if __name__ == "__main__":
    try:
        if len(sys.argv) not in (2, 3) or (len(sys.argv) == 3 and sys.argv[2] != "--guarded-ask"):
            raise SystemExit("usage: freeze-v1-cohort.py <absolute-new-output-dir> [--guarded-ask]")
        main(Path(sys.argv[1]), guarded_ask=len(sys.argv) == 3)
    finally:
        for name in RESTS:
            docker("rm", "-f", name, check=False)
        docker("rm", "-f", DB, check=False)
        docker("network", "rm", NET, check=False)
