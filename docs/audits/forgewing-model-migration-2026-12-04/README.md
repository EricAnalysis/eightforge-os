# ForgeWing model migration (2026-12-04)

Owner directive: "EightForge — Complete ForgeWing Model Migration". Branch `claude/forgewing-sonnet-55-production`, local and unpushed. No paid call, qualification run, push, merge or deploy was made.

> **Corrected 2026-12-04** after Codex's audit of `4b7d46d` (`CODEX-AUDIT-4b7d46d.md`). The corrective implementation and its finding-by-finding record are in `CORRECTIVE-IMPLEMENTATION.md`. Statements below that the audit showed wrong are marked *(corrected)*; the rest of this record describes `4b7d46d` as committed.

Result: Sonnet 5.5 is the default model for every ForgeWing capability, Opus 5.5 the explicitly selectable alternative, and Sonnet 4.6 is retired (refused on every path, even when pinned). Operating detail: `docs/runbooks/forgewing-sonnet-55-cutover.md`.

*(corrected)* "Default model" here means compatibility only: the model a capability uses when it runs. It is not behavioral qualification (no capability gained a passing qualification from this migration) and not activation (no switch, ceiling, entitlement or cap moved).

## Design

- **One registry** (`lib/server/ai/forgewingModelRegistry.ts`, pure, no imports) holds everything model-specific: role, sampling, reasoning per request type (structured, investigation, image reading), output allowances, default timeouts and pricing. Adding a model is one entry there.
- **Compatibility is separate from availability.** Every capability's compatible list is the registry's active models. Availability gates are untouched: activation switches, code ceilings (`disabled` for General conversation, Case Investigation, Extraction Investigator), entitlement, data policy, daily caps, the guidance switch, the engineering workflow gate and the platform-owner check.
- *(corrected)* Recovery V2 is not `disabled`: header-role selection and continuation run at their `controlled` ceilings whenever the master and Recovery V2 switches are on, with human review. At `4b7d46d` it ran on the structured-task shape and limits, and the registry allowance overrode a lower operator cap (Codex F1/F2); it now has its own request shape and limits.
- **Per-capability pins stay.** `FORGEWING_RECOVERY_V2_MODEL` and `FORGEWING_CASE_INVESTIGATION_MODEL` still isolate their capability from `FORGEWING_MODEL`; Ask and Operator Guidance keep their own resolvers.

## Incompatibilities fixed

| Issue | Where | Fix |
|---|---|---|
| `temperature: 0` sent to Claude 5 | Value Reading production client | New adapter `valueReadingProviderClient.ts` wraps the frozen B4.5 builder and applies the registry shape (frozen `valueReadingClient.ts` untouched) |
| Model ids compared in code (`=== 'claude-sonnet-5-5'`) | `client.ts`, `caseInvestigationClient.ts`, investigate route | Registry reasoning helpers |
| Opus 5.5 missed `between_tools` in the investigate route | investigate route | Registry `investigation` reasoning |
| Silent truncation (column mapping, region classification, table continuation, observation arbitration) | `client.ts`, `observedProviders.ts` | One shared completeness check: `max_tokens` is `provider_truncated_output`, any other incomplete answer `provider_incomplete`, on every model |
| Hardcoded output ceilings (800 shadow tasks, 400 Recovery V2, 300 Value Reading) | tasks, `modelConfig.ts`, `valueReadingEngine.ts` | Registry allowances: 2,000 structured, 500 image reading |
| 3,000 ms default timeout | `modelConfig.ts` | Registry timeout (8,000 ms) when `FORGEWING_TIMEOUT_MS` is unset |
| Outdated allowlists (4.6-only guidance, empty general/engineering lists, 4.6 rollback entries, worker preflight list) | `askModel.ts`, `forgewingGeneralPolicy.ts`, `forgewingEngineeringInvestigation.ts`, `forgewingModelOptions.ts`, worker preflight | Registry active models |
| Retired model not refused by the extractor diagnostic | `extractorDiagnosticAgent.ts` | Retired/suspended check |
| Connectivity test route on `claude-3-5-haiku-20241022` | `app/api/test/anthropic/route.ts` | Registry default |
| `ANTHROPIC_MODEL` selected Value Reading's model | Value Reading | `value_reading` capability policy |

## Preserved

- Every freeze, manifest, result and artifact under `docs/audits/**` and `scripts/evaluation/artifacts/**` is unchanged. The 2026-12-04 model-upgrade audit README gets only a "superseded" banner.
- Frozen sources stay byte-identical: `valueReadingClient.ts` (B4.6.1 contract), the v3 scoped-config candidate, every Phase 17 / Value Reading / Case Investigation qualification client.
- *(corrected)* `phase17Pins.ts` was not byte-identical: `f921343` added two candidate blocks and a non-null assertion to it. The blocks moved out to `phase17ClientCandidateHistory.ts`; one character (`body.temperature!`) remains and needs an owner decision (see `CORRECTIVE-IMPLEMENTATION.md`).
- The migrated client is recorded as a new **unqualified** Phase 17 identity (`phase17ModelMigrationClientCandidate.ts`, `phase17-continuation-model-migration-v4`). The v13 tests now prove the frozen v13 contract is preserved and that its runner refuses the migrated source.
- Historical failures stand and are named in the policy basis: Phase 17 v12/v13, Case Investigation v4, Value Reading B4.6/B4.6.1, Operator Guidance v1/v2.
- The 2026-12-03 self-improvement preflight record is kept. The current preflight is `self-improvement-preflight.json` here. It differs only by the removed `no_qualified_model_selected_for_scenario` blocker; `paid_run_not_authorized`, the rubric and the disabled engineering gate still block it.

## Verification (local)

- `npx tsc --noEmit`: clean.
- Targeted vitest over the 181 affected test files: all pass except 18 tests in `phase17Run.test.ts` (17) and `phase17Sonnet55Run.test.ts` (1). Those fail identically on a clean checkout of `939f159` (pre-existing contract-pin drift from earlier client changes).
- `importBoundaries.test.ts` fails under parallel load and passes alone (71/71), as before.
- Not run: full suite, `npm run build`, browser, any provider call.

## Open items

- **No live call on the migrated request shapes.** Opus 5.5 on any path, Value Reading with `between_tools` at 500 tokens, Case Investigation contract v5, and Operator Guidance on Claude 5 have no provider evidence in this repository. The directive excluded paid runs.
- **The v2 structured-allowance measurement** (`4f918444…`) must run from a checkout of `8054335`. The branch tip refuses it with `source_digest_drift`, which was already true at `939f159`.
- **Frozen qualification harnesses still target Sonnet 4.6** (Phase 17 accepted contract, Operator Guidance contract). They are historical and now refuse the current source; any new qualification would need a new contract.
- **Workflow Assessment's 26,000-token / 600 s contract** was calibrated on 4.6 and is unchanged.
- **The 18 pre-existing Phase 17 run-test failures** need their own fix (a harness candidate update); they were not introduced here.
