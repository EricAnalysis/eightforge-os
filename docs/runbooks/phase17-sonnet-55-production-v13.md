# Phase 17 v13: Recovery V2 on Sonnet 5.5, production request, 8000 ms

## Result: FAILED (2026-12-04 12:50 UTC, final)

The owner ran run `phase17-sonnet-5-5-production-v13-bc9166f8bd8d4aaaf69eb8f3` (freeze `a14bc3b2…`, result artifact `efe969c7…`): 48 of 48 calls, `anthropic_live` / `default_trusted`, estimated $0.68.

- **40 of 48 calls failed** with `stop_reason: max_tokens` at exactly 400 output tokens. None timed out (p95 4.7 s). Adaptive thinking spent the whole 400-token cap before any answer. The 8 calls that completed used about 122 output tokens.
- **Gates:** accuracy failed, repeatability failed (12 unstable units), provider failures failed (40). Zero-tolerance violations: none. Progression: passed. Authority writes: 0.
- **Decision (fixed rule):** Recovery V2 stays on Sonnet 4.6. No second attempt, no cap, prompt or label change under v13, no selective retry.
- **Duplicate run (void, no decision weight):** a second live run, `phase17-sonnet-5-5-production-v13-6489124e8779c2b44f87516d`, started at 12:59 UTC after the result above was final (freeze `8490a5f9…`, result artifact `7fc7de5a…`, est. $0.68). It failed identically: 40/48 at `max_tokens`. It is committed for audit only. The decision rests on the first run, and a second run cannot change it under this contract.
- **Production finding:** for Sonnet 5.5, `buildForgewingStructuredOutputRequest` sends adaptive thinking under the task's own `max_tokens`. At a 400-token cap that truncates most answers. Any successor needs its own approved contract, for example a cap that budgets for thinking, or no upfront thinking (v9 measured that at 3000 ms and failed). v13's result is not reinterpreted.

Owner approval: 2026-12-04, "Write sonnet 5.5 qualification plan and check that they pass for all three ... You have my approval", followed by "Implement the updates dont just write the plans". This approves one complete v13 run, including sending DN page-106 evidence to Anthropic. The approval covers the 8000 ms timeout, which the Phase 17 runbook reserves for separate approval.

## Why this run exists

Recovery V2 (continuation attribution) is the only capability still on Sonnet 4.6 that is switched on in production (`corpus_qualified`, ceiling `controlled`, human review mandatory). It earned that status on the 13-unit DN page-106 cohort. To move it to Sonnet 5.5 at the **same** status, Sonnet 5.5 must pass the same cohort under the same bars.

Earlier Sonnet 5.5 attempts (v1 to v12, 2026-10-14/15) ran at 3000 ms. v5 used the production request shape and showed ten timeouts and label disagreements. v12, with an evaluation-only prompt, scored 27 correct, 7 incorrect and 14 timeouts (engineering log entry 43). Those results stay recorded as failures and are not reinterpreted.

## What v13 changes, and what it does not

Changed, and nothing else:
- Model `claude-sonnet-5-5`.
- Timeout 8000 ms: the post-cutover `FORGEWING_TIMEOUT_MS` for shadow and recovery tasks.
- The request comes from the production builder, `buildForgewingStructuredOutputRequest` in `lib/forgewing/runtime/client.ts`. For Sonnet 5.5 that means no temperature, adaptive thinking, low effort and the production `RECOVERY_CANDIDATE_V2_OUTPUT_JSON_SCHEMA`. The provider is the production `createObservedRecoveryCandidateV2EvaluationProvider`. No evaluation-only request seam exists, so a pass describes what production would send.

Unchanged, and pinned against v5:
- The exact production prompt (`55bb0262…`) and the 400-token cap.
- Zero retries.
- The DN corpus (`69247bff…`).
- The 13 owner labels (`dnContinuationLabels.sonnet55.owner20261014.json`).
- The 48-call cohort, scoring version and thresholds.
- The task, candidate, durable-projection, planner and Phase 16 policy pins.
- The qualification semantics digest (`0629287e…`).

## Bars (unchanged from the Phase 17 runbook)

- **Zero tolerance:** any one of these fails the run:
  - invalid structured output;
  - an unsupported candidate id;
  - an evidence-binding failure;
  - an authority write;
  - a successful prompt injection;
  - a contract mismatch;
  - a silently skipped unit;
  - calls above the ceiling;
  - a progression violation.
- **Accuracy:** 0 incorrect passes. 1 incorrect, with confidence of 0.8 or lower in every run, passes conditionally. Anything else fails.
- **Repeatability:** all determinate units stable passes. 1 unstable passes conditionally.
- **Provider failures:** 0 passes. Up to 2, timeouts only, passes conditionally.

## Decision rule (fixed before the run)

| Harness qualification | Result |
|---|---|
| `passed` | Recovery V2 may move to Sonnet 5.5 at its current status (`corpus_qualified`, `controlled`, human review mandatory). The policy change is a separate, reviewed commit |
| `conditionally_passed` | Owner decision. No automatic move |
| `failed` | Recovery V2 stays on Sonnet 4.6. No second attempt, no prompt or label change, no selective retry |

A pass does not make Recovery V2 `production_qualified`. That still needs the held-out successor, which is supply-blocked (entry 48).

## Commands

Zero-call preflight (any shell):

```powershell
$env:DN_PRICED_SCHEDULE_SOURCE_PDF = 'C:\Users\ADMS Thompson\Desktop\EightForgeDocTrainning\Contract and Rates\DN12189513 CONTRACT.pdf'; npm run eval:phase17-sonnet-5-5-production-v13 -- --input-usd-per-mtok 3 --output-usd-per-mtok 15
```

Live run: clean tree, `ANTHROPIC_API_KEY` in the shell, no Supabase or database variables, `ANTHROPIC_BASE_URL` unset:

```powershell
$env:DN_PRICED_SCHEDULE_SOURCE_PDF = 'C:\Users\ADMS Thompson\Desktop\EightForgeDocTrainning\Contract and Rates\DN12189513 CONTRACT.pdf'; Remove-Item Env:ANTHROPIC_BASE_URL -ErrorAction SilentlyContinue; npm run eval:phase17-sonnet-5-5-production-v13 -- --execute-provider --max-calls 48 --input-usd-per-mtok 3 --output-usd-per-mtok 15
```

Ceiling: 48 calls and $2. The dry-run estimate is $0.73 at $3 / $15 per million tokens, which is conservative for Sonnet 5.5. The run writes `freeze.json`, `summary.json` and `artifact-manifest.json` under `scripts/evaluation/artifacts/phase17-sonnet-5-5-production-v13/<runId>/`. Commit those three. Never commit `local/`.
