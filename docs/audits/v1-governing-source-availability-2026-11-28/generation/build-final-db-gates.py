"""Adapts the cross-document final DB gates to the 208-migration availability candidate."""
from pathlib import Path
src = Path('C:/Dev/eightforge-crossdoc-evidence/final-db-gates.sh').read_text(encoding='utf-8').replace('\r\n', '\n')
def sub(o, n, count=1):
    global src
    assert src.count(o) == count, (o, src.count(o))
    src = src.replace(o, n)
sub('# Final DB gates for the Case A cross-document candidate (207 migrations).',
    '# Final DB gates for the governing source availability candidate (208 migrations).')
sub('repo=/mnt/c/Dev/eightforge-os-crossdoc', 'repo=/mnt/c/Dev/eightforge-os-availability')
sub('out=/mnt/c/Dev/eightforge-crossdoc-evidence/final-db', 'out=/mnt/c/Dev/eightforge-availability-evidence/final-db')
sub('scratch=$(mktemp -d /var/tmp/ef-crossdoc-final.XXXXXXXX)', 'scratch=$(mktemp -d /var/tmp/ef-availability-final.XXXXXXXX)')
sub('PGPORT=55713', 'PGPORT=55723')
sub('test "$total" -eq 207', 'test "$total" -eq 208')
sub('test "${migrations[206]##*/}" = 20261128010000_v1_cross_document_ceiling_qualification.sql',
    'test "${migrations[206]##*/}" = 20261128010000_v1_cross_document_ceiling_qualification.sql\n'
    'test "${migrations[207]##*/}" = 20261128030000_v1_governing_source_availability.sql')
sub('cat /mnt/c/Dev/eightforge-crossdoc-evidence/upgrade-list-additions.txt',
    "tr -d '\\r' < /mnt/c/Dev/eightforge-availability-evidence/upgrade-list-additions.txt")
sub('scripts/sql/verify-v1-cross-document-ceiling-qualification.sql\n',
    'scripts/sql/verify-v1-cross-document-ceiling-qualification.sql\n'
    'scripts/sql/verify-v1-governing-source-availability.sql\n')
# The independent 207 audit's live cross-document suite and the 206 audit's semantic suite.
sub('psqlfile ind_206_semantic /mnt/c/Dev/eightforge-estimated-206-audit-evidence/semantic-suite-final.sql',
    '"$bin/createdb" -T baseline ind_206_crossdoc\n'
    'psqlfile ind_206_crossdoc /mnt/c/Dev/eightforge-estimated-206-audit-evidence/crossdoc-live.sql >"$out/independent-206-crossdoc-live.log" 2>&1 || { echo "FAIL independent crossdoc live suite"; failures=$((failures+1)); }\n'
    'psqlfile ind_206_semantic /mnt/c/Dev/eightforge-estimated-206-audit-evidence/semantic-suite-final.sql')
sub('for f in independent-206-semantic independent-case-a-audit',
    'for f in independent-206-crossdoc-live independent-206-semantic independent-case-a-audit')
Path('C:/Dev/eightforge-availability-evidence/final-db-gates.sh').write_bytes(src.encode('utf-8'))
stop = """set -uo pipefail
for p in /mnt/c/Dev/eightforge-availability-evidence/iter/socket.txt /mnt/c/Dev/eightforge-availability-evidence/final-db/disposable-socket.txt; do [ -f "$p" ] || continue; s=$(tr -d '\\r\\n' < "$p"); [[ "$s" =~ ^/var/tmp/ef-availability(-final)?\\.[A-Za-z0-9]+$ ]] || exit 9; /usr/lib/postgresql/18/bin/pg_ctl -D "$s/data" -m fast -w stop || true; done
"""
Path('C:/Dev/eightforge-availability-evidence/stop-disposable.sh').write_bytes(stop.encode('utf-8'))
print('ok')
