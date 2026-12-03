# ForgeWing local model integration candidate — 2026-12-03

This is a local integration candidate. `V1_RELEASE_HOLD` remains in force. No paid provider call, production activation, push, deployment, main merge, production database write, or Linear issue was made.

## Ancestry and implementation

- Base: local `main` at `24129ef`, ancestor of both source branches and `origin/main` at `56a3906`.
- ForgeWing Orchestrator branch `d9b1ebb5` merged locally as `76a53e0`.
- Sonnet/Opus qualification branch `7aa1940` merged locally as `eda6f9a`; nine conflicts were reconciled without changing either source branch. Eight overlapping Investigator/gate files take the later v4 model branch, while the architecture guard retains both sides' consumers.
- `49d0c0a` enforces exact returned-model identity in direct Orchestrator and tool-using general conversation before output/tool use. The shared assertion is pure; the architecture guard permits only the narrow import.
- `a6a5884` carries an explicit model choice through the local Project Ask UI to Ask, Operator Guidance, or general investigation. The capability route checks its own allowlist and refuses an unapproved choice before a provider call. No automatic fallback is added. The selector is visible only in nonproduction builds and labels both 5.5 choices as qualification candidates.
- `f5beda0` records Sonnet 5.5 as the intended default candidate, Opus 5.5 as the advanced candidate, and Sonnet 4.6 as the operational baseline in the existing production-inactive model policy evaluator. This does not widen an allowlist.

## Local verification

- Combined disposable PostgreSQL 17 replay: 223 migrations passed. Evidence-reference suite: 34/34 passed, including concurrent duplicate and digest-conflict cases. The local stack used for browser acceptance is separate and remains disposable.
- Selected-model focused tests: 36/36 passed. Model policy tests: 16/16 passed. The architecture guard: 71/71 passed when run alone. A combined parallel Vitest attempt had 107 passing tests but an `onTaskUpdate` worker timeout; the independent serial reruns completed successfully.
- `npx tsc --noEmit --incremental false` and `npm run build` passed with an 8 GB Node heap. The build emitted existing `pdfjs-dist` externalization warnings.
- Real browser on loopback Next dev and synthetic Supabase: both 5.5 options rendered in the local selector. “What am I missing?” routed through `/coordinate` to Operator Guidance; selected Sonnet 5.5 and Opus 5.5 each returned a visible model-approval block from `/ask` (503). Provider URL was loopback port 9, with a disposable dummy key. Provider reservations and observations remained zero. The local app and browser session were stopped afterward.
- Golden manifest content was not changed. Its working-tree line endings were restored to the committed LF bytes; the four manifest tests passed. The full real-corpus Golden gate remains blocked by the missing pinned `ticket_query_20260404_191302.xlsx`.

## Qualification and activation boundaries

- Sonnet 5.5 and Opus 5.5 provider/compatibility and three-case Extraction Investigator evidence remains historical targeted evidence. It does not qualify Project Ask, Operator Guidance, ForgeWing conversation, Improvement Orchestrator, Engineering Planning, or every structured task.
- Project Ask remains approved only for Sonnet 4.6. General investigation has no approved model and a disabled qualification ceiling. The new selector does not make a candidate usable in production.
- The shared structured request builder still sends `temperature: 0` and its source is bound into the accepted Phase 17 request pin. A Claude 5 structured candidate needs a new request-contract identity, model-aware sampling, and capability-specific qualification; the accepted historical pin must remain unchanged. Direct Orchestrator, Project Ask, and general conversation already use model-aware sampling.
- The source-verified Williamson Ask proposals 01/02/06 cannot be frozen on the current fixture: its current A2 generation is `evidence_qualified_partial` (four scoped and nine withheld candidates), and complete-only Ask retrieval supplies zero facts/citations. Find an independently reviewed complete, current source-bound A2 fixture, then capture its exact route context, fact/citation identities and request bytes, adjudicate the expected answers, freeze a new manifest, and run zero-call preflight. Do not serve partial facts or substitute synthetic citations.
- The existing self-improvement scenario already has a pinned zero-call preflight and deterministic replay under `docs/audits/forgewing-self-improvement-scenario-2026-12-03/`. Its rubric still awaits independent adjudication, and the registry/availability blockers recorded there prevent a paid run; this integration did not alter that rubric or leak a proposed repair into the input.
- Reuse the existing adjudicated ForgeWing conversation cases and prior six-call transport proof. Freeze the combined route/tool request identity and case expectations before any paid campaign. For Project Ask, the earlier three-call Sonnet 5.5 proposal estimated at most $0.096 list-price reservation and a $0.12 campaign ceiling, but it is **not runnable or authorized** until the fixture and frozen manifest exist. No new paid budget is approved here.
- Explicit per-model suspension and retirement controls are not yet wired across all capabilities. Current capability allowlists and activation gates still fail closed; retirement requires a reviewed allowlist/code change. The local candidate does not introduce a new registry or dynamic selection.

## Next release work

Prepare a complete Ask fixture; freeze and preflight the integrated conversational, Ask, Guidance, Improvement, and Planning cases; add a separate structured Claude 5 request candidate without changing Phase 17's accepted pin; implement explicit model suspension/retirement within the existing policy architecture; run the paid capability campaigns only after explicit authorization; then review capability-specific allowlist and activation changes. Run the full real-corpus Golden gate when the exact workbook is available. Preserve `V1_RELEASE_HOLD` until separate release approval.
