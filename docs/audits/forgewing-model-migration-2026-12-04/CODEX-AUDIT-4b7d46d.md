# Codex audit of the model migration commit (2026-12-04)

Source: Codex's comprehensive migration audit of `4b7d46d0c011de5b060dba460a9c6081bb2124f7` (tree `6a344482`), relayed by the owner in chat on 2026-12-04, with the owner directive "ForgeWing Post-Audit Corrective Implementation". This file records the confirmed findings the corrective commit addresses. It is a summary, not Codex's full text.

Verdict: model wiring substantially implemented; ForgeWing architecture incomplete at specialized execution boundaries; migrated Sonnet and Opus execution has no live result; regression gate failed; broader release blocked.

## Confirmed findings

| # | Severity | Finding |
|---|---|---|
| F1 | High | Recovery V2 can execute (header-role selection and continuation have `controlled` ceilings) although the migration report and cutover runbook say its activation is disabled. Its v13 run truncated 40/48 calls at 400 tokens. Correct its output and timeout contract, verify complete responses on its own path, correct the activation description; keep human review. |
| F2 | High | `getForgewingRuntimeConfig('recovery_candidate_v2')` receives the structured-task registry settings (2,000 tokens, 8 s). A valid lower `FORGEWING_MAX_OUTPUT_TOKENS` is overridden by the model allowance, changing the operator's spending control. |
| F3 | Medium | Case Investigation and the Value Reading production wrapper do not compare the returned `message.model` with the requested model; add identity, complete-stop, refusal, usage and truncation checks. (Directive adds the Extractor Diagnostic.) |
| F4 | Medium | The registry is not the sole source of executable models: direct Orchestrator and Extractor Diagnostic accept any `ANTHROPIC_MODEL` / `ANTHROPIC_EXTRACTOR_MODEL` that is not retired or suspended; the worker preflight keeps a literal model list. |
| F5 | Medium | Lists named `QUALIFIED_MODELS` and the report wording ("can run every capability") conflate model compatibility with behavioral qualification and activation. |
| F6 | — | Phase 17 suites: 18 deterministic failures (17 request-builder/task digest mismatches, 1 hardcoded pin-file digest). Separate historical reproduction from the current candidate without rewriting accepted evidence. |
| F7 | — | Full Vitest at the candidate: 8,935 passed, 47 failed, 179 skipped, 6 runner errors; includes Operator Guidance route parity failures; some architecture tests time out under full-suite load. |

## Verified at the candidate by Codex

`npx tsc --noEmit` and `npm run build` passed. Historical freezes and results were not rewritten; the frozen Value Reading client is unchanged. Disposable database and browser acceptance were not run.
