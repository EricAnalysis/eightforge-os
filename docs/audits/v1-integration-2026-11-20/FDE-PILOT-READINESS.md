# FDE V1 pilot readiness (2026-11-20)

**Disposition:** `PILOT_NOT_EXECUTED_BLOCKED_ON_ENVIRONMENT_AND_AUTHORIZATION`. No end-to-end pass is claimed. Unit or parser results are not counted as a pilot.

## Lineage

The integrated candidate contains the FDE work merged on main:

- #298 plan approval (`2737e24`);
- #306 decomposition P4, L1 hints and D-7 limits (`5a7fb05`);
- WA claim fencing (`197fd90`).

It does **not** contain these unpushed side branches:

- `1dc2c74` (`claude/fde-plan-approval-hardening-r2`). Its migration `20261118120000` sorts after this candidate's head `20261117220000`, so it can stack without renumbering.
- `304065e` (pilot baseline).
- `5bd3e9c` (pilot run 1 record, `PARTIAL_PILOT`).

## Package integrity

`docs/testing/synthetic-fde-pilot/SHA256SUMS`: every file verifies except the operator-facing `README.md`.

- **Cause:** `5d39054` ("one platform-owner identity replaces the env allowlists") edited `README.md` after the sums were frozen. This change predates this integration.
- **Unchanged:** the evaluator's frozen `expected-outcome-manifest.json`.
- **Action needed:** re-freeze `README.md`'s line, or review and accept the edit, before the pilot.

## Why it was not executed here

| Blocker | Evidence | Who can clear it |
|---|---|---|
| The Workflow Assessment needs a live, billed model call | README §Environment 4; `MISSING-CAPABILITIES.md` | Owner authorization plus an API key in the isolated environment |
| An isolated, verified environment is needed | The existing `ef-fde-pilot-isolated` Supabase stack has been up for 45 hours and may hold an operator session; this assignment may not disturb it. A second full stack does not fit the host (about 1.5 GB free). | Owner: reuse the existing stack, or free memory for a new disposable one |
| BotID guards intake | `POST /api/workflow-intake` fails closed on a bot verdict | A real browser session (no bypass) |
| Waiver label wording ("Customer-Acknowledged" overstates it) | `MISSING-CAPABILITIES.md` | Owner decision |

## Executable runbook (disposable stack, owner-authorized)

1. **Package.** `cd docs/testing/synthetic-fde-pilot && sha256sum -c SHA256SUMS`. Resolve the `README.md` line first.
2. **Fresh stack.** Start a fresh, empty Supabase stack (CLI `supabase start` with a new project id, never `ef-fde-pilot-isolated` or `supabase_db_drift`) and apply all migrations through `20261117220000`.
3. **App.** Build and run the app at this candidate, pointed only at that stack. Set:
   - `FORGEWING_SHADOW_ENABLED=1`;
   - `FORGEWING_WORKFLOW_ASSESSMENT_ENABLED=1`;
   - `FORGEWING_WORKFLOW_ASSESSMENT_DAILY_CAP` to a small value, for example 5;
   - `FORGEWING_MODEL` to a qualified model;
   - `ANTHROPIC_API_KEY`;
   - `CRON_SECRET`.
4. **Users and rows.** Create the three synthetic users. Grant the reviewer platform owner through `platform_owner_grant_events`. Insert Org A's entitlement row and its `text_excerpts` data-policy row.
5. **Run.** Follow the README run order (scenarios 1–3). Capture canonical row counts before and after.
6. **Score.** Score with `evaluator/README.md`. Keep `evaluator/` hidden from both actors until scoring.
7. **Gates.** Reuse the qualified decomposed-mode gates (`60-final-verdict.json` from P5 run 3) and record the token and latency budget.

## What was verified offline at this candidate

See the main report, §C (FDE suites). The FDE and Workflow Assessment unit suites and the FDE plan-approval SQL suite run in a disposable database.
