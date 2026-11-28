#!/usr/bin/env bash
# Quick 207 -> 208 upgrade control on the iteration cluster.
set -euo pipefail
bin=/usr/lib/postgresql/18/bin
repo=/mnt/c/Dev/eightforge-os-availability
export PGHOST="$(tr -d '\r\n' < /mnt/c/Dev/eightforge-availability-evidence/iter/socket.txt)" PGPORT=55721 PGUSER=postgres
psqlfile() { "$bin/psql" -Xq -v ON_ERROR_STOP=1 -d "$1" -f "$2"; }
"$bin/dropdb" --if-exists upgrade_quick
"$bin/createdb" -T baseline207 upgrade_quick
psqlfile upgrade_quick "$repo/scripts/sql/verify-v1-governing-availability-upgrade-pre.sql" >/dev/null
psqlfile upgrade_quick "$repo/supabase/migrations/20261128030000_v1_governing_source_availability.sql" >/dev/null
psqlfile upgrade_quick "$repo/scripts/sql/verify-v1-governing-availability-upgrade-post.sql" 2>&1 | grep -E "NOTICE|ERROR" || true
"$bin/dropdb" upgrade_quick
