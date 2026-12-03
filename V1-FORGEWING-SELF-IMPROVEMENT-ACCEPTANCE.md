# V1 ForgeWing Self-Improvement Acceptance

Date: 2026-12-03
Verdict: **`SELF_IMPROVEMENT_INTAKE_TESTED_NOT_QUALIFIED_NOT_ACTIVATED`**

`V1_RELEASE_HOLD` is unchanged. Nothing in this exercise was pushed, merged, deployed or activated. It made no paid AI calls, created no Linear issues, wrote no production data and changed no engineering code. The v4 Extraction Investigator repair (`claude/v1-ai-independent-ground-truth` @ `a004954`) was not touched.

## 1. Bottom line

The operator scenario was: "The Extraction Investigator keeps producing invalid responses… Can ForgeWing investigate and submit an improvement request?"

- **Does not work conversationally.** ForgeWing does not recognise that sentence as an improvement request. General investigation mode is disabled in code and has no qualified models.
- **Works through the explicit route.** An owner/admin can file the request through `POST /api/projects/[id]/improvements`. That path is durable, tenant-scoped, text-free outward, idempotent per key, refuses unauthorised and cross-org callers, and is append-only. Platform triage and every Linear step stay behind separate gates.
- **One real database defect found:** the `reviewed_summary` CHECK does not enforce (section 7, D-1).
- **Not ready for release.** The full workflow is not operational. It is not merged, and the only operator UI for it is uncommitted.

## 2. Baseline (inspected, not assumed)

| Item | Commit | Tree | Branch / location | State |
|---|---|---|---|---|
| Improvement integration (under test) | `f25f308` | `1e8e8384` | `codex/forgewing-orchestrator-audit`, worktree `C:\Dev\eightforge-os-forgewing-orchestrator-audit` | clean, local, unpushed |
| ForgeWing general candidate | `feb1f42` | `71b6c44f` | parent chain of f25f308 (`f25f308 → 8452fa0 → feb1f42 → 63d7000`) | local, unpushed |
| EI qualification report (Run 3) | `84a07dd` | `a618f973` | `claude/v1-ai-independent-ground-truth` (now at `a004954`) | local, unpushed |
| Common ancestor | `5b95c14` | | merge-base of f25f308 and 84a07dd | |
| `origin/main` | `56a3906` | | contains none of the above | |

The two lines of work have not been integrated:
- The orchestrator branch lacks the EI v2–v4 contract repairs.
- The EI branch lacks the improvement intake: migration `20261202183941_operator_improvement_intake.sql`, which is migration 215 on this branch.
- `ForgewingImprovementPanel.tsx` (282 lines) and its 3-line mount in `ProjectAskBar.tsx` exist only as **uncommitted** changes in `C:\Dev\eightforge-os-forgewing-general`. They are not part of f25f308 and were not changed here.

## 3. Evidence used (real, not fabricated)

The defect is the observed Extraction Investigator qualification history, all on `claude/v1-ai-independent-ground-truth` under `docs/audits/v1-extraction-investigator-contract-repair-2026-12-02/`:

| Run | Contract | Result | Report |
|---|---|---|---|
| 1 | v1 | FAIL 0/3: `response_not_json` (fenced) + schema | `V1-EXTRACTION-INVESTIGATOR-CONTRACT-REPAIR.md` |
| 2 | v2 | FAIL 2/3: inv-02 `verifier_confirmed_value_mismatch` (classification) | `…-PAID-RUN-2-RESULTS.md` (`7fc48d5`) |
| 3 | v3 | FAIL 2/3: inv-02 `invalid_result_schema` (extra `inspectedPages`/`limitations`) | `…-PAID-RUN-3-RESULTS.md` (`84a07dd`) |

Spend across Runs 1–3 was $0.092178. Raw records are kept out of the repo under `ai-qualification-runs/` and were not read or copied into the submission.

**How the evidence can be referenced.** Structured `evidenceDocumentIds` only accept project documents in the same org and project (the RPC checks this, 42501 otherwise). Repository audit reports are not project documents, so a real operator can cite them only by name inside the free-text statement. The outward submission then carries only `statementDigestSha256`. The accepted submission therefore holds no copy of any qualification record, model reply or document text (check 4/11). It also means the platform side gets no structured link back to the reports (gap G-3).

## 4. Integration actually exercised

| Layer | How exercised |
|---|---|
| Intent recognition / ForgeWing routing | Direct calls to `classifyOperatorIntent` and the general-mode activation resolver (vite-node probe, no provider) |
| Novel intake service + route | Existing vitest suites (route + service + contract) |
| Existing-signal path (`/api/internal/forgewing-friction` → `/submissions`) | Existing vitest suites |
| Status read | Existing vitest suites |
| Triage, planning worker, orchestrator, Linear projection | Existing vitest suites + source read |
| Database: RPC, RLS, grants, append-only, triage CHECK | **One disposable PG17 container** (`postgres:17-alpine`). Gate 3 bootstrap, then all **215 migrations** replayed fresh (PASS) and a two-tenant acceptance script run. The container was removed afterwards (`DISPOSABLE DB REMOVED`). |

Not exercised: a browser, a running Next server, PostgREST, Supabase-hosted auth, any AI provider, or Linear.

## 5. Results by acceptance item

Legend:
- **Impl** = code exists on the baseline.
- **Tested** = this exercise ran it.
- **Qual** = qualified for V1 use.
- **Act** = active in production.

| # | Requirement | Impl | Tested | Qual | Act | Result |
|---|---|---|---|---|---|---|
| 1 | Intent recognition | **No** | Yes | No | No | **FAIL.** `classifyOperatorIntent` knows 4 intents (`whats_missing`, `need_document`, `why_flagged`, `what_to_do`) and returns `null` for the scenario sentence. The general investigation policy is `qualificationCeiling: 'disabled'` with `FORGEWING_GENERAL_QUALIFIED_MODELS = []`, so it stays off even with `FORGEWING_GENERAL_INVESTIGATION_ENABLED=1`. No conversational path proposes an improvement. |
| 2 | Existing signal lookup | Yes | Yes (unit) | No | No | **PASS (unit).** The friction list returns derived signals, and `{signalId}` submission is owner/admin-gated. No existing friction signal maps to "AI investigator invalid output", so the scenario falls through to novel intake. |
| 3 | Novel-request intake | Yes | Yes (unit + DB) | No | No | **PASS through the explicit route only.** The operator must use the route or the uncommitted panel, not chat. |
| 4 | Evidence by reference, no sensitive copy | Yes | Yes (DB) | No | No | **PASS.** The outward payload has exactly 7 keys (`code, evidenceRefs, requestId, requestKind, schemaVersion, signalKind, statementDigestSha256`). `evidenceRefs` are `sha256:` digests, e.g. `sha256:08637cb2…3297c`. No text leaves the tenant. **Limit:** repo reports can't be structured evidence (G-3). |
| 5 | Operator confirmation required | Yes | Yes (unit) | No | No | **PASS.** The route rejects requests without `confirmed: true` (400). |
| 6 | Durable org-scoped record | Yes | Yes (DB) | No | No | **PASS.** The tenant row is in `improvement_conversation_requests` and the outward row in `improvement_signal_submissions`, linked by FK `operator_request_id`. |
| 7 | No duplicates on repeat | Partial | Yes (DB + unit) | No | No | **PASS with caveat.** (a) Same idempotency key: original returned, `inserted=false`, still 1 row each. (b) Same key, different content: 23505 "replay conflict". (c) **New key, same text:** the RPC alone **inserts a second request**, so database dedupe is by key only. Content dedupe is the service's **non-atomic** statement-digest pre-check; the harness confirmed that query finds the original. Two concurrent submissions with different keys can both land (G-4). |
| 8 | Triage state visible | Yes | Yes (unit + DB) | No | No | **PASS.** Status read returns the local submission, latest triage disposition/version, engineering reviews and local Linear correlation, org-filtered. A triage `defer` was recorded as v1. **Limit:** the platform reviewer only sees digests. Nothing exposes the operator's statement to triage, so the reviewer cannot judge it (G-5). |
| 9 | Planning can't execute without authorized review | Yes | Partial | No | No | **PASS for the boundary, with a defect.** `route_to_engineering` needs the platform-review allowlist, and planning or engineering review needs further platform-owner gates. **D-1:** the database CHECK meant to require `reviewed_summary` on routed operator requests does not enforce. The planning worker has no test using an operator-request payload (G-6). |
| 10 | Linear behind approval gates | Yes | Yes (unit + DB) | No | No | **PASS.** `linearProjectionDelivery` requires platform-owner eligibility, an approved engineering review, a claim and confirmation. The client only supports `createIssue` and `findByIdempotencyKey`. DB end state: **0 Linear rows**. No real Linear call. |
| 11 | Source evidence / audit integrity | Yes | Yes (DB) | No | No | **PASS.** UPDATE and DELETE on the tenant request table are refused by the append-only trigger. The RPC re-derives the statement and evidence digests itself. Its `p_payload_digest_sha256` is only format-checked, not recomputed (G-7). |
| 12 | Unauthorized / cross-org refused | Yes | Yes (DB + unit) | No | No | **PASS.** Refused with 42501: org member who is not owner/admin (12a); org-B owner targeting an org-A project (12b); org-B owner citing an org-A document (12c); org-B actor claiming org A (12d). The `authenticated` role is denied the table (12e) and the RPC (12f). At the route, `requireProjectAdminRole` returns 403. |

**Summary:** 11 of 12 pass at Tested level, two with caveats (7, 9), and #1 fails. **None** are Qualified or Activated.

## 6. Results by deliverable heading

- **Durable submission result:**
  - Request `d0000000-…0001` and submission `e0000000-…0001` were written in one RPC.
  - Final DB state: requests 1, submissions 1, triage rows 1 (the routed-triage checks ran in a rolled-back transaction), Linear rows 0.
- **Dedup behaviour:** idempotent by key at the database. Content dedupe is a service-only pre-check (7c).
- **Authorization results:** all six refusal checks pass (12a–f), plus route-level 403.
- **Triage/status results:** `defer` recorded and readable. `route_to_engineering` is accepted even without a summary (D-1).
- **Orchestrator planning boundary:**
  - `/api/internal/orchestrator` is dev-only (404 in production) and platform-owner-only, and it writes prompt files. It is **not** a production intake.
  - The repository planning worker is reached only after approved engineering review. There is no operator-payload fixture (G-6).
- **Linear projection boundary:** four gates hold, and no issue can be created without platform-owner confirmation.

## 7. Defects and gaps

**D-1 (defect, P1 before activation): the `reviewed_summary` CHECK does not enforce.**
- Constraint `improvement_signal_triage_reviewed_summary_check`, migration `20261202183941`, lines 99–103, intends: operator request + `route_to_engineering` ⇒ `char_length(btrim(reviewed_summary)) BETWEEN 1 AND 500`.
- With `reviewed_summary` NULL, that expression is NULL, so the whole CHECK evaluates to NULL, and Postgres **accepts** a row whose CHECK is NULL.
- On the disposable DB, the row shape `improvementSignalTriage.ts` actually writes (it never sets `reviewed_summary`) was **accepted** with `route_to_engineering` (check 9a; evaluated directly the CHECK is NULL).
- A blank `'   '` summary **is** refused with 23514 (9c), and a real summary is accepted (9b). So only NULL slips through, and NULL is exactly what the application writes.
- Fix: a new migration that adds `reviewed_summary IS NOT NULL AND …`, plus an application writer. **Not fixed here (no engineering changes were authorised).**

**Gaps:**
- **G-1:** No conversational recognition of improvement intent, and general mode is closed (item 1).
- **G-2:** The operator UI (`ForgewingImprovementPanel.tsx`) is uncommitted and outside the baseline.
- **G-3:** Qualification reports and other repo artefacts can't be structured evidence. They can only be named in the statement.
- **G-4:** Content dedupe is non-atomic. The database is unique by key only.
- **G-5:** Nothing writes `reviewed_summary`, and no reader shows the operator statement to the platform reviewer. Routed operator requests carry no human-readable summary.
- **G-6:** Planning and repository-plan generation have no test with an `operator_submission_v1` payload.
- **G-7:** The RPC format-checks `p_payload_digest_sha256` but does not recompute it, so the service is trusted to hash correctly. A unique index on (org, payload digest) does exist.
- **G-8:** None of the branches are integrated with each other or with main. Merging the migration **deploys it to production** through the Supabase integration.

## 8. Tests executed

| Suite | Files | Tests | Result |
|---|---|---|---|
| Improvement chain + ForgeWing (intake service/route/contract, status read, triage, friction, general policy, Ask) | 16 | 147 | PASS |
| Orchestrator ×4, `repositoryPlanGenerationWorker`/`Jobs`, `frictionReportRead`, `importBoundaries`, `forgewingGatesBoundaries` | 9 | 134 | PASS |
| Intent/activation probe (vite-node, no provider) | — | — | intent `null`; general mode disabled |
| Disposable PG17, all 215 migrations + two-tenant acceptance SQL | 1 container | 18 checks | replay PASS; 16 behave as designed; 9a exposes D-1; 7c documents key-only dedupe |

The harness's first run reused a placeholder payload digest and errored at 7c; that was a test artefact. The rerun used real per-call digests and isolated the triage checks in a transaction. Both runs used a single container that was removed each time. Harness scripts live in session scratch only and are not committed.

## 9. Failed or unavailable steps

- **Conversational test:** not possible, because the capability is disabled in code (item 1).
- **Browser / UI:** not run. The panel is uncommitted, and browser-heavy testing was out of scope.
- **PostgREST / hosted Supabase auth:** not exercised; the DB checks ran as SQL roles.
- **Live Linear, paid AI, production:** deliberately not touched.

## 10. Remaining release blockers

1. D-1 enforcement migration, plus a `reviewed_summary` writer and a reviewer-visible statement path (G-5).
2. Decide the conversational route. Either qualify a model for general mode and add improvement intent, or state that V1 intake is the explicit form only (G-1). Under the V1 human-resolution rule the explicit form can qualify, but only once it is committed and browser-verified (G-2).
3. Commit the panel and verify it in a browser.
4. Make dedupe atomic, or document key-only dedupe as accepted (G-4). Add an operator-payload planning test (G-6).
5. Integrate `codex/forgewing-orchestrator-audit` with the EI repair line and main. Treat the merge of migration 215 as a production deploy (G-8).
6. The EI defect itself stays open: paid Run 4 on the v4 manifest `8010838c…` is not authorised.

**The full self-improvement workflow is not operational.** Intake is implemented and tested on a disposable database. It is not qualified, not activated and not deployed. `V1_RELEASE_HOLD` stands.

## Addendum — D-1 repair (2026-12-03)

D-1 is closed in this branch, both in the application and in the database:

- **Database.** Forward-only migration `20261203190000_improvement_triage_reviewed_summary_enforced.sql` replaces the CHECK in one `ALTER TABLE`. The new CHECK is `(CASE … END) IS TRUE`, so NULL can no longer pass. A routed operator request now needs a non-null summary of at most 500 code points with at least one non-whitespace character (ECMAScript `\s` set, independent of locale). Every other row keeps `reviewed_summary` NULL. A pre-check makes the migration fail loudly if any existing row violates the rule; nothing is backfilled.
- **Application.**
  - The triage service accepts a reviewer-authored `reviewedSummary` and writes it in the same insert as the routing decision. That row already binds the submission, the organization (from the submission) and the platform-owner reviewer (from the session).
  - Without a summary the routing is refused (`reviewed_summary_required`) and nothing is written. Nothing generates a summary.
  - The triage page has no summary input, so it explains the block instead of sending the request.
- **Disposable PG17 (216 migrations):**
  - Refused: NULL, empty, ASCII whitespace, Unicode whitespace, 501 characters, and a summary on `defer` (all 23514); a cross-org row (23503). None left a partial row.
  - Accepted: a valid summary, and 500 code points.
  - The routed summary cannot be updated (append-only).
  - `authenticated` cannot write triage.
  - Linear correlations: 0.
  - With the old CHECK restored, a NULL-summary routed row was accepted (D-1 reproduced). Running the repair migration over that row then failed loudly.

Still open after D-1:
- **G-5:** the platform owner still cannot read the operator statement, so in practice operator requests cannot be routed until a reviewer read path and a summary input exist.
- **G-1/G-2/G-4/G-6/G-8** are unchanged.

The end-to-end workflow is still **not qualified and not activated**. `V1_RELEASE_HOLD` stands.

## Addendum — AI coordination directive (2026-12-03)

Outcome: **`G5_STOPPED_ON_TRUST_BOUNDARY` · `G6_NOT_STARTED` · `INVENTORY_COMPLETE`**. No product code changed in this pass. `V1_RELEASE_HOLD` unchanged; no push, merge, deployment, activation, paid call or Linear call.

### A. Baseline (Phase A)

**Branch and commits.**
- `codex/forgewing-orchestrator-audit`, clean before this pass.
- Ancestry: `1919af7` (G-5 scope) → `e98be08` (D-1, tree `255c348`) → `c467753` → `f25f308`.
- The D-1 evidence in the addendum above still stands.

**Database trace of `operator_reported_improvement`:**
1. Submit RPC: owner/admin, org/project/document scope.
2. Triage insert, now with the D-1 CHECK.
3. `create_workflow_repository_plan_generation_job_from_triage`. It checks only that the triage row is exact and current, `route_to_engineering`, and has the matching classification. It does **not** restrict signal kind or schema.
4. `read_workflow_repository_plan_generation_signal_source` returns the submission payload and the triage row **without `reviewed_summary`**.

**TypeScript trace:**
- `buildTriagedSignalImplementationPlan` (Plan V1, used by `workflowRepositoryPlanRuns.ts:55` and `repositoryPlanGenerationWorker.ts:85`) parses the payload with `AllowlistedFrictionSignalSchema`. An operator request therefore stops with **`invalid_payload`**, which is a fail-closed stop.
- Engineering review (`record_workflow_repository_plan_recommendation_review`) and Linear (`claim/confirm_linear_projection_delivery`) are only reachable after a Plan V2 run, so operator requests never reach them today.

**Structured evidence.**
- Request-side evidence is project document ids only.
- The planning evidence catalogue (`lib/repositoryPlanEvidenceCatalog.ts`) pins *code* files per classification for repository inspection. It is not a request evidence reference.
- No contract exists for referencing audit reports or paid-run records. **Gap, deferred**: it needs a new reference type, e.g. path + commit + blob SHA, with no copied content.

### B. Paid Run 4 reconciliation (existing artifacts only; no new call)

**What ran.** The founder ran it into `ai-qualification-runs/independent-cohort-v4-2026-12-03`:
- Manifest `8010838c…` (matches the v4 freeze)
- 3 calls, `chargedUsd` 0.036024, `stopReason` null
- `recordsSha256` `3aa6d5d0…`
- Runs 1–4 total $0.128202.

**Grade.** The unmodified frozen grader was run offline on a **scratch copy**; the original directory is untouched. Official result: **FAIL 2/3**.
- inv-04 PASS, inv-07 PASS.
- **inv-02 FAIL `verifier_unsupported_excerpt`.**
  - v4 fixed both earlier defects: classification `FOUND_CANDIDATE` is correct, and no `inspectedPages`/`limitations` were emitted.
  - The excerpt `Phillips Heavy, Inc. (hereinafter referenced as "Contractor"), with` uses straight quotes. The frozen source text has U+201C/U+201D.
  - The verbatim rule rejects it correctly. This is the quote-normalisation behaviour already seen in Run 1.

**Next step needs a founder decision.** Either accept FAIL (fail-closed is safe), or authorize a v5 repair aimed at verbatim quotation, with a new cohort and paid run.

**Results record.** Not yet written into the ground-truth worktree, which this directive did not allow modifying.

### C. G-5 — stopped at the trust boundary (Phase B)

**Search for an existing mechanism.** I looked for an existing mechanism that would let a platform reviewer see the operator's statement:

| Mechanism | Finding |
|---|---|
| `organization_forgewing_data_policy_events` | Authorizes sending content classes (`text_excerpts`, `page_region_images`) to **AI providers**. It is not consent for **human platform staff**, and reusing it would change its meaning. |
| `platform_owner_grant_events` | Establishes *who* the platform owner is. It grants no access to tenant text. |
| Workflow-assessment review (`readEffectiveReviewedSpecification`) | The established precedent. The platform owner reads only tenant-*reviewed* derivatives, explicitly "without … loading the source intake submission". |
| Consent, disclosure or redaction tables | None exist. |

**Conclusion.** No existing mechanism gives the reviewer enough evidence without weakening the boundary. Per the directive, Phase B stopped before implementation.

**Smallest safe alternatives (owner decision needed):**

1. **(Recommended) Operator-approved disclosure at intake.**
   - When confirming, the operator explicitly approves a platform-shareable text: the statement itself, or a version they edit, with copy such as "EightForge platform staff will read this".
   - It is stored tenant-approved and immutable, with its own digest bound into the payload. The platform owner reads only that text, the same way workflow review reads only the reviewed specification.
   - Requests without a disclosure stay unroutable.
   - Cost: one migration (nullable disclosure column or table, plus an RPC change), a panel confirmation change, a reviewer read seam, and the summary input.
2. **Audited platform-owner read of the raw statement** (the original G-5 Option A): a per-request ledger and read-before-route. This redefines the trust model, so it needs an explicit owner decision.
3. **Tenant-side summary.** A tenant owner/admin writes the engineering-facing summary. Platform triage stays digest-only, and `reviewed_summary` becomes tenant-authored. This changes D-1's "reviewer-authored" meaning.

`V1-FORGEWING-G5-REVIEWER-READ-PATH-SCOPE.md` now notes the revised recommendation.

### D. G-6 — not started

G-6 was conditional on a verified G-5. Confirmed integration gaps for when it is authorized:
- The plan builder accepts friction payloads only.
- The worker source read omits `reviewed_summary`.
- Plan V2 is provider-facing. Sending a reviewer- or operator-approved summary to the provider needs the org's `text_excerpts` data-policy approval, or an equivalent, decided explicitly.
- Plan pin and supersession checks already exist in the database and need no change.

### E. AI capability inventory (Phase D, read-only)

All providers are Anthropic. "FQM" is the ForgeWing qualified-model list, `FORGEWING_QUALIFIED_MODELS = ['claude-sonnet-4-6']`.

| Capability | Entry point | Gate / qualification in code | Operator availability | Reachable by ForgeWing in chat |
|---|---|---|---|---|
| Project Ask | `POST /api/projects/[id]/ask` | ceiling `enabled`, `PROJECT_ASK_QUALIFIED_MODELS` | Chat | **Yes** (default) |
| Contract-ceiling answer | ask route, regex | Deterministic, no provider | Chat | Yes |
| Operator Guidance | ask `mode:'operator_guidance'` | `FORGEWING_PROJECT_ASK_GUIDANCE_ENABLED`; no separate model ceiling | Chat | **Yes**, chosen client-side by `classifyOperatorIntent` (4 intents) |
| ForgeWing General Investigation (8 read tools) | `POST /api/projects/[id]/forgewing` | ceiling `disabled`, `FORGEWING_GENERAL_QUALIFIED_MODELS=[]` | Chat toggle, **always 503** | No (code-locked) |
| Extraction Investigator | `…/documents/[documentId]/investigate` | ceiling `disabled`, `FORGEWING_EXTRACTION_INVESTIGATOR_ENABLED`, FQM. **This branch carries contract v1, not v4.** | Panel button | No |
| Case Investigation | `…/resolution-cases/investigation` | ceiling `disabled` (parked) | Panel | No |
| Priced value reading | `…/resolution-cases/value-reading` | ceiling `disabled` | Direct route, no UI caller | No |
| Extraction shadow tasks, pricing interpretation, recovery | `complianceShadow` pipeline | Per-task env flags; recovery header_role/continuation `controlled` with review | Pipeline; recovery review panel | No |
| Workflow Assessment | cron route plus platform review | ceiling `enabled`, FQM | Platform owner | No |
| Repository plan guidance (Plan V2) | worker plus `/api/internal/repository-plan-runs` | `FORGEWING_REPOSITORY_PLAN_GUIDANCE_ENABLED`, FQM | Platform owner | No |
| Improvement intake (no LLM) | `POST /api/projects/[id]/improvements` | owner/admin + `confirmed` | **Direct route only.** Its panel is uncommitted in another worktree. | No |
| Linear projection (no LLM) | `/api/internal/linear-projections` | Platform owner + approved review | Platform | No |
| Dev orchestrator / extractor diagnostics | `/api/internal/orchestrator`, `/api/extractor-diagnostics` | 404 in production; not FQM-gated | Dev only | No |

**What ForgeWing can coordinate in chat today:** only Ask and Guidance, and only to answer. No chat path invokes another capability. Investigation, case, value and recovery capabilities need panels or routes. Planning, assessment and Linear are platform-only.

**Reusable for G-1:**
- `classifyOperatorIntent` and `planProjectContext` (`lib/projectIntelligence/contextPlan.ts`).
- The other intent classifiers: `lib/ask/*`, `lib/projectQuery/intent.ts`, `lib/operationsQuery/intent.ts`.
- The 63d7000 read-tool registry (`FORGEWING_READ_TOOLS`, `executeForgewingReadTool`, org re-scoped).
- The gate primitives (`forgewingWorkflowActivation`, `resolveForgewingWorkflowEligibility`, `resolveWorkflowPlatformReviewAccess`).
- `lib/projectIntelligence/capabilityCatalogue.ts`, which may seed a capability registry.

**Missing:**
- A server-side capability router and a registry that maps intent → capability → action.
- Any "resolution pathway" decision (answer / investigate / documents / human / existing operation / improvement).
- The runbook omits `FORGEWING_GENERAL_INVESTIGATION_ENABLED` and `FORGEWING_EXTRACTION_INVESTIGATOR_ENABLED`.
- Ask, General Investigation, Case Investigation, value reading and document investigation check org membership only, with no role check.

**Architecture invariant recorded** in `docs/architecture/forgewing.md`. The layer table previously listed the Improvement Orchestrator as a sibling of ForgeWing, contradicting the directive. It now names it a capability under ForgeWing, and a new "Coordination invariant" section records the resolution-pathway order and the gates coordination never overrides.

### F. Verification (Phase E)

- This pass changed docs only (this report, the G-5 scope note, `docs/architecture/forgewing.md`).
- The code gates from `e98be08` stand:
  - `tsc` clean
  - 161 related files pass, with the 8 timeout-only files rerun serially and passing
  - build passes at an 8 GB heap
  - disposable PG17 D-1 checks all pass
- **Golden Project regression gate:** not run, because no extraction, canonical or Validator code changed in `e98be08` or this pass.
- **Browser checks:** not run. No reviewer interface was built, because G-5 stopped.
- Run 4 grading: offline, zero calls.

### G. Remaining release blockers

1. Owner decision on the G-5 disclosure model (C.1 recommended), then G-5, then G-6.
2. Structured repository-artifact evidence references (deferred, needs a new data model).
3. G-1 conversational routing: a capability registry plus a resolution-pathway router, built from the inventory above.
4. Extraction Investigator: Run 4 FAIL 2/3 (quote fidelity); the v1→v4 contract repairs are not on this branch.
5. G-2 panel commit and browser verification, G-4 atomic dedupe, G-8 integration with main (merging deploys migrations 215–216).

### H. Files and commits

- This pass: `docs/architecture/forgewing.md`, `V1-FORGEWING-SELF-IMPROVEMENT-ACCEPTANCE.md`, `V1-FORGEWING-G5-REVIEWER-READ-PATH-SCOPE.md`, in the commit that follows `1919af7`.
- Earlier in this chain: `c467753` (acceptance), `e98be08` (D-1), `1919af7` (G-5 scope).

**Recommended next scope:**
1. Owner decision on C.1.
2. Then G-5 (disclosure at intake plus reviewer read plus summary input) in one commit.
3. Then G-6 (operator plan input built from the reviewed summary).
4. In parallel, a G-1 design for a capability registry and pathway router, built on `classifyOperatorIntent` and the read-tool registry.
