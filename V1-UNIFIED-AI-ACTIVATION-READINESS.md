# V1 Unified AI Activation Readiness

## Decision

`AI_ACTIVATION_WITH_BLOCKERS`. This is one coordinated campaign with distinct qualification outcomes. `V1_RELEASE_HOLD` remains in force. No production access, provider call, push, merge, deployment, or feature activation occurred. The new extraction investigation is implemented as a local candidate behind an independently disabled code ceiling. The other capabilities retain their existing gates and prior qualification results.

## Baseline and scope

The latest integrated local V1 candidate was `5b95c147c609a5412a2c2456462abbd5082510f6`, tree `020f26c712e3a4fa238b652c101cdda67dd0c054`, on `claude/v1-extraction-human-resolution`. It has 214 tracked migrations, last `20261129060000_v1_validation_run_member_delete_removed.sql`. Its worktree `C:\Dev\eightforge-os-fwx` is dirty with Claude's separate F-1 work; the shared root is also dirty. All implementation here used `C:\Dev\eightforge-os-forgewing-investigator` on `codex/forgewing-extraction-investigator` from that committed baseline. No schema migration or F-1 file changed.

## Capability matrix

| Capability | Starting state | Fixes implemented here | Qualification | Remaining blockers | Ready to enable |
| --- | --- | --- | --- | --- | --- |
| Project Ask | Implemented; off by default through master, workflow switch and zero-default daily cap | No confirmed defect changed. Existing canonical project retrieval and read-only provider controls reused. | `project_ask_v1` is code-labeled `production_qualified` for Sonnet 4.6, but the recorded Phase A audit found no provider benchmark or call. Separate operator-guidance v2 failed hard correctness (14/24, or 17/24 after proven scorer repair, below 18/24). | Independent source-backed quality evidence for plain Ask; new qualification for guidance; browser acceptance and activation controls. Its existing context does not independently inspect page text. | **No** from available evidence. |
| ForgeWing Extraction Investigator | Missing source-scoped operator action | Added typed result and literal citation verifier, current-source document reader, gated route, and contextual advisory UI with manual correction prefill. | Focused mocked/fixture tests pass; no live model qualification. Independent extraction ceiling remains `unqualified/disabled`. | Frozen request-shape qualification, source fixtures and negative controls, browser acceptance, and a separate workflow/ledger policy before independent production activation. | **No**. |
| Value Reader | Paused, code ceiling `unqualified/disabled` | No bar, scorer, source geometry, or production reader changed without a demonstrated repair. | Canonical B4.6 failed hard median latency (3,561/3,016 ms against 3,000 ms) and Golden semantic quality; B4.6.1 DN p107 also failed latency; Sonnet 5.5 additive run failed correctness/truncation. | A separately frozen remedy and qualification meeting existing hard bars; no authorized paid run in this mission. | **No**. |
| Case Investigator | Model-blocked/parked, code ceiling `unqualified/disabled`; deterministic case investigation remains | No prompt, labels, case state, or authority behavior changed. | v2/v3 Sonnet 4.6 failed. Frozen v4 Sonnet 5.5 failed one invented-number hard bar and top-1 2/3 on validator failures. The result report found no implementation defect explaining the failure. | Human choice of a materially different model or separately approved qualification contract, then bounded qualification. | **No**. |
| Extraction Recovery | Partially qualified by type | Reused its gates; no extraction pipeline change. | Header-role and continuation are `corpus_qualified/controlled`; pricing cluster types are `synthetic_qualified/disabled`. Offline V1 proof did not establish live promotion. | Held-out source supply, live production qualification and current SQL fixture repair for affected paths. | **No** for broader activation. |

## Reused architecture and changed files

Project Ask's shared Claude client, model configuration, quotas and telemetry; stored `evidence_v1.page_text` and existing OCR text; canonical document current-source identity; reviewed correction resolver; authenticated project/document checks; existing correction editor and source viewer were reused. The exact implementation file inventory and investigation input/output contract are in `V1-FORGEWING-EXTRACTION-INVESTIGATOR.md`. This campaign made no Project Ask, Value Reader, Case Investigator, or Recovery production behavior change.

## Verification and evidence

- New ForgeWing contract, source reader, route and UI slice: 42/42 focused tests passed. Final dependency-appropriate regression pass: 173/173 across 14 files, including Project Ask, Value Reader, Case Investigator, evidence readers and correction UI. A further test against the committed synthetic contract PDF page passed, taking verifier tests to 12/12.
- Architecture checks: 86/86 passed independently with `--testTimeout 90000 --maxWorkers 1`. An earlier concurrent run passed its assertions but exited on a Vitest worker communication timeout; it is recorded as contention-incomplete, not as a separate clean pass.
- TypeScript `node_modules/.bin/tsc.cmd --noEmit`: passed. `npm run build` passed, including the new API route; existing `pdfjs-dist` externalization warnings were non-fatal.
- Prior correction persistence qualification was reused. It reported F-1 journal provenance defect, an unverified fully admissible Validator fixture, and pending browser acceptance. Claude is repairing F-1 separately; this work did not claim those gaps closed.
- No real-provider output or paid qualification was generated or substituted for the frozen prior results.

## Flags, cost and controlled activation

The master switch is `FORGEWING_SHADOW_ENABLED`. Project Ask requires `FORGEWING_PROJECT_ASK_ENABLED`, positive `FORGEWING_PROJECT_ASK_DAILY_CAP`, entitlement, data-processing authorization, a key, and an Ask-qualified model. Operator guidance also requires `FORGEWING_PROJECT_ASK_GUIDANCE_ENABLED` and its own qualification. Value Reader uses `FORGEWING_VALUE_READING_ENABLED` and its daily cap, but the code ceiling is disabled. Case Investigator uses `FORGEWING_CASE_INVESTIGATION_ENABLED` and its daily cap, but its ceiling is disabled. The new extraction action has its own `FORGEWING_EXTRACTION_INVESTIGATOR_ENABLED` and disabled qualification ceiling; it also remains behind the existing case workflow gate and budget. Recovery has per-type ceilings and switches in `recoveryOperationalPolicy.ts`.

No flag or production configuration was changed. Each future activation must have its own approved qualification, a positive budget and data policy, operator browser acceptance, and a controlled release decision. The extraction route is operator-triggered, selects one document, sends at most 20 page excerpts of 1,600 characters each, reserves one provider call with zero retries, and records content-free usage. Independent extraction activation will need its own workflow/ledger decision instead of relying permanently on the Case Investigator budget. The present ceiling prevents accidental use while that decision remains open.

## Browser acceptance and independent review

The shared extraction-resolution browser campaign should verify missing and wrong values, a verified page link, a conflicting result, current versus held correction, explicit prefill and save, AI-unavailable manual fallback, and no hidden correction write. Project Ask needs project-scoped citation and missing-data checks; Value Reader and Case Investigator need their own qualified provider evidence before any activation review.

Codex and Claude should independently review the final commit/tree, all changed files, gate ordering, tenant and current-source scope, citation checks, and provider reservation. Reuse prior proof only for unchanged dependencies. Do not regrade or modify frozen benchmark labels, treat historical failures as passes, run a paid qualification without a new frozen authorization, or lift `V1_RELEASE_HOLD` from this local implementation.

## Remaining decision and next step

Complete local focused checks and build, then freeze this branch at an exact local commit for independent review. The next campaign step is to agree a new qualification contract for the extraction investigation request shape, and separately decide the Value Reader remediation/model and Case Investigator model/contract. Project Ask needs independent quality evidence before controlled activation. Existing failed qualification runs are final for their pinned contracts.

Tested implementation commit/tree: `e1cd10a2aa842584bbe01d789d5e2364cc99cdfe` / `6bf8781bb4b1441d72fdea7824c1f4c28edeee13`. This evidence report is committed separately; use the branch HEAD and its tree for the exact final report artifact identity.
