# Claude 5 integrated execution follow-on — local candidate

This report records implementation and zero-call evidence only. `V1_RELEASE_HOLD` remains. Sonnet 5.5 is the **local qualification preview default**; Sonnet 4.6 remains the **production operational baseline**. No production allowlist was widened, no paid call was made, and Opus is not an automatic fallback.

## Structured execution

The new `forgewing-structured-claude-55-v1` provider is separate from the accepted Phase 17 client and its Sonnet 5.5 experiment clients. Its source SHA-256, LF-normalized, is `0e087eb45f34f9077e6d2ebd8925af35018c0e2deb1bee466c5b735bc537f340`. It accepts only exact `claude-sonnet-5-5` and `claude-opus-5-5` IDs. Requests omit sampling fields, set adaptive thinking and low effort, keep strict JSON schema output, bounded max output, timeout, and zero retries. It requires exact returned model, `end_turn`, text, and numeric usage; it rejects refusal, truncation and other terminal states. Task-level parsers and evidence checks remain downstream. Production process construction is refused.

The real Recovery Candidate V2 task reached the mocked provider boundary for both models, then returned `requires_human_review`. Its unknown-candidate and malformed-output checks still refused invalid output. An additional frozen **mock** wrapper binds candidate ID, capability, source digest form, model, request-body SHA-256, one-call cap, output-token cap, timeout and a $0.01 test reservation through the existing `CampaignBudget`. Unmetered mock attempts are recorded as `usage_missing`, never as qualified paid results. This synthetic wrapper is execution proof, not a source-backed qualification manifest.

Historical Phase 17 pin constants and artifacts were not edited. On the integration baseline, `phase17Pins.test.ts` still reports a request-builder source digest mismatch: the earlier `c13b2e1` returned-model assertion lies inside its hashed region (`8ba4cb21…` current versus `e2b6cd67…` accepted). The 4.6 request body still has `temperature: 0` and the new Claude 5 path has a distinct identity. Historical results retain their original provenance; re-executing the old pin against the merged client correctly fails until a separately reviewed historical-contract reconciliation is made.

## Model availability and local default

The existing capability allowlists remain the approval source. `FORGEWING_SUSPENDED_MODELS` is an exact comma-separated emergency deny list checked by Ask, the general investigation route, structured task model resolution, the Claude 5 candidate, and direct Orchestrator. The reviewed retirement list is empty; 4.6 is not retired. Denial retains the requested model identity and never selects another model. The local Ask selector starts on Sonnet 5.5 in nonproduction; production hides the selector and retains the configured baseline. Server rendering verified the initial local selection and production selector omission. The prior real-browser check verified that selecting either 5.5 model reaches the capability's approval block with no provider reservation; no new real-browser run was made for this default-only UI change.

## Project Ask fixture

The Williamson source is verified and A1 publication succeeds. Current D1 A2 has 13 candidates, four verified and nine withheld, including `contractor_name` and `contractor_name_source` for missing claim evidence. The complete-only Ask reader correctly provides zero facts/citations. This is an evidence restriction, not a missed A1 publication or a simple missing processing step.

The existing Gate 3 real-source generator ran extraction, pipeline and full-candidate A1/A2 publication for four additional PDFs. A disposable PostgreSQL 17 replay applied 223 migrations and all four generated publications, exited 0, and cleaned its container. Lee County Second Amendment was partial 2/8; Neenah AF35008 invoice partial 5/15; GRT CODES pending 0 candidates; scope-of-work pending 0/6. No reviewed complete real-source normalization fixture was found. No fact, generation status, citation or completion criterion was fabricated or changed. Project Ask cases 01/02/06 cannot yet be frozen from a real route context.

## Qualification state

The prior 5.5 transport and three-case Investigator campaigns are historical targeted evidence. The checked-in generic campaign manifests are 4.6 Investigator cases, and the integrated ForgeWing conversation packet still needs a bounded multi-round tool replay and request capture. Operator Guidance v2 remains a 4.6 failure; it is not a Sonnet 5.5 pass. The self-improvement scenario remains blocked by independent rubric adjudication and a platform-only engineering-evidence access decision; no repair hint was added to its runtime prompt.

No **source-backed runnable Sonnet or Opus capability manifest** or exact paid authorization request is available yet. A paid reservation must be computed against a frozen request/source cohort and its actual token caps. The $0.01 synthetic mock reservation is not a paid-run proposal. The next safe work is to identify a reviewed source whose *entire production-generated* normalization candidate set verifies, capture its actual Ask request/fact/citation IDs, independently adjudicate the expected cases, and run the existing zero-call preflight. ForgeWing conversation, Guidance, Improvement and Planning need their own frozen integrated request and scorer identities before paid authorization.

The full Golden corpus gate remains blocked by `ticket_query_20260404_191302.xlsx`; no alternative workbook was used. Browser artifacts under `.playwright-cli` remain untracked under the prior deletion restriction.

## Local verification

The five focused candidate, frozen mock, task, and UI test files passed 29/29. The model configuration, Ask model, availability, and direct Orchestrator tests passed 33/33. The architecture guard passed 71/71 when run independently. A combined run overlapped the production build; its 104 assertions passed, but the runner exited with an `onTaskUpdate` worker timeout, so it is not counted as a clean combined-suite pass. `npx tsc --noEmit --incremental false` passed with an 8 GB Node heap, and the production build exited zero with existing `pdfjs-dist` externalization warnings. The disposable 223-migration PostgreSQL replay above belongs to unchanged schema/source-generation paths and was reused rather than repeated.
