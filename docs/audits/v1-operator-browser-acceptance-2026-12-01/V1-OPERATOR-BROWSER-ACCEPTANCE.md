# V1 operator browser acceptance

Date: 2026-12-01/02. Author: Claude (Opus 5.5). Disposition: **OPERATOR_BROWSER_DEFECTS_FOUND**.
`V1_RELEASE_HOLD` stands. There was no production access, push, merge, deployment, feature activation or live model call. No product code was changed.

## 1. Tested build

| | |
|---|---|
| Commit | `9b4a70ff58e9cc375c236531773424551deae5dd` |
| Tree | `2c55b4cd0503d71f53eb485329cd953d6e91bdc5` |
| Branch | `claude/v1-operator-browser-acceptance`, created at that commit in a dedicated worktree `C:\Dev\eightforge-os-bacc` (clean at start; this report and its screenshots are the only additions) |
| Contains | Extraction-correction persistence and the F-1 provenance fix (`cb7b6b4`); C-1..C-5 human-resolution closure (`843324f`, `b4f85c8`, `e12186b`); latest validation attempt and recovery (`702a96b`); validation hardening through migration 214 (`6ab16dd`); all ancestors of `9b4a70f` on `claude/v1-extraction-human-resolution` |
| Migrations | 214 (`supabase/migrations/*.sql`, last `20261129060000_v1_validation_run_member_delete_removed.sql`); applied in full by `supabase start` (sha256 of the per-file digest list: `c2810e50…749f46`) |
| Not touched | Codex's worktrees and in-progress commits; AI implementation, provider configuration and qualification gates |

## 2. Local environment (disposable)

- **Database and storage:** a scratch Supabase project, `C:\Dev\eightforge-bacc-stack` (project id `eightforge-bacc-stack`, ports 54430–54439; loopback only), started with `supabase start -x studio,logflare,vector,edge-runtime,realtime,supavisor,mailpit,postgres-meta` (imgproxy kept because storage's health depends on it). Other local stacks on other ports were left alone.
- **Seed** (`seed/seed.py`, fixture setup only):
  - the private `documents` storage bucket (production creates it outside migrations);
  - one operator auth user (local test credentials, stored only in the scratch folder);
  - one organization, the operator's `user_profiles` row (`admin`) and one project;
  - canonical authority mode `authoritative` (as every qualification harness sets it).

  No document, extraction, correction or validation row was seeded: those came from the app through the browser.
- **App:** `next dev` from the acceptance worktree on port 3117, configured only by a git-ignored `.env.local`.
  - Contents: the local Supabase URL and keys, `EIGHTFORGE_A2_GUARDED_SERVING_ENABLED=true`, and every AI provider key blank with `FORGEWING_SHADOW_ENABLED` unset.
  - No production value was read.
  - The preview was started from a temporary `launch.json` entry in the primary checkout, removed immediately after start; that file was restored and is unchanged.
- **Browser:** the desktop app's built-in browser pane, signed in as the operator through the real login page, at an emulated 800×1100 viewport for the screenshots (the 3-column document workspace is wider than the pane).
- **Fixture document:** `docs/testing/synthetic-fde-pilot/customer/documents/initial/01-master-services-agreement.pdf` (synthetic and fictional, sha256 `8844eb62…07f9`), uploaded through the Documents → Upload form and processed by the app (real extraction, A1/A2 publication).
- **Test-environment accommodations** (none changes product behaviour):
  1. The pane has no file picker, so the fixture's bytes were placed in the real upload form's file input by script (hash verified), and the form was submitted normally.
  2. The pane dismisses native `window.confirm`; for one Move Document attempt, confirm was set to auto-accept on that page (the app's own confirm text was captured).
  3. B5's source change was made by overwriting the stored object with changed bytes through the local storage API, then pressing the app's **Reprocess**.
  4. B7's failed, refused and stalled attempts are controlled database fixtures (`seed/b7-attempt.py`) with exactly the shapes the server writes: a run row, plus the `status_changed` failure record the server journals. A completed attempt was produced by the app (Revalidate Project).

## 3. Scenario matrix

| # | Scenario | Result | Evidence (screenshots in `screenshots/`) |
|---|---|---|---|
| B1 | Document extraction review | **ACCEPTANCE_PASSED** | See B1 below. `B1-01-document-header.jpg`, `B1-03-missing-field-guidance.jpg` |
| B2 | Operator correction | **PASSED, with PRODUCT_DEFECT D-3** | See B2 below. `B2-B6-02-…`, `B2-07-executed-date-iso-rejection.jpg` |
| B3 | Field-specific navigation | **PRODUCT_DEFECT D-1/D-2** | See B3 below. `B3-05-paused-panel-field-links.jpg`, `B3-06-exact-key-editor-open.jpg`, `B3-15-effective-date-link-wrong-fact.jpg` |
| B4 | Revalidation guidance | **PASSED, with OPERATOR_UX_GAP G-1** | See B4 below. `B4-12-revalidation-needed.jpg`, `B4-04-…` |
| B5 | Changed-source correction | **ACCEPTANCE_PASSED** | See B5 below. `B5-09-correction-held.jpg`, `B5-10-reapproved-current.jpg` |
| B6 | Machine disagreement | **ACCEPTANCE_PASSED** | See B6 below. `B2-B6-02-current-correction-disagreement.jpg` |
| B7 | Latest Validator attempt | **ACCEPTANCE_PASSED** (failed, refused and stalled from fixtures) | See B7 below. `B7-11-completed-run.jpg`, `B7-13-failed-attempt.jpg`, `B7-14-refused-attempt.jpg`, `B7-16-stalled-attempt.jpg` |
| B8 | Audit provenance | **Stored: PASSED; rendered: OPERATOR_UX_GAP G-2/G-3** | See B8 below. `B8-08-correction-history.jpg` |
| B9 | Complete operator journey | **PRODUCT_DEFECT (D-1)** | See B9 below |

**B1. Document extraction review: ACCEPTANCE_PASSED**
- **Status and next action.** The processed contract shows `needs_review`, "Next action: Resolve missing contract ceiling", and 32 normalized facts.
- **Fact ledger.** It shows machine values with state chips: Missing (Contract Ceiling, Term End) and Conflicted (Contractor).
- **Source evidence.** The source page text and the active anchor on page 1 are visible, and the file actions reach Ready.
- **Missing fields.** A missing field shows "Why Term End is missing". It states the value is not necessarily absent, describes what was inspected, and lists next steps (Add value, Confirm missing, the likely source document).

**B2. Operator correction: PASSED, with PRODUCT_DEFECT D-3**
- **Client (`owner_name`).** Correct value opened the editor prefilled with the machine value; the preview read "Will record … (extracted: …)". The save returned 200.
- **Panel after save.** Machine value and Human value are shown side by side, display source "human corrected", and a Current correction box with the reason.
- **Executed Date.** The default save failed: **D-3**.

**B3. Field-specific navigation: PRODUCT_DEFECT D-1/D-2**
- **Paused panel.** Revalidate Project shows "Validation paused by unavailable document evidence" with C-1 wording ("use Correct value (or Add value)") and a link per field (C-2).
- **Links that work** (correct fact focused, editor open):
  - `expiration_date`;
  - the ceiling alias `nte_amount` → Contract Ceiling, as "Add missing value" with the ceiling note;
  - `vendor_name` → Contractor.
- **Links that fail.** `effective_date`, `contract_date` and `contractor_name_source` land on the default fact with no editor, while the note claims otherwise.

**B4. Revalidation guidance: PASSED, with OPERATOR_UX_GAP G-1**
- **Project with a completed run.** After an input change, the Validator shows **"Revalidation needed: project inputs changed"** above the earlier completed result. Revalidate Project is offered, and the approval gate stays Blocked / Not Ready.
- **Project whose validations are all refused before a run.** The Validator shows only "Not Ready" until Revalidate Project is pressed (**G-1**).

**B5. Changed-source correction: ACCEPTANCE_PASSED**
- **Source change.** After the changed bytes were reprocessed, `current_source_sha256` moved from `8844eb62…` to `649887fe…`.
- **Held state.** The Client correction shows **"Correction held: not applied"** with the reason, and the machine value is effective again.
- **Explicit confirmation.** "I checked … against the current source file" must be ticked; Re-approve stays disabled until it is.
- **Re-approval.** It writes a new row bound to `649887fe…` that supersedes the old one, with its journal marked `reapproval: true`.
- **Per-field.** The other (Executed Date) correction stays held until it is re-approved on its own.

**B6. Machine disagreement: ACCEPTANCE_PASSED**
- **Values shown.** The current machine reading and the operator correction appear side by side, labelled.
- **Notice.** "The machine extraction reads …; your correction … stays effective because it was recorded on this same source file. A reprocess never replaces it." The same notice also appears after re-approval.

**B7. Latest Validator attempt: ACCEPTANCE_PASSED** (the failed, refused and stalled attempts are fixtures)
- **Completed** (app): gate result, last run, trigger and rules count; no attempt panel.
- **Failed:** "Latest validation attempt failed", the persisted error, retry guidance, and "The approval gate below is from the last completed validation (…), not from this attempt, and a failed or refused attempt makes nothing eligible for approval."
- **Refused:** the inputs-changed cause and automatic-rerun guidance, shown together with "Revalidation needed".
- **Stalled:** see §3a.

**B8. Audit provenance: stored PASSED; rendered OPERATOR_UX_GAP G-2/G-3**
- **Stored:** every `override_applied` journal holds:
  - the F-1 provenance: original machine value, `original_machine_evidence_verdict` `pending`, `withholding_reason` `claim_role_unproven`, and publication id equal to the reviewed publication;
  - the corrected value, actor, reason and reviewed source sha.
- **Rendered:**
  - the document's correction history shows the corrected value, ACTIVE, time, reason and actor;
  - the project Audit tab lists "Override applied: Owner Name was updated by manual override. Reason …".
- **Not rendered:** the original machine reading and its verdict appear nowhere in the UI.
- **No overclaim:** no screen claims the withheld machine evidence was verified.

**B9. Complete operator journey: PRODUCT_DEFECT (D-1)**
- **Works without database or developer access:** Extract (upload + process), Review, Correct, Reprocess, re-approve and Understand outcome.
- **Fails:** reaching a completed validation for the uploaded contract. The paused run demands corrections for fields the document page cannot address.

### 3a. B7 stalled attempt

**ACCEPTANCE_PASSED.** The stalled fixture is a `running` run (`451697a4…`, `run_at` 03:58:40 UTC) with no worker.

- **Before the 15-minute threshold** (page loaded at 04:13:33 UTC): the gate read "Validation in progress", Revalidate Project was disabled, and no attempt panel showed. This is the intended in-flight lock.
- **After the threshold** (reloaded at 04:14:04 UTC): the Validator showed **"Latest validation attempt did not finish"**: "It started but recorded no result, and it has been running far longer than any validation can. Its worker has stopped." Revalidate Project stayed enabled, with no "in progress" lock. Screenshot: `B7-16-stalled-attempt.jpg`.

## 4. Confirmed defects

Each defect lists the browser action, expected result, actual result, evidence, affected code and the smallest fix.

### D-1: the paused-validation fields cannot all be corrected from the document page (PRODUCT_DEFECT, V1-critical for B9)

- **Action.** Validator → Revalidate Project on the MSA project. The paused panel lists `contract_date, contractor_name_source, effective_date, executed_date, expiration_date, insurance_requirements, vendor_name` (plus `owner_name` before it was corrected).
- **Expected.** Every listed field can be corrected on the document, and each correction counts toward admission.
- **Actual.**
  - `effective_date` and `contract_date` do not exist as facts on the document page. The view model folds them into `executed_date`:
    - `lib/documentIntelligenceViewModel.ts:2022` (`effective_date: 'executed_date'`);
    - `lib/documentIntelligenceViewModel.ts:2180` (`executed_date: ['contract_date', 'effective_date', …]`).
  - A correction saved on Executed Date is stored as `executed_date`. It removed only `executed_date` from the paused list; `effective_date` and `contract_date` remained (server log after the save).
  - `vendor_name` opens the Contractor fact, whose correction is stored as `contractor_name`.
  - `contractor_name_source` has no fact on the page at all.
  - Admission compares keys exactly: `operatorAdmissionGap`, `lib/validator/projectValidator.ts` (`keys.includes(fieldKey)`).
  - Result: an operator cannot release this contract's validation from the UI. The remaining path is retiring the document, which defeats the purpose.
- **Evidence.**
  - `B3-05-paused-panel-field-links.jpg`;
  - `B3-15-effective-date-link-wrong-fact.jpg`;
  - the database rows (`owner_name`, `executed_date` corrections);
  - the dev-server log's successive `correctableFieldKeys`.
- **Smallest fix (to decide; not built here):**
  - When the document page is opened for a field key that matches no page fact, open an "Add value" editor for **that exact key**. It is the same `facts/override` route, so the correction is stored under the key admission checks.
  - Alternatively, make admission accept a correction under a key the view model aliases to the withheld key.
  - Either way, decide whether internal claim keys such as `contractor_name_source` should be operator-correctable or excluded from the admission list.
  - The Validator's admission rule is authority logic; changing it needs owner review.

### D-2: the deep-link note claims success when the field was not found (PRODUCT_DEFECT)

- **Action.** Follow "Correct effective date on the document".
- **Expected.** The requested fact is focused with the editor open, or an honest message.
- **Actual.** The default fact (`canonical_persistence_document_id`) is selected and no editor opens. The operator note still says "The requested fact is focused with its correction editor open in the evidence panel".
- **Evidence.** `B3-15-effective-date-link-wrong-fact.jpg`.
- **Code.** `components/document-intelligence/DocumentDetailExperience.tsx` (the `operatorNote` for `manual_override` / `request_correction` is unconditional). The workspace already knows whether the fact was found (`requestedFactExplicit`).
- **Smallest fix.** Show that note only when the requested fact was found. Otherwise say the field is not on this document and name it. This resolves with D-1.

### D-3: the date correction editor prefills a non-ISO value that the server rejects (PRODUCT_DEFECT)

- **Action.** Correct value on Executed Date (machine display "March 1, 2026"), then Save correction.
- **Expected.** The prefilled value saves, or the editor shows a valid date.
- **Actual.**
  - The `<input type="date">` renders empty ("mm/dd/yyyy"), but the editor state holds "March 1, 2026".
  - The preview says "Will record March 1, 2026".
  - The save returns **400** `executed_date must be a calendar date (YYYY-MM-DD)`.
  - Picking the date in the picker then saves (200).
  - Expiration Date (machine `2027-02-28`) works, so this is about the prefill format.
- **Evidence.** `B2-07-executed-date-iso-rejection.jpg`; network 400 then 200.
- **Code.** `components/document-intelligence/FactEvidencePanel.tsx`, `editorValueForFact` / `parseOverrideValue` / `correctionPreview` for date facts.
- **Smallest fix.** Normalize the date prefill to ISO when it parses, and make the preview and save use the same parsed value; refuse in the editor rather than at the server.

### D-4: a spurious "Evidence could not be loaded for the selected issue" on the Validator (PRODUCT_DEFECT, minor)

- **Action.** Open the Validator on either project.
- **Expected.** No error unless evidence really failed.
- **Actual.**
  - The default selected issue is decision-backed and carries a synthetic finding id `decision:<uuid>` (`lib/resolveProjectIssueObjects.ts:478`).
  - The tab queries `project_validation_evidence?finding_id=eq.decision:<uuid>` (`components/projects/ValidatorTab.tsx:812-821`). PostgREST rejects the non-UUID with 400, and the notice shows.
- **Evidence.** Network log (400 on that URL); `B4-04-…` and `B7-13-…` show the notice.
- **Smallest fix.** Skip the evidence query for synthetic (non-UUID) finding ids.

## 5. Operator UX gaps (not defects)

- **G-1. Background refusals are invisible.** A revalidation refused before a run exists (document processed, correction saved) leaves no visible record. The Validator shows "Not Ready", and with no completed run there is no "Revalidation needed" either; the reason appears only after the operator presses Revalidate. Known open gap 1 from `V1-LATEST-VALIDATION-ATTEMPT-AND-RECOVERY.md`. The C-3 server log fired as designed.
- **G-2. Audit shows little provenance:**
  - The Audit card for a correction shows field, reason and source, but no original or corrected value.
  - The journal's F-1 original machine reading and verdict are not rendered anywhere.
  - In the correction history, "Raw:" shows the machine text that the editor pre-filled into "Source wording (optional)". It reads as operator-entered wording.
- **G-3. Two different machine readings.** The journal's original machine value for `owner_name` is the A2 normalization candidate ("Emergency Management Agency (Owner) and Southeastern"), while Document Review's machine value is the pipeline value ("NOT A REAL CONTRACT … Merrow County Emergency Management Agency"). Both are unproven machine readings from different layers, so an auditor comparing them will see two different values.
- **G-4. Re-approval drops the reason.** Re-approval records no reason, so the Current correction box loses the original reason after re-approval. The prior row keeps it.
- **G-5. Audit hides the failure reason.** The failed-attempt panel says "the error is also recorded in Audit". It is stored, but Audit renders only "Status changed: Moved from Running to Failed."
- **G-6. A failure did not appear until reload.** After a failed attempt appeared in the database, the Validator showed it only after a page reload; the first in-app load returned the older run. This was observed once and the cause is not isolated.

## 6. Browser blockers and limits

- **Not blocked.** Every scenario ran; nothing is reported as passed without a rendered check.
- **Fixture states.** B7's failed, refused and stalled states are controlled fixtures. Producing them through the app would need a provider or DB fault, a concurrent writer, or a killed worker.
- **No completed run on the uploaded contract.** No completed validation of a project containing the contract was possible, because of D-1. So "Revalidation needed after a *correction*" was shown with a document-upload input change on project 2. The mechanism is the same: the authority input revision moves.
- **Environment warnings** (test-environment configuration, not product):
  - the Step-1 shadow compliance publication logs "build digest required" (non-fatal, shadow);
  - pdf.js `standardFontDataUrl` warnings;
  - the dev server's first-compile latency.

## 7. Remaining AI-specific browser acceptance (for Codex)

Forgewing surfaces were not exercised, by design: no activation and no provider keys. They remain for AI-activation acceptance:
- Project Ask and operator guidance with the provider on;
- value reading ("Ask Forgewing to read this region");
- case investigation;
- the recovery review panel with proposals.

In this run Ask's deterministic surfaces were present but not tested, and no AI issue was found.

## 8. Release impact

- **D-1 blocks B9.** An operator cannot complete validation for a contract whose paused fields include view-model-aliased or internal keys. This was observed on the synthetic MSA and is likely common: any contract with withheld `effective_date` or `contract_date`. It fails closed (nothing becomes eligible), so it is not unsafe, but it fails the V1 human-resolution rule (a guided path must exist).
- **D-2, D-3 and D-4 are small presentation fixes.**
- **G-1 and G-2 are open gaps already on record.**
- Correction persistence, the changed-source hold and re-approval, the disagreement display, the latest-attempt states and the currency notice all **passed** in the browser.

`V1_RELEASE_HOLD` stands.

## 9. Addendum: D-2, D-3 and D-4 fixed (2026-12-01)

Fixed on this branch after the report, one commit per defect. Each fix was verified in the browser on a freshly re-seeded disposable stack with the same synthetic MSA (sha `8844eb62…`) uploaded through the form.

| Defect | Fix | Browser result |
|---|---|---|
| D-2 | `isRequestedFactPresent` (exported from `DocumentIntelligenceWorkspace.tsx`, the same check that gates the editor) drives the operator note in `DocumentDetailExperience.tsx`. | `fieldKey=effective_date`: "The requested field (effective date) is not listed on this document, so no correction editor was opened…" (`FIX-D2-17-field-not-listed-note.jpg`). `fieldKey=executed_date`: the original note, with the editor open. |
| D-3 | The date editor prefills the ISO form (`isoDatePrefill`: ISO, ISO with a time part, or "Month D, YYYY"; otherwise empty), and `parseOverrideValue` applies the server's own `isCalendarIsoDate`. | The date input shows `2026-03-01` and the preview reads "Will record 2026-03-01". Saving without touching the picker returns 200, and the row `executed_date = "2026-03-01"` is stored (`FIX-D3-18-iso-prefill-saved.jpg`). |
| D-4 | `isPersistedValidationFindingId` (`lib/validator/findingSemantics.ts`): the Validator skips the evidence query for a synthetic `decision:` finding and records no evidence for it. | After a reload: no `project_validation_evidence` request for the synthetic id, no 400, and no "Evidence could not be loaded" notice. (The first page load after the server restart still showed the old 400s; a reload served the new module.) |

**Gates:**
- `npx tsc --noEmit`: pass (`--max-old-space-size=8192`).
- ESLint on the changed files: clean.
- Vitest over `components`, `lib/validator`, `lib/documentFact*` and `lib/documentIntelligence*`: 93 files, 931 tests pass, including the new D-2/D-3/D-4 tests.
- `npm run build`: pass.

**New observation, not fixed (G-7, pre-existing).** After the Executed Date correction, the disagreement notice reads "The machine extraction reads 2026-03-01; your correction 2026-03-01 stays effective…".
- `resolveCorrectionContinuity` (`lib/documentFactCorrectionContinuity.ts`) compares the raw machine value ("March 1, 2026") with the corrected ISO value, but displays the formatted machine value.
- This is a false disagreement for date facts whose raw machine text is in long form. It is presentation only: the correction is current and effective either way.

D-1 remains open for an owner decision; the verdict stays **OPERATOR_BROWSER_DEFECTS_FOUND** until D-1 is resolved.

## 10. Addendum: D-1 implementation and targeted recheck plan (2026-12-02)

D-1 is implemented locally and verified by unit tests. It has **not** been browser-verified, and its admission rule still needs owner confirmation. The verdict stays **OPERATOR_BROWSER_DEFECTS_FOUND** until the recheck below passes.

**Commits** (`claude/v1-operator-browser-acceptance`, local and unpushed):
- `062c2c9`: Document Review lists `contract_date` and `effective_date` as their own facts. They are no longer folded into `executed_date`, and are corrected under their own keys. The `executed_date` raw fallback is unchanged.
- `741ea9a`: admission names business fields.
  - `contractor_name_source` (a provenance flag) is closed by a current contractor correction.
  - A withheld key is covered by a current correction under the same effective-fact key (`vendor_name` and `contractor_name`), following the correction route's one-active-correction rule.
  - The paused guidance tells the operator not to invent a value the source does not state.
- `74ec0d5` (tree `4309f288`): the two date facts are labelled "Contract Date" and "Effective Date" instead of two identical "Date" rows.

**Gates on `74ec0d5`:**
- Vitest: `documentIntelligenceViewModel` 87/87, `operatorAdmission` 28/28, `triggerProjectValidation` 11/11.
- `npx tsc --noEmit`: clean.
- Not run: the broader suite and `npm run build`. The host's RAM was constrained, and the D-2/D-3/D-4 build gate above predates these commits.

**Owner decision: approved (2026-12-02).** `741ea9a` changes what counts toward admission (alias and provenance keys), the authority change §4 left for an owner decision. The owner approved it as implemented.

**F-3 policy: decided (2026-12-02).** "Confirm missing" counts toward admission, with authority safeguards. See §11.

**Reusable evidence (no code on these paths changed since it was recorded):**
- B4–B8 as recorded.
- The D-2/D-3/D-4 browser verification in §9.

B1 and B2 are re-observed as part of the recheck, because the fact ledger now lists the two extra date facts.

**Targeted recheck (one session, one stack):**
1. **Stack.** Start the stopped `eightforge-bacc-stack` (containers and volumes kept) and the dev server from this worktree. Do not run any other Docker stack at the same time.
2. **B3 delta.** Revalidate the MSA project. In the paused panel:
   - `contract_date` and `effective_date` open their own facts, "Contract Date" and "Effective Date";
   - `vendor_name` and `contractor_name_source` open Contractor.
   - The D-2 note stays honest for a field that is not listed.
3. **B2 and D-3 on the new date facts.** The Contract Date editor prefills ISO; save returns 200 and the row is stored under `contract_date`.
4. **B9.** Correct every listed field present in the source; the paused list shrinks with each save.
   - For a field the source does not state (the MSA's executed date), use Confirm missing instead (§11).
   - Revalidate and expect a completed run that is **not** VALIDATED: one `SOURCES_OPERATOR_CONFIRMED_MISSING` warning per confirmed field, with the review in its evidence.
5. **Evidence.** Screenshots under `screenshots/` with an `R-` prefix, plus the server log's `correctableFieldKeys` after each save.

**Coordination.** §7's AI-specific browser acceptance belongs to Codex's branch (`codex/v1-unified-ai-activation-closure`) and is not touched here. That branch and this one must not run browser stacks at the same time on this host.

## 11. Addendum: F-3 Confirm missing counts toward admission (2026-12-02)

**Founder decision:** approved with authority safeguards. A field an operator confirms is missing from the source completes that document's review, so the document is admitted and unrelated checks run. Confirmation is not evidence.

**Commit:** `edfe83b` (tree `d4e3044b`) on `claude/v1-operator-browser-acceptance`, local and unpushed. It reuses the D-4 admission path, the existing `missing_confirmed` review, the Validator finding model and the Document Review guidance. There is no new authority model, schema or migration.

**How each safeguard is met:**

| # | Safeguard | Implementation |
|---|---|---|
| 1 | No canonical value | The review emits no Validator fact. The R-10 tripwire passes unchanged. |
| 2, 3 | Dependent checks stay unresolved | Checks see the field absent and keep their own semantics. With the ceiling confirmed missing, `FINANCIAL_NTE_FACT_MISSING` stays and NTE exceeded/approaching never fire. Every other finding is identical to the control run. |
| 4 | Never reported fully cleared | Each confirmed field adds a `SOURCES_OPERATOR_CONFIRMED_MISSING` warning, so the run is FINDINGS_OPEN, never VALIDATED. |
| 5 | Source and audit provenance | Finding evidence carries the document, field, review id/by/at, reviewed source sha256, publication and generation. |
| 6 | Explain and recommend | The note names where the value is usually stated (`likelySourceDocument`, the same text Document Review shows) and the corrective action. Paused-run guidance now offers Confirm missing for a field the source does not state. |

**Boundaries kept:**
- An empty fact inventory is never released by confirmation.
- A confirmation bound to a stale source hash does not count.
- A current correction on the same field governs over a confirmation.
- A "confirmed" (not missing) review never counts.

**Gates on `edfe83b`:**
- Vitest: `operatorConfirmedMissing` 17/17 (new) and `operatorAdmission` 28/28.
- `lib/validator`, `missingExtractionGuidance` and `governingAuthorityFinalClosure`: 68 files / 761 tests.
- `npx tsc --noEmit`: clean.
- Not run: `npm run build` and the full suite (host RAM).

**Browser:** not yet verified. The F-3 path is folded into step 4 of the §10 recheck. ForgeWing's own explanation of this finding belongs to Codex's branch and is not touched here. The finding's rule id, note and evidence are the inputs it can consume.

`V1_RELEASE_HOLD` stands.
