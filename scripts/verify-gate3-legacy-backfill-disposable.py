"""Replay this tree into a throwaway PG17 container and run the Gate 3 shadow
isolation and LEG-2/LEG-3 checks. Run from the repository root. This never
opens a production connection; the container is always removed.
"""
from pathlib import Path
import os
import re
import subprocess
import sys
import time
import uuid

ROOT = Path(__file__).resolve().parents[1]
AUDIT = Path(os.environ.get("GATE3_AUDIT_SQL_DIR", str(
    ROOT.parent / "eightforge-os" / "docs" / "audits"
    / "gate3-independent-audit-2026-11-16" / "sql")))
NAME = "ef_g3_leg_" + uuid.uuid4().hex[:8]


def docker(*args, data=None, check=True):
    result = subprocess.run(["docker", *args], input=data, stdout=subprocess.PIPE,
                            stderr=subprocess.STDOUT, check=False)
    if check and result.returncode:
        raise RuntimeError(result.stdout.decode(errors="replace"))
    return result


def psql(data):
    return docker("exec", "-i", NAME, "psql", "-X", "-q", "-v", "ON_ERROR_STOP=1",
                  "-U", "postgres", "-d", "postgres", data=data, check=False)


def sql_file(path):
    result = psql(path.read_bytes())
    out = result.stdout.decode(errors="replace")
    if result.returncode:
        print(f"FAIL {path.name}\n{out[-6000:]}", flush=True)
        raise RuntimeError(f"SQL failed: {path}")
    return out


try:
    docker("run", "-d", "--name", NAME, "-e", "POSTGRES_PASSWORD=postgres", "postgres:17-alpine")
    for _ in range(90):
        if docker("exec", NAME, "pg_isready", "-U", "postgres", check=False).returncode == 0:
            break
        time.sleep(1)
    else:
        raise RuntimeError("PG17 did not become ready")
    time.sleep(2)
    bootstrap = re.search(r"p <<'SQL'\n(.*?)\nSQL", (AUDIT / "up.sh").read_text(), re.S)
    if not bootstrap:
        raise RuntimeError("Audit bootstrap SQL not found")
    result = psql(bootstrap.group(1).encode())
    if result.returncode:
        raise RuntimeError(result.stdout.decode(errors="replace"))
    migrations = sorted((ROOT / "supabase" / "migrations").glob("*.sql"))
    for migration in migrations:
        sql_file(migration)
    print(f"REPLAY PASS {len(migrations)} migrations (last {migrations[-1].name})", flush=True)
    names = sys.argv[1:] or ["verify-gate3-shadow-isolation.sql", "verify-gate3-legacy-backfill.sql"]
    for name in names:
        out = sql_file(ROOT / "scripts" / "sql" / name)
        notices = [line for line in out.splitlines() if "NOTICE" in line]
        print(f"{name} PASS ({sum('=PASS' in n for n in notices)} PASS lines)", flush=True)
        print("\n".join(notices), flush=True)
finally:
    docker("rm", "-f", NAME, check=False)
