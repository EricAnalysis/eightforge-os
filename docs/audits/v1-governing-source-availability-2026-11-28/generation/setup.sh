#!/usr/bin/env bash
# Phase A: fresh 206 replay, then the independent 206 audit's fixtures unchanged.
set -uo pipefail
repo=/mnt/c/Dev/eightforge-os-availability
out=/mnt/c/Dev/eightforge-availability-evidence/iter
ind=/mnt/c/Dev/eightforge-estimated-206-audit-evidence
bin=/usr/lib/postgresql/18/bin
mkdir -p "$out"
psqlfile() { "$bin/psql" -Xq -v ON_ERROR_STOP=1 -d "$1" -f "$2"; }
scratch=$(mktemp -d /var/tmp/ef-availability.XXXXXXXX)
export PGHOST="$scratch" PGPORT=55721 PGUSER=postgres
"$bin/initdb" -D "$scratch/data" -U postgres --auth=trust -E UTF8 --no-sync >/dev/null
"$bin/pg_ctl" -D "$scratch/data" -l "$scratch/pg.log" -w -o "-p $PGPORT -k $scratch -c listen_addresses='' -c fsync=off" start >/dev/null
echo "$scratch" > "$out/socket.txt"
"$bin/createdb" baseline207
psqlfile baseline207 "$repo/scripts/sql/gate3-disposable-bootstrap.sql" >"$out/replay206.log" 2>&1
n=0
for f in "$repo"/supabase/migrations/*.sql; do
  [[ "$f" == *20261128030000* ]] && continue
  psqlfile baseline207 "$f" >>"$out/replay206.log" 2>&1 || { echo "replay fail $f"; exit 1; }
  n=$((n+1))
done
echo "baseline207 replayed $n"
new=20261128030000_v1_governing_source_availability.sql
"$bin/createdb" -T baseline207 after208
psqlfile after208 "$repo/supabase/migrations/$new" >"$out/migration208.log" 2>&1 || { cat "$out/migration208.log"; exit 1; }
echo "after208 ready"
