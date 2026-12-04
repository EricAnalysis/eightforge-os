# ForgeWing Sonnet 5.5 default: production cutover

Status: implemented on `claude/forgewing-sonnet-55-production` (on Codex's `codex/forgewing-v1-model-integration` at `075c79b`). Hosted deployment needs final human approval. `V1_RELEASE_HOLD` and every unrelated release restriction stay as they are.

## What changes

| Capability (entry point) | Model after cutover | Restriction kept |
|---|---|---|
| Project Ask (`POST /api/projects/[id]/ask`) | **Sonnet 5.5 default**. **Opus 5.5** when the operator selects it in the ForgeWing Ask bar | All Ask gates: entitlement, data policy, daily cap, reservation, returned-model identity, complete-response check |
| Operator Guidance (Ask `operator_guidance` mode) | Its own set, Sonnet 4.6 only (`resolveOperatorGuidanceModel`). The Ask pin and default never move it; an explicit 5.5/Opus selection is refused | `FORGEWING_PROJECT_ASK_GUIDANCE_ENABLED` stays off. The 4.6 v2 run failed 14/24, and the deterministic answer stays the default |
| Shadow structured tasks: region classification, table continuation, column mapping, observation arbitration, pricing interpretation, pricing rate-cluster recovery | **Sonnet 5.5 default** | Master and per-task switches; output stays non-authoritative shadow evidence |
| Workflow Assessment (FDE) | **Sonnet 5.5 default** | Activation, entitlement, cap, reviewer approval. Its 26,000-token and 600 s contract was calibrated on 4.6 (see "Watch") |
| Engineering Planning (repository-plan worker) | **Sonnet 5.5 default** once the worker host runs this commit | Platform review, disclosure and job gates |
| Extraction Investigator | Sonnet 5.5 when enabled | **Code ceiling stays `disabled`** |
| Recovery V2 continuation | **Sonnet 4.6, isolated** (`FORGEWING_RECOVERY_V2_MODEL`) | Phase 17 v12 NOT QUALIFIED on Sonnet 5.5, plus the owner's stop rule |
| Case Investigation | Sonnet 4.6, isolated; disabled | v4 FAILED on Sonnet 5.5 |
| Priced Value Reading | Sonnet 4.6; disabled | Not every class qualified on Sonnet 5.5 |
| General conversation (`/api/projects/[id]/forgewing`) | unchanged: empty model list, code ceiling `disabled` | Needs its own replay qualification |
| Internal orchestrator and extractor diagnostic | `ANTHROPIC_MODEL`, default now Sonnet 5.5 | Orchestrator returns 404 in production |

How approval works now:
- Approval is per capability, in code: `FORGEWING_CAPABILITY_MODEL_POLICIES` and `PROJECT_ASK_QUALIFIED_MODELS`. The environment can pin an approved model or suspend one, never approve one.
- There is no automatic fallback.
- `ANTHROPIC_MODEL` no longer selects any ForgeWing or Ask model.
- In the Ask bar, Sonnet 4.6 is offered only while it is pinned as the rollback default.

## Production environment (Vercel, Production scope)

Change exactly these:

```text
FORGEWING_MODEL                 delete it (unset = claude-sonnet-5-5); the env runbook previously set claude-sonnet-4-6
FORGEWING_PROJECT_ASK_MODEL     delete it if set (unset = claude-sonnet-5-5)
FORGEWING_TIMEOUT_MS            8000   (shadow structured tasks; 3000 timed out Sonnet 5.5 in Phase 17)
FORGEWING_RECOVERY_V2_MODEL     leave unset (claude-sonnet-4-6)
FORGEWING_SUSPENDED_MODELS      leave unset
ANTHROPIC_MODEL                 leave as is; it no longer affects ForgeWing
```

Change nothing else: every `*_ENABLED` switch, daily cap, entitlement and data-policy event stays as currently operated. The Engineering Worker host gets the same two deletions when it is redeployed on this commit.

## Deployment sequence

1. **Approve.** A human approves this exact commit and tree (see the commit recorded in `docs/audits/forgewing-model-upgrade-2026-12-04/README.md`) and the capability table above.
2. **Check migrations.** This candidate adds none; Codex's branch adds `20261204053516_engineering_evidence_access_audit.sql`. A merge to `main` auto-applies migrations to production, so if that migration is in the merged range, either approve it as part of the release or split it out first. The model upgrade does not depend on it.
3. **Open the PR** from this branch and merge after review. Vercel builds the commit.
4. **Set the environment** above on Production before promoting, or redeploy afterwards. Variables are read at request time, but a fresh deploy guarantees no warm instance is still running the old code.
5. **Verify after deploy, read-only plus one Ask:**
   - Ask one question in a pilot organization that is already entitled and data-policy approved. The response badge must show `claude-sonnet-5-5`.
   - The newest `forgewing_provider_call_observations` row must show matching requested and returned model, `end_turn`, and token counts.
   - The Ask bar's model list must show Sonnet 5.5 (default) and Opus 5.5 only.
   - An unapproved `requestedModel` must return `ai_model_unqualified` with no reservation.
6. **Engineering Worker:** redeploy its container on the same commit with the same environment change.

## Rollback (no code change, no data change)

| Problem | Action |
|---|---|
| Change the Ask default back to 4.6 | `FORGEWING_PROJECT_ASK_MODEL=claude-sonnet-4-6`, then redeploy. Explicit Sonnet 5.5 selection remains available. |
| Stop Sonnet 5.5 Ask selection entirely | Pin `FORGEWING_PROJECT_ASK_MODEL=claude-sonnet-4-6` and set `FORGEWING_SUSPENDED_MODELS=claude-sonnet-5-5`, then redeploy. This suspension also blocks Sonnet 5.5 on other paths; pin approved 4.6 models there as needed. |
| Structured tasks, Workflow Assessment or planning on Sonnet 5.5 | `FORGEWING_MODEL=claude-sonnet-4-6`, then redeploy (and the worker) |
| Hide Opus 5.5 | `FORGEWING_SUSPENDED_MODELS=claude-opus-5-5` |
| Stop a model everywhere at once | Add it to `FORGEWING_SUSPENDED_MODELS`. Paths using it refuse; nothing is substituted. Pin 4.6 on those paths to restore service |
| Stop ForgeWing entirely | Unset `FORGEWING_SHADOW_ENABLED` (master switch) |
| Code rollback | Redeploy the previous production deployment. No migration to reverse |

Qualification evidence, reservations, observations and audit records are kept in every case.

## Watch after cutover

- **Workflow Assessment capacity.** Its 26,000-token and 600 s contract was measured on 4.6. On Claude 5, adaptive thinking shares `max_tokens`. A truncated or timed-out assessment fails closed (no proposal, nothing written), but watch the first sweeps' outcomes in `forgewing_provider_call_observations`.
- **Shadow task latency at `FORGEWING_TIMEOUT_MS=8000`.** Timeouts produce no shadow evidence; canonical truth is unaffected.
- **Structured-task output on Sonnet 5.5.** 800 tokens truncated 3/11 real-input calls (`forgewing-sonnet-55-structured-truncation.md`). Sonnet 5.5 now gets a 2,000-token allowance in code, with no environment change. Do not push the structured default until the v2 measurement passes. Watch `stop_reason = max_tokens` in `forgewing_provider_call_observations`: column mapping logs a truncated call as `succeeded`.
- **Opus 5.5 cost** ($4 / $20 per Mtok, against Sonnet's $2 / $10). Usage is counted against the same per-organization daily cap.
