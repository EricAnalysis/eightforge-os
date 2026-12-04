# ForgeWing post-audit corrective implementation (2026-12-04)

Owner directive: "EightForge — ForgeWing Post-Audit Corrective Implementation". Input: Codex's audit of `4b7d46d` (`CODEX-AUDIT-4b7d46d.md`). Branch `claude/forgewing-sonnet-55-production`, local and unpushed. No paid call, push, merge, deploy or activation was made. Sonnet 4.6 stays retired; Recovery V2 stays executable and was corrected, not disabled; no historical freeze, label or failed result was rewritten.

## Findings and corrections

| Finding | Correction | Main files |
|---|---|---|
| **F1** Recovery V2 executable but documented as disabled; ran on the structured-task shape and 2,000 tokens | Recovery V2 has its own registry request shape (`recoveryCandidateV2`) and limits. Sonnet 5.5: thinking off (`between_tools`, no effort); Opus 5.5: adaptive at explicit low effort (Opus rejects `between_tools`). 600 output tokens, 8,000 ms. Basis: v13 complete answers were 110-124 tokens at ~90 tokens/s, so 2,000 tokens with adaptive thinking cannot finish inside the 8,000 ms hard bound (not raised). Its task clamps with its own ceiling. Completeness is checked on its path by the shared rule. Runbook, README and policy basis now say it runs at its `controlled` ceilings when both switches are on, with human review. | `forgewingModelRegistry.ts`, `modelConfig.ts`, `client.ts`, `observedProviders.ts`, `tasks/recoveryCandidateV2.ts`, runbook |
| **F2** registry allowance overrode a lower operator cap | One precedence rule, `forgewingEffectiveLimit`: no registry value → operational value; otherwise an accepted operator value applies as `min(registry, operator)`, else the registry value. A lower `FORGEWING_MAX_OUTPUT_TOKENS` or `FORGEWING_TIMEOUT_MS` always wins; no operator value raises a model above its registry limit; a value the operational policy rejects is a warning and the registry value applies. Applied to both output tokens and timeouts, for structured tasks and Recovery V2. | `modelConfig.ts` |
| **F3** adapters lacked identity / completeness checks | New pure module `claudeResponseCompleteness.ts` is the single completeness rule (truncated, refused, not final, unmetered, empty). Case Investigation and Value Reading use `assertCompleteForgewingAnswer` (exact returned model, then the rule: `provider_truncated_output`, `provider_refusal`, `provider_incomplete`). The Extractor Diagnostic, Orchestrator, document Investigator route and structured tasks use the same rule. | `claudeResponseCompleteness.ts`, `client.ts`, `caseInvestigationClient.ts`, `valueReadingProviderClient.ts`, `extractorDiagnosticAgent.ts`, `runOrchestrator.ts`, investigate route |
| **F4** registry not the sole source of executable models | Orchestrator and Extractor Diagnostic refuse any model that is not an active, unsuspended registry model before a client is built (`*_model_unavailable`). The worker preflight imports the registry (no literal list). `DEFAULT_CLAUDE_MODEL` is the registry default. | `runOrchestrator.ts`, `extractorDiagnosticAgent.ts`, `claudeClient.ts`, `forgewing-worker-preflight.mjs` |
| **F5** "qualified" names conflate compatibility with qualification and activation | `*_COMPATIBLE_MODELS` names added (`FORGEWING_`, `PROJECT_ASK_`, `OPERATOR_GUIDANCE_`, `FORGEWING_GENERAL_`, `FORGEWING_ENGINEERING_`); the old `*_QUALIFIED_MODELS` names stay as deprecated aliases so historical records still resolve. Registry, policy and runbook wording now say compatibility is neither qualification nor availability. | `modelConfig.ts`, `askModel.ts`, `forgewingGeneralPolicy.ts`, `forgewingEngineeringInvestigation.ts`, docs |
| **Item 6** structured-task settings; no incomplete success | Settings come from the registry under F2's precedence. Verified (no code change needed): all seven structured tasks turn a provider throw (truncation included) into `abstained` / `failed` / `provider_failed` / `structured_output_invalid`, never `applied`. | tasks (read only) |
| **F6** 18 Phase 17 failures | `phase17Pins.ts` holds only what it held when frozen: the v1/v2 candidates moved to `phase17ClientCandidateHistory.ts` unchanged. The corrected client is a new unqualified identity, `phase17-continuation-recovery-v2-shape-v5` (`PHASE17_CURRENT_CLIENT_CANDIDATE`). `phase17RecoveryV2TaskSourceAt` reconstructs the v4 and v3 task sources, so every earlier digest is still proven. Mocked orchestration runs bind to the current identity, and historical execution still refuses it. v13's test now shows its request is the shared structured shape and that Recovery V2 now sends its own. 18 → 1 (below). | `phase17*` |
| **F7** Operator Guidance route parity and other failures | Parity is checked for the model the route actually uses (byte-equal route and harness requests on the guidance default model, no temperature); a separate test records that the frozen v2 qualification model is retired, so its FAILED result does not cover the current runtime. The document Investigator route's fakes now return metered responses, and a new test proves unmetered, truncated and refused answers are never verified (the source-change test had been passing on the wrong branch). Import boundaries: the completeness module is allowlisted with its justification; the registry's type names no longer use the ForgeWing prefix. | `routeParity.test.ts`, `documentInvestigationRoute.test.ts`, `importBoundaries.test.ts` |

## Test updates that are not defect concealment

Each changed expectation either moves a fixture off the retired model, adds a complete provider response to a fake (which the stricter rule requires), replaces a digest with the new candidate's while still asserting the old one is not current, or replaces an assertion that encoded a defect (the F2 "allowance replaces the operator value in both directions" test). New tests cover the precedence rule, the completeness rule, Opus never receiving `between_tools`, registry defaults inside the operational hard bounds, out-of-registry model refusal and incomplete-answer refusal.

## Verification (local, no provider call)

- `npx tsc --noEmit`: clean.
- Targeted vitest: `lib/forgewing`, `lib/server/ai`, the worker preflight, Phase 17, Operator Guidance parity, the document Investigator route, `lib/extraction` and `importBoundaries.test.ts` all pass except the one Phase 17 test below. A wider run over `lib/server`, `app`, `lib/evaluation`, `scripts` and `components` left only the pre-existing failures listed below and two files that fail under parallel load but pass alone.
- Not run: full suite, `npm run build`, browser, any paid call.

## Remaining blockers

1. **`phase17Pins.ts` frozen digest (one test).** `f921343` changed the shared builder's temperature to optional and added `temperature: body.temperature!` to the frozen file. Without the `!` the file does not type-check against the current builder, so it cannot return to its frozen bytes. Owner decision: approve a documented re-record of that file's frozen digest, or leave the test failing as the record of the drift. Not silently repinned.
2. **Pre-existing at `939f159`, out of scope:** `improvementEngineeringEvidence.test.ts` (engineering investigation files import the evidence service) and `repositoryPlanEvidenceCatalogLoader.test.ts` (`modelConfig.ts` / its test exceed the 16 KiB RECOVER evidence budget, 16,676 bytes at `939f159`; the loader fails closed with `evidence_budget_exceeded`). This change made `modelConfig.ts` larger; a fix needs a module split or a catalog decision.
3. **Spend reservations are count-based**, not model-priced. Opus 5.5 costs twice Sonnet 5.5 per token under the same daily slot cap. A model-aware dollar reservation needs a ledger schema change, which this directive did not scope.
4. **No live evidence for the corrected shapes.** Recovery V2 at 600 tokens with thinking off (Sonnet) or adaptive low (Opus), and every Opus 5.5 path, are unmeasured until the owner's live checks run.

## Live checks (owner-run, paid)

Re-frozen on this source. Each run is separate, sequential, zero retries, refused if any bound source drifts.

| Run | Manifest | sha256 | Planned calls | Reservation | Cap |
|---|---|---|---|---|---|
| Sonnet 5.5 | `live-check-sonnet-5-5-manifest.json` | `117461708b4a54153764fd393f4d3776e2afaad098d56c3c81b758fb013b07f8` | 17 | $0.745 | $1.25 |
| Opus 5.5 | `live-check-opus-5-5-manifest.json` | `a186e8b2d881a139f3e5d51ed6f7d75059702d32fe68f5a5603e8c7fdaf904dc` | 17 | $1.505 | $2.50 |

Both manifests record Recovery V2 at 600 tokens and the shadow structured tasks at 2,000.
