# Sonnet 5.5 compatibility audit, paid qualification, and extensibility — 2026-12-03

## Final result, 2026-12-03

The founder-authorized six-call sequence completed once, in the prescribed gate order, with zero retries and no further paid calls. The provider returned `claude-sonnet-5-5` and `end_turn` for all six. The three frozen Extraction Investigator cases passed their offline grading (3/3). Recorded list-price cost was $0.035874 against the $0.18 aggregate ceiling. This is targeted compatibility and case qualification, not production activation, a broad capability claim, or release authority. The historical preflight and its prior wording below are retained as the before-run record; the results and current conclusions are in the appended sections.

## Decision

The current shared request paths have deterministic Sonnet 5.5 sampling and text-block compatibility. No new production provider defect was confirmed, so this work changes no production request, model allowlist, activation flag, verifier, or historical qualification contract. Local mocks establish request/response behavior only; account access and live provider acceptance remain unverified. `V1_RELEASE_HOLD` remains in force.

Reviewed base: `claude/v1-ai-independent-ground-truth` at `a004954ab7f8065773cc87d706236743f56e5fae`, a clean descendant of `origin/main` (`56a3906b35e2c2850a7f4fd0e15d9189de264fab`). This base is required for the current Extraction Investigator v4 harness and source-backed cases. The candidate commit and tree are reported after the local audit/test commit, since a file cannot include its own commit identity. The primary checkout, the ground-truth worktree, and Claude's `codex/forgewing-orchestrator-audit` worktree were left untouched.

## Provider contract and existing implementation

Anthropic's [model page](https://platform.claude.com/docs/en/models/sonnet-5-5/overview), [migration guide](https://platform.claude.com/docs/en/models/sonnet-5-5/migration-guide), and [feature notes](https://platform.claude.com/docs/en/models/sonnet-5-5/whats-new-sonnet-5-5) identify `claude-sonnet-5-5`, $2/$10 per million input/output tokens, adaptive thinking by default, 128K maximum output, and HTTP 400 for sampling parameters, manual thinking budgets, disabled thinking, and forced tool choice. Thinking blocks can precede text; a refusal can be HTTP 200 with `stop_reason: refusal`. Output tokens include thinking. These are provider rules, not capability qualification.

| Path | Provider/request contract | Qualification and disposition |
| --- | --- | --- |
| Project Ask and Operator Guidance | Shared `getClaudeClient`; `getClaudeSamplingParameters` omits temperature for 5.5; text blocks selected by type; structured Guidance output, usage and stop reason observed | Ask allowlist remains 4.6 only; Guidance also has a feature gate; 5.5 remains unqualified |
| Extractor Diagnostic and engineering Orchestrator | Shared client, model-aware sampling, bounded calls | 5.5 request shape has local tests; capability quality is unqualified |
| ForgeWing production structured tasks, observed providers, Workflow Assessment, Value Reading | Shared client with a pinned 4.6 body containing `temperature: 0`; bounded structured output and strict local parsing | ForgeWing allowlist remains 4.6 only; no 5.5 production path |
| Case Investigation | Shared client; 5.5-specific `between_tools`, no temperature, bounded JSON schema, refusal/truncation handling | v4 Sonnet 5.5 qualification failed; remains disabled |
| Phase 17 and Value Reading V3 | Explicit, pinned 5.5 qualification-only clients using shared transport, omitted temperature and applicable `between_tools` | Prior failed/incomplete cohorts do not grant activation |
| Extraction Investigator / General Investigation | Ground-truth/ForgeWing paths use their established client and verification/feature gates | Run 4 used 4.6; neither gains 5.5 qualification here; the v4 harness is present on this base |
| Legacy document enrichment and test endpoint | Separate Anthropic constructions exist | Outside the active 5.5 qualification path; caller/activation audit required before migration |

The production ForgeWing builder retains `temperature: 0` because `FORGEWING_QUALIFIED_MODELS` admits only `claude-sonnet-4-6`. Rewriting its byte-pinned 4.6 contract would invalidate existing proof. The existing 5.5 qualification clients are the permitted seams. The prior Sonnet 5.5 B4.6.1 and Phase 17 failures remain failures; see `docs/audits/forgewing-sonnet-55-requalification-2026-10-14.md` and the relevant Phase 17 runbooks. No account-access claim follows from offline tests.

## Run 4 evidence reconciliation

Read-only source: `C:\Users\ADMS Thompson\ai-qualification-runs\independent-cohort-v4-2026-12-03`; manifest: `C:\Dev\eightforge-ai-ground-truth-review\scripts\evaluation\ai-provider-campaign\frozen\independent-cohort-v4.manifest.json`, SHA-256 `8010838c8ef24b46343f3f7c3021c1e09bb63255f410d38a17dba1ea504413b6`. The two PDFs matched their frozen source hashes. The three requests and returned responses all identified `claude-sonnet-4-6`, with `temperature: 0`, `max_tokens: 2400`, JSON schema `document_extraction_investigation_v4`, `end_turn`, and zero retries. Prompt and request bytes are preserved in the manifest. Actual usage/cost: inv-02 2,795/320 tokens, $0.013185; inv-04 2,796/279, $0.012573; inv-07 2,502/184, $0.010266. Total: $0.036024. Saved Runs 1–4 total $0.128202.

For inv-02 the model returned the correct `FOUND_CANDIDATE` value, `Phillips Heavy, Inc.`, without extra keys. Its page 1 citation used straight quotation marks around `Contractor`; the supplied OCR text has curly quotation marks. The page 2 citation matched, but the verifier requires every excerpt to match its page and produced `unsupported_excerpt`; the grader maps this to `verifier_unsupported_excerpt`. The saved Run 4 directory has no `grading-report.json`, so the 2/3 result was independently reconciled from raw records and grader/verifier code, not a persisted grade. This is evidence-grounding/strict-verification failure, not a demonstrated Sonnet 5.5 transport defect.

Separate v5 recommendation: let the model identify a bounded page span or validated evidence reference; the server can retrieve the exact original excerpt only after checking current source hash, physical page, bounds, candidate value, and ambiguity. Keep the strict excerpt verifier and fail closed on stale or mismatched references. The current reader binds source/page identity, but the Run 4 request has no observation IDs. This needs a new reviewed contract and its own frozen qualification. Preserve Run 4 for the ForgeWing improvement scenario.

## Proposed paid sequence — approval required before any call

Candidate is the local commit and tree reported with this handoff. Before execution, create a **new write-once Sonnet 5.5 manifest** under a separate artifact root, pin the exact candidate commit/tree, `claude-sonnet-5-5`, prompt/schema bytes, source hashes, case IDs, request hashes, bounds, verifier/scorer versions, and output paths. Recompute all request hashes after changing the model and removing `temperature`; historical 4.6 requests must not be reused or overwritten. Use the existing campaign preflight and reservation mechanism. Any changed prompt, source, scorer, bound, or candidate code requires a new identity and approval.

| Gate | Calls | Token caps | Stop criterion |
| --- | ---: | --- | --- |
| 1. Synthetic transport smoke | 1 | 1,000 input / 128 output | Exact returned 5.5 model, `end_turn`, text-block extraction, usage present, no unsupported parameters; otherwise stop |
| 2. Synthetic capability smoke | 2 | Each 4,000 input / 1,000 output | One text explanation and one JSON-schema/evidence-shaped response. Check strict parser, refusal/truncation class, usage and source-neutral behavior; otherwise stop |
| 3. Frozen Extraction Investigator cases | 3 maximum | Adapted body-byte caps in run order: 9,664/2,400, 7,601/2,400, 9,667/2,400 | `inv-04-missing-evidence-nte`, `inv-07-unsupported-citation`, then `inv-02-incorrect-contractor`; run only after gates 1–2 pass; retain each result and stop on provider/config failure |

Total maximum: 6 calls, 35,932 input and 9,328 output tokens, zero application retries. At published 5.5 list price this is $0.165144 before any cache effect; reserve a conservative $0.18 aggregate ceiling. The current campaign transport uses the shared 120-second SDK timeout and zero retries; each gate is a separate invocation, with no automatic model fallback. Require exact requested/returned model equality, provider request ID, stop reason, raw and parsed response, usage, cost, verifier result, and error class for every attempt. A missing result, unknown usage, refusal, truncation, timeout, unsupported schema, or model substitution stops the sequence and is recorded without selective retry. Gate 3 measures capability quality, not just provider acceptance. No paid call is authorized by this preflight.

Zero-call candidate manifests and carried-label grading contract are in `C:\Users\ADMS Thompson\.codex\tmp\sonnet-55-qualification-20261203`. Their SHA-256 identities are Gate 1 `3cb728caa2cfb43e7eff5ffb4f609ff56836ea9de40e23a276137971286d3792`, Gate 2 `af205e4bc204b0cd5c541244ea6b1e3727818b5a71d665745f87efbfb08006f3`, Gate 3 `5907962aa5a459d70392ce1fc01f7119cb3c0e081e5f8b3deacdd6d05d2750b6`, and Gate 3 grading `fda46e7feb6e6ed039f0dd663e343dd7761e92ae0a461d6e1d6d16c0b6d5c28f`. Each manifest passed the repository's zero-call preflight: one, two, and three calls reserved respectively, with maximum costs $0.00328, $0.036, and $0.125864. The separate `candidate-identity-v2.json` binds the post-commit SHA/tree and artifact output roots; the earlier sidecar is superseded. Gate 1 and Gate 2 require explicit review of their synthetic results before the next gate; the campaign runner alone does not score those gates.

## Handoff and integration

Verification on the candidate base: `node node_modules/typescript/bin/tsc --noEmit --incremental false` passed with `NODE_OPTIONS=--max-old-space-size=8192`; the shared-client, model-gate, architecture and campaign-harness slice passed 64/64; the dependent Ask, Guidance, ForgeWing, Phase 17, grammar and import-boundary slice passed 204/204; `npm run build` passed with the existing `pdfjs-dist` externalization warnings. The isolated `lib/evaluation/goldenTransactionFixtureManifest.test.ts` run passed 3/4 and failed its raw JSON line-ending assertion because this Windows checkout has CRLF while the test expects LF. The same failure appeared in the earlier broader slice, which also had one Vitest worker timeout under contention; the dependency slice passed when rerun alone with one worker. `GOLDEN_CORPUS_ROOT` and `RUN_GOLDEN_REAL_FIXTURE_TESTS` were absent, so the real Golden full-chain fixture was not executed. None of these results is a paid provider result.

Only a focused mock test and this audit were changed in the preflight commit. Subsequent live execution and the separately scoped evidence-capture change are reported below. The active Claude branch adds ForgeWing/Improvement integration and advanced during this audit; it now overlaps Ask, document investigation, and ForgeWing routes. The ground-truth base is not merged into `origin/main`; integration must reconcile its wider diff and the active Claude branch before any PR or release decision. Do not activate a model, remove `V1_RELEASE_HOLD`, push, or merge on the strength of this local proof.

## Paid gate execution

Frozen candidate: commit `2312212833815e1ab691b4ca28ef24fe3f67fd7b`, tree `9f075d969291ee8aea89f56785451bc1f4be175b`, on `codex/sonnet-55-qualification`. Write-once artifacts and the candidate identity are under `C:\Users\ADMS Thompson\.codex\tmp\sonnet-55-qualification-20261203`. All three manifests and the grading contract retained the hashes listed above; each passed zero-call preflight again immediately before its paid gate. Aggregate maximum reservation was $0.165144, below $0.18. The provider runs used the existing 120-second timeout and zero application retries. No additional provider calls were made by offline grading or comparison.

| Gate | Observed result | Input/output tokens | Recorded cost |
| --- | --- | ---: | ---: |
| 1 — text transport | One 5.5 `end_turn` response, text `OK.` | 15 / 5 | $0.000080 |
| 2 — text and strict JSON | Two 5.5 `end_turn` responses; text explanation and exact `{"answer":"OK"}` JSON object | 27 / 45 and 210 / 11 | $0.001034 |
| 3 — frozen Extraction Investigator | Three 5.5 `end_turn` responses; offline grade 3/3 passed | 11,665 / 1,143 | $0.034760 |
| **Total** | **6 calls, zero retries** | **11,917 / 1,204** | **$0.035874** |

Gate 1 took 852.0613 ms. Gate 2 calls took 1,280.6287 and 2,466.7433 ms. Gate 3 calls took 5,169.9957, 3,074.2696, and 4,618.3045 ms in manifest order. All recorded usage had zero cache read/create tokens and standard list-price accounting. Provider stop reasons were `end_turn`; campaign stop reason was null/completed. The synthetic gate did not exercise a live tool call or a live thinking block. Those response shapes have local mock coverage only.

| Gate 3 case | Result | Input/output tokens | Cost | Offline grade |
| --- | --- | ---: | ---: | --- |
| inv-04 missing evidence | `NOT_FOUND_IN_REVIEWED_EVIDENCE` | 4,071 / 323 | $0.011372 | Classification pass |
| inv-07 existing citation | `CONFIRMED_EXISTING`, `GOD-H01`, page 1 citation | 3,523 / 289 | $0.009936 | Classification, value, citation pass |
| inv-02 contractor | `FOUND_CANDIDATE`, `Phillips Heavy, Inc.`, pages 1–2 citations | 4,071 / 531 | $0.013452 | Classification, value, citation pass |

The offline grader ran once on the saved Gate 3 responses and frozen grading contract. It wrote `run-gate3\grading-report.json` with SHA-256 `86381568777573f2e3d6bf2369361a2ea447ab83911bee11805b5e870f39094f`; status `graded/pass`, three passed and zero failed. `campaign-provenance.json`, SHA-256 `e69d7dbc35109ec5a0bcd36ee827c87aa3f002aa20314f8827a4007169f71aa9`, binds artifact hashes, timestamps, candidate, costs, and grade. The original runner preserved response content blocks, model, usage, stop reason, and latency, but only selected SDK envelope fields. It did not retain the HTTP request ID or explicit attempt timestamps. Filesystem timestamps and the provenance sidecar are supplementary; they do not reconstruct raw wire messages. The adjacent harness change below improves *future* capture and does not alter these frozen results.

## Sonnet 4.6 Run 4 comparison

The three 5.5 case requests used the same pinned source files and hashes, exact system/user prompt content, output schema, `max_tokens: 2400`, expected answers, and grading criteria as the preserved 4.6 Run 4. The model and sampling differed: Run 4 used 4.6 with `temperature: 0`; the 5.5 requests omitted temperature and used `thinking: { type: "between_tools" }`. Input bounds and list prices also changed, and case order differed. These are paired cases, not identical request bytes.

Run 4 was 2/3 by independent reconciliation of its saved raw records and verifier/grader rules, at $0.036024 for its three cases. inv-04 and inv-07 passed both runs. Run 4 inv-02 returned the correct contractor value, but its page 1 excerpt used straight quotation marks where the supplied page had curly quotation marks, producing `verifier_unsupported_excerpt`. The 5.5 inv-02 excerpt matched the supplied page exactly and passed. The 5.5 targeted result is 3/3 at $0.034760. Three cases cannot establish general quality, reliability, latency, or price superiority.

## Model and provider extensibility decision

Keep a provider-neutral *capability contract* as the long-term boundary: a capability chooses an explicitly qualified provider/model, request schema, source/evidence policy, parsing/verification, bounded timeout/retries, cost accounting, and activation gate. Add concrete provider adapters behind that boundary as Gemini, Kimi, DeepSeek, OpenAI, or others are actually integrated. An adapter must expose its native model identity, supported sampling/thinking/tool/JSON behavior, refusal/truncation classes, content blocks, usage and request identity; a common interface must not erase provider-specific safety checks. Each provider/model/capability tuple needs its own frozen cases and evidence before activation. Do not assume that an OpenAI-compatible endpoint has identical semantics.

Current code is intentionally narrower: Anthropic shared transport exists, while Project Ask and ForgeWing have separate 4.6 allowlists; ForgeWing's production structured builder is byte-pinned to a 4.6 request with `temperature: 0`. Extraction Investigator has model-aware sampling but an unqualified/disabled workflow gate. The code does not contain a general provider registry or model lifecycle. No production allowlist, routing, request builder, data policy, or activation switch is changed by this audit. A speculative universal abstraction would broaden authority without a second provider integration to test it. The first additional provider should drive the smallest adapter and contract extraction, with Golden and capability verification preserved.

| Capability | Current evidence and next model step | Activation status |
| --- | --- | --- |
| Extraction Investigator | 5.5 targeted frozen 3/3 pass; expand source-backed coverage and review contract/activation separately | Unqualified/disabled workflow gate remains |
| Project Ask | 4.6 allowlist; 5.5 local request mocks, no live Ask qualification; freeze proposed source-backed cases and ceiling | 5.5 not admitted |
| Operator Guidance | 4.6 Ask gate plus feature switch; historical 4.6 v2 qualification failed; new 5.5 cohort/cost needed | Off |
| Case Investigation | Prior 5.5 v4 cohort failed; reconcile its number and top-one defects before a new frozen campaign | Disabled |
| General Investigation | Active branch work, no qualified model; source-grounded cohort still to freeze | Disabled |
| Value Reading | 5.5 DN p107 B4.6.1 previously failed 17/20 with truncation/latency; new image corpus and budget needed | Unqualified/disabled |
| Workflow Assessment | 4.6 code ceiling; no 5.5 capability qualification | 5.5 not admitted |
| Improvement/engineering Orchestrator | Model-aware shared calls in active work; capability-specific frozen 5.5 proof and budget still needed | No new authority from this campaign |
| Phase 17 continuation/recovery | Separate prior 5.5 failed cohort; do not treat it as Workflow Assessment evidence | No activation |

For Opus 5.5, the next candidate, first confirm its released model ID, API contract, availability and price from provider documentation, then run zero-call compatibility tests and a bounded, separately approved capability campaign. The same applies to each future provider. No price, token limit, or API behavior is assumed for an unreleased or unverified model.

## Adjacent evidence-capture repair and verification

After the six paid calls, a narrow local harness change makes future campaign records retain all enumerable SDK message envelope fields, separately captures a possibly non-enumerable provider request ID, and records attempt start/finish and persistence times. It changes no frozen manifest, provider request body, scorer, production caller, or historical response. The focused capture test covers thinking, tool, and text blocks plus non-enumerable request identity. The affected campaign runner/grader and provider boundary tests passed 23/23 across four files. `node node_modules/typescript/bin/tsc --noEmit --incremental false` and `npm run build` both exited 0 on the final tree with `NODE_OPTIONS=--max-old-space-size=8192`; the build emitted the pre-existing `pdfjs-dist` externalization warnings. These checks ran concurrently with broad testing in the other active worktree and completed under contention.

The raw-byte Golden fixture check is still blocked by checkout line endings: the working copy has CRLF while the Git blob has LF; the blob matches the fixture's canonical bytes. No semantic Golden change was made. The real Golden full-chain test lacked its required corpus/environment inputs and was not run. This remains a verification limitation, not a 5.5 case failure.
