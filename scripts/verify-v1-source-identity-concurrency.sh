#!/usr/bin/env bash
# V1 final authority acceptance (Codex acceptance audit V1-B1): current-source
# maintenance under two REAL concurrent connections. DISPOSABLE WSL PostgreSQL
# only: creates a throwaway cluster under /tmp, replays every migration, runs,
# and removes it. Never point it at a persistent database.
#
#   wsl.exe -d Ubuntu -- bash /mnt/c/<repo>/scripts/verify-v1-source-identity-concurrency.sh
#   REPO=/mnt/c/<other tree> ... (to run the same control against another tree)
#
# CX1 artifact fallback: an upload that began first registers after a later
#     upload that holds the document; both commit; the materialized pair must
#     equal document_current_source() (latest artifact).
# CX2 publication pointer: a republication holds the document while another
#     upload registers; both commit; the pair must equal the current A1
#     publication's source (publication first).
# CX3 member trigger context (JWT role authenticated reaching the definer
#     triggers): an injected retirement-journal failure rolls back the new
#     artifact, the identity update and the rank change together; without the
#     fault the replacement commits with exactly one retirement journal.
# Each overlap asserts that the second session actually waited on a lock.
set -euo pipefail
repo=${REPO:-$(cd "$(dirname "$0")/.." && pwd)}
bin=${V1_WSL_PGBIN:-/usr/lib/postgresql/18/bin}
scratch=$(mktemp -d /tmp/ef-v1-cx.XXXXXXXX)
cleanup() {
  "$bin/pg_ctl" -D "$scratch/data" -m immediate -w stop >/dev/null 2>&1 || true
  case "$scratch" in /tmp/ef-v1-cx.*) rm -rf -- "$scratch";; esac
}
trap cleanup EXIT
trap 'exit 130' INT TERM
export PGHOST="$scratch" PGPORT=$((56000 + RANDOM % 900)) PGUSER=postgres PGDATABASE=postgres
"$bin/initdb" -D "$scratch/data" -U postgres --auth=trust -E UTF8 --no-sync >/dev/null
"$bin/pg_ctl" -D "$scratch/data" -l "$scratch/pg.log" -w -o "-p $PGPORT -k $scratch -c listen_addresses='' -c fsync=off" start >/dev/null
psql() { "$bin/psql" -X -q -v ON_ERROR_STOP=1 "$@"; }
echo "repo $repo; $("$bin/postgres" --version)"
psql -f "$repo/scripts/sql/gate3-disposable-bootstrap.sql" > "$scratch/replay" 2>&1
applied=0
for m in "$repo"/supabase/migrations/*.sql; do
  psql -f "$m" >> "$scratch/replay" 2>&1 || { tail -35 "$scratch/replay"; exit 1; }
  applied=$((applied+1))
done
echo "REPLAY PASS $applied migrations (last $(basename "$m"))"

psql <<'FIXTURES'
UPDATE extraction_authority_private.canonical_authority_mode SET mode = 'authoritative', reason = 'disposable concurrency control';
INSERT INTO public.organizations(id, name) VALUES ('41000000-0000-4000-8000-000000000001', 'synthetic concurrency org');
INSERT INTO public.projects(id, organization_id, name)
  VALUES ('41000000-0000-4000-8000-000000000002', '41000000-0000-4000-8000-000000000001', 'synthetic concurrency project');
INSERT INTO public.documents(id, organization_id, project_id, name, storage_path, document_type) VALUES
  ('41000000-0000-4000-8000-000000000011', '41000000-0000-4000-8000-000000000001', '41000000-0000-4000-8000-000000000002', 'cx1.pdf', 'cx/cx1.pdf', 'contract'),
  ('41000000-0000-4000-8000-000000000012', '41000000-0000-4000-8000-000000000001', '41000000-0000-4000-8000-000000000002', 'cx2.pdf', 'cx/cx2.pdf', 'contract'),
  ('41000000-0000-4000-8000-000000000013', '41000000-0000-4000-8000-000000000001', '41000000-0000-4000-8000-000000000002', 'cx3.pdf', 'cx/cx3.pdf', 'contract');
-- The normal service-side registration routine.
CREATE FUNCTION public.cx_register(p_doc uuid, p_version text) RETURNS uuid LANGUAGE sql AS $$
  SELECT (public.record_extraction_source_artifact_identity(jsonb_build_object(
    'organization_id', '41000000-0000-4000-8000-000000000001', 'source_document_id', p_doc,
    'source_sha256', encode(sha256(convert_to(p_version, 'UTF8')), 'hex'), 'storage_object_version', p_version,
    'storage_bucket', 'documents', 'storage_path', 'cx/' || p_version, 'media_type_sniffed', 'application/pdf',
    'byte_length', octet_length(p_version), 'identity_origin', 'upload'))->>'source_artifact_id')::uuid
$$;
-- First verified A1 publication of a document on one of its artifacts.
CREATE FUNCTION public.cx_publish_first(p_doc uuid, p_artifact uuid) RETURNS void LANGUAGE plpgsql AS $$
DECLARE v_r record; v_a record;
BEGIN
  SELECT * INTO v_a FROM public.extraction_source_artifacts WHERE id = p_artifact;
  SELECT * INTO v_r FROM public.reserve_blob_extraction_publication(p_doc, v_a.organization_id, 'insert',
    '{"extraction":{"evidence_v1":{"parser_version":"evidence_v1","page_text":[],"structured_fields":{}}}}'::jsonb, NULL, NULL);
  PERFORM public.publish_verified_blob_extraction_reservation(v_r.reservation_id, 0, ARRAY[v_r.candidate_id], v_r.candidate_id,
    p_artifact, v_a.source_sha256, v_a.storage_object_version, 'cx:' || v_a.storage_object_version, 'ci');
END $$;
-- A republication: the A1 pointer moves to another artifact of the document.
CREATE FUNCTION public.cx_republish(p_doc uuid, p_artifact uuid) RETURNS void LANGUAGE plpgsql AS $$
DECLARE v_target public.document_extractions%ROWTYPE; v_r record; v_a record;
BEGIN
  SELECT * INTO v_a FROM public.extraction_source_artifacts WHERE id = p_artifact;
  SELECT e.* INTO v_target FROM public.document_extractions e
    JOIN public.document_extraction_authority a ON a.preferred_extraction_id = e.id WHERE a.document_id = p_doc;
  SELECT * INTO v_r FROM public.reserve_blob_extraction_publication(p_doc, v_a.organization_id, 'update',
    jsonb_set(v_target.data, '{extraction,diagnostics,republished}', to_jsonb(v_a.storage_object_version)), v_target.id, v_target.data);
  PERFORM public.publish_verified_blob_extraction_reservation(v_r.reservation_id,
    (SELECT authority_version FROM public.document_extraction_authority WHERE document_id = p_doc),
    (SELECT array_agg(e.id ORDER BY e.created_at DESC NULLS FIRST, e.id DESC) FROM public.document_extractions e
      WHERE e.document_id = p_doc AND e.field_key IS NULL),
    v_target.id, p_artifact, v_a.source_sha256, v_a.storage_object_version, 'cx:' || v_a.storage_object_version, 'republication');
END $$;
-- Parity: the materialized pair against the live publication-first resolver.
CREATE FUNCTION public.cx_parity(p_doc uuid) RETURNS text LANGUAGE sql AS $$
  SELECT format('materialized=%s resolver=%s match=%s',
    (SELECT storage_object_version FROM public.extraction_source_artifacts WHERE id = d.current_source_artifact_id),
    (SELECT storage_object_version FROM public.extraction_source_artifacts WHERE id = c.source_artifact_id),
    d.current_source_artifact_id IS NOT DISTINCT FROM c.source_artifact_id
      AND d.current_source_sha256 IS NOT DISTINCT FROM c.source_sha256)
    FROM public.documents d
    CROSS JOIN LATERAL extraction_authority_private.document_current_source(d.organization_id, d.id) c
   WHERE d.id = p_doc
$$;
SELECT set_config('request.jwt.claims', '{"role":"service_role"}', false), set_config('request.jwt.claim.role', 'service_role', false);
SELECT public.cx_publish_first('41000000-0000-4000-8000-000000000012', public.cx_register('41000000-0000-4000-8000-000000000012', 'cx2-published-v1'));
FIXTURES

fail=0
check() { # name, parity line, expected materialized version
  echo "$1 $2"
  case "$2" in *"materialized=$3 resolver=$3 match=t"*) echo "$1=PASS";; *) echo "$1=FAIL (expected $3)"; fail=1;; esac
}
waited() { # name, activity file, waiting application
  if grep -q "^$3:Lock:" "$2"; then echo "$1_LOCK_WAIT_OBSERVED=PASS"; else echo "$1_LOCK_WAIT_OBSERVED=FAIL ($(tr '\n' ' ' < "$2"))"; fail=1; fi
}
activity() { psql -At -c "SELECT application_name || ':' || coalesce(wait_event_type,'none') || ':' || coalesce(wait_event,'none')
  FROM pg_stat_activity WHERE application_name LIKE 'cx-%' ORDER BY application_name" > "$1"; }

# ── CX1 artifact fallback: the earlier transaction registers second ─────────
( PGAPPNAME=cx-early psql <<'SQL'
BEGIN; SET LOCAL ROLE service_role; SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true), set_config('request.jwt.claim.role', 'service_role', true);
SELECT pg_sleep(4);
SELECT public.cx_register('41000000-0000-4000-8000-000000000011', 'cx1-early-transaction');
COMMIT;
SQL
) > "$scratch/cx1-early" 2>&1 & early=$!
sleep 1
( PGAPPNAME=cx-late psql <<'SQL'
BEGIN; SET LOCAL ROLE service_role; SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true), set_config('request.jwt.claim.role', 'service_role', true);
SELECT public.cx_register('41000000-0000-4000-8000-000000000011', 'cx1-late-transaction');
SELECT pg_sleep(8);
COMMIT;
SQL
) > "$scratch/cx1-late" 2>&1 & late=$!
sleep 5; activity "$scratch/cx1-activity"
wait "$early" || { cat "$scratch/cx1-early"; fail=1; }
wait "$late" || { cat "$scratch/cx1-late"; fail=1; }
waited CX1 "$scratch/cx1-activity" cx-early
check CX1_ARTIFACT_FALLBACK_PARITY "$(psql -At -c "SELECT public.cx_parity('41000000-0000-4000-8000-000000000011')")" cx1-late-transaction

# ── CX2 publication pointer: a republication holds the document ────────────
( PGAPPNAME=cx-publisher psql <<'SQL'
BEGIN; SET LOCAL ROLE service_role; SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true), set_config('request.jwt.claim.role', 'service_role', true);
SELECT public.cx_republish('41000000-0000-4000-8000-000000000012',
  public.cx_register('41000000-0000-4000-8000-000000000012', 'cx2-published-v2'));
SELECT pg_sleep(8);
COMMIT;
SQL
) > "$scratch/cx2-pub" 2>&1 & pub=$!
sleep 2
( PGAPPNAME=cx-uploader psql <<'SQL'
BEGIN; SET LOCAL ROLE service_role; SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true), set_config('request.jwt.claim.role', 'service_role', true);
SELECT public.cx_register('41000000-0000-4000-8000-000000000012', 'cx2-unpublished-v3');
COMMIT;
SQL
) > "$scratch/cx2-up" 2>&1 & up=$!
sleep 3; activity "$scratch/cx2-activity"
wait "$pub" || { cat "$scratch/cx2-pub"; fail=1; }
wait "$up" || { cat "$scratch/cx2-up"; fail=1; }
waited CX2 "$scratch/cx2-activity" cx-uploader
check CX2_PUBLICATION_POINTER_PARITY "$(psql -At -c "SELECT public.cx_parity('41000000-0000-4000-8000-000000000012')")" cx2-published-v2

# ── CX3 member trigger context: journal fault atomicity ────────────────────
psql <<'SQL' > "$scratch/cx3" 2>&1 || { cat "$scratch/cx3"; fail=1; }
SELECT set_config('request.jwt.claims', '{"role":"service_role"}', false), set_config('request.jwt.claim.role', 'service_role', false);
SELECT public.cx_register('41000000-0000-4000-8000-000000000013', 'cx3-ranked-start');
UPDATE public.documents SET operator_override_precedence = true, precedence_rank = 1, precedence_source_sha256 = current_source_sha256
 WHERE id = '41000000-0000-4000-8000-000000000013';
CREATE FUNCTION public.cx_reject_retirement() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.entity_id = '41000000-0000-4000-8000-000000000013' AND NEW.event_type = 'document_precedence_changed'
     AND current_setting('cx.fault', true) = 'on' THEN
    RAISE EXCEPTION 'synthetic journal fault';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER cx_journal_fault BEFORE INSERT ON public.activity_events FOR EACH ROW EXECUTE FUNCTION public.cx_reject_retirement();
-- A member's upload reaching the definer triggers (RS7 fixture shape).
CREATE FUNCTION public.cx_member_upload(p_version text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM set_config('request.jwt.claims', '{"role":"authenticated"}', true);
  INSERT INTO public.extraction_source_artifacts(id, organization_id, source_document_id, source_sha256,
      storage_object_version, media_type_sniffed, byte_length, storage_bucket, storage_path, created_at)
    VALUES (gen_random_uuid(), '41000000-0000-4000-8000-000000000001', '41000000-0000-4000-8000-000000000013',
      encode(sha256(convert_to(p_version, 'UTF8')), 'hex'), p_version, 'application/pdf', 1, 'documents', 'cx/' || p_version,
      clock_timestamp());
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
END $$;
DO $$
DECLARE v_start text := encode(sha256(convert_to('cx3-ranked-start', 'UTF8')), 'hex'); v_next text := encode(sha256(convert_to('cx3-replacement', 'UTF8')), 'hex');
BEGIN
  PERFORM set_config('cx.fault', 'on', true);
  BEGIN
    PERFORM public.cx_member_upload('cx3-replacement');
    RAISE EXCEPTION 'expected the journal fault';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'synthetic journal fault' THEN RAISE; END IF;
  END;
  IF NOT EXISTS (SELECT 1 FROM public.documents WHERE id = '41000000-0000-4000-8000-000000000013'
        AND current_source_sha256 = v_start AND operator_override_precedence AND precedence_rank = 1 AND precedence_source_sha256 = v_start)
     OR EXISTS (SELECT 1 FROM public.extraction_source_artifacts WHERE storage_object_version = 'cx3-replacement') THEN
    RAISE EXCEPTION 'CX3 source, identity or rank survived the journal fault';
  END IF;
  RAISE NOTICE 'CX3_MEMBER_JOURNAL_FAULT_ROLLS_BACK_ARTIFACT_IDENTITY_AND_RANK=PASS';
  PERFORM set_config('cx.fault', 'off', true);
  PERFORM public.cx_member_upload('cx3-replacement');
  IF NOT EXISTS (SELECT 1 FROM public.documents WHERE id = '41000000-0000-4000-8000-000000000013'
        AND current_source_sha256 = v_next AND NOT operator_override_precedence AND precedence_rank IS NULL AND precedence_source_sha256 IS NULL)
     OR (SELECT count(*) FROM public.activity_events WHERE entity_id = '41000000-0000-4000-8000-000000000013'
          AND event_type = 'document_precedence_changed') <> 1 THEN
    RAISE EXCEPTION 'CX3 replacement did not retire the rank with exactly one journal';
  END IF;
  RAISE NOTICE 'CX3_MEMBER_REPLACEMENT_RETIRES_RANK_WITH_ONE_JOURNAL=PASS';
END $$;
SELECT 'CX3 ' || public.cx_parity('41000000-0000-4000-8000-000000000013');
SQL
grep -E "PASS|FAIL|ERROR|CX3 " "$scratch/cx3" || true
grep -q "CX3_MEMBER_REPLACEMENT_RETIRES_RANK_WITH_ONE_JOURNAL=PASS" "$scratch/cx3" || fail=1
grep -q "CX3 materialized=cx3-replacement resolver=cx3-replacement match=t" "$scratch/cx3" || fail=1

if [ "$fail" -ne 0 ]; then echo "SOURCE IDENTITY CONCURRENCY: FAIL"; exit 1; fi
echo "SOURCE IDENTITY CONCURRENCY: PASS"
