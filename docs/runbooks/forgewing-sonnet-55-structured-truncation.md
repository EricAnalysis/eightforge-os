# Sonnet 5.5 structured tasks: 800-token truncation measurement (2026-12-04)

**Status: RUN. Verdict: `TRUNCATION_FOUND` (final).** Do not push the structured-task Sonnet 5.5 default as is. See "Result" below.

## Why

The shadow structured tasks move to Sonnet 5.5 on this branch (`structured_tasks` UPGRADED). Each one sends at most 800 output tokens: `FORGEWING_MAX_OUTPUT_TOKENS` defaults to 800, and region classification, table continuation, column mapping, observation arbitration and pricing interpretation all send that. Sonnet 5.5 adaptive thinking counts against `max_tokens`. That is what failed Recovery V2 v13 at 400 tokens: 40/48 calls stopped at `max_tokens`. The 4/4 live check used synthetic inputs of about 120 output tokens, so it says nothing about real inputs. This run measures the cap on real inputs before the default is pushed.

It is a measurement, not a quality qualification. Task outcomes are recorded and decide nothing.

## What runs

- **Inputs:** the three pinned corpus PDFs (`scripts/evaluation/docker/pinned-corpus.pins.json`: Golden, Hillsdale, DN), read from `C:\Dev\eightforge-evidence\structured-truncation-corpus-20261204` (override with `STRUCTURED_TRUNCATION_CORPUS_DIR`). Hashes are checked before use.
- **Path:**
  - The deterministic shadow graph comes from `runGenericShadowFromBytes`, with the production bridge `buildStep3SemanticInterpretation`.
  - The production input builders are exported from `complianceShadow.ts`, unchanged otherwise.
  - Pricing candidates come from `prepareForgewingPricingCorpus`, which uses the production `buildEligiblePricingReasoningShadowCandidates`. Rate pages: Golden 8-11, Hillsdale 1-3, DN 106-107. The first eligible candidate per document is used.
  - Each task runs through its own production entry point and the production observed provider. Config is the production config: Sonnet 5.5, 8000 ms (`FORGEWING_TIMEOUT_MS=8000`), one call, 800 tokens.
- **Cohort:** 15 document × task pairs and 11 planned calls. The other four pairs make no call in production either: table continuation finds no candidate pairs on any document, and Golden has no arbitration targets.
- **Integrity:**
  - The run rebuilds every request and refuses, before calling, any request whose digest differs from the manifest.
  - Digests are exact except pricing `run.extractionSnapshotId`. That ID derives from a timing-stamped extraction payload, so it is new on every run, as in production. Two independent builds differ in that field alone.
  - There is a global cap of 11 calls, one per pair. Retries: 0.
  - The run is sequential and does not stop on the first truncation: the whole cohort is the measurement.
- **Spend:** conservative reservation $0.48 (2 $/Mtok in, 10 $/Mtok out; input is estimated as JSON chars / 2 + 6,000). This is within the standing Sonnet 5.5 authorization ($2 / 30 attempts; 26 attempts and about $1.98 left after the live check). Opus: none.
- **Stored:** stop reason, token counts, headroom, latency and task status. No document text, no model output.

## Fixed decision rule (set before the run)

| Verdict | Condition | Consequence |
|---|---|---|
| `NO_TRUNCATION_OBSERVED` | every planned call returned a stop reason; none is `max_tokens` | 800 is adequate on this cohort; the structured default may proceed to push review |
| `TRUNCATION_FOUND` | any call stopped at `max_tokens` | do not push the structured-task 5.5 default as is; owner decides: raise `FORGEWING_MAX_OUTPUT_TOKENS` for 5.5, hold the tasks on 4.6, or qualify another request |
| `INCOMPLETE` | no `max_tokens`, but a planned call returned no stop reason (timeout or error) | reported; not adequate evidence; owner decides |

Four tasks have `detectTruncation: false`: on them a truncated output surfaces as a parse failure, not `output_truncated`. So the verdict reads the provider stop reason directly.

Scope: three documents through the deterministic path, not every production document shape. A clean result shows the cap holds here. It is not a proof for all inputs.

## Commands

Zero-call checks (run with `ANTHROPIC_API_KEY` unset):

```powershell
node node_modules/vite-node/vite-node.mjs --config vitest.config.ts scripts/evaluation/model-upgrade/structuredTaskTruncation.ts -- preflight
```

Paid run (owner, from `C:\Dev\eightforge-os-sonnet-55-default`, with `ANTHROPIC_API_KEY` set in the shell; it takes about 10 minutes, mostly OCR):

```powershell
$env:STRUCTURED_TRUNCATION_LIVE_RUN='1'; $env:NODE_OPTIONS='--max-old-space-size=8192'; node node_modules/vite-node/vite-node.mjs --config vitest.config.ts scripts/evaluation/model-upgrade/structuredTaskTruncation.ts -- run 01a9ca56e0abb05d575e36bbeff1bc8e9b74a448084888bc9a6703233b38bd14
```

Manifest: `docs/audits/forgewing-model-upgrade-2026-12-04/structured-truncation-manifest.json`, sha256 `01a9ca56e0abb05d575e36bbeff1bc8e9b74a448084888bc9a6703233b38bd14`.

The result goes to `docs/audits/forgewing-model-upgrade-2026-12-04/structured-truncation-result.json`. Never rerun after a result exists: the first run is the measurement.

## Result (owner run, 2026-12-04 15:34 UTC)

Manifest `01a9ca56…` was verified by the run before any call. 11/11 calls were made, with no refusal, no timeout and no error. Every call returned `claude-sonnet-5-5`. Cost: $0.367. Result: `docs/audits/forgewing-model-upgrade-2026-12-04/structured-truncation-result.json`.

**Verdict: `TRUNCATION_FOUND`. 3 of 11 calls stopped at `max_tokens` (800/800).**

| Task | Golden | Hillsdale | DN | Peak output |
|---|---|---|---|---:|
| Column mapping | **max_tokens** | 334 | **max_tokens** | 800 (2/3 truncated) |
| Pricing interpretation | 202 | **max_tokens** | 652 | 800 (1/3 truncated; DN left 148 tokens) |
| Region classification | 225 | 225 | 244 | 244 |
| Observation arbitration | no call | 172 | 166 | 172 |
| Table continuation | no call | no call | no call | — |

Values are output tokens, or the stop reason where the call truncated. Latency was 2.9–6.8 s, under the 8000 ms timeout. Region classification and observation arbitration used under a third of the cap. Column mapping and pricing interpretation did not fit.

### What a truncation does in production

- **Column mapping:** the truncated text fails to parse, and the task returns `abstained` with `runtime_unavailable`. Its observed provider does not detect truncation (`detectTruncation: false`). So shadow telemetry records the call as `succeeded`, with stop reason `max_tokens`: a silent loss of shadow evidence, not a visible failure.
- **Pricing interpretation:** detected as `provider_truncated_output` and recorded as `output_truncated`, then abstained.
- Canonical truth is unaffected either way: these are shadow tasks. The evidence the move to Sonnet 5.5 was meant to produce is what is lost.

### Owner decision (not taken)

1. **Hold `structured_tasks` on Sonnet 4.6.** One policy line (back to `HELD_ON_46`); no new measurement needed.
2. **Raise the output cap for Sonnet 5.5.** `FORGEWING_MAX_OUTPUT_TOKENS` alone is not enough: column mapping, observation arbitration and table continuation clamp to 800 in code (`Math.min(config.maxOutputTokens, 800)`), and pricing interpretation clamps to 2,000. A raise needs a code change to those ceilings, then a new frozen measurement. More output also means more latency against the 8000 ms timeout and more cost per call.
3. **Change the request for these tasks** (for example, a lower effort or thinking setting). This needs its own frozen measurement, and its own quality qualification if task outputs change.

This contract is final: it is not rerun. Any new cap or request is a new measurement with its own manifest.
