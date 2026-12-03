# Phase G: local disposable browser acceptance (2026-12-03)

**Environment.**
- Stack: disposable Supabase at `C:\Dev\eightforge-g1-stack`. Its API is `127.0.0.1:54711`, its DB `:54712`, and it holds synthetic org A (owner and member), org B (owner) and a ledger-granted platform owner.
- App: `next dev` on `localhost:3108`, from branch `codex/forgewing-orchestrator-audit`.
- Providers: `ANTHROPIC_BASE_URL=http://127.0.0.1:9`, and the inherited `ANTHROPIC_API_KEY` and `OPENAI_API_KEY` were removed before start, so no provider call was possible.
- No hosted system, no Linear and no production database were used.

**Loopback verified before any write.** The login and every app request went only to `127.0.0.1:54711` (auth and REST) and `localhost:3108`.

**Migrations applied to the stack.** 219, 220 and 221 were applied from this branch, followed by 222 (the fix found here). Each was applied with `ON_ERROR_STOP`, and its ledger row was written only after it succeeded. The ledger now reads 222.

My first attempt piped files through a `/tmp` path that Git Bash rewrote. psql never ran, but the loop wrote ledger rows anyway. Those three rows were deleted before the real apply, so the ledger never pointed at schema that was absent.

**Provider calls.** `forgewing_provider_call_reservations` and `forgewing_provider_call_observations` both hold 0 rows, and no repository-plan job was created by this phase. The single existing job dates from the earlier G-1 pass at 19:18.

## Results

| Area | Check | Result |
|---|---|---|
| G-4 concurrency | 5 simultaneous submissions, same statement, different keys | 1 × `201 submitted` and 4 × `200 already_reported`, all the same request and submission. DB: 1 request row. |
| G-4 replay | same-key replay | `200`, same request |
| Human confirmation | no `confirmed: true` | `400 confirmation_required`, nothing written |
| Disclosure | proposal without `approvedForPlatformStaff` / wrong digest / different text on same key | `400 disclosure_approval_required` / `400 disclosure_invalid` / `409 disclosure_conflict` |
| Replacement | 2 concurrent identical replacements of v1 | 1 × `201 replaced` (rev 2), 1 × `200 already_replaced`; a third gives `200 already_replaced` |
| Replacement | stale base / unchanged text / no approval | `409 stale_or_conflict` / `400 unchanged_or_mismatch` / `400 disclosure_approval_required` |
| Recurrence | statement of a request triaged `reject`, resubmitted | `201`, outcome `recurrence`, linked to the rejected submission. The platform queue shows `recurrenceOfSubmissionId`. |
| Recurrence | whitespace and case variant while the recurrence is active | `200 already_reported` to the new request |
| Evidence refs | platform owner attaches E1, E6, E5, E4 (Phase E identities) | `201 attached`; GET re-verifies all 4 as `verified` |
| Evidence refs | invalid digest / extra key / unknown submission | `400 invalid_input` / `400 invalid_input` / `404 submission_not_found` |
| Evidence refs | **2 concurrent identical attaches** | **DEFECT** before the fix: `201` + `409 digest_conflict`. Fixed by migration 222 (`9b3fa5d`); after it, 4 concurrent attaches gave 1 `attached` + 3 `already_attached`. |
| Evidence render | `/platform/workflows/improvement-signals` | Panel "Engineering evidence (not project truth)". Each ref shows kind, digest, identity, "Reference verifies" and the not-stored, verify-offline notice. |
| Unauthorized evidence | member GET or POST evidence refs, triage, triage queue | `403 reviewer_not_eligible`; with no auth, `401` |
| Cross-org | org B owner: submit or replace on org A / status / coordinate / ask / evidence | `403 scope_unavailable` ×2 / `404` / `404` / `404` / `403` |
| Unified entry points | `/coordinate` and `/api/ask/project` on 3 statements | They agree on all 3: investigate → `capability_disabled/clarify`; bug → `suspected_system_defect/invoke/improvement_request`; flagged → `answerable/invoke/operator_guidance` |
| Ask bar (UI) | defect statement | "Possible EightForge issue: review the draft report, edit what will be shared, and confirm it before anything is sent". No row was written. |
| Ask bar (UI) | "Investigate the rate table on page 4" | "Not turned on here" (blocked capability state) |
| Command bar (UI) | defect statement | ForgeWing handoff block with the same next action, plus a "Continue in the project Ask bar" link |
| Platform review | triage bound to the superseded v1 digest | `400` refused |
| Platform review | 2 concurrent triages at the same version | 1 × `201`, 1 × `409 version_conflict` |
| Platform review | customer statement visibility | not shown; only the customer-approved proposal (current revision) and digests appear |
| Planning eligibility | routed v2 triage, org data policy revoked | `plan_source_authorized = false`. UI "Run Forgewing analysis" → `409`: "Not run: this organization has not approved sending text excerpts… No job was created". |
| Planning eligibility | after a disposable policy approval | v2 triage → `true` |
| Planning eligibility | member replaces the proposal (v3) | the v2-bound triage becomes `false`. Re-triage bound to v2 → `400`; bound to v3 → `201`, and that triage → `true` |

## Not covered here

- Running a repository plan job. Planning stops at eligibility, and the provider is not authorized.
- Any paid or provider path.
- Linear projection.
- The Phase E scenario, which cannot run: see `docs/audits/forgewing-self-improvement-scenario-2026-12-03/`.

## Stack state left behind (disposable)

Synthetic requests, triages, evidence refs and a G-phase data-policy approval event for org A remain on the disposable stack. The stack is still running; stop it with `supabase stop --workdir C:\Dev\eightforge-g1-stack`.
