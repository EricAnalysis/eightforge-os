"""V1 integration: replay this tree into a throwaway PG17 container and run SQL
qualification. Run from the repository root. Never opens a production or shared
connection; the container (prefix ef_v1_sql_) is always removed.

  python scripts/verify-v1-sql-disposable.py suites <suite.sql>...
      full replay, then each scripts/sql suite in order on the same database;
  python scripts/verify-v1-sql-disposable.py upgrade <last-pre-migration> <pre.sql> <post.sql>
      replay through <last-pre-migration> (a filename prefix), run pre, apply
      every later migration, run post.

V1_QUAL_MEMORY (default 1g) caps the container for memory-constrained hosts.
V1_SQL_BACKEND=wsl uses a throwaway PostgreSQL cluster inside WSL (distro
V1_WSL_DISTRO, default Ubuntu; binaries V1_WSL_PGBIN, default
/usr/lib/postgresql/18/bin) when Docker is unavailable: initdb in /tmp, a
private socket and port, removed afterwards. Never an existing cluster.
"""
from pathlib import Path
import os
import subprocess
import sys
import time
import uuid

ROOT = Path(__file__).resolve().parents[1]
BOOTSTRAP = ROOT / "scripts" / "sql" / "gate3-disposable-bootstrap.sql"
MEMORY = os.environ.get("V1_QUAL_MEMORY", "1g")
NAME = "ef_v1_sql_" + uuid.uuid4().hex[:8]
BACKEND = os.environ.get("V1_SQL_BACKEND", "docker")
WSL_DISTRO = os.environ.get("V1_WSL_DISTRO", "Ubuntu")
WSL_PGBIN = os.environ.get("V1_WSL_PGBIN", "/usr/lib/postgresql/18/bin")
WSL_DIR = f"/tmp/{NAME}"
WSL_PORT = str(56000 + uuid.uuid4().int % 2000)


def wsl(script, data=None):
    return subprocess.run(["wsl.exe", "-d", WSL_DISTRO, "--", "bash", "-c", script], input=data,
                          stdout=subprocess.PIPE, stderr=subprocess.STDOUT, check=False)


def docker(*args, data=None, check=True):
    result = subprocess.run(["docker", *args], input=data, stdout=subprocess.PIPE,
                            stderr=subprocess.STDOUT, check=False)
    if check and result.returncode:
        raise RuntimeError(result.stdout.decode(errors="replace"))
    return result


def psql(data):
    if BACKEND == "wsl":
        return wsl(f"{WSL_PGBIN}/psql -h {WSL_DIR} -p {WSL_PORT} -X -q -v ON_ERROR_STOP=1 -U postgres -d postgres", data)
    return docker("exec", "-i", NAME, "psql", "-X", "-q", "-v", "ON_ERROR_STOP=1",
                  "-U", "postgres", "-d", "postgres", data=data, check=False)


def start_server():
    if BACKEND == "wsl":
        r = wsl(f"set -e; mkdir -p {WSL_DIR}; {WSL_PGBIN}/initdb -D {WSL_DIR}/data -U postgres --auth=trust -E UTF8 --no-sync >/dev/null; "
                f"{WSL_PGBIN}/pg_ctl -D {WSL_DIR}/data -l {WSL_DIR}/log -w -o \"-p {WSL_PORT} -k {WSL_DIR} -c listen_addresses='' "
                f"-c shared_buffers=64MB -c max_connections=20 -c fsync=off\" start >/dev/null; "
                f"{WSL_PGBIN}/postgres --version")
        if r.returncode:
            raise RuntimeError(r.stdout.decode(errors="replace"))
        print(f"WSL disposable cluster {WSL_DIR} port {WSL_PORT}: {r.stdout.decode().strip()}", flush=True)
        return
    docker("run", "-d", "--name", NAME, "--memory", MEMORY, "--memory-swap", MEMORY,
           "-e", "POSTGRES_PASSWORD=postgres", "postgres:17-alpine",
           "-c", "shared_buffers=64MB", "-c", "max_connections=20")
    for _ in range(90):
        if docker("exec", NAME, "pg_isready", "-U", "postgres", check=False).returncode == 0:
            break
        time.sleep(1)
    else:
        raise RuntimeError("PG17 did not become ready")
    time.sleep(2)


def stop_server():
    if BACKEND == "wsl":
        wsl(f"{WSL_PGBIN}/pg_ctl -D {WSL_DIR}/data -m immediate stop >/dev/null 2>&1; rm -rf {WSL_DIR}")
        return
    docker("rm", "-f", NAME, check=False)


def sql_file(path):
    result = psql(path.read_bytes())
    out = result.stdout.decode(errors="replace")
    if result.returncode:
        print(f"FAIL {path.name}\n{out[-6000:]}", flush=True)
        raise RuntimeError(f"SQL failed: {path}")
    return out


def report(path, out):
    notices = [line for line in out.splitlines() if "NOTICE" in line]
    print(f"PASS {path.name} ({sum('=PASS' in n for n in notices)} PASS lines)", flush=True)
    print("\n".join(notices), flush=True)


def main():
    mode, args = sys.argv[1], sys.argv[2:]
    started = time.time()
    start_server()
    result = psql(BOOTSTRAP.read_bytes())
    if result.returncode:
        raise RuntimeError(result.stdout.decode(errors="replace"))
    migrations = sorted((ROOT / "supabase" / "migrations").glob("*.sql"))
    if mode == "suites":
        for migration in migrations:
            sql_file(migration)
        print(f"REPLAY PASS {len(migrations)} migrations (last {migrations[-1].name})", flush=True)
        for name in args:
            path = ROOT / "scripts" / "sql" / name
            report(path, sql_file(path))
    elif mode == "upgrade":
        cutoff, pre, post = args
        before = [m for m in migrations if m.name[:len(cutoff)] <= cutoff]
        after = migrations[len(before):]
        if not before or not after or before[-1].name[:len(cutoff)] != cutoff:
            raise RuntimeError(f"cutoff {cutoff} does not split the migrations")
        for migration in before:
            sql_file(migration)
        print(f"PRE-FIX REPLAY PASS {len(before)} migrations (last {before[-1].name})", flush=True)
        report(ROOT / "scripts" / "sql" / pre, sql_file(ROOT / "scripts" / "sql" / pre))
        for migration in after:
            sql_file(migration)
        print(f"UPGRADE APPLIED {len(after)} migration(s) -> {len(migrations)} total "
              f"(head {migrations[-1].name})", flush=True)
        report(ROOT / "scripts" / "sql" / post, sql_file(ROOT / "scripts" / "sql" / post))
        print("UPGRADE CONTROL PASS", flush=True)
    else:
        raise SystemExit(f"unknown mode {mode}")
    print(f"EXIT 0 after {int(time.time() - started)}s", flush=True)


try:
    main()
finally:
    stop_server()
