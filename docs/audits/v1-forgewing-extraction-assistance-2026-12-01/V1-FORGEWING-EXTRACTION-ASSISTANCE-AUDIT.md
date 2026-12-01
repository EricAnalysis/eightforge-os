# V1 Forgewing extraction assistance audit

Date: 2026-12-01. Author: Claude (Opus 5.5). Read-only audit. Disposition: **FORGEWING_EXTRACTION_ASSISTANCE_GAPS_FOUND**.
`V1_RELEASE_HOLD` stands. There was no production access, push, merge or deployment, and no product code changed.

## 1. Baseline

| | |
|---|---|
| Commit | `317322460156176f791a47d01b237c40a7ce54ca` (tip of the V1 hardening chain, `claude/v1-validation-publication-hardening`: 214 migrations, latest-attempt fix `702a96b`) |
| Tree | `b6a896efb1d14d49648807753013dfaf47017b6a` |
| Worktree | `C:\Dev\eightforge-os-fwx`, branch `claude/v1-forgewing-extraction-audit` (this report is its only commit) |
| Not touched | Codex's audit worktrees (`eightforge-extraction-correction-audit` at `702a96b`, `eightforge-latest-validation-audit-20261201` at `71667c3`) |

**Method.** Three read-only code traces were run in parallel:
- Forgewing surfaces and AI boundaries;
- extraction diagnostics and source evidence;
- corrections, reprocessing and handoffs.

Every defect below was then re-read in source by me, and the existing tests for each scenario were run (§5). No model or provider was called: every Forgewing workflow that would answer these questions is gated off or unqualified (§2), and a paid run is not authorized.

## 2. Capability inventory

### What Forgewing can actually access when an operator asks about an extraction

| Surface | Reachable in UI | What the model receives | Reads the source document? | State |
|---|---|---|---|---|
| **Project Ask, plain** (`ProjectAskBar` on the project page → `app/api/projects/[id]/ask/route.ts`) | Yes | One JSON context: up to 24 extracted facts (value, page, anchor id), 12 findings, 12 decisions, document **metadata** (`lib/server/ai/askProjectContext.ts:114-196`, retrieval `lib/ask/retrieval.ts:1337-1505`). No tools. | **No.** No page text, OCR or images. Anchor snippets are selected but not passed on. Facts are ranked project-wide (cap 6); the route takes no document id. | Off by default (`FORGEWING_SHADOW_ENABLED`, `FORGEWING_PROJECT_ASK_ENABLED`, entitlement, data policy, daily cap 0). When gates are closed it returns **403 "AI assistance is not enabled"** with no deterministic answer (`ask/route.ts:276-286`) |
| **Project Ask, operator guidance** (same bar; chosen when the question classifies as a guidance intent, `ProjectAskBar.tsx:38-45`) | Yes | Findings (rule, expected/actual, snippet), document metadata, relationships, facts, reviewed truth, a deterministic evidence assessment | **No** | The deterministic recommendation is always computed and returned (`ask/route.ts:109`). The provider explanation needs `FORGEWING_PROJECT_ASK_GUIDANCE_ENABLED` (off; v2 qualification FAILED, v3 not run) |
| **Value reading** ("Ask Forgewing to read this region", `/platform/projects/[id]/resolve`) | Entitled orgs only | One cropped page-region PNG, rendered from a hash-verified source; text excerpts off | **Yes, one region.** The only path that sends original document content. | Code ceiling **`disabled` / unqualified** (B4.6 failed), so it never calls a provider. Limited to priced lines (`contract_rate_row`) |
| **Case investigation** (Resolution workspace, validator-finding cases) | Yes (returns "gated") | Case OCR text of the row, neighbouring rows, page structure, findings | Pre-extracted OCR text only | **`disabled`**: parked (v2–v4 failed) |
| **Recovery V2** (document page `RecoveryReviewPanel`) | Yes | Candidate raw texts; the model may only select a candidate id | Pre-extracted text | `controlled` / `corpus_qualified`, `FORGEWING_EXTRACTION_RECOVERY_V2_ENABLED`. Priced-schedule continuation and header-role selection only. Proposals run after processing, not on operator request |
| Extraction shadow tasks (region classification, column mapping, …) | No | Document text | Text | Shadow artifacts only |

**Other "Ask" surfaces are not Forgewing.** "Ask" on the document page (`AskDocumentSection` → `/api/ask/document`) and `/api/ask/project` use deterministic keyword templates. They call no model.

**Finding.** No Forgewing surface can look at a document to answer "is this extracted value right?" or "is the missing value actually on the page?". Ask reasons only over values that were already extracted. The single image-reading path is unqualified and scoped to rate rows. No model request anywhere declares tools, so no model can fetch pages on its own.

### Deterministic Core capabilities on these questions (no AI)

**Source evidence:**
- The document page `DocumentSourceViewer` renders the PDF (pdf.js) with anchor boxes and has a text-only fallback.
- `SourceEvidencePage` draws OCR boxes for diagnostics, recovery and resolution, and refuses when geometry is unbound.
- An "OCR And Page Text" drawer.
- A signed whole-file URL (`/api/documents/[id]/file`).
- The shared Evidence Inspector shows metadata only; for project facts the region shows "Not surfaced".
- Claim spans and proofs (Gate 3) are stored and replayed in the database but appear in no UI.

**Diagnostics:**
- `lib/diagnostics/failureRegistry.ts` (mostly priced-schedule reconstruction).
- The "Failure diagnostics" panel.
- Resolution cases.
- Withheld governed facts carry a `withholding_reason` (`lib/canonical/governedFacts.ts:85-91`), but no component renders it. The Validator's paused panel lists only the field keys.

**Missing-field and upload guidance:**
- Rule-catalogue `requiredAction` / `upload_document`.
- `operatorRecommendation` ("Upload the …").
- Evidence states: `source_missing`, `source_present_unread`, `likely_system_issue`, ….
- Readiness gaps.
- `pausedValidationGuidance`.

These are **document-level**: none says which document sections were examined for a field.

**Conflicts:**
- **Within a document:** `extraction_conflict`, value null, `requiresReview` (`lib/extraction/activeFactConflicts.ts:41-80`). Shown as "conflicted" in `FactEvidencePanel`.
- **Across documents:** Document precedence, plus identity-consistency Validator findings.

**Corrections:**
- "Correct value" / "Add value" → `facts/override` → `document_fact_overrides`. Bound to the source SHA-256; effective in governed Truth and the Validator when `current`.
- Region-bound reviewed values (B3) → `human_fact_assertions`. Bound to page digest and region; rate rows only.
- Fact reviews (Confirm, Needs Review) are not authority.
- A Forgewing value can enter only through the operator's "Use suggestion" → save of a region assertion (`ai_proposed_operator_approved` / `_modified`).

**Reprocess:**
- "Reprocess", and "Reprocess document" after a recovery review.
- `processDocument` never touches overrides or assertions.

## 3. Trust boundaries (Phase C): held

- **No AI path writes facts, overrides or assertions.** Records written are proposals, investigations and telemetry. `lib/architecture/forgewingAuthorityWriterBoundaries.test.ts` enforces this for AI surfaces.
- **The database rejects a value-reading proposal used as approval** (`reject_value_reading_approving_review`). A cited proposal needs `ai_proposed` origin and exact binding.
- **Recovery acceptance only authorizes a reprocess.** No auto-approval path exists (searched).
- **The guidance output validator** rejects:
  - unsupported numbers;
  - unresolved citations;
  - un-offered next steps;
  - authority claims.

  Model confidence is capped at the deterministic floor.
- **No guessed value reaches Project Truth**; Truth reads only verified facts and current human corrections.

One gap in the guard (not a live breach): the authority-writer and actor-attribution lists in the two architecture tests omit `facts/override` and `facts/review`. Those routes use the actor context and are not imported by any AI surface today, but the guard would not catch a future import.

## 4. Scenario results (Phase B)

| # | Scenario | Forgewing today | Deterministic Core today | Result |
|---|---|---|---|---|
| 1 | Incorrect extraction | Cannot examine the source. Ask sees only the extracted value. Value reading (rate rows) is disabled. | The operator sees the machine value, its anchor box on the page, and the page text, and can "Correct value" | **Not met by Forgewing**; operator-only path works |
| 2 | Missing value that exists | No search. Value reading is disabled; recovery V2 covers only withheld priced-schedule rows, by selection | No search for a missing date, party or ceiling. The operator can find it in the viewer and "Add value" | **Not met** (non-pricing); pricing partly via controlled recovery |
| 3 | Truly missing | Guidance can say `source_missing` → upload, at **document** level | Same, plus readiness gaps | **Partly met.** There is no field-level "not found in these documents/sections" with the scope examined, so absence cannot be stated with coverage. Guidance also avoids claiming the field is absent |
| 4 | Ambiguous / conflicting | Ask does not present competing values | `extraction_conflict` (value null, review required) with per-value snippets, pages and regions; Document precedence across documents | **Met deterministically**; not through Forgewing |
| 5 | Already corrected | Ask retrieval reads overrides and reviewed truth, so it knows | "Machine value" vs "Human value" and "Current correction"; Truth labels it "Human correction" | **Met**, but nothing prevents or flags a duplicate correction (a new request silently supersedes) |
| 6 | Reprocessing disagreement | n/a | **Same bytes:** the correction stays effective, but a new machine value that disagrees is **not reported** (only a passive side-by-side display). **Changed bytes:** the correction is held (`source_changed`) and Truth falls back to the machine value or Unavailable; the page shows only "Last correction"; re-approval exists in the API (`reapprove: true`) but in no UI. Region assertions are held with an explicit "review again" label | **Partly met.** It never silently overwrites, but it silently keeps or silently holds. This is short of the D0 rule "raise a contradiction for re-review" |

## 5. Regression evidence

The existing tests behind §3 and §4 were run at the same commit, in the clean `C:\Dev\eightforge-os-vph` checkout at `3173224` (the audit worktree has no `node_modules`). **13 files, 246/246 pass** (`C:\Dev\eightforge-opres-evidence\fwx\scenario-vitest-202612011044.log`). The worktree stayed clean.

The files:
- `activeFactConflicts`
- `documentFactOverrideRoute.atomicReplacement` (current / source_changed / unbound)
- `governingAuthorityFinalClosure`
- `regionBoundHumanAssertions.flow` (held on digest or artifact change)
- `forgewingAuthorityWriterBoundaries`
- `forgewingValueReadingBoundaries`
- `forgewingGatesBoundaries`
- `projectIntelligence`
- `projectIntelligenceEndToEnd`
- `valueReadingProposals`
- `valueReadingEngine`
- `valueReadingWorkspaceRoutes`
- `operatorAdmission`

No test covers "same bytes, new machine value differs from the correction" (scenario 6).

## 6. Operator workflow (Phase D)

| Step | Works? | Break |
|---|---|---|
| 1. Identify a failed extraction | Mostly | Diagnostics are priced-schedule centred. Withheld-fact reasons are not rendered. A paused validation names fields only |
| 2. Ask Forgewing for help | No (V1) | Plain Ask is off and returns a 403. Guidance gives a deterministic, document-level recommendation |
| 3. See source evidence | Yes | Document page viewer with boxes and page text. Project-level Evidence Inspector shows no region |
| 4. Understand what is wrong or missing | Partly | Conflicts are explained; missing-field reasons and scope are not |
| 5. Apply a supported correction | Yes, with misdirection | See C-1, C-2 |
| 6. Reprocess | Yes | Held corrections have no re-approve UI (C-4) |
| 7. Confirm the value reaches Truth and the Validator | Usually | The revalidation request can be dropped silently (C-3) |

## 7. Confirmed defects (verified in source)

1. **C-1: the guidance names the wrong button.**
   - `pausedValidationActionText` tells the operator to "use Override" (`lib/validator/pausedValidationGuidance.ts:26-27`, comment `:16-19`, locked by `operatorAdmission.test.ts`).
   - Since R-9 the correction button reads "Correct value" / "Add value" (`components/document-intelligence/FactEvidencePanel.tsx:843`). The only button containing "Override" is "Override authority" (`:850`), which opens Document precedence.
   - Following the instruction literally sends the operator to the wrong control.
2. **C-2: "Open affected document" drops the field.** It links to the bare document page (`components/projects/ValidatorTab.tsx:1093`), although the hold carries `correctableFieldKeys` and the page reads `fieldKey` and `action` from the URL (`app/platform/documents/[id]/page.tsx:618-625`).
3. **C-3: a correction's revalidation can be lost.**
   - The override route fires `void requestFactOverrideRevalidation(...)` (`app/api/documents/[id]/facts/override/route.ts:228-235`). Unlike precedence validation it is not retained with `after()`, so the platform may drop it once the response is sent.
   - `triggerProjectValidation` also returns `skipped: in_flight` when any run started in the last 30 s is still pending or running (`lib/validator/triggerProjectValidation.ts:38,50-66`). Nothing re-queues it and the operator is not told.
   - The authority revision does move (trigger on `document_fact_overrides`), so approval stays safe. But the Validator may keep showing the pre-correction result until someone revalidates.
4. **C-4: no UI to re-approve a held correction.** A `source_changed` correction can be re-approved only through the API (`reapprove: true`); no component sends it (searched). The page just shows "Last correction", so the operator must retype the value with no explanation.
5. **C-5: a same-bytes disagreement is not reported.**
   - When reprocessing the same bytes produces a machine value that differs from a current correction, the correction keeps winning (which is correct). Nothing raises the disagreement for review, contrary to D0 ("a later machine reading … can only raise a contradiction for re-review").
   - No test covers it.

**Gaps (not defects):**
- Readiness-gap cards have no link.
- The evidence drawer's `manual_override` link selects the fact but does not open the editor.
- Plain Ask has no deterministic fallback for fact questions when AI is off.
- Withheld-fact reasons, claim spans, diagnostics and page text are absent from Ask and guidance context.
- Spreadsheet evidence has no cell reference.
- The architecture writer lists omit `facts/override` / `facts/review` (§3).

One prior note did not hold up in this checkout: legacy contract reviews feeding the Validator as `human_review` (R-10). The trace found no production emitter, only checks. The R-10 status should be re-confirmed rather than assumed.

## 8. Minimum safe V1 improvements

These are deterministic, use existing routes and authority, and add no new AI authority.

1. **C-1:** change the paused-validation text to name "Correct value" / "Add value", and update `operatorAdmission.test.ts`.
2. **C-2 and the drawer link:** carry `fieldKey` and an `action` that opens the correction editor on the document page. This needs the small `FactEvidencePanel` wiring it lacks.
3. **C-3:**
   - retain the correction's revalidation with `after()`, as precedence does;
   - when the trigger returns `skipped: in_flight`, tell the operator on the document page that revalidation is pending (or record a follow-up run).
4. **C-4 and C-5:**
   - on the document page, show a held correction's reason;
   - offer a "Re-approve for the new source" action using the existing `reapprove` API;
   - show "the machine now reads X; your correction Y stays effective" when they differ.

   All are display and existing-API changes, with a test for the same-bytes case.
5. **Explain missing fields deterministically:** give the guidance context the withheld-fact reasons and the routed diagnostics it already has in the database. This lets "why is X missing" name the cause without any model.

**Not for V1** (each needs a new qualification or owner data-policy decision, per the two-tier direction):
- a document-scoped Forgewing reader with page text or images;
- value reading beyond rate rows;
- a field-level "searched these documents/pages, not found" statement backed by a coverage record;
- AI pre-fill for non-pricing fields.

## 9. Recommended sequence

1. C-1 + C-2 + drawer link (copy and navigation; smallest; removes the misdirection).
2. C-3 (correction reliably reaches the Validator).
3. C-4 + C-5 (correction lifecycle visible on reprocess; closes the D0 gap).
4. Deterministic missing-field reasons in guidance (item 5).
5. Post-V1, separately qualified: a document-scoped Forgewing reader (text excerpts first, then page regions) that answers scenarios 1–3 with document/page provenance, producing proposals only, entered through the existing region-assertion or correction path.

`V1_RELEASE_HOLD` stands.
