# ForgeWing production model upgrade: Sonnet 5.5 default, Opus 5.5 selectable

> **Superseded 2026-12-04 by the owner migration directive** (`docs/audits/forgewing-model-migration-2026-12-04/README.md`): Sonnet 4.6 is retired, and every capability below now defaults to Sonnet 5.5 with Opus 5.5 as the alternative. This record is kept as written.

Date: 2026-12-04. Branch `claude/forgewing-sonnet-55-production`, built on Codex's `codex/forgewing-v1-model-integration` at `075c79b`. Local and unpushed. Hosted deployment needs final human approval; the deployment sequence, production environment and rollback are in [`docs/runbooks/forgewing-sonnet-55-cutover.md`](../../runbooks/forgewing-sonnet-55-cutover.md).

## Outcome

| Criterion | State |
|---|---|
| Sonnet 5.5 is the default on eligible paths | **Done.** Project Ask, shadow structured tasks, Workflow Assessment, Engineering Planning and the Extraction Investigator resolve to `claude-sonnet-5-5` with no environment variable set |
| Opus 5.5 selectable where qualified | **Done for Project Ask.** The operator picks it in the ForgeWing Ask bar; it is not approved for structured tasks |
| Executes through the real app in an authorized local environment | **Done, up to the provider boundary** (see "Local application acceptance"). The paid Sonnet 5.5 run is prepared and frozen, and waits for an API key in the process environment |
| Integrity and security boundaries enforced | **Done.** Entitlement, data policy, daily cap, reservation, returned-model identity and the complete-response check are unchanged. An unapproved model is refused before any reservation |
| Committed, ready for controlled deployment | **Blocked.** The model branch is based on an integration line with 78 migrations absent from production main; review the release range first. |
| Structured tasks fit the 800-token cap on Sonnet 5.5 | **FAILED (2026-12-04 measurement).** 3/11 real-input calls stopped at `max_tokens`: column mapping 2/3, pricing interpretation 1/3. Owner chose to raise the cap: Sonnet 5.5 now gets a 2,000-token structured-task allowance in code; the v2 re-measurement (manifest `4f918444…`) is frozen, not run. Do not push the structured default until it passes. See [`forgewing-sonnet-55-structured-truncation.md`](../../runbooks/forgewing-sonnet-55-structured-truncation.md) |
| Restrictions identified and isolated | **Done.** See "Isolated capabilities" |

## How model approval works now

- Approval is per capability, in code: `FORGEWING_CAPABILITY_MODEL_POLICIES` (`lib/forgewing/runtime/modelConfig.ts`) and `PROJECT_ASK_QUALIFIED_MODELS` (`lib/server/ai/askModel.ts`).
- The environment can only pin an approved model, or suspend one with `FORGEWING_SUSPENDED_MODELS`. It can never approve a model.
- There is no automatic fallback. A refused or suspended model fails closed.
- `ANTHROPIC_MODEL` no longer selects any ForgeWing or Ask model.
- Sonnet 4.6 stays approved as the rollback pin. The Ask bar offers it only while it is the pinned default.

## Isolated capabilities (restriction kept)

| Capability | Model | Why it stays put |
|---|---|---|
| Recovery V2 continuation | Sonnet 4.6, own pin `FORGEWING_RECOVERY_V2_MODEL` | Phase 17 v12 NOT QUALIFIED on Sonnet 5.5 (timeouts at 3000 ms) plus the owner's stop rule |
| Case Investigation | Sonnet 4.6, own pin `FORGEWING_CASE_INVESTIGATION_MODEL`; disabled | v4 FAILED on Sonnet 5.5 |
| Priced Value Reading | Sonnet 4.6; disabled | Not every class qualified on Sonnet 5.5 |
| General conversation | Unchanged: empty model list, ceiling `disabled` | Needs its own replay qualification |
| Extraction Investigator | Sonnet 5.5 when enabled | Code ceiling stays `disabled` |
| Operator Guidance | its own set, Sonnet 4.6 only (`resolveOperatorGuidanceModel`); the Ask pin and default never move it, and an explicit 5.5/Opus selection is refused | `FORGEWING_PROJECT_ASK_GUIDANCE_ENABLED` stays off (4.6 v2 failed 14/24) |

The shared `FORGEWING_MODEL` pin no longer moves the isolated capabilities. That is what lets the default change without touching the paths that failed qualification.

## Verification evidence

**Type check and build:** `npx tsc --noEmit` exit 0; `npm run build` exit 0.

**Tests:**
- `lib/server/ai`, `lib/forgewing`, `components/projects`, `app`: 91 files, 908 tests passed.
- `lib/architecture`, `lib/server`, `lib/extraction`: 3,620 passed and 9 failed in the parallel run. 5 of the 9 were 30 to 60 s timeouts on repository-walking guards; all 5 pass when rerun on their own.
- The other 4 encoded the old 4.6-only policy and were updated:
  - the value-reading route literal;
  - Case Investigation's pin;
  - the worker preflight mirror;
  - the Ask bar URL tripping the module-path rule.
- The 13 affected files pass on rerun: 195 tests.
- Two pre-existing failures were fixed:
  - the stale `client.ts` digest in two observed-provider tests (Codex's `f921343` changed `client.ts` without updating it);
  - the `importBoundaries` ProjectAskBar violation.

**Ask bar URL change.** The boundary rule matches the path-like string `/forgewing/models`, although it is an HTTP route and not a module import. Both Ask bar URLs now go through one `forgewingApiRoute()` helper, and the guard test itself is unchanged.

**Local application acceptance.** This ran on the disposable G-1 stack: loopback Supabase on 127.0.0.1:54711, synthetic seed, synthetic org A, signed in as the synthetic owner. The provider URL was blackholed (`http://127.0.0.1:9`), so no request could reach Anthropic.

| Check | Result |
|---|---|
| `GET /forgewing/models` | `defaultModel: claude-sonnet-5-5`; options Sonnet 5.5 and Opus 5.5 only |
| Ask bar selector | "Sonnet 5.5 — default" and "Opus 5.5 — advanced reasoning"; no hard-coded options; same in every environment |
| Ask switches off | Coordinator blocks `project_ask` as `disabled`; no `/ask` call |
| Switches on, org not entitled | 403 `forgewing_not_permitted / no_entitlement` for every model, before any model logic |
| Entitled (synthetic grant recorded by the synthetic platform user), no key | 500 `ai_not_configured` |
| Dummy key, `requestedModel: claude-haiku-9` | 503 `ai_model_unqualified`; **no reservation** |
| Dummy key, Opus 5.5 selected in the UI | One `project_ask` reservation and one observation with `model = claude-opus-5-5`, `provider_failed`, no returned model; UI shows "AI assistance is temporarily unavailable." |
| Dummy key, default | One reservation and one observation with `model = claude-sonnet-5-5`, `provider_failed` |
| Browser traffic | Only `localhost:3109`, `127.0.0.1:54711` and Google Fonts |

**Paid Sonnet 5.5 verification: PASSED 4/4** (owner-run 2026-12-04 11:54 UTC, result committed in `1ed8a91`, `live-verification-result.json`).
- All 4 probes returned `claude-sonnet-5-5` with `end_turn`. Both structured tasks were `applied`, and both Ask answers validated. Cost $0.023364.
- The standing Sonnet 5.5 authorization has $1.98 and 26 attempts left.
- After the run, `954724e` added `resolveOperatorGuidanceModel` to `askModel.ts`. It is additive: `resolveProjectAskModel` and the Ask request are byte-for-byte unchanged. The frozen manifest therefore now preflights `source_digest_drift` by design, and the result stays bound to the sources it ran on. No rerun is needed or authorized for this.

**Paid Sonnet 5.5 functional verification (run and accepted).** The original result is preserved in `live-verification-result.json` at commit `1ed8a91087c17c27cc3b59d384cf683bd370c45e`.

As prepared before the run:
- Harness: `scripts/evaluation/model-upgrade/liveVerification.ts`.
- Frozen manifest: `live-verification-manifest.json`, sha256 `db81f46c2c350408da721d61dd4d8f4a34a4986d101f9ff998d2948c7ec5a036`.
- Probes: 4 Sonnet 5.5 calls, two through the observed structured-task provider and two through Project Ask, on synthetic input.
- Limits: conservative reservation $0.068, inside the standing $2.00 and 30-attempt Sonnet 5.5 authorization. Zero retries; it stops on the first failure.
- Each probe checks the returned model, stop reason and the structured or answer validation.
- Preflight: ready, 0 provider calls, source digests matched.
- Execution: four attempts passed with matching requested and returned `claude-sonnet-5-5`, `end_turn`, and $0.023364 recorded cost. The result records manifest SHA-256 `db81f46c2c350408da721d61dd4d8f4a34a4986d101f9ff998d2948c7ec5a036`.
- The later observed-provider completion repair changes a pinned source file. The four-call result remains valid historical evidence for its original implementation, not proof of a new exact-source candidate. See `CODEX-REVIEW.md`.
- No Opus 5.5 paid call is authorized, so none is prepared.

```powershell
$env:MODEL_UPGRADE_LIVE_RUN = '1'; Remove-Item Env:ANTHROPIC_BASE_URL -ErrorAction SilentlyContinue; node node_modules/vite-node/vite-node.mjs --config vitest.config.ts scripts/evaluation/model-upgrade/liveVerification.ts -- run db81f46c2c350408da721d61dd4d8f4a34a4986d101f9ff998d2948c7ec5a036
```

Run it from this worktree, in a shell where `ANTHROPIC_API_KEY` is set. It writes `live-verification-result.json` next to the manifest.

## Changed files

Model policy and routes:
- `lib/forgewing/runtime/modelConfig.ts`, `modelConfig.test.ts`
- `lib/forgewing/tasks/recoveryCandidateV2.ts`
- `app/api/projects/[id]/documents/[documentId]/investigate/route.ts`
- `app/api/projects/[id]/resolution-cases/investigation/route.ts`
- `app/api/projects/[id]/resolution-cases/value-reading/route.ts`
- `lib/server/caseInvestigationRoute.test.ts`
- `lib/architecture/forgewingModelQualificationBoundaries.test.ts`
- `lib/forgewing/runtime/observedProviders.test.ts`, `observedWorkflowAssessmentClient.test.ts` (digest)
- `scripts/workers/forgewing-worker-preflight.mjs`

Ask, model options and the Ask bar:
- `lib/server/ai/askModel.ts`, `askModel.test.ts`
- `lib/server/ai/claudeClient.ts`, `claudeClient.test.ts`
- `lib/server/ai/forgewingModelOptions.ts`, `forgewingModelOptions.test.ts`, `forgewingModelOptionsRoute.test.ts`
- `lib/server/ai/projectAskRoute.test.ts`, `projectAskGuidanceRoute.test.ts`
- `components/projects/ProjectAskBar.tsx`, `projectAskBarCoordination.test.tsx`

Live verification:
- `scripts/evaluation/model-upgrade/liveVerification.ts`
- `docs/audits/forgewing-model-upgrade-2026-12-04/live-verification-manifest.json`

Runbooks and this record:
- `docs/runbooks/forgewing-production-env.md`
- `docs/runbooks/forgewing-sonnet-55-cutover.md`
- `docs/audits/forgewing-model-upgrade-2026-12-04/README.md`

No migration and no schema change.

## Commits

On `075c79b` (Codex's last commit on `codex/forgewing-v1-model-integration`):

1. `9b67e05`: per-capability model policy with a Sonnet 5.5 default (policy, routes, guards, worker preflight)
2. `2519538`: Ask defaults to Sonnet 5.5, Opus 5.5 is selectable, and the Ask bar shows the model list
3. `289ca74`: frozen Sonnet 5.5 live-verification harness and manifest. **Implementation tree `ff22a502918c8348b75dbbbe18fa4bcf45df0aed`**
4. The commit that adds this README and the runbooks (docs only; its SHA is in the final report and in `git log`)

The code for the release is the tree at `289ca74`. Commit 4 changes no code.
