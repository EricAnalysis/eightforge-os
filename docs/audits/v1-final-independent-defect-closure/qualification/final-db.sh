#!/usr/bin/env bash
# Final database qualification (disposable WSL PostgreSQL only). Logs land next to this script.
Q="$(cd "$(dirname "$0")" && pwd)"
cd "$Q/../../../.." || exit 2
export V1_SQL_BACKEND=wsl
echo "=== HEAD $(git rev-parse HEAD) tree $(git rev-parse 'HEAD^{tree}') $(date -u +%FT%TZ)"
echo "=== suites"
timeout 3000 python scripts/verify-v1-sql-disposable.py suites verify-gate3-a1-pointer-consistency.sql \
  verify-gate3-a2-claim-binding.sql verify-gate3-a2-p1-p3.sql verify-gate3-active-project-lifecycle.sql \
  verify-gate3-claim-span-proofs.sql verify-gate3-contract-fact-semantics.sql verify-gate3-contract-rate-rows.sql \
  verify-gate3-invoice-claim-proofs.sql verify-gate3-legacy-backfill.sql verify-gate3-monetary-claim-completeness.sql \
  verify-gate3-native-table-rate-rows.sql verify-gate3-nte-semantic-role.sql verify-gate3-pc-scoped-reader.sql \
  verify-gate3-pc-spreadsheet-coverage.sql verify-gate3-section-signals.sql verify-gate3-semantic-authority-remediation.sql \
  verify-gate3-shadow-isolation.sql verify-gate3-text-word-coverage.sql verify-gate3-semantic-closure.sql verify-v1-atomic-authority.sql \
  verify-v1-precedence-source-binding.sql verify-v1-reviewed-source-authority.sql verify-gate3-semantic-final.sql > "$Q/suites.log" 2>&1
echo "=== suites rc $?"; grep -E "^(PASS|FAIL)|REPLAY|EXIT" "$Q/suites.log"
up() {
  echo "=== upgrade $1 $2"
  timeout 1500 python scripts/verify-v1-sql-disposable.py upgrade "$1" "$2" "$3" > "$Q/upgrade-$1.log" 2>&1
  echo "=== rc $?"; grep -E "REPLAY|APPLIED|UPGRADE CONTROL|^FAIL|ERROR" "$Q/upgrade-$1.log" | head -6
}
up 20261117280000 verify-gate3-semantic-final-upgrade-pre.sql verify-gate3-semantic-final-upgrade-post.sql
up 20261117270000 verify-v1-reviewed-source-race-pre.sql verify-v1-reviewed-source-race-post.sql
up 20261117260000 verify-v1-precedence-binding-upgrade-pre.sql verify-v1-precedence-binding-upgrade-post.sql
up 20261117250000 verify-v1-atomic-authority-upgrade-pre.sql verify-v1-atomic-authority-upgrade-post.sql
up 20261117240000 verify-gate3-semantic-closure-upgrade-pre.sql verify-gate3-semantic-closure-upgrade-post.sql
up 20261117230000 verify-gate3-semantic-applicability-upgrade-pre.sql verify-gate3-semantic-applicability-upgrade-post.sql
up 20261117220000 verify-gate3-nte-role-upgrade-pre.sql verify-gate3-nte-role-upgrade-post.sql
up 20261117210000 verify-gate3-monetary-upgrade-pre.sql verify-gate3-monetary-upgrade-post.sql
up 20261117200000 verify-gate3-d1-upgrade-pre.sql verify-gate3-d1-upgrade-post.sql
echo "=== correction harness"
timeout 1500 python scripts/verify-gate3-correction-disposable.py > "$Q/correction.log" 2>&1
echo "=== rc $?"; grep -c "|PASS|" "$Q/correction.log"; grep "|FAIL|" "$Q/correction.log"
echo "=== cohort"
timeout 3000 python scripts/verify-v1-sql-disposable.py suites $(cd scripts/sql && ls ../../docs/audits/gate3-existing-project-cohort-2026-11-18/qualification/*.sql) > "$Q/cohort.log" 2>&1
echo "=== cohort rc $?"; grep -E "REPLAY|EXIT" "$Q/cohort.log"; grep -c "^PASS" "$Q/cohort.log"
python scripts/gate3/check-d1-cohort-verdicts.py --expected docs/audits/v1-integration-2026-11-20/expected-cohort-verdicts-v1.json "$Q/cohort.log" 2>&1 | tail -8
echo "=== neenah"
timeout 1500 python scripts/verify-v1-sql-disposable.py suites zz-neenah.sql > "$Q/neenah.log" 2>&1
echo "=== neenah rc $?"; grep -E "^(PASS|FAIL)|REPLAY|EXIT" "$Q/neenah.log"; grep -iE "nte_amount" "$Q/neenah.log" | head -5
echo FINAL_DB_DONE
