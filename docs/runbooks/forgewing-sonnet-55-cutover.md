# ForgeWing model migration: production cutover

Status: implemented on `claude/forgewing-sonnet-55-production` under the 2026-12-04 owner directive "Complete ForgeWing Model Migration". Local and unpushed. Hosted deployment needs final human approval. `V1_RELEASE_HOLD` and every unrelated release restriction stay as they are.

Sonnet 5.5 (`claude-sonnet-5-5`) is the default model for every ForgeWing capability. Opus 5.5 (`claude-opus-5-5`) is the explicitly selectable alternative. Sonnet 4.6 is retired: refused on every path, even when pinned.

## Compatibility is not availability

- **Compatibility** is code, in one place: `lib/server/ai/forgewingModelRegistry.ts`. It records each model's role (default, alternative, retired), its request shape (sampling, reasoning per request type), its output allowances, its default timeouts and its pricing. Every capability's compatible list is the registry's active models.
- **Availability** is unchanged. Each capability still runs only when its own activation switches, code ceilings, entitlement, data policy and daily cap allow it. Making a model compatible activated nothing.

## Capabilities after cutover

| Capability (entry point) | Model | Availability (unchanged) |
|---|---|---|
| Project Ask (`POST /api/projects/[id]/ask`) | Sonnet 5.5 default; Opus 5.5 when the operator selects it | All Ask gates: entitlement, data policy, daily cap, reservation, returned-model identity, complete-response check |
| Operator Guidance (Ask `operator_guidance` mode) | Sonnet 5.5 default; Opus 5.5 on explicit selection. Own resolver: the Ask pin never moves it | `FORGEWING_PROJECT_ASK_GUIDANCE_ENABLED` stays off. Historical results (v1 VOID, v2 FAILED on 4.6) stand |
| Shadow structured tasks: region classification, table continuation, column mapping, observation arbitration, pricing interpretation, pricing rate-cluster recovery | Sonnet 5.5 default | Master and per-task switches; output stays non-authoritative shadow evidence |
| Recovery V2 (continuation, header-role selection) | Sonnet 5.5 default (own pin `FORGEWING_RECOVERY_V2_MODEL`); Opus 5.5 on explicit pin | Executable whenever `FORGEWING_SHADOW_ENABLED` and `FORGEWING_EXTRACTION_RECOVERY_V2_ENABLED` are both on: header-role selection and continuation run at their `controlled` code ceilings, and every result needs human review. Its own registry request shape and limits (below). Phase 17 v12/v13 failures on Sonnet 5.5 stand and cover only the shared structured shape it used then |
| Workflow Assessment (FDE) | Sonnet 5.5 default | Activation, entitlement, cap, reviewer approval |
| Engineering Planning (repository-plan worker) | Sonnet 5.5 default once the worker host runs this commit | Platform review, disclosure and job gates |
| Extraction Investigator | Sonnet 5.5 default | Code ceiling stays `disabled` |
| Case Investigation | Sonnet 5.5 default (own pin `FORGEWING_CASE_INVESTIGATION_MODEL`) | Code ceiling `disabled`, parked. v4 FAILED result stands |
| Priced Value Reading | Sonnet 5.5 default | `disabled`. B4.6 / B4.6.1 results stand |
| General conversation (`/api/projects/[id]/forgewing`) | Sonnet 5.5 / Opus 5.5 compatible | Code ceiling stays `disabled` |
| Engineering Investigation (platform owner) | Sonnet 5.5 / Opus 5.5 compatible | `engineering_investigation` workflow gate and platform-owner check |
| Internal orchestrator and extractor diagnostic | `ANTHROPIC_MODEL` / `ANTHROPIC_EXTRACTOR_MODEL` (default Sonnet 5.5); only an active registry model that is not suspended runs, checked before any client is built | Orchestrator returns 404 in production. Returned-model identity and the shared completeness rule apply |

## What the shared infrastructure now does

- **Request shape per model and request type, from the registry.** Active models get no sampling parameter (Claude 5 rejects `temperature: 0`). Sonnet 5.5: adaptive thinking at low effort for the six shadow structured tasks; thinking off (`between_tools`, no effort) for Recovery V2, the Extraction Investigator and Value Reading. Opus 5.5 always thinks (`between_tools` and `disabled` are a 400 there), so every Opus request is adaptive at an explicit low effort. No capability compares model identifiers.
- **Output allowances per model.** The six shadow structured tasks: 2,000 tokens on the active models. Recovery V2 has its own allowance: 600 tokens with its own 8,000 ms timeout (v13 measured complete answers at 110-124 tokens and ~90 tokens/s; 2,000 tokens could not finish inside 8,000 ms). Value Reading: 500 tokens on Sonnet 5.5, 1,200 on Opus 5.5 (reasoning plus answer). Reasoning shares `max_tokens` on Claude 5: 800 truncated 3/11 real structured calls, and 400 truncated 40/48 Recovery V2 calls with adaptive thinking.
- **Operator caps are ceilings, never overridden.** With `FORGEWING_MAX_OUTPUT_TOKENS` or `FORGEWING_TIMEOUT_MS` unset, a model gets its registry value. An accepted operator value applies as the lower of the two: a lower operator cap always wins, and no operator value raises a model above its registry limit. A value the operational policy rejects (outside 128-2,000 tokens or 100-8,000 ms) is a warning, and the registry value applies.
- **No silent truncation, one rule.** `lib/server/ai/claudeResponseCompleteness.ts` decides completeness for every provider boundary: structured tasks, Recovery V2, Case Investigation, Value Reading, the document Investigator route, the orchestrator and the extractor diagnostic. `max_tokens` is `provider_truncated_output`, a refusal is `provider_refusal` (adapters) and any other non-final, empty or unmetered response is `provider_incomplete`. Every structured task turns those into an abstained or failed result, never `applied`.
- **Retirement is code.** `FORGEWING_RETIRED_MODELS` derives from the registry. A retired model is refused on every path, pinned or not, and never offered in the Ask bar.

## Production environment (Vercel, Production scope)

```text
FORGEWING_MODEL                     delete it if set (unset = claude-sonnet-5-5)
FORGEWING_PROJECT_ASK_MODEL         delete it if set
FORGEWING_RECOVERY_V2_MODEL         delete it if set
FORGEWING_CASE_INVESTIGATION_MODEL  delete it if set
FORGEWING_TIMEOUT_MS                delete it (unset = the model's 8000 ms); any value set must be 100-8000
FORGEWING_SUSPENDED_MODELS          leave unset
ANTHROPIC_MODEL                     leave unset or set claude-sonnet-5-5; claude-sonnet-4-6 now refuses the orchestrator
```

A leftover `claude-sonnet-4-6` pin anywhere now fails closed (`model_unqualified` / `ai_model_unqualified`) rather than running. Change nothing else: every `*_ENABLED` switch, daily cap, entitlement and data-policy event stays as currently operated. The Engineering Worker host gets the same deletions when it is redeployed on this commit.

## Deployment sequence

1. **Approve.** A human approves this exact commit and tree and the capability table above.
2. **Check migrations.** A merge to `main` auto-applies migrations to production. The branch carries the engineering investigation migrations merged in at `939f159`; approve them as part of the release or split them out first. The model migration itself adds none.
3. **Open the PR** and merge after review.
4. **Set the environment** above on Production, then redeploy so no warm instance runs old code.
5. **Verify after deploy, read-only plus one Ask:** the response badge shows `claude-sonnet-5-5`; the newest `forgewing_provider_call_observations` row shows matching requested and returned model, `end_turn` and token counts; the Ask bar lists Sonnet 5.5 (default) and Opus 5.5 only; a `requestedModel` of `claude-sonnet-4-6` returns `ai_model_unqualified` with no reservation.
6. **Engineering Worker:** redeploy its container on the same commit with the same environment change.

## Rollback

There is no Sonnet 4.6 pin any more: retirement is a reviewed code change.

| Problem | Action |
|---|---|
| Opus 5.5 should not be offered | `FORGEWING_SUSPENDED_MODELS=claude-opus-5-5` |
| One capability misbehaves on Sonnet 5.5 | Unset its `*_ENABLED` switch or set its daily cap to `0`; or pin it to Opus 5.5 with its own pin variable |
| A model must stop everywhere | Add it to `FORGEWING_SUSPENDED_MODELS`. Paths using it refuse; nothing is substituted |
| Stop ForgeWing entirely | Unset `FORGEWING_SHADOW_ENABLED` (master switch) |
| Code rollback | Redeploy the previous production deployment. No migration to reverse |

Qualification evidence, reservations, observations and audit records are kept in every case.

## Watch after cutover

- **Workflow Assessment capacity.** Its 26,000-token and 600 s contract was measured on 4.6. Adaptive thinking shares `max_tokens`. A truncated or timed-out assessment fails closed, but watch the first sweeps.
- **Structured-task output.** The 2,000-token allowance was set after the v1 measurement; the frozen v2 re-measurement (`forgewing-sonnet-55-structured-truncation.md`) has not run. Watch `stop_reason = max_tokens`; it is now a visible `output_truncated` outcome on every task.
- **Shadow task latency at 8,000 ms.** Timeouts produce no shadow evidence; canonical truth is unaffected.
- **Opus 5.5 cost** ($4 / $20 per Mtok, against Sonnet 5.5's $2 / $10), counted against the same per-organization daily cap.
