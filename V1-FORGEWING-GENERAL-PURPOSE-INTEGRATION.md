# V1 ForgeWing General-Purpose Integration

## Disposition

`FORGEWING_GENERAL_PURPOSE_WITH_BLOCKERS`. This is an implementation candidate for independent re-audit, not an activated general-purpose assistant. `V1_RELEASE_HOLD` remains in force. No production access, provider call, push, merge, deployment, activation, or authoritative data change was made.

## Exact baseline and isolation

- Baseline branch: `codex/forgewing-extraction-investigator` at commit `9749cfa7cc7a8f7c464c78f65e89edfcc8e324a3`, tree `dbf581ce8953783c5d1ba3216b35498d5b99889c`.
- Implementation worktree: `C:\Dev\eightforge-os-forgewing-general`, branch `codex/forgewing-general-purpose`. The shared `C:\Dev\eightforge-os` checkout was dirty and was not modified.
- The baseline already includes the governed project truth, validation-publication hardening, R-3/R-10 authority work, and the separately disabled source-scoped extraction investigator. This change adds no migration and changes no canonical resolver or extraction pipeline.
- Tested implementation commit: `63d7000a1b99d5268458fb69dbe96a6ac1235ac3`.
- Tested implementation tree: `875f9c70a9b7a8f528f3615b3cd62ab51f1b2bae`.
- The final report-only commit necessarily has a later Git identity than the implementation it reports. Its commit and tree are recorded in the final handoff.

## Architecture reused and capability inventory

| Capability | Existing authority or reader | Integration disposition |
| --- | --- | --- |
| Projects and documents | Authenticated actor organization, `projects`, `documents` | Paged read tools, project membership checked again for every requested ID |
| Storage | Existing authenticated document file route and storage bucket | No model credential or raw storage token; operator opens the existing document screen |
| Extracted facts, source publications, canonical facts | `read_a2_scoped_project_facts` through `readScopedProjectFacts` | Governed status, coverage, publication/generation identity, served and withheld facts exposed separately |
| Corrections | `readScopedProjectCorrections`; reviewed truth and source-bound correction readers | Fact override history included in governed truth tool; field evidence reader includes current and held correction state |
| Validator | `project_validation_runs`, `project_validation_findings` | Latest attempt read by project, then findings bound to its run ID; failure is not replaced by an older pass |
| Processing diagnostics | `readDocumentDiagnostics` | Existing diagnostics reader after project and document membership checks |
| Cases and operator actions | `readResolutionQueue` | Current case summaries and supported action kinds only; no write payload or execution path |
| Audit history | `activity_events` | Bounded project-scoped events; legacy events with null project ID are not claimed as covered |
| AI readers | Existing Project Ask, operator guidance, case investigation, document investigator | Existing paths remain separate and retain their own qualification contracts |
| External research | No web search integration found in the candidate | Safe adapter identified below; not yet implemented or qualified |

The new typed tool catalog is in `lib/server/ai/forgewingGeneralTools.ts`. It is extensible without changing the chat route. Tools receive only the server-derived organization ID. The model cannot supply an organization ID or database credentials. Every project ID is checked against the actor's organization before a dependent reader is called; document diagnostics also verify document membership. Project and document listing are paged. Bounded responses explicitly mark truncation or unavailable reads; a failed read never becomes an empty project.

The document field evidence tool reuses `readDocumentInvestigationSource`, which binds the extraction to the current source artifact and verified physical pages. It currently supports only the existing scalar field allowlist. The general tool catalog does not yet provide arbitrary full-document or cross-document search.

## Conversation and provider boundary

`ProjectAskBar` now contains a general investigation mode and a bounded transcript inside the existing Project Ask surface. The server accepts at most eight prior text turns; it treats them as untrusted context, not as evidence or authority. The general route requires an authenticated actor and an accessible starting project. The conversation adapter can call named read tools for up to three tool rounds and four calls per round. Every provider request reserves its own durable `project_ask` budget slot and writes content-free telemetry. Unsupported model-named tools receive `unsupported_tool`; no general write tool exists.

The new `forgewing_general_investigation_v1` request shape has its own code-level qualification ceiling and an empty qualified-model list. Both are closed. The existing `project_ask_v1` qualification cannot activate it through an environment flag. The UI names this pending state; the route returns `general_investigation_unqualified` before retrieval, reservation, or provider access. Existing Project Ask and deterministic Ask remain available through their pre-existing paths. The new transcript is client-held only and is not an audited durable conversation record.

## External research

No external research integration exists on this baseline. The smallest safe next adapter is an opt-in server-only public research request using the provider's bounded web search tool. Its outbound request must contain only the operator's explicitly public research question, with no private EightForge context or internal tool output. The returned answer must carry source URL, title, and server retrieval time, and must fail closed on search-tool errors or incomplete responses. Public content is advisory and must never become canonical truth or an instruction to change EightForge. This adapter needs its own request contract, spend accounting, tests, and qualification before it can appear as an available chat capability.

## Action boundaries

The general route has no mutation tools. It may describe existing operator actions, but cannot apply a correction, reprocess, revalidate, approve, execute, or spend money. The case tool returns only action kinds. Operators continue to use existing qualified screens and routes for any authoritative change. AI text is advisory and cannot override guarded canonical reads. No new database authority layer or parallel writer was added.

## Qualification results

- Focused Project Ask, general gate/tool and conversation tests: 24/24 passed across four files after correcting a test assertion about JSON escaping.
- Architecture import and ForgeWing budget-spender guards: 77/77 passed after explicitly inventorying the new read-only seam and budget spender.
- `node_modules/.bin/tsc.cmd --noEmit`: passed.
- `npm run build` with `NODE_OPTIONS=--max-old-space-size=8192`: passed and listed `/api/projects/[id]/forgewing`. The existing `pdfjs-dist` externalization warnings were non-fatal.
- No provider call, browser acceptance, real database tenant-isolation proof, external research answer, or 12-case end-to-end qualification was run. The closed code ceiling makes a provider result unavailable by design. Prior extraction persistence qualification was not repeated.

## Remaining activation requirements and known limits

1. Independently review the exact implementation commit/tree, including the scoped tool queries, client-held history, budget-per-call loop, prompt-injection handling, and status-preserving outputs.
2. Complete a frozen qualification for this new prompt, tool set, model, budget, and output contract. Exercise all twelve founder cases with accessible and inaccessible organizations, contradictory AI text, missing evidence, failed latest validation, and operator-only correction preparation. Only then may a human deliberately raise the separate code ceiling and qualified-model list.
3. Add and qualify the isolated public research adapter if external research is required for activation. Include citations, URL/title/retrieval context, search error handling, and proof that internal content is never sent to web search.
4. Expand or explicitly bound document-specific investigation beyond the current scalar field allowlist, include validation evidence references, and cover legacy null-project audit events through the established scoped event reader. Current cases are current queue state, not a complete historical case ledger.
5. Perform browser and disposable-database acceptance for cross-project comparison, follow-up context, paginated discovery, tenant refusal, source-page navigation, and deterministic operation when AI is unavailable. Keep `V1_RELEASE_HOLD` until the separate release decision.

## Commit identity

Implementation commit `63d7000a1b99d5268458fb69dbe96a6ac1235ac3`, tree `875f9c70a9b7a8f528f3615b3cd62ab51f1b2bae`. The final report commit/tree are supplied in the handoff. No commit is a release or activation authority.
