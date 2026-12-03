"""Disposable survey of feb1f42's ForgeWing read tools on the golden-contract replay,
in authoritative mode (as the replay leaves it) and in shadow mode (production default).
Zero provider calls. Containers and network always removed; no prune."""
from pathlib import Path
import os, re, secrets, subprocess, sys, time, urllib.request, uuid

ROOT = Path(sys.argv[1])          # exported feb1f42 tree
OUT = Path(sys.argv[2])           # new output dir
REPLAY = sys.argv[3]              # replay file name
FIELDS = sys.argv[4]              # comma-separated field keys
QUAL = ROOT / 'docs/audits/gate3-existing-project-cohort-2026-11-18/qualification'
S = uuid.uuid4().hex[:8]
NET, DB, REST = f'ef_fws_net_{S}', f'ef_fws_db_{S}', f'ef_fws_rest_{S}'


def docker(*a, data=None, check=True):
    r = subprocess.run(['docker', *a], input=data, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
    if check and r.returncode:
        raise RuntimeError(r.stdout.decode(errors='replace')[-6000:])
    return r


def psql(sql: bytes):
    r = docker('exec', '-i', DB, 'psql', '-X', '-q', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', 'postgres', data=sql, check=False)
    out = r.stdout.decode(errors='replace')
    if r.returncode:
        raise RuntimeError(out[-6000:])
    return out


def run_vitest(url, secret, out_file):
    env = {k: v for k, v in os.environ.items() if not k.startswith(('ANTHROPIC_', 'FORGEWING_', 'EIGHTFORGE_', 'SUPABASE_', 'NEXT_PUBLIC_SUPABASE'))}
    env.update({'SURVEY_URL': url, 'SURVEY_JWT_SECRET': secret, 'SURVEY_OUT': str(out_file), 'SURVEY_FIELDS': FIELDS,
                'NODE_OPTIONS': '--max-old-space-size=4096'})
    r = subprocess.run(['node', str(ROOT / 'node_modules/vitest/vitest.mjs'), 'run', 'lib/forgewingToolSurvey.postgrest.test.ts'],
                       cwd=ROOT, env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
    (OUT / (out_file.stem + '.log')).write_text(r.stdout.decode(errors='replace'), encoding='utf-8')
    if r.returncode or not out_file.exists():
        raise RuntimeError(r.stdout.decode(errors='replace')[-4000:])


try:
    OUT.mkdir(parents=True)
    pw, secret = secrets.token_hex(16), secrets.token_hex(32)
    docker('network', 'create', NET)
    docker('run', '-d', '--name', DB, '--network', NET, '--memory', '1g', '--memory-swap', '1g', '-e', 'POSTGRES_PASSWORD=postgres',
           'postgres:17-alpine', '-c', 'shared_buffers=64MB', '-c', 'max_connections=40')
    for _ in range(90):
        if docker('exec', DB, 'pg_isready', '-U', 'postgres', check=False).returncode == 0:
            break
        time.sleep(1)
    time.sleep(2)
    text = (ROOT / 'scripts/qualify-gate3-contract-rate-rows.sh').read_text(encoding='utf-8').replace('\r\n', '\n')
    boot = re.search(r'psql_db <<SQL\n(.*?)\nSQL\n', text, re.S).group(1)
    psql(boot.replace('\\$', '$').replace('${authenticator_password}', pw).encode())
    migs = sorted((ROOT / 'supabase/migrations').glob('*.sql'))
    for m in migs:
        psql(m.read_bytes().replace(b'\r\n', b'\n'))
    print(f'REPLAY {len(migs)} migrations, last {migs[-1].name}', flush=True)
    sql = (QUAL / REPLAY).read_bytes().replace(b'\r\n', b'\n').decode()
    assert sql.count('\nROLLBACK;') == 1 and sql.rstrip().endswith('ROLLBACK;')
    assert 'QUALIFY_DONE' in psql((sql.rstrip()[:-len('ROLLBACK;')] + 'COMMIT;\n').encode())
    psql(b"""INSERT INTO public.organizations(id, name) VALUES ('40000000-0000-4000-8000-000000000001', 'foreign org');
INSERT INTO public.projects(id, organization_id, name) VALUES ('40000000-0000-4000-8000-000000000301', '40000000-0000-4000-8000-000000000001', 'foreign project');
INSERT INTO public.documents(id, organization_id, project_id, name, storage_path, document_type)
  VALUES ('40000000-0000-4000-8000-000000000101', '40000000-0000-4000-8000-000000000001', '40000000-0000-4000-8000-000000000301', 'foreign doc', 'f/doc1', 'contract');""")
    print('LOADED', REPLAY, '+ foreign org fixture', flush=True)
    docker('run', '-d', '--name', REST, '--network', NET, '-p', '127.0.0.1::3000',
           '-e', f'PGRST_DB_URI=postgres://authenticator:{pw}@{DB}:5432/postgres', '-e', 'PGRST_DB_SCHEMAS=public',
           '-e', 'PGRST_DB_ANON_ROLE=anon', '-e', f'PGRST_JWT_SECRET={secret}', 'public.ecr.aws/supabase/postgrest:v14.7')
    port = docker('port', REST, '3000/tcp').stdout.decode().splitlines()[0].rsplit(':', 1)[1]
    url = f'http://127.0.0.1:{port}'
    for _ in range(60):
        try:
            urllib.request.urlopen(url + '/', timeout=2); break
        except Exception:
            time.sleep(1)
    print('MODE', psql(b"SELECT mode FROM extraction_authority_private.canonical_authority_mode;").strip(), flush=True)
    run_vitest(url, secret, OUT / 'authoritative.json')
    psql(b"UPDATE extraction_authority_private.canonical_authority_mode SET mode = 'shadow', reason = 'survey: production default';")
    run_vitest(url, secret, OUT / 'shadow.json')
    print('SURVEY PASS', flush=True)
finally:
    for n in (REST, DB):
        docker('rm', '-f', n, check=False)
    docker('network', 'rm', NET, check=False)
