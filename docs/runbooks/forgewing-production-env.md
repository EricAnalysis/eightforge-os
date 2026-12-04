# Forgewing production environment manifest

The single list of every setting that decides whether, where and how Forgewing
(EightForge's AI layer) may call a model in production. Secrets are named, never
shown. Related:
- [architecture](../architecture/forgewing.md)
- [recovery activation](forgewing-recovery-activation.md)
- [Engineering Worker](forgewing-engineering-worker.md)

## How a provider call is allowed

Every gate fails closed, and every switch is strict `=== '1'`. `true`, `yes`,
`on`, `0` and empty all mean off. A call happens only when **all** of these hold:

1. **Kill switch.** `FORGEWING_SHADOW_ENABLED=1`. This is the master switch;
   every other flag is AND-ed with it.
2. **Workflow switch.** The workflow's own `*_ENABLED=1`.
3. **Qualification ceiling (code, not env).** The workflow's policy ceiling must
   allow it. No env value can raise a ceiling.
4. **Qualified model (code, not env).** The resolved model must be in
   `FORGEWING_QUALIFIED_MODELS` (`lib/forgewing/runtime/modelConfig.ts`).
   Otherwise the result is `model_unqualified`.
5. **Organization entitlement.** The latest `organization_forgewing_entitlement_events`
   row for the org has `enabled=true`. No row means not entitled.
6. **Data policy.** The latest `organization_forgewing_data_policy_events` row
   has `approved=true` for every content class the request sends
   (`text_excerpts`, `page_region_images`). No row means denied.
7. **Durable budget.** The workflow's daily cap is `> 0` (default `0`, which
   means no calls), and `reserve_forgewing_provider_call` grants a slot.
8. **Provider credentials.** `ANTHROPIC_API_KEY` is set.

Steps 5-7 apply to every customer-content workflow: Project Ask, value
reading, case investigation and Workflow Assessment (S3). Extraction shadow and
recovery tasks check the kill switch, their switch, entitlement and an approved
`text_excerpts` data policy (steps 5-6), then reserve one slot of a durable
daily budget before every provider call (step 7, census D2):
`FORGEWING_EXTRACTION_SHADOW_DAILY_CAP` (the five shadow tasks, one shared
budget) and `FORGEWING_EXTRACTION_RECOVERY_DAILY_CAP` (recovery V2), each
0-500, default `0` (no calls). The in-request call budget (`FORGEWING_MAX_CALLS`)
still applies on top.

## Kill switch, model and provider

| Variable | Default | Meaning |
|---|---|---|
| `FORGEWING_SHADOW_ENABLED` | off | Master kill switch for all Forgewing provider work, entitlement lookups included |
| `ANTHROPIC_API_KEY` | none | Secret. Without it every provider path is "not configured" |
| `FORGEWING_MODEL` | unset = `claude-sonnet-5-5` (code default) | **Leave unset** (Sonnet 5.5). Pins the structured tasks, Workflow Assessment, repository planning and the Extraction Investigator. Only an approved model runs (`FORGEWING_CAPABILITY_MODEL_POLICIES` in `lib/forgewing/runtime/modelConfig.ts`); anything else is `model_unqualified`. Active models: `claude-sonnet-5-5`, `claude-opus-5-5` (`lib/server/ai/forgewingModelRegistry.ts`); `claude-sonnet-4-6` is retired and refused |
| `FORGEWING_RECOVERY_V2_MODEL` | unset = `claude-sonnet-5-5` | Recovery V2 only; `FORGEWING_MODEL` never moves it. Activation types stay `disabled` (Phase 17 v12/v13 failures on Sonnet 5.5 stand) |
| `FORGEWING_CASE_INVESTIGATION_MODEL` | unset = `claude-sonnet-5-5` | Case Investigation only (code ceiling `disabled`; v4 failed on Sonnet 5.5) |
| `FORGEWING_PROJECT_ASK_MODEL` | unset = `claude-sonnet-5-5` (code default) | **Leave unset.** Ask's pin. The operator may explicitly select Opus 5.5 in the ForgeWing Ask bar. Approved: `claude-sonnet-5-5`, `claude-opus-5-5`. `claude-sonnet-4-6` is retired and refused, even when pinned. An unapproved model returns `ai_model_unqualified` before any context, budget or provider call |
| `FORGEWING_SUSPENDED_MODELS` | unset | Comma-separated emergency deny list. A suspended model fails closed; nothing is substituted |
| `ANTHROPIC_MODEL` | `claude-sonnet-5-5` | Shared model for the internal orchestrator and the extractor diagnostic only; a retired or suspended model is refused. **No longer selects any ForgeWing or Ask model** |
| `ANTHROPIC_EXTRACTOR_MODEL` | `ANTHROPIC_MODEL` | Extractor diagnostic only |
| `FORGEWING_TIMEOUT_MS` | unset = the model's registry timeout (`8000` for the active models); max `8000` | Shadow structured-task and Recovery V2 timeout. Leave unset; see `docs/runbooks/forgewing-sonnet-55-cutover.md` |

Approval is per capability, in code (2026-12-04 owner-directed Sonnet 5.5
default). The environment can pin an approved model or suspend one; it can
never approve one.

## Workflows

| Workflow | Switch | Daily cap (per org, trailing 24 h) | Ceiling (code) | Content class | Output |
|---|---|---|---|---|---|
| Project Ask | `FORGEWING_PROJECT_ASK_ENABLED` | `FORGEWING_PROJECT_ASK_DAILY_CAP` (0-500) | `enabled` | `text_excerpts` | Read-only explanation |
| Project Ask: operator guidance ([architecture](../architecture/forgewing-project-intelligence.md)) | `FORGEWING_PROJECT_ASK_GUIDANCE_ENABLED`, on top of every Project Ask gate | Spends `FORGEWING_PROJECT_ASK_DAILY_CAP` | `enabled` (Ask's), plus its own switch, default off | `text_excerpts` | Validated recommendation. With the switch off or any gate closed, the deterministic recommendation is returned and no provider is called |
| Value reading | `FORGEWING_VALUE_READING_ENABLED` | `FORGEWING_VALUE_READING_DAILY_CAP` | **`disabled`**: B4.6 failed; B4.6.1 not qualified | `page_region_images` (+`text_excerpts`) | Immutable proposal; truth only via a human assertion |
| Case investigation | `FORGEWING_CASE_INVESTIGATION_ENABLED` | `FORGEWING_CASE_INVESTIGATION_DAILY_CAP` | **`disabled`**: model-blocked / parked (v2 and v3 failed on Sonnet 4.6, v4 on Sonnet 5.5) | `text_excerpts` | Advisory |
| Extraction Investigator | `FORGEWING_EXTRACTION_INVESTIGATOR_ENABLED` | Spends `FORGEWING_CASE_INVESTIGATION_DAILY_CAP` (checks `case_investigation` eligibility with `text_excerpts`) | **`disabled`** (`EXTRACTION_INVESTIGATION_POLICY`): Run 4 FAIL 2/3 on Sonnet 4.6 | `text_excerpts` | Verified investigation of one document; advisory |
| General investigation (multi-step read tools) | `FORGEWING_GENERAL_INVESTIGATION_ENABLED` | none of its own yet | **`disabled`** (`FORGEWING_GENERAL_POLICY`), and `FORGEWING_GENERAL_QUALIFIED_MODELS` is empty (code), so the route returns 503 whatever the switch says | `text_excerpts` | Read-only answer; the chat's coordination step also refuses it while disabled |
| Workflow Assessment (S3, #237) | `FORGEWING_WORKFLOW_ASSESSMENT_ENABLED` | `FORGEWING_WORKFLOW_ASSESSMENT_DAILY_CAP` | `enabled` | `text_excerpts` | Non-authoritative assessment; human review |
| Plan V2 repository guidance | `FORGEWING_REPOSITORY_PLAN_GUIDANCE_ENABLED` | none (worker-hosted, job-bounded) | env | repository content, plus the step text of the human-reviewed workflow specification or of a triaged improvement signal (B8.3d) (platform-internal; no entitlement gate). **Operator-reported improvements (G-6)** additionally need the organization's data policy for `anthropic` / `text_excerpts`: checked at job creation (409 `provider_disclosure_not_authorized`), in the job RPC and at the worker source read | Non-authoritative plan; human engineering review |
| Region classification | `FORGEWING_REGION_CLASSIFICATION_ENABLED` | durable `FORGEWING_EXTRACTION_SHADOW_DAILY_CAP` (+ in-request `FORGEWING_MAX_CALLS`) | env | document text | Shadow artifact (TTL) |
| Table continuation | `FORGEWING_TABLE_CONTINUATION_ENABLED` | durable `FORGEWING_EXTRACTION_SHADOW_DAILY_CAP` (+ in-request `FORGEWING_MAX_CALLS`) | env | document text | Shadow artifact |
| Column mapping | `FORGEWING_COLUMN_MAPPING_ENABLED` | durable `FORGEWING_EXTRACTION_SHADOW_DAILY_CAP` (+ in-request `FORGEWING_MAX_CALLS`) | env | document text | Shadow artifact (never activates a mapping) |
| Observation arbitration | `FORGEWING_OBSERVATION_ARBITRATION_ENABLED` | durable `FORGEWING_EXTRACTION_SHADOW_DAILY_CAP` (+ in-request `FORGEWING_MAX_CALLS`) | env | document text | Shadow artifact |
| Pricing interpretation | `FORGEWING_PRICING_INTERPRETATION_ENABLED` | durable `FORGEWING_EXTRACTION_SHADOW_DAILY_CAP` (+ in-request `FORGEWING_MAX_CALLS`) | env | document text | Shadow artifact |
| Recovery V2: continuation attribution, header-role selection | `FORGEWING_EXTRACTION_RECOVERY_V2_ENABLED` | durable `FORGEWING_EXTRACTION_RECOVERY_DAILY_CAP` (+ in-request) | **`controlled`** (`corpus_qualified`) | document text | Immutable proposal; human review, then a processing run |
| Recovery V2: multi-observation pricing cluster | `FORGEWING_RECOVERY_V2_PRICING_CLUSTER_ENABLED` | durable `FORGEWING_EXTRACTION_RECOVERY_DAILY_CAP` (+ in-request) | **`disabled`** | — | — |
| Recovery V1: pricing rate cluster | `FORGEWING_PRICING_RATE_CLUSTER_RECOVERY_ENABLED` | durable `FORGEWING_EXTRACTION_RECOVERY_DAILY_CAP` (+ in-request) | **`disabled`** | — | — |

## Bounds (tuning, never enablement)

| Variable | Default | Range |
|---|---|---|
| `FORGEWING_MAX_CALLS` | 1 | 1-4 per document run |
| `FORGEWING_TIMEOUT_MS` | 3000 | 100-8000 (shadow and recovery tasks) |
| `FORGEWING_MAX_OUTPUT_TOKENS` | 800 | 128-2000. Not read for Sonnet 5.5 structured tasks: that model gets a fixed 2,000-token allowance in code (`FORGEWING_STRUCTURED_TASK_OUTPUT_TOKENS_BY_MODEL`; adaptive thinking truncated 3/11 calls at 800). Recovery V2 keeps its own 400 |
| `FORGEWING_WORKFLOW_ASSESSMENT_TIMEOUT_MS` | 600000 | 1000-600000 (one attempt fits the 660 s route; see D2/D4 note below) |
| `FORGEWING_WORKFLOW_ASSESSMENT_MAX_OUTPUT_TOKENS` | 26000 | 800-26000 |
| `FORGEWING_WORKFLOW_ASSESSMENT_GENERATION` | unset (single call) | `decomposed` only; **do not set until the P5 live qualification passes** (see decomposed note below) |
| `FORGEWING_REPOSITORY_PLAN_TIMEOUT_MS` | 60000 | 1000-120000 |
| `FORGEWING_REPOSITORY_PLAN_MAX_OUTPUT_TOKENS` | 8000 | 1024-16000 |
| `FORGEWING_SHADOW_TTL_DAYS` | 5 | Shadow artifact retention (cleanup cron `17 3 * * *`) |

Out-of-range values fall back to the default and log a warning. Non-Forgewing
Claude calls use fixed bounds in `lib/server/ai/claudeRequestOptions.ts`
(S6): reserved calls get 45 s and no retry; internal diagnostics get 90 s and
one retry.

Workflow Assessment capacity (D2 and D4, 2026-11-06). A live call on the synthetic pilot
intake reached the old 4,000-token cap after 76.9 s, so D2 allowed
20,000 output tokens and a 420 s timeout. A second call at a 16,000 cap truncated
after 277.9 s with 11 of 12 sections written. At the 20,000 cap the same intake
completed in 17,333 tokens and 314.4 s; a later run with the v4 field contract used
19,988 tokens and 344.0 s, 12 under the cap. D4 therefore allows 26,000 output
tokens and a 600 s timeout. Both internal routes
(`/api/internal/workflow-assessment` and its sweep) declare `maxDuration = 660`.
That needs Vercel Pro or Enterprise with Fluid compute, whose maximum is 800 s;
Hobby is capped at 300 s. The sweep makes one attempt per run. The shared Claude
client raises Node fetch's 300 s header and body defaults to 720 s
(`CLAUDE_TRANSPORT_TIMEOUT_MS`), so the per-call timeout is always the one that
fires.

Decomposed generation (P4, 2026-11-06; not active). With `FORGEWING_WORKFLOW_ASSESSMENT_GENERATION=decomposed`
an enabled assessment runs as stage A (structure and determinism, fixed grammar; 20,000 tokens, 400 s)
then stage B (one detail record per step, batches of at most 30 steps in parallel; 8,000 tokens, 200 s
per call): at most 3 provider calls per attempt, no retries. One attempt is still one claim and one
organization budget slot, and the two-attempt lifetime limit is unchanged. Each provider call writes its
own `forgewing_provider_call_observations` row with its own outcome. Nothing is persisted unless the
composed assessment passes the strict schema and the shared final validation. Stage A plus stage B is
600 s, inside the 660 s routes. Any other value, or unset, keeps the single-call path.

## Organization ledgers (database, not env)

Entitlement and data policy are append-only audited events. They are written by
an operator on a trusted connection, and no product code grants them.

```sql
-- Entitle an organization (Core + Forgewing).
INSERT INTO public.organization_forgewing_entitlement_events (organization_id, enabled, reason, recorded_by)
VALUES ('<org uuid>', true, '<contract / order reference>', '<auth.users id of the approver>');

-- Authorize a content class for a provider. Required per class.
INSERT INTO public.organization_forgewing_data_policy_events
  (organization_id, provider, content_class, approved, terms_reference, reason, recorded_by)
VALUES ('<org uuid>', 'anthropic', 'text_excerpts', true, '<DPA clause / agreement id>', '<why>', '<auth.users id>');
```

Revoke by inserting `enabled=false` or `approved=false`; the latest event wins.
Always record `recorded_by`.

## Hosts, crons and secrets

| Item | Where | Notes |
|---|---|---|
| `CRON_SECRET` | Vercel | Internal routes return 503 without it. Crons: shadow cleanup `17 3 * * *`, Workflow Assessment sweep `41 4 * * *` (one attempt per sweep, 660 s route) |
| Engineering Worker | Separate host (`Dockerfile.worker`) | `FORGEWING_ENGINEERING_WORKER_ACCESS_TOKEN` (dedicated-role JWT), `FORGEWING_REPOSITORY_ROOT=/repository`, `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `ANTHROPIC_API_KEY`, optionally `FORGEWING_REPOSITORY_PLAN_POLL_INTERVAL_MS` / `FORGEWING_REPOSITORY_PLAN_ONE_SHOT`. Never on Vercel |
| Legacy OpenAI Instructor assist | Vercel | **Provider path disabled (D4).** The opt-in `EIGHTFORGE_INSTRUCTOR_ENABLED=1` is kept, but no provider client is built: OpenAI is not an approvable data-policy provider and the path has no entitlement, budget or qualified model. The assist is skipped with an auditable warning. Evidence-only (S1) |
| Legacy document AI enrichment | Per org | **Provider path disabled (D4).** An org with `analysis_mode='ai_enriched'` gets a stored result with an auditable `disabled` note and no provider call (Claude used an unqualified legacy model; OpenAI is not an approvable data-policy provider). Evidence-only (S1). Re-enabling is a governed project |

## Intended production state (hardening complete, nothing newly enabled)

```text
FORGEWING_SHADOW_ENABLED=<as currently operated>
# FORGEWING_MODEL and FORGEWING_PROJECT_ASK_MODEL unset: Sonnet 5.5 (2026-12-04).
FORGEWING_TIMEOUT_MS=8000
# Every workflow switch stays as currently operated. Qualification-blocked
# workflows (value reading, case investigation, V1 / multi-cluster recovery)
# cannot run regardless of their switch.
# Daily caps default to 0: set a cap only when enabling that workflow for an
# entitled, data-policy-approved organization.
```

## Rollback

Each line is the fastest safe stop. Nothing is deleted, and reviewed values stay
valid.

- **Everything:** unset `FORGEWING_SHADOW_ENABLED`. Every provider path stops.
  Pending proposals stay as evidence.
- **One workflow:** unset its `*_ENABLED`, or set its daily cap to `0`.
- **One organization:** insert a revoking entitlement event, or a revoking
  data-policy event per class.
- **The Engineering Worker:** stop its container. Queued jobs wait.
- **A model problem:** there is no Sonnet 4.6 pin any more (retired 2026-12-04).
  Hide Opus by adding `claude-opus-5-5` to `FORGEWING_SUSPENDED_MODELS`; stop one
  capability with its `*_ENABLED` switch or daily cap; or pin it to the other active
  model with its own pin variable. An unapproved, retired or suspended model fails closed.
