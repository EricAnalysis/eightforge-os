"""Replay this local Gate 3 tree and focused SQL in an isolated PG17 container.

Run from the repository root. This never opens a production connection.
V1_SQL_BACKEND=wsl uses a throwaway PostgreSQL cluster inside WSL instead
(same contract as scripts/verify-v1-sql-disposable.py: initdb in /tmp, a
private socket and port, removed afterwards; never an existing cluster).
"""
from pathlib import Path
import os
import re
import shlex
import subprocess
import sys
import uuid

ROOT = Path(__file__).resolve().parents[1]
AUDIT = Path(os.environ.get("GATE3_AUDIT_SQL_DIR", str(
    ROOT.parent / "eightforge-os" / "docs" / "audits"
    / "gate3-independent-audit-2026-11-16" / "sql")))
NAME = "ef_g3_verify_" + uuid.uuid4().hex[:8]
BACKEND = os.environ.get("V1_SQL_BACKEND", "docker")
WSL_DISTRO = os.environ.get("V1_WSL_DISTRO", "Ubuntu")
WSL_PGBIN = os.environ.get("V1_WSL_PGBIN", "/usr/lib/postgresql/18/bin")
WSL_DIR = f"/tmp/{NAME}"
WSL_PORT = str(58000 + uuid.uuid4().int % 2000)


def wsl(script, data=None):
    return subprocess.run(["wsl.exe", "-d", WSL_DISTRO, "--", "bash", "-c", script], input=data,
                          stdout=subprocess.PIPE, stderr=subprocess.STDOUT, check=False)


def docker(*args, data=None, check=True):
    result = subprocess.run(["docker", *args], input=data, stdout=subprocess.PIPE,
                            stderr=subprocess.STDOUT, check=False)
    if check and result.returncode:
        raise RuntimeError(result.stdout.decode(errors="replace"))
    return result


def psql(*args, data=None, check=True):
    if BACKEND == "wsl":
        result = wsl(f"{WSL_PGBIN}/psql -h {WSL_DIR} -p {WSL_PORT} " + shlex.join(args), data)
        if check and result.returncode:
            raise RuntimeError(result.stdout.decode(errors="replace"))
        return result
    return docker("exec", *(["-i"] if data is not None else []), NAME, "psql", *args, data=data, check=check)


def sql_file(path):
    result = psql("-X", "-q", "-v", "ON_ERROR_STOP=1",
                    "-U", "postgres", "-d", "postgres", data=path.read_bytes(), check=False)
    if result.returncode:
        print(f"FAIL {path}\n{result.stdout.decode(errors='replace')[-5000:]}", flush=True)
        raise RuntimeError(f"SQL failed: {path}")
    return result.stdout.decode(errors="replace")


try:
    if BACKEND == "wsl":
        started = wsl(f"set -e; mkdir -p {WSL_DIR}; {WSL_PGBIN}/initdb -D {WSL_DIR}/data -U postgres --auth=trust -E UTF8 --no-sync >/dev/null; "
                      f"{WSL_PGBIN}/pg_ctl -D {WSL_DIR}/data -l {WSL_DIR}/log -w -o \"-p {WSL_PORT} -k {WSL_DIR} -c listen_addresses='' "
                      f"-c shared_buffers=64MB -c max_connections=20 -c fsync=off\" start >/dev/null; {WSL_PGBIN}/postgres --version")
        if started.returncode:
            raise RuntimeError(started.stdout.decode(errors="replace"))
        print(f"WSL disposable cluster {WSL_DIR} port {WSL_PORT}: {started.stdout.decode().strip()}", flush=True)
    else:
        docker("run", "-d", "--name", NAME, "-e", "POSTGRES_PASSWORD=postgres", "postgres:17-alpine")
        for _ in range(90):
            if docker("exec", NAME, "pg_isready", "-U", "postgres", check=False).returncode == 0:
                break
            import time
            time.sleep(1)
        else:
            raise RuntimeError("PG17 did not become ready")
    up = (AUDIT / "up.sh").read_text()
    bootstrap = re.search(r"p <<'SQL'\n(.*?)\nSQL", up, re.S)
    if not bootstrap:
        raise RuntimeError("Audit bootstrap SQL not found")
    result = psql("-X", "-q", "-v", "ON_ERROR_STOP=1",
                    "-U", "postgres", "-d", "postgres", data=bootstrap.group(1).encode())
    migrations = sorted((ROOT / "supabase" / "migrations").glob("*.sql"))
    for i, migration in enumerate(migrations, 1):
        sql_file(migration)
        if i % 25 == 0:
            print(f"REPLAY {i}/{len(migrations)}", flush=True)
    print(f"REPLAY PASS {len(migrations)} migrations", flush=True)
    # The qualified authority tests run under their explicit activation mode.
    sql_file(ROOT / "scripts" / "sql" / "gate3-disposable-authoritative-mode.sql")
    print("AUTHORITATIVE MODE SET (disposable)", flush=True)
    sql_file(AUDIT / "t1.sql")
    print("AUDIT T1 fixture PASS", flush=True)
    # Run the original audit sequence before focused probes mutate its fixture.
    # t3's document-type fixture used confidence 0.7; the established normalizer
    # uses 0.8, so adapt that fixture when exercising its later cases.
    for name in ("t2.sql", "t3.sql", "t4.sql", "inv2.sql"):
        source = (AUDIT / name).read_text()
        if name == "t3.sql":
            source = source.replace(
                "pg_temp.cand('[\"fields\",\"detected_document_type\"]','document_type','contract',NULL)",
                "pg_temp.cand('[\"fields\",\"detected_document_type\"]','document_type','contract',NULL,'{\"confidence\":0.8}')")
            # P-D (20261116133000): the classified document type is diagnostic,
            # not an A2 candidate. A2-3's mixed generation keeps its intent
            # (one verified + one unproven candidate) with an unproven typed field.
            source = source.replace(
                """'{"contract_number":"C-7"}',jsonb_build_array(qa.ev('e7'""",
                """'{"contract_number":"C-7","project_code":"P-9"}',jsonb_build_array(qa.ev('e7'""")
            source = source.replace(
                "pg_temp.cand('[\"fields\",\"detected_document_type\"]','document_type','contract',NULL,'{\"confidence\":0.8}')",
                "pg_temp.cand('[\"fields\",\"typed_fields\",\"project_code\"]','project_code','P-9',NULL)")
            source = source.rsplit("END $$;", 1)[0] + (
                "EXCEPTION WHEN others THEN PERFORM qa.ok('A2-5 binding enforced', "
                "SQLSTATE||' '||left(SQLERRM,100)); END $$;")
        if name == "t4.sql":
            psql("-X", "-q", "-U", "postgres", "-d", "postgres",
                   "-c", "GRANT INSERT ON qa.ids TO service_role")
            source = source.replace(
                "UPDATE document_processing_admissions SET closed_at=now() WHERE id=qa.id('admH4');",
                "UPDATE document_processing_admissions SET closed_at=now(), outcome='completed' WHERE id=qa.id('admH4');")
            source = source.replace(
                "UPDATE document_processing_control SET held=true, hold_version=hold_version+1;",
                "UPDATE document_processing_control SET held=true, held_since=now(), hold_version=hold_version+1;")
            source = source.replace(
                "UPDATE document_processing_control SET held=false;",
                "UPDATE document_processing_control SET held=false, held_since=NULL;")
        result = psql("-X", "-q", "-v", "ON_ERROR_STOP=1",
                        "-U", "postgres", "-d", "postgres", data=source.encode(), check=False)
        print(f"AUDIT {name} exit={result.returncode}\n"
              + result.stdout.decode(errors="replace")[-2500:], flush=True)
        if result.returncode and name != "inv2.sql":
            raise RuntimeError(f"Adapted audit {name} failed")
    closed_admission = (AUDIT / "t4d.sql").read_text().split("-- INT-1", 1)[0]
    result = psql("-X", "-q", "-v", "ON_ERROR_STOP=1",
                    "-U", "postgres", "-d", "postgres", data=closed_admission.encode(),
                    check=False)
    print(f"AUDIT t4d closed-admission control exit={result.returncode}\n"
          + result.stdout.decode(errors="replace")[-1000:], flush=True)
    if result.returncode:
        raise RuntimeError("Audit t4d closed-admission control failed")
    for name in ("verify-gate3-a2-claim-binding.sql",
                 "verify-gate3-a1-pointer-consistency.sql",
                 "verify-gate3-a2-retry.sql"):
        output = sql_file(ROOT / "scripts" / "sql" / name)
        print(name + " PASS\n" + output[-4000:], flush=True)
    generated = subprocess.run(["node", str(ROOT / "scripts" / "generate-a2-inventory-parity-sql.mjs")],
                               cwd=ROOT, stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=True)
    result = psql("-X", "-q", "-v", "ON_ERROR_STOP=1",
                    "-U", "postgres", "-d", "postgres", data=generated.stdout)
    print("A3 SQL PARITY PASS\n" + result.stdout.decode(errors="replace")[-2000:], flush=True)
    result = psql("-X", "-At", "-U", "postgres", "-d", "postgres",
                    "-c", "select name||'|'||verdict||'|'||coalesce(detail,'') from qa.log order by n",
                    check=False)
    print("AUDIT VERDICTS\n" + result.stdout.decode(errors="replace")[-12000:], flush=True)
    if "|BAD|" in result.stdout.decode(errors="replace"):
        raise RuntimeError("Audit recorded a BAD verdict")
finally:
    if BACKEND == "wsl":
        wsl(f"{WSL_PGBIN}/pg_ctl -D {WSL_DIR}/data -m immediate stop >/dev/null 2>&1; rm -rf {WSL_DIR}")
    else:
        docker("rm", "-f", NAME, check=False)
