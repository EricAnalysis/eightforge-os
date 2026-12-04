# Sonnet 5.5 production-intended candidate execution — 2026-12-04

**Disposition:** Claude 5 compatible production-intended source is implemented locally. Sonnet 5.5 is **not yet an approved or usable production default**, and Opus 5.5 is **not yet an approved production alternative**. Capability-specific allowlists remain 4.6 only or empty; disabled qualification ceilings remain disabled. This prevents an environment-only change from silently activating an unqualified model. `V1_RELEASE_HOLD` remains. No push, merge, deployment, hosted data mutation or paid provider call occurred.

## Executed changes

- The shared structured client now builds the Claude 5 adaptive/low-effort request without unsupported sampling parameters, while retaining the original 4.6 request. It enforces exact returned model and complete Claude 5 output/usage. The changed Phase 17 client has a separate **unqualified** source-pin identity; the historical accepted pin is untouched.
- The production ForgeWing Ask bar requests organization/project-scoped approved model options. It shows only models admitted by the capability policy and names a configured approved default. The capability route independently checks the selected model, so a selection cannot grant approval or trigger fallback.
- The Extraction Investigator route's Sonnet request now matches the preserved three-case paid campaign's exact request bytes. Mocked current-route capture reproduced all three manifest request hashes. The route's source freshness and broader outcome classes remain to be qualified; its production ceiling remains disabled.
- The controlled Run 4 engineering-evidence reader binds the pinned historical report by reference, commit, Git blob and byte digest, requires server-resolved platform-owner access, and writes an append-only access decision before release. A local mock conversation can request the pinned evidence by ID. Customer project conversation remains excluded; this does not disclose evidence to an external provider or qualify the self-improvement workflow.
- Candidate-level A2 investigation identified every withheld field for Williamson, MDOT and TDOT MOU. Their current verifier correctly withholds unsupported claims. A separate six-case real-source Guidance packet now names exact proposed/forbidden operator actions and the still-missing current Validator finding/floor context.

## Verified on the local candidate

- `npx vitest run lib/forgewing/runtime/client.test.ts lib/evaluation/forgewing/phase17/phase17Pins.test.ts lib/server/ai/forgewingModelOptions.test.ts lib/server/ai/forgewingModelOptionsRoute.test.ts components/projects/projectAskBarCoordination.test.tsx lib/server/controlledEngineeringEvidenceAccess.test.ts lib/server/controlledEngineeringEvidenceRoute.test.ts lib/evaluation/selfImprovement/controlledEngineeringEvidence.test.ts`: 56/56 passed before the later route-alignment and mock-replay commits. Their own focused suites passed 15/15 and 3/3 respectively. A subsequent combined affected subset passed 46/46.
- `python -I scripts/verify-v1-sql-disposable.py suites verify-engineering-evidence-access-audit.sql`: 224 migrations and the access-audit suite passed in disposable PostgreSQL 17. No production schema was changed.
- TypeScript with an 8 GB heap passed after the Investigator route change. `npm run build` passed on implementation commit `098c65d09ca39f2a8f0afe1f038090ba29f8ae76` after the Investigator and selector-label edits; it emitted the existing `pdfjs-dist` externalization warnings. The final targeted architecture/route set passed 14/14 on that same implementation tree.
- The production selector and controlled evidence route have mocked/server tests, but no fresh authenticated real-browser acceptance on this candidate. The running local Supabase stack belongs to a separate disposable exercise and was not changed or repurposed here.
- No new paid Sonnet attempt was eligible under the frozen-campaign rules. Ledger: **0/30 attempts, $0.00/$2.00** consumed in this workstream. Existing provider compatibility and Extraction Investigator 3/3 evidence are preserved and not repeated.

## Capability-specific remaining gates

| Capability | Exact next gate |
| --- | --- |
| Project Ask | A legitimate complete current A2 generation, route fact/citation capture and independently accepted Ask labels. Williamson is 4/13, MDOT 2/12, TDOT MOU 4/8 partial. |
| Operator Guidance | A current real-source Validator finding, deterministic floor and citation/context capture for held-out v3 cases, followed by independent label review, frozen request and preflight. The 4.6 v2 14/24 failure is preserved. |
| Extraction Investigator | Current-source/correction and outcome-class acceptance beyond the three historical cases; its disabled code ceiling and model list cannot be opened from exact request equality alone. |
| ForgeWing general conversation | Current bounded multi-round tool replay and adjudication for the eight existing cases; code ceiling disabled and qualified list empty. |
| Engineering Planning | Source-pinned current Plan V2 cohort, independent expected outcomes, exact Claude 5 request and preflight; preserve platform review and provider disclosure. |
| Controlled engineering investigation | Independent Run 4 rubric adjudication, provider-specific disclosure decision, real controlled conversation contract and browser acceptance. Local mock replay is not a paid qualification. |
| Case Investigation and priced Value Reading | Existing Sonnet campaigns failed their frozen bars. Both remain disabled; do not transfer the Investigator 3/3 result. |

The detailed per-capability inventory is `SONNET-55-CAPABILITY-EXECUTION-BLOCKERS.md`; source-level A2 evidence is `A2-CANDIDATE-ROOT-CAUSE-DETAIL.md`. No unqualified capability is a global reason to disable deterministic human-operable workflows.

## Controlled production cutover, after capability qualification and final approval

For each capability that passes its own frozen campaign, review its exact candidate commit/tree and add only that model to its **existing capability-specific qualified list**. Project Ask uses `PROJECT_ASK_QUALIFIED_MODELS`, structured ForgeWing tasks use `FORGEWING_QUALIFIED_MODELS`, and general conversation uses `FORGEWING_GENERAL_QUALIFIED_MODELS` plus its independent code ceiling. Keep the old approved model configured on other paths. After the approved Ask cutover, set `FORGEWING_PROJECT_ASK_MODEL=claude-sonnet-5-5`; after a separately approved structured cutover, set `FORGEWING_MODEL=claude-sonnet-5-5`. Do not use `ANTHROPIC_MODEL` as an indiscriminate global shortcut. Opus requires its own capability-specific approval before the selector exposes it. No automatic fallback.

Deploy the append-only evidence-access migration before app code **only if** that controlled evidence feature is included in an approved release; otherwise split it from the model cutover. Verify effective provider policy, tenant scope, requested/returned model, usage, audit, human review and model suspension on the exact deployed candidate. Roll back a model path by restoring its previous approved capability pin (4.6 where still approved), or suspending the new model; retain qualification and access history. A separate final human approval is required for hosted deployment and for any change to `V1_RELEASE_HOLD`.
