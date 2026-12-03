#!/usr/bin/env bash
# Final DB gates for the governing source availability candidate (208 migrations).
set -euo pipefail
repo=/mnt/c/Dev/eightforge-os-availability
out=/mnt/c/Dev/eightforge-availability-evidence/final-db
codex=/mnt/c/Dev/eightforge-conditional-reaudit-evidence
prior=/mnt/c/Dev/eightforge-conditional-acceptance-evidence
old=/mnt/c/Dev/eightforge-os-v1-acceptance-evidence/opblock
list=/mnt/c/Dev/eightforge-v1-operational-blocker-closure-db-evidence/suite-list.txt
bin=/usr/lib/postgresql/18/bin
mkdir -p "$out"; rm -f "$out"/*.log "$out/replay-ready"
scratch=$(mktemp -d /var/tmp/ef-availability-final.XXXXXXXX)
export PGHOST="$scratch" PGPORT=55723 PGUSER=postgres
"$bin/initdb" -D "$scratch/data" -U postgres --auth=trust -E UTF8 --no-sync >/dev/null
"$bin/pg_ctl" -D "$scratch/data" -l "$scratch/pg.log" -w -o "-p $PGPORT -k $scratch -c listen_addresses='' -c fsync=off" start >/dev/null
printf '%s\n' "$scratch" >"$out/disposable-socket.txt"
"$bin/createdb" baseline
psqlfile() { "$bin/psql" -Xq -v ON_ERROR_STOP=1 -d "$1" -f "$2"; }
psqlfile baseline "$repo/scripts/sql/gate3-disposable-bootstrap.sql" >"$out/replay.log" 2>&1
migrations=("$repo"/supabase/migrations/*.sql)
total=${#migrations[@]}
test "$total" -eq 208
test "${migrations[206]##*/}" = 20261128010000_v1_cross_document_ceiling_qualification.sql
test "${migrations[207]##*/}" = 20261128030000_v1_governing_source_availability.sql
cursor=0
failures=0
apply_until() {
  while [ "$cursor" -lt "$total" ]; do
    local path="${migrations[$cursor]}"
    local name="${path##*/}"
    if [[ "${name:0:14}" > "$1" ]]; then break; fi
    psqlfile baseline "$path" >>"$out/replay.log" 2>&1 || { tail -30 "$out/replay.log"; return 1; }
    cursor=$((cursor+1))
  done
}
n=0
while read -r cutoff pre post; do
  apply_until "$cutoff"
  n=$((n+1))
  case_db="upgrade_$n"
  "$bin/createdb" -T baseline "$case_db"
  (
    set -e
    psqlfile "$case_db" "$repo/scripts/sql/$pre"
    for ((j=cursor; j<total; j++)); do psqlfile "$case_db" "${migrations[$j]}"; done
    psqlfile "$case_db" "$repo/scripts/sql/$post"
  ) >"$out/$case_db.log" 2>&1 &
  job=$!
  if wait "$job"; then echo "PASS upgrade $n $cutoff $pre"; else echo "FAIL upgrade $n $cutoff $pre"; tail -6 "$out/$case_db.log"; failures=$((failures+1)); fi
  "$bin/dropdb" "$case_db"
done < <( (tr -d '\r' < "$old/upgrade-list.txt"; tr -d '\r' < /mnt/c/Dev/eightforge-availability-evidence/upgrade-list-additions.txt) | sort -s -k1,1)
apply_until 99999999999999
test "$cursor" -eq "$total"
echo "PASS fresh replay $cursor socket=$scratch"
touch "$out/replay-ready"
"$bin/createdb" -T baseline suites
while read -r path; do
  if psqlfile suites "$repo/$path" >>"$out/suites.log" 2>&1; then
    echo "PASS $path" | tee -a "$out/suites.log"
  else
    echo "FAIL $path" | tee -a "$out/suites.log"
    failures=$((failures+1))
  fi
done < <(tr -d '\r' < "$list" | sed 's|^|scripts/sql/|'; cat <<'EOF'
scripts/sql/verify-contract-ceiling-presentation.sql
scripts/sql/verify-v1-conditional-authority-integrity.sql
scripts/sql/verify-v1-case-a-future-adjustment.sql
scripts/sql/verify-v1-cross-document-ceiling-qualification.sql
scripts/sql/verify-v1-governing-source-availability.sql
scripts/sql/verify-v1-nte-authority-matrix.sql
scripts/sql/verify-v1-operational-semantic-scope.sql
scripts/sql/verify-v1-validation-run-ownership.sql
docs/audits/v1-operational-readiness/semantic-scope.sql
docs/audits/v1-operational-readiness/validation-admission-crash.sql
EOF
)
"$bin/createdb" -T baseline cohort
for f in "$repo"/docs/audits/gate3-existing-project-cohort-2026-11-18/qualification/*.sql; do
  printf 'PASS %s\n' "${f##*/}" >>"$out/cohort.log"
  if ! psqlfile cohort "$f" >>"$out/cohort.log" 2>&1; then failures=$((failures+1)); echo "FAIL cohort $f"; fi
done
python3 "$repo/scripts/gate3/check-d1-cohort-verdicts.py" --expected "$repo/docs/audits/v1-integration-2026-11-20/expected-cohort-verdicts-v1.json" "$out/cohort.log" | tee "$out/cohort-verdict.log"
# Codex's independent inputs, unchanged.
for db in ind_semantics ind_freshness ind_neenah ind_future ind_adversarial ind_future_corrected ind_case_a_audit; do "$bin/createdb" -T baseline "$db"; done
psqlfile ind_case_a_audit /mnt/c/Dev/eightforge-case-a-independent-evidence/independent-semantics.sql >"$out/independent-case-a-audit.log" 2>&1 || { echo "FAIL independent Case A audit harness"; failures=$((failures+1)); }
"$bin/createdb" -T baseline ind_n06; "$bin/createdb" -T baseline ind_n06_corrected
"$bin/createdb" -T baseline ind_206_semantic
"$bin/createdb" -T baseline ind_206_crossdoc
psqlfile ind_206_crossdoc /mnt/c/Dev/eightforge-estimated-206-audit-evidence/crossdoc-live.sql >"$out/independent-206-crossdoc-live.log" 2>&1 || { echo "FAIL independent crossdoc live suite"; failures=$((failures+1)); }
psqlfile ind_206_semantic /mnt/c/Dev/eightforge-estimated-206-audit-evidence/semantic-suite-final.sql >"$out/independent-206-semantic.log" 2>&1 || { echo "FAIL independent 206 semantic suite"; failures=$((failures+1)); }
psqlfile ind_n06 /mnt/c/Dev/eightforge-case-a-205-evidence/n06-semantics.sql >"$out/independent-n06-unchanged.log" 2>&1 || true
psqlfile ind_n06_corrected /mnt/c/Dev/eightforge-estimated-nte-evidence/n06-semantics-label-corrected.sql >"$out/independent-n06-label-corrected.log" 2>&1 || { echo "FAIL independent n06 label-corrected"; failures=$((failures+1)); }
psqlfile ind_semantics "$prior/independent-semantics-real-producer.sql" >"$out/independent-novel-semantics.log" 2>&1 || true
psqlfile ind_freshness "$prior/independent-freshness.sql" >"$out/independent-freshness.log" 2>&1 || { echo "FAIL independent freshness"; failures=$((failures+1)); }
psqlfile ind_neenah "$prior/neenah.sql" >"$out/neenah-signed.log" 2>&1 || { echo "FAIL neenah"; failures=$((failures+1)); }
psqlfile ind_future "$codex/future-amendment-producer.sql" >"$out/codex-future-amendment-unchanged.log" 2>&1 || true
psqlfile ind_future_corrected /mnt/c/Dev/eightforge-crossdoc-evidence/codex-future-amendment-fragment-corrected.sql >"$out/codex-future-amendment-fragment-corrected.log" 2>&1 || true
psqlfile ind_adversarial "$codex/adversarial-semantics.sql" >"$out/codex-adversarial-semantics.log" 2>&1 || true
for f in independent-206-crossdoc-live independent-206-semantic independent-case-a-audit independent-n06-unchanged independent-n06-label-corrected independent-novel-semantics codex-future-amendment-unchanged codex-future-amendment-fragment-corrected codex-adversarial-semantics; do
  echo "== $f"; grep -E "FAIL|ERROR|_SQL" "$out/$f.log" | sed 's/^psql:[^ ]* NOTICE:  //' | cut -c1-200 || true
done
grep 'QUALIFY_DONE' "$out/neenah-signed.log" | tail -1 || true
grep -E "FAIL|PASS.*total|SUMMARY" "$out/independent-freshness.log" | tail -3 || true
echo "DB gate failures=$failures"
test "$failures" -eq 0
