# Opus 5.5 frozen qualification and model-policy decision record

## Decision

The authorized Opus 5.5 campaign completed once, in gate order, with six paid calls, zero retries, and $0.086752 recorded list-price cost against the $0.36 authorization. The frozen Extraction Investigator cases passed strict offline grading 3/3. This establishes provider compatibility and targeted case success, not full ForgeWing capability qualification, model approval, production activation, or release authority. `V1_RELEASE_HOLD` remains.

Opus 5.5 is a valid next-model candidate. The three cases do not demonstrate greater operational value than Sonnet 5.5: both were 3/3, and Opus cost 2.42 times as much and took 1.61 times as long in aggregate for the same supported findings. Retain the proposed Opus-primary/Sonnet-secondary policy as a candidate pending broader paired capability qualification. Keep Sonnet 4.6 as the current transitional operational baseline; do not remove it or change production defaults in this workstream.

## Frozen identity and execution

- Candidate commit `a2d55d3aacc64d237658866c22a1f3b58ae8ad48`, tree `4c1dec8cb041f40b006fdb456b09c8ce2fb664c5`, clean branch `codex/sonnet-55-qualification` at execution.
- Write-once root: `C:\Users\ADMS Thompson\.codex\tmp\opus-55-qualification-20261203-v4`.
- Requested and returned ID `claude-opus-5-5` for all six. Each response reported `end_turn`, standard speed, a message ID, a provider request ID, usage, and attempt timing. No refusal or truncation occurred, so those live paths remain unproven by this campaign.
- Requests omit Sonnet's `thinking: { type: "between_tools" }`; Opus uses default adaptive thinking. No `temperature`, `top_p`, `top_k`, premium speed, or server fallback was sent. Frozen per-gate deadlines were 45/90/180 seconds; SDK retries were zero.
- Gate 1 manifest SHA-256 `cf90b29762591de357d0c08f73b92b4a64661750e3b1147a79e6701d8ed5ad7f`; one synthetic transport call, `OK` response, $0.000140, 15 input/4 output tokens, 0.985 seconds.
- Gate 2 manifest SHA-256 `4387a535add1f1c9c76271aee0dc6e13a10b65a0f8c556165356e0fe40a0d6be`; two calls, text and strict `{"answer":"OK"}` JSON, $0.002420. The text response carried a thinking block; both ended normally.
- Gate 3 manifest SHA-256 `c27e5b3cb2b5dd45da87184901a60f320c1a9e55bccbd1258c94c78013420aad`; grading contract SHA-256 is pinned in `candidate-identity.json`. Three cases, $0.084192, 11,668 input/1,876 output tokens (580 reported thinking tokens), 20.691 seconds aggregate.
- Frozen offline grader result: `graded/pass`, 3 passed, 0 failed. Grading report SHA-256 `c960b639171f1a4774547eeb3cf01202194335e5a90c64eb0648ca7e171b0aa3`. Write-once campaign provenance SHA-256 `4d265a9e5306fdea1c7d757d321db72d2050bceaeda7fb8232468f309fe04f74` binds candidate, manifests, records, summaries, grade, call count, and cost.
- Actual total usage was 11,923 input and 1,953 output tokens. Authorized budget remaining is $0.273248; it is not authorization for any additional campaign.

The zero-call preflight passed for all three exact manifests immediately before execution. Gate 1 and Gate 2 envelopes were inspected before the subsequent gate. The campaign tool wrote one response record per case; no retry, replacement case, prompt change, source change, or result overwrite occurred. Existing Sonnet artifacts remain untouched.

The first credential-presence check found no key in the task shell and stopped before spending. A standard local environment loader then confirmed key availability without displaying its value; the exact candidate and all zero-call preflights were checked before the first paid request.

## Three-model case comparison

| Case | Sonnet 4.6 | Sonnet 5.5 | Opus 5.5 |
| --- | --- | --- | --- |
| `inv-04` missing NTE | Correctly found no NTE in supplied text and advised manual review; did not explicitly flag mid-sentence OCR truncation. | Same finding and action; explicitly disclosed truncated text. | Same finding and action; explained the two truncated OCR endings and unavailable sections. No additional NTE fact was established. |
| `inv-07` invoice number | Confirmed `GOD-H01` with exact page 1 excerpt; no action. | Same. | Same. |
| `inv-02` contractor | Found `Phillips Heavy, Inc.` and advised source review, but one excerpt changed curly quotation marks to straight marks and failed strict verification. | Correct candidate and exact excerpts passed; advised `open_correction_editor`. | Correct candidate and exact excerpts passed; advised `review_source`. |

Strict verification was 2/3 for the preserved 4.6 Run 4 and 3/3 for both 5.5 runs. The 4.6 miss was excerpt fidelity, not an incorrect contractor value. All three outputs remained advisory; no canonical fact, correction, or human approval was changed. Both `review_source` and `open_correction_editor` are allowed recommendations. The qualification did not establish current-source and correction-workflow preconditions, so neither action can be ranked as superior from this evidence alone. Opus's additional section detail in `inv-04` is not a new supported finding.

| Investigator cohort | Calls passed | Input/output tokens | Cost | Aggregate latency |
| --- | ---: | ---: | ---: | ---: |
| Sonnet 4.6 Run 4 | 2/3 strict | 8,093 / 783 | $0.036024 | 20.020 s |
| Sonnet 5.5 | 3/3 strict | 11,665 / 1,143 | $0.034760 | 12.863 s |
| Opus 5.5 | 3/3 strict | 11,668 / 1,876 | $0.084192 | 20.691 s |

Per-case Opus costs were $0.032348 (`inv-04`), $0.019376 (`inv-07`), and $0.032468 (`inv-02`). Its cost per strictly verified success was $0.028064 versus Sonnet 5.5's approximately $0.011587. This small cohort does not establish general quality or latency rankings.

| Case | Sonnet 4.6 cost / latency | Sonnet 5.5 cost / latency | Opus 5.5 cost / latency |
| --- | ---: | ---: | ---: |
| `inv-04` | $0.012573 / 6.499 s | $0.011372 / 5.170 s | $0.032348 / 9.482 s |
| `inv-07` | $0.010266 / 6.189 s | $0.009936 / 3.074 s | $0.019376 / 3.658 s |
| `inv-02` | $0.013185 / 7.332 s | $0.013452 / 4.618 s | $0.032468 / 7.552 s |

The Sonnet 4.6 Run 4 artifacts are under `C:\Users\ADMS Thompson\ai-qualification-runs\independent-cohort-v4-2026-12-03`; its records did not retain provider request IDs, which cannot be reconstructed. The Sonnet 5.5 investigator records are under the prior write-once `sonnet-55-qualification-20261203\run-gate3` root. Request settings and model tokenizers differed, so input-token counts alone are not a controlled efficiency measure.
The Sonnet 5.5 responses reported zero `thinking_tokens`; Opus reported 580 across Gate 3. These are provider-reported counts, not reconstructed reasoning text.

## Primary, secondary, and fallback policy candidate

The smallest future configuration is an explicit primary and secondary model selection at the existing ForgeWing model-configuration boundary, evaluated separately for each capability against its existing qualification allowlist and provider authorization gate. Model IDs belong in configuration and qualification records, not in capability business logic. Qualification overrides remain scoped to the campaign and do not widen production eligibility. A retired model is removed from the approved capability policy only after its replacements pass and activation is approved. This work does not add a registry, dynamic AI model selection, or production routing.

`evaluateForgewingModelPolicyCandidate` is a pure, currently unused local validator for this shape. Given explicit primary/secondary IDs and a capability's qualified IDs, it reports whether each candidate is qualified; duplicate secondary and unlisted models fail closed. Tests prove that Opus/Sonnet remain unqualified under today's production list and that the list still contains only Sonnet 4.6. It does not authorize provider disclosure, select a live request, or execute a fallback.

Fallback remains disabled. A later implementation may consider Sonnet only when both models are independently approved for the same capability, evidence and authorization scope are unchanged, a distinct budget is reserved, and the Opus attempt failed in an explicitly allowed provider-availability class before any consequential action could have occurred. It must record separate attempt IDs, requested/returned model IDs, usage, failure reasons, and costs. Refusals, wrong returned identity, evidence failures, invalid output, approval failures, ambiguous timeouts, and potentially completed side effects fail closed. A timeout alone does not prove that an operation did not execute. Test interleavings and side-effect fencing before any fallback activation.

The current `FORGEWING_QUALIFIED_MODELS` and Project Ask allowlists admit only Sonnet 4.6; the shared structured request builder still sends `temperature: 0`, so merely changing `FORGEWING_MODEL` would fail. The direct Orchestrator path also needs returned-model identity enforcement. Keep the candidate model-policy changes out of the active Claude worktree and reconcile them after its conversational request/tool contract is frozen.

## Project Ask and advanced qualification

The historic Ask capture was empty because the disposable replay published an A2 extraction blob and normalized facts while the capture harness stripped `EIGHTFORGE_` variables, leaving guarded A2 serving off. The legacy Ask query found no active `document_extractions` fact rows; the captured document was only `uploaded`. Guarded serving requires the exact value `EIGHTFORGE_A2_GUARDED_SERVING_ENABLED=true`; `1` is insufficient.

A new harness-only `--guarded-ask` mode was used for a disposable real-route recapture, with that exact flag and provenance. It replayed 215 migrations, captured seven cases, made zero provider calls, and cleaned up its disposable containers. The write-once `C:\Users\ADMS Thompson\.codex\tmp\ask-guarded-capture-20261203\captures.json` has SHA-256 `73c5cc36178564ce2a8baef598ab59bb8b99cc9322042f5e50e4e2c81b05205b`. Ask 01/02/06 still had zero facts or citations; their route returned the expected 503 from the record-and-throw provider stub. The Golden replay's A2 generation is `evidence_qualified_partial`: 13 candidate facts, four scoped and nine withheld. Ask's guarded `read_a2_current_document_facts` path serves only complete generations; it catches the partial state and returns no facts. The reviewed scoped-reader contract explicitly keeps Ask complete-only, so exposing scoped partial facts would be an authority expansion, not a narrow bug fix. The safe next input is an independently source-bound fixture with a *complete current A2 generation*, or legitimate active legacy fact rows under the existing mode. Then recapture the actual Ask request and independently re-adjudicate cases 01/02/06. No app runtime change or paid Ask call was made.

The next paired Sonnet/Opus campaign should prioritize independently reviewed conflict and precedence, incomplete evidence, correction versus source review, tool/coordination, improvement escalation, and engineering planning cases. The eight adjudicated ForgeWing conversation cases are marked `ground_truth_ready_not_freezable`; the combined Claude route and tool replay are still changing. Invalid conflict labels in the earlier scalar cohort must not be reused. Freeze identical source/expected criteria, record each model's native request settings, then set conservative per-model token and spend reservations before requesting any new paid authorization.

## Integration and release boundaries

The active Claude worktree is clean at `2dec2efd56db43db1edc6f4ebedbeeacca20585d` on `feat/improvement-orchestrator-ai`; the previously reported branch name is stale. There are 15 overlapping paths with this qualification branch, mainly direct Orchestrator route/UI/prompt/client/tests and `package-lock.json`. Reconcile ground-truth lineage first, then conversation and improvement contracts, capability/provider gates, direct Orchestrator returned-model enforcement, candidate primary/secondary configuration, and finally freeze the combined requests, evidence, and tool replay. Do not merge in this workstream.

Production activation, 4.6 retirement, and `V1_RELEASE_HOLD` removal remain unapproved. Full Golden real-corpus verification still lacks the exact pinned `ticket_query_20260404_191302.xlsx`; no substitute workbook or changed Golden value is acceptable.
