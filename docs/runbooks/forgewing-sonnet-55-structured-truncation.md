# Sonnet 5.5 structured tasks: 800-token truncation measurement (2026-12-04)

**Status: FROZEN, NOT RUN.** Zero provider calls so far.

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
