#!/usr/bin/env bash
# Runs one SQL file against each named database on the iteration cluster.
set -uo pipefail
bin=/usr/lib/postgresql/18/bin
export PGHOST="$(cat /mnt/c/Dev/eightforge-availability-evidence/iter/socket.txt | tr -d '\r\n')" PGPORT=55721 PGUSER=postgres
file="$1"; shift
for db in "$@"; do
  echo "== $db"
  "$bin/psql" -Xq -v ON_ERROR_STOP=1 -d "$db" -f "$file" 2>&1 | tail -5
  echo "exit=${PIPESTATUS[0]}"
done
