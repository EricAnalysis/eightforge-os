set -uo pipefail
for p in /mnt/c/Dev/eightforge-availability-evidence/iter/socket.txt /mnt/c/Dev/eightforge-availability-evidence/final-db/disposable-socket.txt; do [ -f "$p" ] || continue; s=$(tr -d '\r\n' < "$p"); [[ "$s" =~ ^/var/tmp/ef-availability(-final)?\.[A-Za-z0-9]+$ ]] || exit 9; /usr/lib/postgresql/18/bin/pg_ctl -D "$s/data" -m fast -w stop || true; done
