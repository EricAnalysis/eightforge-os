# V1 A–D rendered operator verification (R-7)

**Date:** 2026-11-28
**Release:** `V1_RELEASE_HOLD` maintained.
**Code:** started on `9d48e07`. Two defects found here were fixed during the session (`668ffa5`, `1f5fde7`), and each fix was re-observed in the browser. Final tree: see `git log -1` on the branch.
**Kind of evidence:** rendered and interactive. A real browser, the real Next.js app (`next dev`) and a real Supabase stack (auth, PostgREST 14.7, storage, Postgres 17). This is not code inspection.

## 1. Environment (disposable, local only)

- **Stack.** `C:/Dev/eightforge-r7-stack`, a Supabase CLI 2.84.2 project created for this check, outside the repository.
  - All 208 migrations were copied byte-identically (`MIGRATIONS-SOURCE.sha256`) and applied cleanly by `supabase start`.
  - Ports 54420–54429: two other local stacks (`drift`, `ef-fde-pilot-isolated`) already held the defaults and were left untouched.
  - Studio, inbucket, edge runtime, analytics and realtime were disabled.
- **Data.**
  - The application data of the D-4 harness database `opc_d4_c46224a` (all 35 scenario projects) was dumped data-only (`seed/opc_d4_c46224a-data.sql`, SHA-256 `84d3ea09…`) and restored in one transaction with triggers disabled.
  - One test operator was created through the local GoTrue admin API, plus a `user_profiles` row with role `admin` (the R-8 notice reads an admin-only endpoint). The generated password exists only in the stack folder.
  - PDFs rendered from each scenario document's published page text (harness `pdfgen`) were uploaded to a new private `documents` bucket (`seed/uploaded-pdfs.json`).
- **App.** `run-app.sh` exports only loopback stack values. Anthropic, OpenAI and Unstructured keys are blank, `EIGHTFORGE_A2_GUARDED_SERVING_ENABLED=true`, and the worktree has no `.env` files.
- **Limits.**
  - The harness seeded A1/A2 publications directly, so document rows still say `processing_status = uploaded`. The project header therefore shows "No processed documents are linked…", a seed artifact.
  - In `next dev`, the first click after navigation sometimes landed before hydration and did nothing; the second click worked. A production build was not browser-tested.
- **Evidence.** Screenshots are in `C:/Dev/eightforge-r7-stack/evidence/` (`SHA256SUMS`). Observations below were read from the rendered DOM; values come from the database and the real strict loader (`seed/loader-nte.ts`, the same call as the harness probe).

## 2. Scenario A: normal project review (`b01-complete-governing`)

| Step | Observed | Result |
|---|---|---|
| Sign in | Login, then the Command Center for the seeded organization | PASS |
| Project | Header, Approved, and the three review actions (`631f7f3`) | PASS |
| "Review documents and facts" | Scrolls to Documents: document list and Project facts (Contract Ceiling $833,640, governed evidence authority) | PASS |
| Document detail | **Failed before the fix** with "Could not embed because more than one relationship was found for 'documents' and 'projects'" (§4, D-R7-1). After `668ffa5` it loads with project context and Back to Project / Back to Documents. | FIXED, PASS |
| Project Truth | Governing contract Agreement, ceiling $833,640 Resolved, validation Validated | PASS |
| Validator | Gate Clear, ceiling $833,640, last run and 12 rules, Codex's Confirm/Correct/Override finding-outcome copy | PASS |
| Findings → evidence → back (`s5`, which has an open finding) | The finding shows expected vs actual. "Open Evidence" opens the document at page 2 with `findingId`. "Back to Finding" returns to the Validator section with that finding shown. | PASS |
| Audit | Timeline: validation run, decision created, rerun requested, document added | PASS |

## 3. Scenario B: human resolution (`b02-partial-governing`, conditional $410,000 ceiling)

| Step | Observed | Result |
|---|---|---|
| Held evidence | Validator Not Ready. "Authorization conditional · Stated NTE $410,000.00" with the quoted clause. The notice "Held by unavailable governing evidence" names the Agreement. | PASS |
| Revalidate | Server refusal `pending_evidence_review` with `correctableFieldKeys: ["nte_amount"]`. The banner "Validation paused by unavailable document evidence" names the document and the field and links "Open affected document". | PASS |
| Source inspection | Contract Ceiling: machine $410,000, page 1, 1 anchor | PASS |
| Correction via **Correct** | Saved a *fact review*. The page shows "Human value $410,000, human corrected", but revalidation still holds, and Truth and the Validator ignore it (§4, D-R7-2 and R-9). | Finding |
| Correction via **Override** | Stored `nte_amount = 410000`, `action_type = correct`, `reviewed_source_sha256` equal to the document's current source | PASS |
| Revalidation | Run completed, gate Clear, Approved; automatic approval actions executed | PASS |
| Updated Project Truth | Contract Ceiling **$410,000 Resolved** | PASS |
| Updated Validator | Real strict loader: `nte 410000`, `nteSource human_override`, `nte_amount` | PASS |
| Audit | "Override applied — Nte Amount was updated by manual override. Reason: …", then validation runs and decision updates | PASS |

**R-8 (`o1-override`).** The project header shows "Validation not current" beside Truth's $833,640, with the run-level reason and a link to the Validator. After `1f5fde7` the reason for a held run reads "Validation cannot run on the current documents (it is paused, or its inputs could not be read)…". PASS.

## 4. Defects found by rendering

| ID | Defect | Class | Fix |
|---|---|---|---|
| **D-R7-1** | The document detail page and documents list failed with PostgREST `PGRST201`. `spreadsheet_project_contributions` (PK `organization_id, project_id, document_id`, migration `20261110220125`) adds a many-to-many path between `documents` and `projects`, so every unhinted `projects(...)` embed in a documents query is ambiguous. It is not on `origin/main`, so production is unaffected, but it is in every V1 candidate since `1c22903`. The route-handler harness never issues this client query. | **V1 product defect (release-blocking)** | `668ffa5`: the four documents queries name `projects!documents_project_id_fkey(...)`. A guard test fails on any unhinted embed (proved failing before the fix). Response shape unchanged, verified against local PostgREST. |
| **D-R7-2** | The paused banner and held-ceiling notice said "record a source-bound correction". On the document page the obvious "Correct" button records a fact review, which cannot release the hold; only "Override" records the counted correction. | Guidance defect (dead-end path) | `1f5fde7`: the banner and notices name Override. Text only. |
| **D-R7-3** | R-8's reason for a held run read "inputs could not be read" | Copy defect | `1f5fde7` |
| Observation | The Correct form pre-fills the current value; typing appends to it. A test entry became $410,000,410,000 and was saved without any magnitude warning (corrected in a second review; history kept both). | UX hardening | Not changed (R-9) |
| Observation | A "Correct" review of the ceiling on a verified contract (b01, $900,000) is shown on the document page as the human value, but the strict Validator keeps the verified $833,640 (`normalized_row`), and so does Truth. There is no Truth/Validator split, but the display misleads. | Authority-clarity gap | Not changed (R-9) |

## 5. What was not covered

- A production build in the browser.
- Mobile layouts.
- Ask in the browser: provider keys are blank by design.
- Real PDF processing through the pipeline: documents were seeded already published.
- Non-admin roles.
