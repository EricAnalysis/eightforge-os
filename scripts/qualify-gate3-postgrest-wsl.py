"""WSL runner for scripts/qualify-gate3-contract-rate-rows.sh (Docker-free).

Runs the committed PostgREST harness unchanged in substance: the same SQL blocks
(bootstrap, fixtures, Processing Hold, shadow) and the same vitest stages in the
same order, read from the harness itself, so the Docker and WSL paths cannot
drift. Differences: a throwaway PostgreSQL cluster inside WSL (initdb in /tmp,
loopback TCP on a random port, removed afterwards; never an existing cluster)
and the official PostgREST v14.7 static Linux binary instead of the container.

  V1_POSTGREST_TARBALL=<path to postgrest-v14.7-linux-static-x86-64.tar.xz> \\
    python scripts/qualify-gate3-postgrest-wsl.py

The tarball is refused unless its SHA-256 equals the digest GitHub publishes for
the official release asset (gh api repos/PostgREST/postgrest/releases/tags/v14.7).
Run from the repository root. V1_WSL_DISTRO (default Ubuntu) and V1_WSL_PGBIN
(default /usr/lib/postgresql/18/bin) as in scripts/verify-v1-sql-disposable.py.
"""
from pathlib import Path
import hashlib
import os
import re
import secrets
import subprocess
import sys
import tempfile
import time
import urllib.request
import uuid

ROOT = Path(__file__).resolve().parents[1]
HARNESS = ROOT / "scripts" / "qualify-gate3-contract-rate-rows.sh"
OFFICIAL_SHA256 = "3fb8d83b10b964d0258cf47d3b1775d8c38e4b8fae791f9efb0e7550973c6960"  # v14.7 linux-static-x86-64
DISTRO = os.environ.get("V1_WSL_DISTRO", "Ubuntu")
PGBIN = os.environ.get("V1_WSL_PGBIN", "/usr/lib/postgresql/18/bin")
NAME = "ef_pgrst_" + uuid.uuid4().hex[:8]
WORK = f"/tmp/{NAME}"
DB_PORT = str(57000 + uuid.uuid4().int % 1500)
REST_PORT = str(58600 + uuid.uuid4().int % 1300)


def wsl(script, data=None, check=True):
    result = subprocess.run(["wsl.exe", "-d", DISTRO, "--", "bash", "-c", script], input=data,
                            stdout=subprocess.PIPE, stderr=subprocess.STDOUT, check=False)
    if check and result.returncode:
        raise RuntimeError(result.stdout.decode(errors="replace")[-4000:])
    return result


def psql(sql):
    return wsl(f"{PGBIN}/psql -h 127.0.0.1 -p {DB_PORT} -X -q -v ON_ERROR_STOP=1 -U postgres -d postgres", sql.encode())


def to_wsl_path(path: Path) -> str:
    resolved = str(path.resolve())
    return "/mnt/" + resolved[0].lower() + resolved[2:].replace("\\", "/")


def parse_harness():
    text = HARNESS.read_text(encoding="utf-8").replace("\r\n", "\n")
    replay_at = text.index("mapfile -t migrations")
    events = []
    for m in re.finditer(r"psql_db <<('?)SQL'?\n(.*?)\nSQL\n", text, re.S):
        body = m.group(2)
        if not m.group(1):
            # An unquoted heredoc: bash unescapes \$ (the harness only uses \$\$ and ${var} there).
            if re.search(r"\$\(|`", body):
                raise RuntimeError("harness layout changed: command substitution inside an unquoted heredoc")
            body = body.replace("\\$", "$")
        events.append((m.start(), "sql", body))
    for m in re.finditer(r"npx vitest run ([^\n]+?) --reporter", text):
        mode = re.findall(r"RATE_ROWS_E2E_MODE=(\w+)", text[:m.start()])[-1]
        admission = "RATE_ROWS_E2E_ADMISSION" in text[text.rfind("RATE_ROWS_E2E_URL", 0, m.start()):m.start()]
        events.append((m.start(), "vitest", (mode, m.group(1).split(), admission)))
    events.sort(key=lambda e: e[0])
    bootstrap = [e for e in events if e[0] < replay_at]
    rest = [e for e in events if e[0] > replay_at]
    if len(bootstrap) != 1 or bootstrap[0][1] != "sql":
        raise RuntimeError("harness layout changed: expected one bootstrap block before the replay")
    return bootstrap[0][2], rest


def main():
    tarball = Path(os.environ.get("V1_POSTGREST_TARBALL", ""))
    if not tarball.is_file():
        sys.exit("V1_POSTGREST_TARBALL must name the official postgrest-v14.7-linux-static-x86-64.tar.xz")
    digest = hashlib.sha256(tarball.read_bytes()).hexdigest()
    if digest != OFFICIAL_SHA256:
        sys.exit(f"PostgREST tarball digest {digest} is not the official v14.7 release asset; refusing to run it")
    print(f"PostgREST tarball verified: sha256 {digest} (official v14.7 linux-static-x86-64)", flush=True)

    bootstrap, steps = parse_harness()
    password = secrets.token_hex(16)
    jwt_secret = secrets.token_hex(32)
    rest = None
    log_dir = Path(os.environ.get("V1_POSTGREST_LOG_DIR", tempfile.gettempdir()))
    # The server gets its own log; every vitest stage is captured whole and
    # appended to the test log, so no child process shares a file offset.
    server_log = open(log_dir / f"{NAME}-postgrest-server.log", "w", encoding="utf-8")
    log = open(log_dir / f"{NAME}-postgrest-vitest.log", "w", encoding="utf-8")
    passed = True
    try:
        wsl(f"set -e; mkdir -p {WORK}/bin; tar -xJf '{to_wsl_path(tarball)}' -C {WORK}/bin; "
            f"{PGBIN}/initdb -D {WORK}/data -U postgres --auth=trust -E UTF8 --no-sync >/dev/null; "
            f"{PGBIN}/pg_ctl -D {WORK}/data -l {WORK}/pg.log -w -o \"-p {DB_PORT} -k {WORK} -c listen_addresses=127.0.0.1 "
            f"-c shared_buffers=64MB -c max_connections=40 -c fsync=off\" start >/dev/null")
        version = wsl(f"{PGBIN}/postgres --version; {WORK}/bin/postgrest --version").stdout.decode().strip()
        print(f"WSL disposable cluster {WORK} port {DB_PORT}: {version}", flush=True)

        psql(bootstrap.replace("${authenticator_password}", password))
        migrations = sorted((ROOT / "supabase" / "migrations").glob("*.sql"))
        for migration in migrations:
            result = psql(migration.read_text(encoding="utf-8").replace("\r\n", "\n"))
            if result.returncode:
                raise RuntimeError(f"FRESH REPLAY: FAILED AT {migration.name}")
        print(f"FRESH REPLAY: PASS ({len(migrations)} migrations, last {migrations[-1].name})", flush=True)

        env = (f"PGRST_DB_URI='postgres://authenticator:{password}@127.0.0.1:{DB_PORT}/postgres' "
               f"PGRST_DB_SCHEMAS=public PGRST_DB_ANON_ROLE=anon PGRST_JWT_SECRET={jwt_secret} "
               f"PGRST_SERVER_HOST=127.0.0.1 PGRST_SERVER_PORT={REST_PORT}")
        rest = subprocess.Popen(["wsl.exe", "-d", DISTRO, "--", "bash", "-c", f"exec env {env} {WORK}/bin/postgrest"],
                                stdout=server_log, stderr=subprocess.STDOUT)
        url = f"http://127.0.0.1:{REST_PORT}"
        for _ in range(100):
            try:
                with urllib.request.urlopen(url + "/", timeout=2):
                    break
            except OSError:
                if rest.poll() is not None:
                    raise RuntimeError("PostgREST exited before becoming healthy")
                time.sleep(0.3)
        else:
            raise RuntimeError("PostgREST did not become healthy")

        admission = str(uuid.uuid4())
        for _, kind, payload in steps:
            if kind == "sql":
                psql(payload.replace("${admission}", admission))
                continue
            mode, files, needs_admission = payload
            test_env = dict(os.environ, RATE_ROWS_E2E_URL=url, RATE_ROWS_E2E_JWT_SECRET=jwt_secret, RATE_ROWS_E2E_MODE=mode)
            if needs_admission:
                test_env["RATE_ROWS_E2E_ADMISSION"] = admission
            result = subprocess.run(["node", "node_modules/vitest/vitest.mjs", "run", *files, "--reporter=verbose",
                                     "--testTimeout=120000", "--maxWorkers=1"], cwd=ROOT, env=test_env,
                                    stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
            output = re.sub(r"\x1b\[[0-9;]*m", "", result.stdout.decode(errors="replace"))
            log.write(f"== {mode}: {' '.join(files)} (exit {result.returncode})\n{output}\n")
            log.flush()
            counts = re.findall(r"^\s*Tests\s+(.+)$", output, re.M)
            ran = re.search(r"(\d+) passed", counts[-1]) if counts else None
            # A stage passes only if vitest exited 0 AND at least one test ran in it.
            ok = result.returncode == 0 and ran is not None and int(ran.group(1)) > 0
            passed &= ok
            print(f"{'PASS' if ok else 'FAIL'} {mode}: {' '.join(files)} [{counts[-1].strip() if counts else 'no summary'}]",
                  flush=True)
    finally:
        if rest is not None:
            wsl(f"pkill -f '{WORK}/bin/postgrest' || true", check=False)
            try:
                rest.wait(timeout=15)
            except subprocess.TimeoutExpired:
                rest.kill()
        wsl(f"{PGBIN}/pg_ctl -D {WORK}/data -m immediate stop >/dev/null 2>&1; rm -rf -- '{WORK}'", check=False)
        log.close()
        server_log.close()
    print(f"Logs: {log.name} ; {server_log.name}", flush=True)
    print("GATE3 POSTGREST (WSL): " + ("PASS" if passed else "FAIL"), flush=True)
    sys.exit(0 if passed else 1)


if __name__ == "__main__":
    main()
