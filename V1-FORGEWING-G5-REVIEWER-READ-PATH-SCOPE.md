# V1 ForgeWing G-5 — Reviewer Read Path and Summary Input (Scope)

Date: 2026-12-03 · Baseline `e98be08` (D-1 repaired) on `codex/forgewing-orchestrator-audit`
Status: **`SCOPE_READY_PENDING_OWNER_DECISIONS`**. Nothing implemented in this document. `V1_RELEASE_HOLD` unchanged.

> **Recommendation revised (2026-12-03, Phase B of the AI coordination directive).** A further audit found that the established trust model lets the platform owner see only *tenant-reviewed derivatives*, never raw tenant intake. For example, `readEffectiveReviewedSpecification` deliberately works "without … loading the source intake submission". No consent or disclosure mechanism covers human platform access to tenant text. The only one that exists, `organization_forgewing_data_policy_events`, authorizes sending content to AI providers, not disclosure to platform staff.
>
> Option A below would therefore redefine the trust model. The recommendation is now **Option B: an operator-approved disclosure written at intake**, which matches that precedent. Option A stays as an alternative that needs an explicit owner decision. See `V1-FORGEWING-SELF-IMPROVEMENT-ACCEPTANCE.md`, "Addendum — AI coordination directive".

## 1. Problem

Since D-1, routing an operator-reported improvement to engineering requires a reviewer-authored `reviewed_summary`. The only person who can route is the platform owner, and the platform owner can see only the submission's digests. Nothing lets them read what the operator actually said. So the summary would have no evidence behind it, and in practice **no operator request can be routed**.

## 2. Audited current state

| Fact | Where |
|---|---|
| The operator statement is stored only in `improvement_conversation_requests` (tenant-local, append-only, RLS on, `service_role` SELECT/INSERT only, no policies). | migration `20261202183941`, lines 1–35 |
| The platform submission row links to it by `operator_request_id`, with an FK on `(operator_request_id, organization_id)` and a unique index. | same, lines 37–52 |
| The outward payload is text-free: 7 keys, statement digest, evidence digests. | same, `operator_improvement_submission_v1` branch |
| No reader of the statement exists. The only code touching the table is the submit service's dedupe pre-check (`id` only). | `lib/server/operatorImprovementRequests.ts:122` |
| Triage authority is platform owner only (`resolveWorkflowPlatformReviewAccess` → `platformOwner === true`, backed by the audited `platform_owner_grant_events`). | `lib/server/workflowPlatformReviewAccess.ts:42` |
| The triage queue passes the payload through, so the page shows digests only, and the page has no summary input. Since `e98be08` the page blocks operator routing and says why. | `lib/server/improvementSignalTriage.ts`, `app/platform/workflows/improvement-signals/page.tsx` |
| The operator's confirmation copy says "your report for human triage". It does **not** say that EightForge platform staff will read the text. | uncommitted `ForgewingImprovementPanel.tsx` (forgewing-general worktree) |
| **New finding:** planning rejects operator requests. `buildTriagedSignalImplementationPlan` parses the payload with `AllowlistedFrictionSignalSchema` (friction only), so a routed operator request returns `invalid_payload`. It fails closed, but it also means G-5 alone does not let any operator request reach engineering. | `lib/triagedSignalImplementationPlan.ts`, used by `workflowRepositoryPlanRuns.ts:55` and `repositoryPlanGenerationWorker.ts:85` |

This sharpens G-6: planning is not just *untested* for operator payloads, it *rejects* them by design.

## 3. Options

| | Option | Evidence for the summary | Tenancy impact | Verdict |
|---|---|---|---|---|
| A | **Audited on-demand read by the platform owner.** One request at a time, every read written to an append-only ledger, and routing allowed only after that reviewer has read it. | The operator's own statement plus document names. | Tenant text becomes visible to one audited platform role, per request, only when a human opens it. Nothing is copied into platform tables. | **Recommended** |
| B | **Operator-authored shareable summary at intake.** The operator writes the platform-visible text and the reviewer works from that. | Operator text, written knowingly for the platform. | Changes the intake contract, the RPC, the payload schema and the uncommitted panel. The raw statement stays tenant-only. | Viable but larger; touches the accepted intake shape |
| C | **No read.** The reviewer writes a summary from digests and side conversations. | None in the system. | None. | **Rejected.** Breaks "supported by evidence". |

## 4. Recommended design (Option A)

**Database.** One forward-only migration:

- New table `improvement_operator_request_reads`:
  - Columns: `id`, `submission_id`, `organization_id`, `operator_request_id`, `reader_actor_id`, `statement_digest_sha256`, `read_at`.
  - Constraints: an FK to the submission on `(submission_id, organization_id)`.
  - Protection: append-only trigger, RLS on, no policies, `service_role` SELECT/INSERT only.
- A `SECURITY DEFINER` function `read_operator_improvement_request(p_submission_id, p_reader_actor_id)`. In one transaction it:
  1. checks the reader is the active platform owner in `platform_owner_grant_events`;
  2. resolves the request through the submission's FK pair (so it cannot cross organizations);
  3. writes the read row;
  4. returns only the statement, `request_kind`, `submitted_at`, and the cited documents' `id` and name.
  - It never returns document content, and it is never callable by `authenticated` or `anon`.
- Optional, see D-G5-3: a triage insert trigger that refuses an operator `route_to_engineering` unless a read row exists for the same `submission_id` and `reader_actor_id`.

**Server and route.**

- Add `readOperatorImprovementRequestForReview(submissionId, reviewer)` in `lib/server/improvementSignalTriage.ts`. It checks the platform owner again and calls the function.
- Add `GET /api/internal/improvement-signals/operator-request?submissionId=`. It is platform owner only and returns `Cache-Control: no-store`. It never logs the statement.
- In `recordImprovementSignalTriage`, before an operator request is routed, require a read by that reviewer. The new failure is `reviewed_summary_unsupported:no_statement_read`.

**Triage page**, for operator rows only:

- A "Read operator statement (logged)" button.
- Once the statement is read, a summary textarea (≤ 500 characters, with a counter) when the disposition is `route_to_engineering`.
- The existing client-side block stays until a read has happened.

**Tests.**

- Service and route tests: platform owner only; cross-org refused; read logged before text is returned; routing refused without a read; the summary is written in the routing insert.
- Disposable PG17 checks:
  - the read function is denied to `authenticated`;
  - the ledger is append-only;
  - an org-mismatched submission is refused;
  - if the trigger option is chosen, routing without a read is refused at the database too.
- Architecture guard: `improvement_conversation_requests` is read only by the submit pre-check and the new function.

**Out of scope for G-5:**

- Planning consumption of operator requests (G-6, section 2). That needs its own decision on whether a human-approved `reviewed_summary` may reach provider-facing planning.
- Conversational intake (G-1).
- Committing the panel (G-2), apart from the copy decided in D-G5-1.

**Size:** one migration, about 4 code files and 3 test files, one commit, verified on one disposable database. No AI calls and no Linear calls.

## 5. Owner decisions needed before implementation

| # | Decision | Recommendation |
|---|---|---|
| D-G5-1 | May the platform owner read a tenant's operator statement, one request at a time, for triage? If yes, the operator's confirmation copy must say so before they submit, e.g. "EightForge platform staff will read this report to triage it." | Yes, with that disclosure added to the panel confirmation |
| D-G5-2 | Should every read go to an append-only ledger (reader, request, digest, time)? | Yes |
| D-G5-3 | Must routing require that the *same* reviewer has read the statement? Enforce in the service only, or with a database trigger as well? | Yes; service **and** trigger |
| D-G5-4 | What may the reviewer see about cited documents: ids and names only, or content? | Ids and names only. Content stays in the tenant workspace. |
| D-G5-5 | Should G-6 (planning operator requests, which currently fails closed) be scoped next, including whether `reviewed_summary` may reach provider-facing planning? | Scope it next, separately; do not bundle it with G-5 |

## 6. Completion criteria for the G-5 implementation

- A platform owner can read an operator statement only through the audited function, and each read leaves exactly one ledger row.
- Routing an operator request without a prior read by that reviewer is refused, by the service and, if D-G5-3 is accepted, by the database.
- Nothing outside the function and the existing dedupe check reads `improvement_conversation_requests`.
- The rest of the workflow stays as it is: planning still fails closed for operator payloads until G-6, and nothing is activated.
