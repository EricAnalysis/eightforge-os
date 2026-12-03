# V1 extraction correction and reprocessing integrity audit

**Current disposition (2026-12-01, after the F-1 fix, §F1 below): `EXTRACTION_CORRECTION_INCOMPLETE`.** F-1, the one product defect, is fixed and verified end to end at `cb7b6b4`, so no product defect is open. Qualification is incomplete only on F-3 (a Validator execution with the corrected value, which needs a fully admissible fixture) and F-5 (browser render).

*End-to-end qualification disposition (before the fix, §E2E below):* **`EXTRACTION_CORRECTION_DEFECTS_FOUND`.** The correction contract itself is verified end to end on persisted data: no correction loss, no silent machine promotion, no silent re-application after a source change. The one product defect is in audit provenance: the correction journal's `original_machine_value` is always null for an authoritatively published document. Two items remain unverified: the rendered browser UI, and a Validator *execution* with the corrected value (the fixture cannot be fully admitted without inventing a value). `V1_RELEASE_HOLD` remains.

*Original disposition (Codex, at `702a96b`), kept for the record:* **`EXTRACTION_CORRECTION_INCOMPLETE`. `V1_RELEASE_HOLD` remains.** The reviewed architecture preserves operator corrections separately from machine extraction and binds their serving authority to the reviewed source SHA-256. Focused tests and disposable SQL prove important parts of that contract. This audit did not execute a complete Nodes reprocessing workflow through rendered Document Review, Project Truth, and Validator, so it cannot certify all seven scenarios end to end. No silent same-source correction overwrite was demonstrated.

## Audited baseline and limits

| Item | Exact identity |
| --- | --- |
| Local implementation branch | `claude/v1-validation-publication-hardening`, checked out at `C:\Dev\eightforge-os-vph` |
| Audit worktree | `C:\Dev\eightforge-extraction-correction-audit`, detached HEAD, initially clean |
| Commit | `702a96b0f394bee742ab41fa6ff499eb478492b9` |
| Tree | `488b350e99035e4449aee63ea4695fe86fbeab66` |
| R-3 ancestry | `9797b22d5fecb0cbf35a9b14abe058c1fa21b10b` is an ancestor of the audited commit (`git merge-base --is-ancestor`, exit 0) |
| Migration inventory | 214 tracked `supabase/migrations/*.sql` files. Latest: `20261129060000_v1_validation_run_member_delete_removed.sql`; relevant correction/source migrations: `20260328000000_document_fact_overrides.sql`, `20261117260000_v1_source_bound_atomic_authority.sql`, `20261117280000_v1_reviewed_source_authority.sql` |
| Workspace state | The original `C:\Dev\eightforge-os` checkout was dirty with unrelated tracked and untracked work and was not modified. The dedicated audit worktree was clean before this report; this report is its only intended untracked artifact. |

This is a local, read-only implementation audit. No production access, provider call, push, merge, deployment, activation, or code/migration edit was made. The review lenses were document intelligence and truth engine; they reused the same pinned source and test evidence.

## Architecture and authority trace

1. **Upload/version identity.** `app/api/documents/upload/route.ts` creates the document and storage object without upsert (lines 106–139) and records content SHA-256 plus storage version through `persistUploadedSourceArtifactIdentity` (lines 156–210; `lib/extraction/persistence/sourceArtifactIdentity.ts:64–159`). `documents.current_source_sha256` and `current_source_artifact_id` are the shared current identity read by `lib/server/currentSourceIdentity.ts:6–45`. The A1 publication and A2 generation contract governs which extraction is current.
2. **Nodes execution and persistence.** `lib/pipeline/processDocument.ts:506–567` processes and calls `publishProcessedBlobExtraction`; publication failure fails the job. `lib/server/blobExtractionPublication.ts:176–220,294–477` reserves/publishes an authoritative blob candidate, selects a preferred extraction, and binds normalization to that authority version. New machine output lives in `document_extractions` and related generation facts. Reprocessing does not write `document_fact_overrides`. A shadow path can replace legacy machine fact rows (`blobExtractionPublication.ts:108–150`), still without touching corrections.
3. **Missing extraction.** The document view model synthesizes missing facts from normalized decisions and builds override-only facts when the machine has no field (`lib/documentIntelligenceViewModel.ts:4172–4285`). A human-added field retains machine display `Missing` and receives its human effective display after overlay. The guarded A2 fact reader also represents withheld fields; a correction does not change extraction coverage (`lib/canonical/governedFacts.ts:339–366`).
4. **Review and correction.** Document review and fact review are separate from correction (`app/api/documents/[id]/review/route.ts`; `app/api/documents/[id]/facts/review/route.ts`). The correction route validates an operator-reviewed source SHA and governed value type, then calls `apply_document_fact_correction` (`app/api/documents/[id]/facts/override/route.ts:58–83,193–229`). The RPC locks the document, checks the current verified source and expected predecessor, deactivates only superseded same-field/alias rows, inserts a new override, and journals `override_applied` atomically (`supabase/migrations/20261117260000_v1_source_bound_atomic_authority.sql:155–233`; reviewed-source check in `20261117280000_v1_reviewed_source_authority.sql:225–286`). The row carries actor, reason, reviewed source SHA, artifact ID, publication ID, request ID, and predecessor. The correction is independently persisted in `public.document_fact_overrides` (`20260328000000_document_fact_overrides.sql:8–46`), not embedded in machine output. Page/region anchors are a separate `document_fact_anchors` mechanism; source-bound does not itself mean page-anchored.
5. **Effective value and source change.** `correctionSourceBinding` returns `current` for equal reviewed/current SHA-256, `source_changed` for different hashes, and a nonserving status for unbound/unavailable source (`lib/documentFactOverrides.ts:128–145`). `lib/documentIntelligenceViewModel.ts:5839–5850,6008–6025` retains historical overrides but applies only current ones after machine facts. `applyFactOverrides` preserves machine value, makes the human value effective, and labels the fact `overridden` (`:3092–3135`). `FactLedger.tsx:369–405` and `FactEvidencePanel.tsx:777–786` show machine and human values. A source-changed correction is shown in history without an Active chip, but the history does not explain why it stopped serving (`FactEvidencePanel.tsx:1132–1170`).
6. **Project Truth and Validator.** `lib/server/governedScopedFactRead.ts:94–137` loads guarded A2 facts and correction overlay. `lib/projectFacts.ts:1709–1763` serves only current corrections for governed date/ceiling values. `lib/validator/projectValidator.ts:1395–1505,3973–4003,4133–4139` loads guarded facts plus overrides and filters overrides to the current source. Its effective fact collapse gives `human_override` precedence over machine sources (`lib/effectiveFacts.ts:31–44,200–240`). Guarded serving excludes raw blob fallback in the inspected Validator path (`projectValidator.ts:1843–1847,1895–1899`). Ceiling parity is covered by `lib/ceilingCorrectionConsistency.test.ts:47–90`. These are read-path findings, not an inference from the UI.
7. **Audit/lifecycle.** The correction and `activity_events` journal commit together. Ordinary processing has no correction delete/update. Explicit supersession changes the old row's `is_active`, while source replacement changes eligibility without deleting the row. Document deletion cascades correction rows under the table FK; an older, specific `20260621000000_migrate_legacy_rate_schedule_kind_override.sql:50` migrates a legacy rate-schedule key by delete/reinsert. Neither is same-document reprocessing.

## Scenario matrix

`PASS` below means the stated invariant was exercised at the cited layer; `NOT_TESTABLE` marks a requested full workflow that was not run. This distinction prevents unit or SQL proof from being reported as rendered end-to-end acceptance.

| Scenario | Result | Evidence and remaining limit |
| --- | --- | --- |
| 1. Incorrect extraction corrected | **PASS (focused contract)** | Atomic correction/source/journal SQL passed; document view-model test at `lib/documentIntelligenceViewModel.test.ts:1373` confirms active override beats machine; governed ceiling test at `lib/projectFactsGovernedCeiling.test.ts:78` confirms qualified human value wins. No live Nodes fixture was run. |
| 2. Same unchanged source reprocessed | **NOT_TESTABLE end to end** | SQL `AT7` and `RS2` passed identical-source binding/reupload; publication path writes new machine extraction without override mutation. A complete Nodes reprocess and rendered post-run UI were not executed. Persistence and selection are supported by separate proofs, but new extraction + UI + downstream in one run remain unqualified. |
| 3. Previously missing field supplied | **NOT_TESTABLE end to end** | `lib/documentIntelligenceViewModel.test.ts:1251–1294` covers an override-only, human-added field and missing evidence count. No missing-field source was reprocessed through Nodes and the rendered page. |
| 4. Extractor later agrees | **NOT_IMPLEMENTED (agreement recognition)** | The existing overlay retains the correction regardless of a later matching machine value, provided source SHA is current. `applyFactOverrides` always labels it `overridden` and does not compare normalized machine/human values (`documentIntelligenceViewModel.ts:3092–3135`). No actual improved extraction was run. This is status debt, not demonstrated deletion. |
| 5. New machine result conflicts | **PASS (focused authority/visibility)** | Human value stays effective by overlay/Validator priority, while document ledger/evidence panel expose machine and human values separately. There is no dedicated machine-versus-correction disagreement badge or adjudication state. No full reprocess/browser run was made. |
| 6. Source materially changes | **PASS (focused authority)** | SQL `AT6` passed hold/reapproval; `lib/server/documentFactOverrideRoute.atomicReplacement.test.ts:243–258` holds a changed-source correction. Historical row remains. This is intentional source-generation invalidation, not correction loss. The document history's reason for nonserving status is unclear. |
| 7. Document, Truth, Validator consistency | **NOT_TESTABLE end to end** | Focused view-model, Project Truth, Validator, and ceiling-parity tests passed; source-bound selection is visible in each read path. No single persisted Nodes run was followed through all four rendered/served surfaces. |

## Reproduction and evidence quality

On the exact audited commit/tree, `npx vitest run lib/documentIntelligenceViewModel.test.ts lib/projectFactsGovernedCeiling.test.ts lib/documentFactOverrideHistoryClient.test.ts lib/validator/regionBoundHumanAssertions.flow.test.ts lib/server/documentFactOverrideRoute.atomicReplacement.test.ts --maxWorkers=2` passed **5 files / 148 tests**, exit 0, in 31.35 seconds. It ran in the clean `C:\Dev\eightforge-os-vph` checkout before the dedicated worktree was created; HEAD/tree were the same. These are mock/fixture-level proofs, not a browser run.

In the dedicated audit worktree, `$env:V1_SQL_BACKEND='wsl'; python scripts/verify-v1-sql-disposable.py suites verify-v1-atomic-authority.sql verify-v1-reviewed-source-authority.sql verify-region-bound-human-fact-assertions.sql` started a private WSL PostgreSQL 18.6 cluster/socket and replayed **214/214 migrations**. The atomic-authority suite emitted **14 PASS** notices, including source-bound journaling, changed-source hold/reapproval (`AT6`), and identical-source binding (`AT7`). The reviewed-source suite emitted **8 PASS** notices, including identical reupload (`RS2`), changed-source refusal, and journal binding. The third suite stopped at its first direct `document_extractions` INSERT (line 24): `blob extraction mutation requires atomic authority publication`. Its fixture bypasses the newer publication guard; this is a stale test fixture/contract mismatch, **not** a demonstrated extraction product failure. The runner exited 1 and cleaned up its disposable cluster. No broad SQL rerun was made. Docker was unavailable. The older Gate 3 correction runner was excluded because it reads untracked audit SQL from the dirty original checkout.

## Findings, impact, and minimum safe action

| Finding | Classification / impact | Minimum action |
| --- | --- | --- |
| No machine/correction agreement state after extractor improvement | **Confirmed missing presentation behavior**, not correction loss. Operator cannot see that the new extraction now agrees without comparing two values. | Add a read-only comparison/status in the existing document fact view model, using existing machine/human values and current-source binding. Keep correction authority and history unchanged. Test equal and unequal values with semantic normalization appropriate to the field; do not invent a new authority model. |
| Source-changed correction history has no reason label | **Confirmed presentation gap.** A held prior correction loses its Active chip, which can look like silent disappearance unless history is opened. | Expose the existing `source_changed`/`source_unavailable` binding in history and a concise reason near the current field; retain the row and existing reapproval route. Test changed-source and unavailable-source display. |
| Machine/correction disagreement has no dedicated conflict label | **Deferred UX debt.** Both values remain visible and the correction retains authority; no silent promotion was found. | If product wants an explicit flag, derive it from existing values in the document view model only. Do not alter Validator/Truth priority or mark a verified operator correction invalid solely because the extractor differs. |
| Document GET treats an unavailable `document_fact_overrides` table as empty (`app/api/documents/[id]/route.ts:123–144`) | **Unverified migration-state risk**, not reproduced on the 214-migration disposable database. In a mismigrated environment this can hide history in the document page. | Before changing behavior, reproduce with a deliberately incomplete disposable schema and check the intended compatibility contract. Fail visibly if current deployments are required to have the table. |
| Full Nodes reprocess plus four-surface parity not run | **Qualification gap**, not a demonstrated persistence defect. | Build a disposable, source-pinned fixture using the current atomic publication API; exercise wrong, missing, improved, conflicting, and changed-source generations. Assert override row identity/journal, current source/generation, Document Review, effective facts, Project Truth, and Validator. Render the document UI for the status cases. |

No demonstrated failure in this audit establishes silent correction loss, machine override of a valid current correction, wrong Project Truth/Validator propagation, or missing source/journal provenance. Therefore no new V1-critical extraction correction implementation blocker is declared from this evidence. The incomplete integrated reproduction and misleading source-change presentation remain release qualification concerns under `V1_RELEASE_HOLD`.

## Regression gates for a future correction

1. Focused view-model tests: wrong/missing/agreed/conflicting machine values with a current correction, plus changed/unavailable source status and history.
2. Current-source and correction RPC tests: same SHA across a new A1/A2 publication, changed SHA hold/reapproval, predecessor concurrency, and atomic event receipt.
3. Disposable PostgreSQL replay and current-suite fixtures using publication RPCs, with explicit final exit and per-case verdicts. Repair the stale direct-insert fixture as test maintenance only if that suite is needed; do not weaken the publication guard.
4. One integrated disposable Nodes fixture and rendered browser check of Document Review, followed by Project Truth and Validator reads from the same persisted generation. Preserve source/generation/fixture hashes and the correction/event IDs in the evidence record.

No implementation, migration, commit, push, merge, deployment, or release-status change is authorized by this report.


---

## E2E. End-to-end qualification on persisted data (Claude, 2026-12-01)

This continues Codex's run above, which stopped at its durable same-source probe. That probe passed after the cutoff: `evidence/codex-2026-12-01/scoped-durable-reprocess.log` ends with `DURABLE_SAME_SOURCE_CORRECTION_PERSISTED=PASS`, `RUNNER_EXIT_CODE=0`. Codex's files are copied unchanged into `evidence/codex-2026-12-01/`; the originals in `C:\Dev\eightforge-extraction-correction-audit` were not modified.

### Integration candidate

| | |
|---|---|
| Candidate (code + this qualification test) | `cecbe95c57e6e2272e56b8b6badb15e37cab2834`, tree `5ac6ef9870a9c0b9323d8fef6a8d5f25ac57744b`, branch `claude/v1-extraction-human-resolution`, worktree `C:\Dev\eightforge-os-fwx` |
| Ancestry | `702a96b` (this audit's pin) → `3173224` → `886da54` (Forgewing audit) → `843324f`, `b4f85c8`, `e12186b` (C-1..C-5 human-resolution closure) → `dbfe0c2` (closure report) → `cecbe95` (this test) |
| Database | `git diff 702a96b cecbe95 -- supabase` is empty: the same 214 migrations Codex audited |
| Application and library code | Differs from `702a96b` only by the C-1..C-5 closure (document correction UX, deep links, revalidation retention, currency notice) and this test. The correction, publication, Truth and Validator authority rules are unchanged |

Codex's worktree (`886da54`) does not contain the closure, so this run uses the candidate above.

### Method: production paths only, no guard bypass

`lib/server/extractionCorrectionReprocess.postgrest.test.ts`, run by `evidence/run-e2e-postgrest-wsl.py`:
- **Database.** A throwaway WSL PostgreSQL 18.6 cluster with the repository's harness bootstrap, a fresh replay of 214/214 migrations, and the official PostgREST v14.7 (sha256-verified).
- **Seed.** Only an organization, an actor, a project and one contract `documents` row. There is no extraction, source artifact or correction insert.
- **Upload identity.** `persistUploadedSourceArtifactIdentity`, the upload route's writer, through `record_extraction_source_artifact_identity`.
- **Nodes.** `extractDocument` on the real bytes of `docs/testing/synthetic-fde-pilot/customer/documents/initial/01-master-services-agreement.pdf`, a synthetic, fictional MSA.
- **Publication.** `publishProcessedBlobExtraction` (A1 reservation and publication, then A2 normalization binding), the call `processDocument` makes.
- **Correction and re-approval.** `POST /api/documents/[id]/facts/override` (handler executed; only the actor context and the admin client are substituted), committing through `apply_document_fact_correction`.
- **Document Review.** `GET /api/documents/[id]`, plus the page's own blob choice (`pickPreferredExtractionBlob`), plus `buildDocumentIntelligenceViewModel`. This is the computation the page renders, not a browser render.
- **Project Truth.** `GET /api/projects/[id]/governed-facts` with `EIGHTFORGE_A2_GUARDED_SERVING_ENABLED=true`, plus `resolveCanonicalProjectTruthSections`, as the project page does.
- **Validator.** `runProjectValidation`: the real load and execution, with nothing persisted.
- **Result.** Final run at `cecbe95`: **4/4 PASS**, `EXTRACTION CORRECTION E2E (WSL): PASS` (`evidence/e2e-final-cecbe95.log`). Per-stage records: `evidence/e2e-evidence-final-cecbe95.jsonl`. Earlier attempts (fixture-contract iterations, below) are kept in `evidence/attempts/`.

Identifiers below are from the final run. Each run makes fresh random IDs; the source SHA-256 values are fixed by the bytes.

### Stage results

| # | Expected | Actual (persisted) | Source generation identity | Correction provenance / effective value | Downstream |
|---|---|---|---|---|---|
| 1–3 | Upload identity, real extraction, machine output published | Source artifact `722a93ec…` for sha256 `8844eb62…07f9`. Publication `049d6cc5…`, preferred extraction `12b7ef29…`, normalization generation `af8bc372…` (`evidence_qualified_partial`). The machine `typed_fields.effective_date` is **"February 28, 2027"**, which is wrong: page 1 says "Effective date: March 1, 2026" | sha `8844eb62…`, publication 1 | none | The governed A2 reader withholds `effective_date` (`claim_role_unproven`) |
| 4–5 | Source-bound correction through the route; effective | 200. `document_fact_overrides` `e709b3c7…`: `effective_date` = `"2026-03-01"`, active, `created_by` = actor, `reviewed_source_sha256` = `8844eb62…`, `request_id` `bbf0f434…`, reason recorded. Journal `override_applied` `91564cf2…` in the same transaction, carrying override id, reviewed sha, `reviewed_publication_id` = `049d6cc5…` and `reviewed_source_artifact_id`. Revalidation was requested for the project | bound to sha `8844eb62…` / publication 1 | effective (`human_corrected`) | Document Review shows it effective (see the executed_date alias, F-2) |
| 6 | Reprocess the unchanged source | Same artifact identity (re-upload of identical bytes is idempotent). **New** publication `a5048ecc…`, preferred extraction `52e52e1e…` and normalization generation `da56229d…` | sha unchanged; publication 2 | — | — |
| 7 | Correction survives | The same row `e709b3c7…` is still active with the same value and binding. No new row; the journal holds only `91564cf2…` | — | unchanged | — |
| 8 | Machine output stays distinguishable | The new extraction still reads "February 28, 2027", stored separately from the correction row. The governed reader still withholds it | publication 2 | — | — |
| 9 | Effective value in Document Review | `human_corrected`, human value `2026-03-01`, continuity `current` | — | effective | yes |
| 10 | Project Truth consumes the qualified value | The governed-facts route returns correction `e709b3c7…` with `sourceBinding: current`, machine `withheld`. The Truth row **Contract Period = "Mar 1, 2026 -> Unavailable"**, source "Human correction" | — | effective | yes |
| 11 | Validator consumes current information | The load refuses the contract as `evidence_qualified_partial` and requires corrections for the 7 other withheld fields (`contract_date`, `contractor_name_source`, `executed_date`, `expiration_date`, `insurance_requirements`, `owner_name`, `vendor_name`). **`effective_date` is not in that list**: the current correction is counted toward admission. No execution with the value: see F-3 | — | counted for admission | admission only |
| 12 | Audit provenance | Correction row plus `override_applied` journal (actor, reason, reviewed sha, artifact, publication, request id), atomic with the write. **`original_machine_value` is null** although the published machine value was "February 28, 2027" (F-1) | — | — | — |
| CS-a | Changed source: held everywhere, never silently re-applied | A re-upload of changed bytes (sha `ca9fc2f0…13a9`) gives new artifact `80d0897c…`, then a new extraction and publication `bf4f86f7…`. `documents.current_source_sha256` = new sha. The correction row is unchanged (active, bound to the old sha). Document Review: `auto`, continuity **held / `source_changed` / re-approvable**. Truth: correction `sourceBinding: source_changed`, Contract Period **"Unavailable"**. Validator: `effective_date` **is back** in the fields to correct | sha `ca9fc2f0…`, new artifact and publication | held, not applied | none consume it |
| CS-b | Re-approval needs the current source | Re-approval against the **old** sha: **409** "The document's source changed after this value was reviewed". Re-approval on the new sha: 200. New row `c9e4245b…` (value `2026-03-01`, reviewed sha `ca9fc2f0…`, `supersedes_override_id` = `e709b3c7…`), old row inactive. Second journal event `fd4fc293…` for the new row | bound to sha `ca9fc2f0…` | effective again | Document Review `human_corrected`; Truth "Mar 1, 2026 -> Unavailable"; Validator drops `effective_date` from the list again |

### Findings and classification

| ID | Finding | Class |
|---|---|---|
| **F-1** | In authoritative mode the correction journal's `original_machine_value` is always null. The route derives it from active `document_extractions` fact rows (`app/api/documents/[id]/facts/override/route.ts`), but authoritative A2 publication keeps facts in `source_output_generation_candidates`, not there. The persisted event recorded null while the machine had published "February 28, 2027". The machine value is still recoverable through the journal's `reviewed_publication_id` and `reviewed_source_artifact_id`, but the audit record does not state it directly. | **Product defect (audit provenance, minor). FIXED in `cb7b6b4`** (§F1). Correction authority is unaffected. |
| **F-2** | Document Review folds a contract's `effective_date` into its `executed_date` fact (deliberate view-model alias, `lib/documentIntelligenceViewModel.ts:2022`). The correction is therefore shown under "Executed date", with the pipeline's executed date (`2026-03-01`) as the machine value. The wrong typed `effective_date` ("February 28, 2027") never appears in Document Review. Project Truth (Contract Period) and the Validator keep `effective_date`. | **Presentation / field-identity question**, not correction loss. The values agree; the field name differs between surfaces. Owner decision whether the alias should stay. |
| **F-3** | The Validator never executes with the corrected value on this fixture. D-4 admission requires a current correction for **every** withheld field, and this MSA does not state an executed date (the signature page is undated). An honest operator therefore cannot admit it by corrections alone. The run's admission evidence (the current correction counted; the held correction not counted) is persisted. Execution-time use of `human_override` facts is covered only by unit tests (`lib/validator/projectValidator.ts` fact assembly; `lib/governingAuthorityFinalClosure.test.ts`). | **Fixture contract mismatch / missing test infrastructure**: a fully admissible persisted contract fixture is needed. It also raises a **policy question** for the owner: how should a genuinely absent required field be resolved under D-4? The paused panel's alternative is retiring the document in Document precedence. |
| F-4 | Document Review picks the newest usable blob by `created_at` (`pickPreferredExtractionBlob`), not A1's `preferred_extraction_id`. In this run they coincided after each publication. | Observation; not demonstrated as a divergence. |
| F-5 | No browser render of Document Review, Truth or the Validator. The view model and readers are exercised with persisted data, but not the rendered DOM. | **Unverified UI behavior.** Needs a disposable Supabase stack in Docker (owner approval). |

**Fixture-contract iterations** (all in `evidence/attempts/`, none a product failure):
1. The view-model call omitted `extractionHistory`.
2. The test looked for `effective_date` where Document Review shows `executed_date` (F-2).
3. It expected a Truth row `effective_date`; Truth shows it inside Contract Period.
4. It treated the Validator's deliberate paused refusal as an error.

### Verdict against the required workflow

Every step from 1 to 10 and step 12 is verified with persisted data through the production write and read paths. Step 11 is verified at admission, not execution (F-3). The changed-source path is verified, including refusal of a stale re-approval. **No silent correction loss, no machine promotion over a valid correction, no silent re-application after a source change.** One minor provenance defect (F-1).

**`EXTRACTION_CORRECTION_DEFECTS_FOUND`.** The only product defect is F-1. Open qualification items: F-3 (Validator execution with a fully admissible fixture) and F-5 (browser render). `V1_RELEASE_HOLD` remains.

## F1. F-1 fix (Claude, 2026-12-01; owner: "Yes, fix F-1")

**Commit.** `cb7b6b4289e3f43ed47d4f1e4c170616c412270b`, tree `9752d5db618f0fa794490ea4e111aa74ee2ba0c4`, on `claude/v1-extraction-human-resolution`. Local and unpushed.

**Change** (no schema, RPC, policy or authority change):
- **`lib/server/publishedMachineFactValue.ts` (new, read-only).** It returns the field's candidate from the normalization generation of the document's **current publication** (`document_extraction_authority.current_publication_id`; one generation per publication). It reports:
  - the value and confidence;
  - its `evidence_verdict` and `withholding_reason`, so an unproven reading is never journaled as a served one;
  - the publication id.

  It returns null when there is no publication, generation or candidate, when candidates disagree, or when a read fails.
- **`app/api/documents/[id]/facts/override/route.ts`.** When no legacy `document_extractions` fact row exists for the field, the route journals that snapshot instead of null. The legacy fact-row path and its conflict handling are unchanged.
- **`lib/documentFactActivity.ts`.** A published reading adds `original_machine_evidence_verdict`, `original_machine_withholding_reason` and `original_machine_publication_id` to the `override_applied` journal. The legacy shape is unchanged.

**Evidence** (all under `evidence/` unless stated):

| Gate | Result |
|---|---|
| Failing-before: the end-to-end test with the route and journal builder reverted to `5b95c14` (`f1-failing-before.log`) | FAIL: journal `original_machine_value: null` against the published "February 28, 2027" |
| End-to-end at `cb7b6b4` (`e2e-final-cb7b6b4.log`, `e2e-evidence-final-cb7b6b4.jsonl`) | **4/4 PASS**. Journal: `original_machine_value` "February 28, 2027", confidence 0.7, verdict `pending`, reason `claim_role_unproven`, `original_machine_publication_id` = `reviewed_publication_id`. The changed-source re-approval journals the new publication's reading |
| Full PostgREST harness at `cb7b6b4` (authoritative, hold and shadow phases; includes `factCorrectionRoute` and `authorityMutations`) | **GATE3 POSTGREST (WSL): PASS**; the authoritative mutation stage 17/17 (`C:\Dev\eightforge-opres-evidence\fwx\f1-postgrest.log`) |
| Unit tests (`publishedMachineFactValue.test.ts`: current publication only, aliases, disagreement gives null, weakest verdict, failure gives null, journal shape) + override route + activity + document review suites | 141/141 |
| `tsc` / eslint on the changed files | 0 / 0 |
| `npm run build` at `cb7b6b4` (`C:\Dev\eightforge-opres-evidencewx1-build-cb7b6b4.log`) | exit 0, 69/69 pages |

`V1_RELEASE_HOLD` remains.
