# V1 extraction human-resolution closure (C-1 to C-5)

Date: 2026-12-01. Author: Claude (Opus 5.5). Disposition: **ALL FIVE FIXED, WITH ACCEPTANCE GAPS** (§5).
`V1_RELEASE_HOLD` stands. There was no production access, push, merge or deployment, and no new AI document reader.

## 1. Commit / tree

| | Commit | Tree |
|---|---|---|
| Audit baseline (`V1-FORGEWING-EXTRACTION-ASSISTANCE-AUDIT.md`) | `886da5480cce0c10cbba943e656efd0965169ad7` | `c957184211aaa0331f47bc0e780250913c43e4cf` |
| Closure implementation (20 files, +687/−34) | `843324f88547f316fcd513f1e0d0ef9d5c18ac57` | `ef6c89669ea82e518b3cc383e5a6e08bdaece696` |
| C-2 alias resolution (2 files) | `b4f85c800c896ef7d1e985ef5006b790f41d8ee7` | `e9945865767c4174f2df6514bc1b5d05cb13de0f` |
| Test timeout for the alias test (final code commit) | `e12186b8e00726c23055727312a5a73817207f40` | `716971c98c3c128c748dd948426c3fc5c57fe110` |
| This report | the commit after it | — |

Branch `claude/v1-extraction-human-resolution` in worktree `C:\Dev\eightforge-os-fwx`. Local and unpushed.

**Unchanged:**
- No migration, policy, RPC, grant or authority rule (`git diff 886da54 843324f -- supabase` is empty).
- The source-bound correction (`facts/override` → `apply_document_fact_correction`), its source binding (G-04), region assertions, Project Truth and the Validator rules.

## 2. Results

| Finding | Result | What changed |
|---|---|---|
| **C-3** Revalidation after a correction can be lost | **FIXED** | See C-3 below |
| **C-1** Guidance names the wrong button | **FIXED** | See C-1 below |
| **C-2** Affected-document link drops the field | **FIXED** | See C-2 below |
| **C-4** No UI to reconsider a held correction | **FIXED** | See C-4 below |
| **C-5** Same-source machine disagreement unreported | **FIXED** (display; durable record deferred, §5) | See C-5 below |
| Phase 4: missing-extraction guidance | **FIXED** (document page; governed withholding reasons deferred, §5) | See Phase 4 below |

**C-3: revalidation after a correction can be lost.**
- **Retained.** `requestFactOverrideRevalidation` (fact corrections and region assertions) and `requestManualRateLinkRevalidation` now retain their request in the request lifecycle (`after()`, through the existing `retainPrecedenceValidation`, as precedence already did). A run that does not start (skipped or failed) is logged.
- **Persistent notice.** A new pure helper, `resolveValidationCurrency`, compares the project's `authority_input_revision` (moved by every correction in the writer's transaction, R-3) with the last completed run's `inputs_authority_revision`. The Validator, plus the run-status line on the document page and the Resolution workspace, show **"Revalidation needed: project inputs changed"** until a completed run includes the change.
- **Effect.** A skipped, failed or dropped revalidation can no longer read as current.
- **Reused.** No new orchestration: the trigger, debounce, automatic inputs-changed rerun and the latest-attempt panel (`702a96b`) are unchanged.

**C-1: the guidance names the wrong button.**
- `pausedValidationActionText` now says "use Correct value (or Add value)".
- The same stale wording was found and fixed in `ceilingHoldActionText` (two cases).
- A test asserts that the text never says "Override", which is the Document precedence control.

**C-2: the affected-document link drops the field.**
- The Validator's paused-validation panel links each correctable field to `/platform/documents/{id}?…&fieldKey=…&action=manual_override` (new `buildDocumentFieldCorrectionHref`), and keeps "Open affected document".
- The document page now opens the correction editor (the same one the Correct value / Add value button opens) when a link carries `manual_override` or `request_correction`.
- It does this only for a fact the document actually has, never for the default fact it falls back to, and only once.
- Field keys resolve through the shared alias rules (`canonicalEffectiveFactKey`, the ceiling key pair), so a ceiling refusal naming `nte_amount` opens the page's `contract_ceiling` fact (`resolveRequestedFactId`, tested).
- This also completes the evidence drawer's existing `manual_override` link, which previously only selected the fact.

**C-4: no UI to reconsider a held correction.**
- The document view model keeps why an active correction is held (`heldSourceBinding`: `source_changed`, `unbound` or `source_unavailable`).
- The fact panel shows **"Correction held: not applied"**, with the reason.
- **Re-approval.** When the source is known, a **Re-approve for current source** button posts the existing `facts/override` `reapprove: true` request, which binds the same value to the current source in one audited, journaled transaction.
  - It is disabled until the operator ticks "I checked … against the current source file".
  - Nothing is restored automatically.
  - With `source_unavailable`, no re-approval is offered; the panel says to reprocess.
- **Duplicates.** The editor refuses a correction equal to the current one: "This value is already the current correction for this source. Nothing was saved."

**C-5: a same-source machine disagreement goes unreported.**
- When a current correction exists and the machine extraction reads a different value (numbers compared by value, so `$1,250.00` equals `1250`), the panel shows both. The text is: "The machine extraction reads X; your correction Y stays effective because it was recorded on this same source file. A reprocess never replaces it."
- No authority change: the correction keeps winning, as before.

**Phase 4: missing-extraction guidance.**
- For a missing value with no current correction, the fact panel shows "Why {field} is missing". It contains:
  - the pipeline's recorded reasons (`missing_source_context`, previously only inside a collapsed Diagnostics box), or "no specific reason recorded";
  - what was inspected;
  - the likely source document (contract or amendment for a ceiling, rate schedule for rates, executed contract for dates);
  - ordered next steps: check the viewer, then Add value with text or region, then open or upload the other document, or Confirm missing.
- It states that a missing extraction "does not mean the value is absent". A test forbids absence claims.

## 3. Qualification

All logs are in `C:\Dev\eightforge-opres-evidence\fwx\`.

| Area required by the assignment | Evidence | Result |
|---|---|---|
| Correction submission, re-approval (real database path) | PostgREST WSL runner on a fresh replay of 214 migrations: `authorityMutations`, `factCorrectionRoute`, `approvalActions` (`closure-postgrest.log`) | **PASS**, 17/17 |
| Reprocessing / held correction recovery | View model G-04 test for the 3 held bindings now also asserts the held reason and re-approval availability; panel tests for held, unavailable-source and superseded (`FactEvidencePanel.continuity.test.tsx`) | PASS |
| Machine/correction disagreement | View model test (current correction 10,100 vs machine 9,800: effective, disagreement reported, duplicates detected by value); panel tests (shown when different, absent when equal) | PASS |
| Document navigation | Href builder test; alias resolution test (`nte_amount` → `contract_ceiling`; unknown key never opens the editor); Validator and drawer links typed through `tsc` | PASS (editor-open effect not browser-verified, §5) |
| Revalidation scheduling and failure handling | `revalidationRequests.test.ts`: fact-correction and rate-link requests retained; a skipped (`in_flight`) or failed request is logged, not dropped. `latestValidationAttempt.test.ts`: currency is current only at equal revisions; a correction after the last run gives "Revalidation needed"; an unbound legacy run is not shown as current; no claim without data | PASS |
| Project Truth / Validator consistency | Unchanged rules; `governingAuthorityFinalClosure`, `documentFactOverrideRoute.atomicReplacement`, `approvalEligibility`, `approvalFreshness`, all of `lib/validator` | PASS |
| Audit provenance | Re-approval uses the existing route, which journals the mutation with its predecessor (`apply_document_fact_correction`); covered by the PostgREST run above | PASS |
| **Failing-before** | The new tests against the `886da54` source (tests kept, source reverted, then restored): 5/5 files fail, 10 assertions plus 2 import-level failures for the new helpers (`closure-failing-before.log`) | as expected |
| Focused vitest (`lib/validator`, `lib/architecture`, `components`, view model, override route, ceiling hold, eligibility/freshness, overrides; 138 files) | `closure-vitest-202612011119.log` | 1,492 passed, 36 failed. **All 36 were timeouts** (5/30/60 s) in file-walk architecture guards under load. The 17 files rerun one at a time pass, except one timeout, which passes alone (33/33) (`closure-vitest-rerun-*.log`) |
| Targeted set after restore (8 files) | `closure-*` | **178/178** |
| `npx tsc --noEmit` | | exit 0 |
| eslint on the changed files | `closure-eslint.log` | exit 0 |
| `npm run build` at `843324f` and at `b4f85c8` | `closure-build-843324f.log`, `closure-build-b4f85c8.log` | exit 0, 69/69 pages (both) |
| Targeted set at the final code commit (9 files: document-intelligence components, view model, currency, revalidation requests, admission text, override route) | | **178/178** |

## 4. What each operator workflow step does now

1. **Identify a failed extraction.** The missing-value explanation is visible, and the Validator shows latest-attempt and currency notices.
2. **Ask for help.** Still deterministic guidance in V1; no AI reader (out of scope).
3. **See source evidence.** Unchanged (viewer, boxes, page text).
4. **Understand the problem.** The missing reasons, held reason and machine/correction disagreement are explicit.
5. **Apply a correction.** Correct guidance wording; deep links open the editor; duplicates are refused.
6. **Reprocess.** A held correction says why and can be re-approved with a check, never automatically.
7. **Confirm Truth and the Validator.** The revalidation request is retained, and "Revalidation needed" persists until a completed run includes the change. Approval eligibility is independently unchanged (R-3).

## 5. Remaining acceptance gaps

1. **Browser verification not done.** The panels, links and the editor-open effect are covered by static-render tests, `tsc` and the build. A rendered check needs a disposable Supabase stack (Docker), which needs owner approval.
2. **C-2 unknown keys.** A link whose field key matches no fact on the document, even through the alias rules, focuses the document's default fact without opening the editor; the operator then selects the field.
3. **C-5 is a display.** The disagreement is shown on the document page, not recorded as a durable digest-bound "needs review" item, and not surfaced in Project Truth or the Validator. A durable record would need a new state, which this assignment excludes. **DEFERRED.**
4. **C-3 does not re-queue an in-flight skip.** It is not silent: it is logged, ordinary runs rerun automatically on an inputs-changed refusal, and the currency notice persists until a completed run includes the change.
5. **Duplicate prevention is in the editor only.** The API still accepts an identical replacement (append-only supersession, harmless).
6. **Phase 4 uses the pipeline's `missing_source_context`.** The governed withheld-fact `withholding_reason` (Gate 3) is still not shown on the document page; that needs a governed-facts read on the page. **DEFERRED.**
7. **Architecture guard lists** omit `facts/override` / `facts/review` (audit §3). Not in scope.

`V1_RELEASE_HOLD` stands.
