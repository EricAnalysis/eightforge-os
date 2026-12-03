#!/usr/bin/env bash
# Gate 3 contract rate rows, invoice claim proofs and the P-C governed reader, end to end through the real authoritative path:
# disposable PostgreSQL 17 + PostgREST 14.7, every migration replayed, then
# lib/server/contractRateRows.postgrest.test.ts in authoritative mode and in
# shadow mode. Disposable only: nothing here touches any shared database.
set -Eeuo pipefail
# auth.uid()/auth.role() follow hosted Supabase: PostgREST 14 sets only
# request.jwt.claims, so the legacy per-claim GUCs alone would never match.

suffix="$$"
network="ef-rr-net-${suffix}"
db="ef-rr-db-${suffix}"
rest="ef-rr-rest-${suffix}"
jwt_secret="$(node -e "process.stdout.write(require('crypto').randomBytes(32).toString('hex'))")"
authenticator_password="$(node -e "process.stdout.write(require('crypto').randomBytes(16).toString('hex'))")"
work="$(mktemp -d)"
cleanup() {
  docker rm -f "${rest}" "${db}" >/dev/null 2>&1 || true
  docker network rm "${network}" >/dev/null 2>&1 || true
  case "${work}" in */tmp.*) rm -rf -- "${work}" ;; esac
}
trap cleanup EXIT
psql_db() { docker exec -i "${db}" psql -X -q -v ON_ERROR_STOP=1 -U postgres -d postgres; }

docker network create "${network}" >/dev/null
docker run -d --name "${db}" --network "${network}" -e POSTGRES_PASSWORD=postgres postgres:17-alpine >/dev/null
for _ in $(seq 1 60); do docker exec "${db}" pg_isready -U postgres >/dev/null 2>&1 && break; sleep 1; done
sleep 2

psql_db <<SQL
CREATE SCHEMA IF NOT EXISTS extensions;
CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;
CREATE SCHEMA IF NOT EXISTS auth;
CREATE TABLE IF NOT EXISTS auth.users (id uuid PRIMARY KEY, email text);
CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE
AS \$\$ SELECT coalesce(nullif(current_setting('request.jwt.claim.sub', true), ''),
  (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub'))::uuid \$\$;
CREATE OR REPLACE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE
AS \$\$ SELECT coalesce(nullif(current_setting('request.jwt.claim.role', true), ''),
  (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role')) \$\$;
CREATE OR REPLACE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE
AS \$\$ SELECT coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb \$\$;
DO \$\$ BEGIN CREATE ROLE authenticated NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END \$\$;
DO \$\$ BEGIN CREATE ROLE anon NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END \$\$;
DO \$\$ BEGIN CREATE ROLE service_role NOLOGIN BYPASSRLS; EXCEPTION WHEN duplicate_object THEN ALTER ROLE service_role BYPASSRLS; END \$\$;
DO \$\$ BEGIN CREATE ROLE extraction_rls_test_role NOLOGIN NOBYPASSRLS; EXCEPTION WHEN duplicate_object THEN NULL; END \$\$;
GRANT authenticated TO extraction_rls_test_role;
CREATE ROLE authenticator LOGIN NOINHERIT PASSWORD '${authenticator_password}';
GRANT anon, authenticated, service_role TO authenticator;
GRANT USAGE ON SCHEMA auth TO authenticated, anon, service_role;
GRANT EXECUTE ON FUNCTION auth.uid(), auth.role(), auth.jwt() TO authenticated, anon, service_role;
GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON FUNCTIONS TO anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON SEQUENCES TO anon, authenticated, service_role;
CREATE SCHEMA storage;
CREATE TABLE storage.objects (id uuid PRIMARY KEY, bucket_id text NOT NULL, name text NOT NULL);
ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
GRANT USAGE ON SCHEMA storage TO anon, authenticated, service_role;
GRANT SELECT,INSERT,UPDATE,DELETE ON storage.objects TO anon,authenticated,service_role;
SQL

mapfile -t migrations < <(find supabase/migrations -maxdepth 1 -type f -name '*.sql' | sort)
for migration in "${migrations[@]}"; do
  LC_ALL=C perl -0777 -pe 's/\r\n/\n/g' "${migration}" > "${work}/m.sql"
  if ! psql_db < "${work}/m.sql" > "${work}/replay.log" 2>&1; then
    echo "FRESH REPLAY: FAILED AT ${migration}"; tail -40 "${work}/replay.log"; exit 1
  fi
done
echo "FRESH REPLAY: PASS (${#migrations[@]} migrations)"

# Fixture rows (owner SQL), then the DISPOSABLE authoritative mode.
psql_db <<'SQL'
INSERT INTO public.organizations(id, name) VALUES ('e2e00000-0000-4000-8000-000000000001', 'rate rows e2e');
INSERT INTO public.documents(id, organization_id, name, storage_path, document_type)
  SELECT ('e2e00000-0000-4000-8000-0000000001' || lpad(n::text, 2, '0'))::uuid, 'e2e00000-0000-4000-8000-000000000001',
    'doc ' || n, 'e2e/' || n, CASE WHEN n > 10 THEN 'invoice' ELSE 'contract' END FROM generate_series(1, 14) n;
INSERT INTO public.extraction_source_artifacts(id, organization_id, source_document_id, source_sha256,
    storage_object_version, media_type_sniffed, byte_length, storage_bucket, storage_path)
  SELECT ('e2e00000-0000-4000-8000-0000000002' || lpad(n::text, 2, '0'))::uuid, 'e2e00000-0000-4000-8000-000000000001',
    ('e2e00000-0000-4000-8000-0000000001' || lpad(n::text, 2, '0'))::uuid, repeat('a', 64), 'v1', 'application/pdf', 1,
    'documents', 'e2e/' || n FROM generate_series(1, 14) n;
-- Gate 3 P-C governed reader fixture: distinct source bytes per document (18
-- repeats 15), four projects, one in a second organization.
INSERT INTO public.organizations(id, name) VALUES ('e2e00000-0000-4000-8000-000000000002', 'P-C foreign org');
INSERT INTO public.projects(id, organization_id, name) VALUES
  ('e2e00000-0000-4000-8000-000000000301', 'e2e00000-0000-4000-8000-000000000001', 'P-C facts'),
  ('e2e00000-0000-4000-8000-000000000302', 'e2e00000-0000-4000-8000-000000000001', 'P-C partial rates'),
  ('e2e00000-0000-4000-8000-000000000303', 'e2e00000-0000-4000-8000-000000000001', 'P-C governing rates'),
  ('e2e00000-0000-4000-8000-000000000304', 'e2e00000-0000-4000-8000-000000000002', 'P-C foreign');
UPDATE public.documents SET project_id = 'e2e00000-0000-4000-8000-000000000302' WHERE id = 'e2e00000-0000-4000-8000-000000000105';
UPDATE public.documents SET project_id = 'e2e00000-0000-4000-8000-000000000303' WHERE id = 'e2e00000-0000-4000-8000-000000000101';
INSERT INTO public.documents(id, organization_id, project_id, name, storage_path, document_type, created_at)
  SELECT ('e2e00000-0000-4000-8000-0000000001' || n)::uuid,
    CASE WHEN n = 19 THEN 'e2e00000-0000-4000-8000-000000000002' ELSE 'e2e00000-0000-4000-8000-000000000001' END::uuid,
    CASE WHEN n = 19 THEN 'e2e00000-0000-4000-8000-000000000304' ELSE 'e2e00000-0000-4000-8000-000000000301' END::uuid,
    'doc ' || n, 'e2e/' || n, 'invoice', now() + n * interval '1 second' FROM generate_series(15, 19) n;
INSERT INTO public.extraction_source_artifacts(id, organization_id, source_document_id, source_sha256,
    storage_object_version, media_type_sniffed, byte_length, storage_bucket, storage_path)
  SELECT ('e2e00000-0000-4000-8000-0000000002' || n)::uuid,
    CASE WHEN n = 19 THEN 'e2e00000-0000-4000-8000-000000000002' ELSE 'e2e00000-0000-4000-8000-000000000001' END::uuid,
    ('e2e00000-0000-4000-8000-0000000001' || n)::uuid, lpad(to_hex(CASE WHEN n = 18 THEN 15 ELSE n END), 64, '0'),
    'v1', 'application/pdf', 1, 'documents', 'e2e/' || n FROM generate_series(15, 19) n;
-- V1 authority mutations fixture (lib/server/authorityMutations.postgrest.test.ts):
-- a third organization only, so no other suite's exact sets change. Actor 98,
-- project 305, contracts 20 and 21 with distinct source bytes, unpublished.
INSERT INTO public.organizations(id, name) VALUES ('e2e00000-0000-4000-8000-000000000003', 'authority mutations org');
INSERT INTO auth.users(id) VALUES ('e2e00000-0000-4000-8000-000000000098');
INSERT INTO public.user_profiles(id, organization_id, role)
  VALUES ('e2e00000-0000-4000-8000-000000000098', 'e2e00000-0000-4000-8000-000000000003', 'member');
INSERT INTO public.projects(id, organization_id, name)
  VALUES ('e2e00000-0000-4000-8000-000000000305', 'e2e00000-0000-4000-8000-000000000003', 'authority mutations');
INSERT INTO public.documents(id, organization_id, project_id, name, storage_path, document_type)
  SELECT ('e2e00000-0000-4000-8000-0000000001' || n)::uuid, 'e2e00000-0000-4000-8000-000000000003',
    'e2e00000-0000-4000-8000-000000000305', 'doc ' || n, 'e2e/' || n, 'contract' FROM generate_series(20, 21) n;
INSERT INTO public.extraction_source_artifacts(organization_id, source_document_id, source_sha256,
    storage_object_version, media_type_sniffed, byte_length, storage_bucket, storage_path)
  SELECT 'e2e00000-0000-4000-8000-000000000003', ('e2e00000-0000-4000-8000-0000000001' || n)::uuid,
    repeat(CASE WHEN n = 20 THEN '7' ELSE '8' END, 64), 'v1', 'application/pdf', 1, 'documents', 'e2e/' || n
  FROM generate_series(20, 21) n;
-- V1 operator authority integrity (lib/server/factCorrectionRoute.postgrest.test.ts):
-- a fourth organization only. Actor 97, project 306, contracts 30 and 31 with
-- distinct source bytes, unpublished (the route reads the document's machine
-- fact history before it writes; fact rows are publication-bound, so it is empty).
INSERT INTO public.organizations(id, name) VALUES ('e2e00000-0000-4000-8000-000000000004', 'correction route org');
INSERT INTO auth.users(id) VALUES ('e2e00000-0000-4000-8000-000000000097');
INSERT INTO public.user_profiles(id, organization_id, role)
  VALUES ('e2e00000-0000-4000-8000-000000000097', 'e2e00000-0000-4000-8000-000000000004', 'member');
INSERT INTO public.projects(id, organization_id, name)
  VALUES ('e2e00000-0000-4000-8000-000000000306', 'e2e00000-0000-4000-8000-000000000004', 'correction route');
INSERT INTO public.documents(id, organization_id, project_id, name, storage_path, document_type)
  SELECT ('e2e00000-0000-4000-8000-0000000001' || n)::uuid, 'e2e00000-0000-4000-8000-000000000004',
    'e2e00000-0000-4000-8000-000000000306', 'doc ' || n, 'e2e/' || n, 'contract' FROM generate_series(30, 31) n;
INSERT INTO public.extraction_source_artifacts(organization_id, source_document_id, source_sha256,
    storage_object_version, media_type_sniffed, byte_length, storage_bucket, storage_path)
  SELECT 'e2e00000-0000-4000-8000-000000000004', ('e2e00000-0000-4000-8000-0000000001' || n)::uuid,
    repeat(CASE WHEN n = 30 THEN '5' ELSE '6' END, 64), 'v1', 'application/pdf', 1, 'documents', 'e2e/' || n
  FROM generate_series(30, 31) n;
UPDATE extraction_authority_private.canonical_authority_mode SET mode = 'authoritative', reason = 'disposable rate-row e2e';
SQL

docker run -d --name "${rest}" --network "${network}" -p 127.0.0.1::3000 \
  -e PGRST_DB_URI="postgres://authenticator:${authenticator_password}@${db}:5432/postgres" \
  -e PGRST_DB_SCHEMAS=public -e PGRST_DB_ANON_ROLE=anon \
  -e PGRST_JWT_SECRET="${jwt_secret}" public.ecr.aws/supabase/postgrest:v14.7 >/dev/null
port="$(docker port "${rest}" 3000/tcp | head -1 | sed 's/.*://')"
url="http://127.0.0.1:${port}"
for _ in $(seq 1 60); do curl -fsS "${url}/" >/dev/null 2>&1 && break; sleep 1; done

RATE_ROWS_E2E_URL="${url}" RATE_ROWS_E2E_JWT_SECRET="${jwt_secret}" RATE_ROWS_E2E_MODE=authoritative \
  npx vitest run lib/server/contractRateRows.postgrest.test.ts lib/server/invoiceClaimProofs.postgrest.test.ts --reporter verbose --testTimeout=120000
# P-C reads what the suites above published, so it runs after them.
RATE_ROWS_E2E_URL="${url}" RATE_ROWS_E2E_JWT_SECRET="${jwt_secret}" RATE_ROWS_E2E_MODE=authoritative \
  npx vitest run lib/server/governedScopedFactRead.postgrest.test.ts --reporter verbose --testTimeout=120000
# V1 atomic, source-bound authority mutations (authoritative phase).
RATE_ROWS_E2E_URL="${url}" RATE_ROWS_E2E_JWT_SECRET="${jwt_secret}" RATE_ROWS_E2E_MODE=authoritative   npx vitest run lib/server/authorityMutations.postgrest.test.ts lib/server/factCorrectionRoute.postgrest.test.ts lib/server/approvalActions.postgrest.test.ts --reporter verbose --testTimeout=120000

# Processing Hold: held, with one admission for the hold document (document 9).
admission="$(node -e "process.stdout.write(require('crypto').randomUUID())")"
psql_db <<SQL
UPDATE public.document_processing_control SET held = true, held_since = now(), hold_version = hold_version + 1;
INSERT INTO public.document_processing_admissions(id, entry_point, organization_id, document_id, admitted_hold_version,
    admitted_at, lease_expires_at)
  VALUES ('${admission}', 'documents_process', 'e2e00000-0000-4000-8000-000000000001',
    'e2e00000-0000-4000-8000-000000000109', (SELECT hold_version FROM public.document_processing_control), now(), now() + interval '10 min');
SQL
RATE_ROWS_E2E_URL="${url}" RATE_ROWS_E2E_JWT_SECRET="${jwt_secret}" RATE_ROWS_E2E_MODE=hold RATE_ROWS_E2E_ADMISSION="${admission}"   npx vitest run lib/server/contractRateRows.postgrest.test.ts lib/server/invoiceClaimProofs.postgrest.test.ts --reporter verbose --testTimeout=120000
# P-C reads what the suites above published, so it runs after them.
RATE_ROWS_E2E_URL="${url}" RATE_ROWS_E2E_JWT_SECRET="${jwt_secret}" RATE_ROWS_E2E_MODE=hold \
  npx vitest run lib/server/governedScopedFactRead.postgrest.test.ts --reporter verbose --testTimeout=120000

psql_db <<'SQL'
UPDATE public.document_processing_control SET held = false, held_since = NULL;
UPDATE extraction_authority_private.canonical_authority_mode SET mode = 'shadow', reason = 'disposable rate-row e2e (shadow)';
SQL
RATE_ROWS_E2E_URL="${url}" RATE_ROWS_E2E_JWT_SECRET="${jwt_secret}" RATE_ROWS_E2E_MODE=shadow \
  npx vitest run lib/server/contractRateRows.postgrest.test.ts lib/server/invoiceClaimProofs.postgrest.test.ts --reporter verbose --testTimeout=120000
# P-C reads what the suites above published, so it runs after them.
RATE_ROWS_E2E_URL="${url}" RATE_ROWS_E2E_JWT_SECRET="${jwt_secret}" RATE_ROWS_E2E_MODE=shadow \
  npx vitest run lib/server/governedScopedFactRead.postgrest.test.ts --reporter verbose --testTimeout=120000
echo "GATE3 CONTRACT RATE ROWS E2E: PASS"
