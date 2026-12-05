# ForgeWing consolidated runtime corrective implementation (2026-12-04)

Input: the Sonnet 5.5 and Opus 5.5 live checks (both `GAPS_FOUND`, preserved unmodified in `5f626e6`), and the owner's directive that supersedes per-capability timeouts with one 180-second ceiling. No paid call, push, merge, deploy or production data change.

## Findings and corrections

| Finding | Correction |
|---|---|
| Column Mapping and Pricing Interpretation passed the 8 s bound | One ceiling, `FORGEWING_AI_REQUEST_TIMEOUT_MS` = 180 s (model registry), for structured tasks, Recovery V2, Ask, Operator Guidance, Investigators, Value Reading, Case Investigation, the orchestrator, the extractor diagnostic, the shared client and repository-plan reasoning. Workflow Assessment keeps 600 s. Output allowances unchanged. |
| Sonnet Investigator answer refused `unsupported_value_type` | Instructions never stated the form of a value per `valueType`, and the schema allowed any scalar. Contract v5 states it and narrows the schema per request. Verifier unchanged. The raw answer was not recorded, so this cause is inferred from the code, not observed. |
| Three Opus "Connection error." calls | Cause not established. They stay unmeasured. Connection loss is now its own outcome (`provider_connection_failed`), and the transport error code is logged. No retry or fallback added. |
| Reservations counted calls, not money | Model-priced reservation on the existing ledger, settled by the recorded actual cost; organization-wide trailing-24-hour cap; count caps unchanged. |

## Configuration

- `FORGEWING_AI_REQUEST_TIMEOUT_MS`: may lower the ceiling (1000 to 180000).
- `FORGEWING_TIMEOUT_MS`: still caps structured tasks and Recovery V2 (now 100 to 180000). **A low value left in an environment still applies; remove it.**
- `FORGEWING_DAILY_SPEND_CAP_USD`: default 10, 0 to 1000, per organization.
- AI routes declare `maxDuration = 300`. The tool conversation shares 280 s across its rounds.

## Migration

`20261205000000_forgewing_model_aware_spend.sql`: two nullable columns on the reservation ledger, one on observations, one new function, one widened outcome check. The count-only function is unchanged. **It must be applied before this code runs**, or every TypeScript reservation fails closed. Not applied or replayed against Postgres here.

## Not done

1. **Workflow Assessment is outside the dollar cap.** It reserves inside its SQL claim function, which records no cost. It keeps its count cap and two-attempt limit. Closing this means passing a cost through the fenced claim functions, which needs its own qualification.
2. **Document processing has one 300 s host budget.** Shadow and recovery calls run inside it, so several slow calls can exhaust it even though each is under 180 s. Moving them to a background executor was not done.
3. Reservation estimates are fixed per-workflow token bounds, not measured per request; settlement corrects them when usage is recorded. Calls without a recorded observation keep the estimate.
4. The v5 Investigator request and the new timeouts have no live evidence. The live-check manifests now differ from current source and remain historical.

## Frozen records

Operator Guidance bars keep their 45 s (the harness constant no longer follows the runtime option). `lib/valueReadingContract.ts` keeps 8 s as its record. The v4 Investigator request digests stay, and the test now asserts the current request differs.
