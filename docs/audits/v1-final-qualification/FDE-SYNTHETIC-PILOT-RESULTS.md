# Synthetic FDE end-to-end pilot: results (2026-11-21)

**Result:** `NOT_EXECUTED: ENVIRONMENT_AND_CREDENTIAL_BLOCKED`. No end-to-end pass is claimed. Parser, SQL and unit results are listed separately and are **not** counted as a pilot.

## Input inventory

| Item | Verified |
|---|---|
| Package `docs/testing/synthetic-fde-pilot/`: customer, operator and evaluator folders, `generate_package.py`, `SHA256SUMS`, `MISSING-CAPABILITIES.md` | Present |
| `sha256sum -c SHA256SUMS` | All OK except the operator `README.md`, edited by `5d39054` (platform-owner identity) after freezing |
| Evaluator `expected-outcome-manifest.json` | Matches the frozen hash |

## Environment (why execution was blocked)

| Requirement (package README §Environment) | State in this session | Stage blocked |
|---|---|---|
| Isolated, verified Supabase stack (Auth, Storage, all migrations) | The **Docker daemon is not running** (stopped before the session started, possibly to save host memory; not restarted by this session). `ef-fde-pilot-isolated` belongs to an earlier pilot and may not be reused. | F1–F7 |
| Live Workflow Assessment model call (`ANTHROPIC_API_KEY`, entitlement, data policy, cap) | Local credential access was **denied** to this session; no call was made | F2–F5 (assessment), and so F6–F7 |
| BotID-guarded intake | Needs a real browser session against the running app | F1 |

## What ran (not a pilot)

| Check | Result |
|---|---|
| FDE, Workflow Assessment and plan-approval unit tests (in the full vitest run) | PASS (see the final report) |
| SQL: `verify-fde-plan-approval.sql`, `verify-workflow-assessment-{claim-fencing,evidence,gates}.sql`, `verify-workflow-database-authority.sql`, `verify-workflow-intake-v2.sql` | PASS (2026-11-20, 186 migrations; the SQL is unchanged since) |
| Prior real run (`5bd3e9c`, 2026-11-05, `PARTIAL_PILOT`) | Intake and extraction ran for real; the assessment failed on grammar size; later fixed by #306 and P5 run 3 `QUALIFIED`. Not this candidate. |

## Not in this candidate

`claude/fde-plan-approval-hardening-r2` (`1dc2c74`, migration `20261118120000`, need coverage enforced in the database). F6 "need coverage" is therefore enforced only by the application path at this candidate.

## To execute (owner action)

1. Start Docker and confirm memory headroom: at least 4 GB free for a Supabase stack plus the app.
2. Follow `docs/audits/v1-integration-2026-11-20/FDE-PILOT-READINESS.md` §Runbook on a **new** project id. Never use `ef-fde-pilot-isolated` or `supabase_db_drift`.
3. Authorize the billed Workflow Assessment calls and provide the key in that environment only.
4. Run the scenario twice (F7). Compare evidence ids, needs, capability matches, approval state and plan digests. Treat wording differences as expected and authority-state differences as defects.
