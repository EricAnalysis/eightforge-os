"""Extraction correction end-to-end qualification runner (Claude, 2026-12-01). DISPOSABLE only.

Reuses the committed WSL PostgREST runner (scripts/qualify-gate3-postgrest-wsl.py)
for the cluster, the harness bootstrap, the full migration replay and PostgREST,
then seeds ONE organization, actor, project and contract document row (no
extraction, no source artifact, no correction: those are written by the test
through the production path) and runs
lib/server/extractionCorrectionReprocess.postgrest.test.ts against it.

  V1_POSTGREST_TARBALL=<official postgrest v14.7 tarball> python <this file> <log path>
Run from the repository root. Nothing outside the throwaway /tmp cluster is touched.
"""
import importlib.util
import os
import re
import secrets
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

ROOT = Path.cwd()
spec = importlib.util.spec_from_file_location("pgrst", ROOT / "scripts" / "qualify-gate3-postgrest-wsl.py")
pgrst = importlib.util.module_from_spec(spec)
spec.loader.exec_module(pgrst)

SEED = """
UPDATE extraction_authority_private.canonical_authority_mode SET mode = 'authoritative', reason = 'disposable extraction correction e2e';
INSERT INTO public.organizations(id, name) VALUES ('ec000000-0000-4000-8000-000000000001', 'extraction correction e2e');
INSERT INTO auth.users(id) VALUES ('ec000000-0000-4000-8000-000000000099');
INSERT INTO public.user_profiles(id, organization_id, role)
  VALUES ('ec000000-0000-4000-8000-000000000099', 'ec000000-0000-4000-8000-000000000001', 'member');
INSERT INTO public.projects(id, organization_id, name)
  VALUES ('ec000000-0000-4000-8000-000000000301', 'ec000000-0000-4000-8000-000000000001', 'extraction correction e2e');
INSERT INTO public.documents(id, organization_id, project_id, name, title, storage_path, document_type)
  VALUES ('ec000000-0000-4000-8000-000000000101', 'ec000000-0000-4000-8000-000000000001',
    'ec000000-0000-4000-8000-000000000301', '01-master-services-agreement.pdf', 'Master services agreement',
    'ecr/msa.pdf', 'contract');
"""
TEST = "lib/server/extractionCorrectionReprocess.postgrest.test.ts"


def main():
    log_path = Path(sys.argv[1])
    tarball = Path(os.environ.get("V1_POSTGREST_TARBALL", ""))
    if not tarball.is_file():
        sys.exit("V1_POSTGREST_TARBALL must name the official PostgREST v14.7 tarball")
    import hashlib
    if hashlib.sha256(tarball.read_bytes()).hexdigest() != pgrst.OFFICIAL_SHA256:
        sys.exit("PostgREST tarball is not the official v14.7 asset")
    bootstrap, _ = pgrst.parse_harness()
    password, jwt_secret = secrets.token_hex(16), secrets.token_hex(32)
    work, pgbin, db_port, rest_port = pgrst.WORK, pgrst.PGBIN, pgrst.DB_PORT, pgrst.REST_PORT
    rest = None
    ok = False
    with open(log_path, "w", encoding="utf-8") as log:
        def out(line):
            print(line, flush=True)
            log.write(line + "\n")
            log.flush()
        try:
            pgrst.wsl(f"set -e; mkdir -p {work}/bin; tar -xJf '{pgrst.to_wsl_path(tarball)}' -C {work}/bin; "
                      f"{pgbin}/initdb -D {work}/data -U postgres --auth=trust -E UTF8 --no-sync >/dev/null; "
                      f"{pgbin}/pg_ctl -D {work}/data -l {work}/pg.log -w -o \"-p {db_port} -k {work} -c listen_addresses=127.0.0.1 "
                      f"-c shared_buffers=64MB -c max_connections=40 -c fsync=off\" start >/dev/null")
            out("WSL disposable cluster " + work + " " + pgrst.wsl(f"{pgbin}/postgres --version").stdout.decode().strip())
            pgrst.psql(bootstrap.replace("${authenticator_password}", password))
            migrations = sorted((ROOT / "supabase" / "migrations").glob("*.sql"))
            for migration in migrations:
                if pgrst.psql(migration.read_text(encoding="utf-8").replace("\r\n", "\n")).returncode:
                    raise RuntimeError(f"FRESH REPLAY: FAILED AT {migration.name}")
            out(f"FRESH REPLAY: PASS ({len(migrations)} migrations, last {migrations[-1].name})")
            pgrst.psql(SEED)
            out("SEED: organization, actor, project, contract document row (no extraction, artifact or correction)")
            env = (f"PGRST_DB_URI='postgres://authenticator:{password}@127.0.0.1:{db_port}/postgres' "
                   f"PGRST_DB_SCHEMAS=public PGRST_DB_ANON_ROLE=anon PGRST_JWT_SECRET={jwt_secret} "
                   f"PGRST_SERVER_HOST=127.0.0.1 PGRST_SERVER_PORT={rest_port}")
            rest = subprocess.Popen(["wsl.exe", "-d", pgrst.DISTRO, "--", "bash", "-c", f"exec env {env} {work}/bin/postgrest"],
                                    stdout=subprocess.DEVNULL, stderr=subprocess.STDOUT)
            url = f"http://127.0.0.1:{rest_port}"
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
            test_env = dict(os.environ, ECR_E2E_URL=url, ECR_E2E_JWT_SECRET=jwt_secret)
            result = subprocess.run(["node", "node_modules/vitest/vitest.mjs", "run", TEST, "--reporter=verbose",
                                     "--testTimeout=180000", "--maxWorkers=1"], cwd=ROOT, env=test_env,
                                    stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
            output = re.sub(r"\x1b\[[0-9;]*m", "", result.stdout.decode(errors="replace"))
            log.write(output + "\n")
            counts = re.findall(r"^\s*Tests\s+(.+)$", output, re.M)
            ran = re.search(r"(\d+) passed", counts[-1]) if counts else None
            ok = result.returncode == 0 and ran is not None and int(ran.group(1)) > 0
            out(f"{'PASS' if ok else 'FAIL'} {TEST} [{counts[-1].strip() if counts else 'no summary'}]")
        finally:
            if rest is not None:
                pgrst.wsl(f"pkill -f '{work}/bin/postgrest' || true", check=False)
                try:
                    rest.wait(timeout=15)
                except subprocess.TimeoutExpired:
                    rest.kill()
            pgrst.wsl(f"{pgbin}/pg_ctl -D {work}/data -m immediate stop >/dev/null 2>&1; rm -rf -- '{work}'", check=False)
        out("EXTRACTION CORRECTION E2E (WSL): " + ("PASS" if ok else "FAIL"))
    sys.exit(0 if ok else 1)


if __name__ == "__main__":
    main()
