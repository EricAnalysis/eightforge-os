#!/usr/bin/env bash
export V1_SQL_BACKEND=wsl
cd /c/Dev/eightforge-os-v1-build || exit 2
echo "=== upgrade 20261117250000 rerun"
timeout 1500 python scripts/verify-v1-sql-disposable.py upgrade 20261117250000 verify-v1-atomic-authority-upgrade-pre.sql verify-v1-atomic-authority-upgrade-post.sql > /c/Dev/eightforge-os-v1-build/docs/audits/v1-final-independent-defect-closure/qualification/upgrade-20261117250000.log 2>&1
echo "=== rc $?"; tr -d '\0' < /c/Dev/eightforge-os-v1-build/docs/audits/v1-final-independent-defect-closure/qualification/upgrade-20261117250000.log | grep -E "REPLAY|APPLIED|UPGRADE CONTROL|^FAIL|ERROR" | head -6
echo "=== RS7 failing-before (094e0cd migrations, final RS suite)"
(cd /c/Users/ADMSTH~1/AppData/Local/Temp/claude/c8656d79264f4923/3cdf6b10-2b02-4453-8e2d-e8c05d156864/scratchpad/preguard && timeout 1500 python scripts/verify-v1-sql-disposable.py suites verify-v1-reviewed-source-authority.sql > /c/Dev/eightforge-os-v1-build/docs/audits/v1-final-independent-defect-closure/qualification/rs7-failing-before.log 2>&1; echo "=== rc $?")
tr -d '\0' < /c/Dev/eightforge-os-v1-build/docs/audits/v1-final-independent-defect-closure/qualification/rs7-failing-before.log | grep -E "REPLAY|^PASS|^FAIL|ERROR|RS7" | head -8
echo "=== postgrest"
mkdir -p /c/Dev/eightforge-os-v1-build/docs/audits/v1-final-independent-defect-closure/qualification/postgrest-logs
V1_POSTGREST_LOG_DIR=/c/Dev/eightforge-os-v1-build/docs/audits/v1-final-independent-defect-closure/qualification/postgrest-logs V1_POSTGREST_TARBALL=/c/Users/ADMSTH~1/AppData/Local/Temp/claude/c8656d79264f4923/3cdf6b10-2b02-4453-8e2d-e8c05d156864/scratchpad/postgrest-v14.7/postgrest-v14.7-linux-static-x86-64.tar.xz timeout 3000 python scripts/qualify-gate3-postgrest-wsl.py > /c/Dev/eightforge-os-v1-build/docs/audits/v1-final-independent-defect-closure/qualification/postgrest.log 2>&1
echo "=== postgrest rc $?"; tr -d '\0' < /c/Dev/eightforge-os-v1-build/docs/audits/v1-final-independent-defect-closure/qualification/postgrest.log | tail -40
echo FINAL_DB2_DONE
