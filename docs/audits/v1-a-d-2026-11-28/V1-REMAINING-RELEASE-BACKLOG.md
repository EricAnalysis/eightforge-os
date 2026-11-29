# V1 remaining release backlog (after A–D)

**Date:** 2026-11-28
**Branch:** `claude/v1-operational-continuity` (local, unpushed). D-4 baseline `c46224a`; continuation implementation `631f7f3` (tree `003ec61`).

`V1_RELEASE_HOLD` stays in force.

The decision rule is the 2026-11-28 owner rule. An automation limit is not a V1 blocker when a safe, actionable, traceable human path exists. A fail-open behavior never qualifies.

## Release blockers

| # | Item | Class | Why it blocks | What closes it |
|---|---|---|---|---|
| R-1 | ~~Correction cannot release a held governing contract~~ | **Closed** by D-4 (`c46224a`) and edge fix (`19a3a75`) | A required pending or partial document is admitted only on current source-bound corrections that cover its withheld fields. With zero withheld fields, a current ceiling or contract-date correction is required; unrelated corrections cannot release it. Publication/generation binding, the S1 ceiling rule, and stale/failed refusal remain. | Final integrated replay on continuation tree |
| R-2 | Production census not run | Release prerequisite | Active `contract_ceiling` / `nte_amount` corrections in production must be known before S1's one-correction rule ships. Two current corrections fail closed. | Owner runs `scripts/sql/census-v1-ceiling-corrections.sql` (read only) |
| R-3 | ~~P0-2 check-to-write interval~~ | **Fenced** by `b2cf66d` + `3d45a5a` (migration 20261129010000), pending independent audit | One shared revision, `projects.authority_input_revision`, is bumped by statement triggers on all 21 loader/RPC input tables, each taking the project row lock. The run records the revision its inputs were read at (write-once). Approval tasks are written only through `write_approval_task_fenced`, which locks the project row and refuses with 55000 unless the revision is unchanged. Both interleavings were proven on disposable PostgreSQL: the second side waits on the lock, then the stale write refuses with zero task-row change. Retry, unrelated project, rollback, phase, move and global mode are also proven; PostgREST 15/15. See `V1-R3-R10-AUTHORITY-CLOSURE.md`. | Codex independent audit. New input tables (for example `mobile_tickets` / `load_tickets`, if created) must join the fence. |
| R-4 | Linked partial amendment holds the run (s5) | Fail-closed, now guided | The amendment withholds `contract_date`. The refusal names that field (`correctableFieldKeys`) and the paused banner lists it. The operator can correct it (D-4) or supersede or remove the amendment (b06). | Nothing further for V1 |
| R-5 | D-1 project-level override | Recorded gap (owner decision D-1) | A base correction does not override an applicable governing amendment. The first two o1 failures expect otherwise and fail by design. The later two o1 failures are tracked separately as R-8. There is no project-level override. | Post-V1 feature, if wanted |
| R-6 | D-3 override withdrawal | Deferred post-V1 (owner decision) | No withdrawal route. A correction can only be superseded by a new one. | Post-V1 |
| R-7 | Rendered UX and actions | **Verified in a browser** on a local Supabase stack (all 208 migrations) with the real app. Scenario A and Scenario B (held → source → Override → revalidation → Truth $410,000 / Validator `human_override` → audit) pass. See `V1-RENDERED-OPERATOR-VERIFICATION.md`. It found and fixed D-R7-1, the document page failing with PGRST201 (`668ffa5`, release-blocking for the V1 line), and D-R7-2/3, the guidance naming Override (`1f5fde7`). | Remaining limits: dev server only (no production build), no mobile, no Ask with a provider, admin role only |
| R-8 | Corrected ceiling shown while run is held | **Closed**: code `b7f4cf6` plus copy `1f5fde7`, both browser-verified on o1 | "Validation not current" with the held-run reason, beside Truth's corrected value, linking to the Validator. Admin-role only, like the existing approval-status read. | — |
| R-9 | "Correct" vs "Override" on the document page | **Closed** by `dbb7394` (owner decision 2026-11-28) | Correct value now saves through the existing source-bound correction (facts/override); Override authority points to Document precedence and writes nothing; Confirm value and Needs Review stay reviews. The form selects on focus, refuses malformed amounts, previews the normalized value, confirms a ≥10× change, and states the governing caveat for ceilings. Legacy ceiling reviews show as "Review note (not applied)". Browser-verified (b01, e8). See `V1-R9-CORRECTION-UX-CLOSURE.md`. | — |
| R-10 | ~~Legacy valued reviews feed the Validator and Ask~~ | **Closed in code** by `c1b3acc` (owner decision 2026-11-28); census `f3524da`; production census not run | A review is not a correction. The Validator emits no fact from any review. Ask resolves nothing from a review (a confirmation may only re-affirm a value every observation already has). Document Ask answers only from corrections. The page shows corrected reviews as "Review note (not applied)". The "Correct" outcome needs a source-bound correction. Truth already read no reviews. There is a 10-case control matrix with a mutation check, financial parity (review-only equals no decision), and a reader tripwire. The census lists review-only corrections for adjudication; its positive control passed on a disposable DB. | The owner runs the census in production (read only, §4 of the closure report). After the R-10 deploy, revalidate every project with a `was_validator_input` row before relying on its approval, then re-enter any wanted value with Correct value. |

## Inherited failures (present before this branch; not waived)

| Test | Failure | Class | Disposition |
|---|---|---|---|
| `lib/architecture/importBoundaries.test.ts` (×2) | Unexpected edges: `projectFacts → canonical/governedFacts`, `governedScopedFactRead → canonical/governedFacts`, `projectValidator → canonical/d1ContractFields`, `triggerProjectValidation → canonical/publication/projectTruthPublicationIdentity`, `invoiceClaimSpans → invoiceParser` | Historical architecture debt | Byte-identical on 9c05297. Needs the boundary allowlist reviewed by its owner; not changed here. |
| `lib/architecture/linearProjectionDeliveryBoundaries.test.ts` | Expects the literal `--file scripts/sql/verify-linear-projection-delivery.sql` in `scripts/verify-step0-migration-replay.sh`. The script runs the fixture through `run_fixture` (line 236), which calls `psql --file` (line 134). | Test-harness defect (assertion drift). The release invariant itself holds: the fixture is in the replay gate. | Fix the assertion to accept the `run_fixture` form in a separate Gate 3 change. Not changed here, so the test is not loosened under this scope. |
| `lib/architecture/replayServiceRoleFidelity.test.ts` | `scripts/sql/gate3-disposable-bootstrap.sql:14`: `CREATE ROLE service_role NOLOGIN BYPASSRLS` with `EXCEPTION WHEN duplicate_object THEN NULL` does not reassert `BYPASSRLS` when the role already exists | Test-harness bootstrap defect against a release-safety invariant | Disposable bootstrap only; it does not ship to production. One-line fix (`ALTER ROLE service_role BYPASSRLS` on the duplicate path) belongs in a Gate 3 harness change. |
| Load-sensitive timeouts (2 files) | Time out under the full suite | Host load | Pass when run alone (§4 of the completion report) |

## Workstream C — Golden and extraction (missing evidence, nothing fabricated)

| Item | State | Needed |
|---|---|---|
| Pinned workbook `ticket_query_20260404_191302.xlsx` (`86cb49a0…`) | Absent. Searched again on 2026-11-28 under the Desktop corpus root. | The file, or an owner decision to register the complete export `ticket_query_20261118_191925.xlsx` (`958cbb2b…`) on the basis of the proved G5 lineage |
| Invoice 2026-007 cover PDF | Absent | The source PDF |
| Golden pricing page range | None. Pricing scope is fail-closed without an operator-confirmed range (`lib/contracts/pricingSourceScope.ts`, since 2026-08-13). | An operator-confirmed range (`contract_upload_guidance`); then the parity test is run with the same guidance |
| Pricing parity "authored-correction row 6.9 must survive assembly" | Fails, identically on `4855e85`. The current positive test omits required operator page guidance and gets zero canonical-eligible rate rows; other zero-row passes are vacuous. This is a missing positive-path qualification, not evidence that row 6.9 passes. | Operator-confirmed range on the exact source, then positive and withholding parity checks. Do not change Golden values to make this pass. |

### Real-corpus qualification (2026-11-28, on `75d0535`)

Full record: `V1-REAL-CORPUS-QUALIFICATION.md`.
- **Passing.** Every locally runnable real-corpus suite was run: TDOT and MDOT parity, TDOT Phase 1 18/18, geometry 12/12 with identified sources, benchmark source layer, native-table roles, contract-intelligence real fixtures, Neenah EML, and the TDOT priced schedule.
- **Blocked.** Only Golden full-chain, by the missing workbook.
- **No confirmed product defect.**

| Item | Class | Needed |
|---|---|---|
| C-RC1. DN persisted observations 189 vs 78; DN layer hash | Stale opt-in fixtures after intentional `8c055ec` (bisected). IDs, digests, closure and accepted/diagnostic refs unchanged. | Approve a fixture refresh with this evidence. Expected values were not edited. |
| C-RC2. Forgewing V2 Phase B non-deterministic replay | Evaluation-script defect: wall-clock `performance.*_ms` is hashed into the corpus `extractionSnapshotId` | Approve using `stripVolatileExtractionFields` before hashing. Corpus snapshot and candidate IDs change. |
| C-RC3. Forgewing Goodlettsville smoke (prompt v3, candidates measured) | Stale opt-in fixture since `7149168` (2026-08-24); remains non-authoritative | Approve a fixture refresh |
| C-RC4. Real-corpus coverage gaps | No available real source exercises amendment precedence, operator-correction attribution, trace promotion, or date/compensation applicability | Covered synthetically only (harness, SQL, PostgREST); add a real base-plus-amendment set when one exists |
| MDOT source identity | `ab8cf606…34ca` has no pinned hash in the repository | Pin it if MDOT parity is to be identity-bound |

## Workstream D — operator UX (implemented in `631f7f3`, rendered acceptance open)

- **Navigation.** The Validator tab is addressable (`?activeTab=validator#project-validator`), and guidance and resolution cases link to it. The Truth row and Validator workspace show `CeilingHoldNotice`, which links the responsible document.
- **Correct vs override vs resolve.** Project actions link directly to Documents/Facts, Validator findings/evidence, and Audit. The Validator action panel now says Confirm/Correct/Override records a finding outcome in Execution and does not change source facts or governing authority. Fact correction stays on the document route, followed by revalidation. Other legacy labels outside this V1 flow need a separate review.
- **Paused validation (D-4).** The ValidatorTab banner says which fields to correct (`pausedValidationActionText`) when corrections can release the document. Otherwise it says to reprocess, supersede or remove the document, and that a correction alone does not release it.
- **Retirement controls actually offered.** "Mark Superseded" / "Mark Active" (Document precedence) and "Remove from project" (document page). The product has no "archive document" or "reference-only" control, although the API and harness can set those statuses. Guidance and hold text name only the offered controls (85c45ec, c46224a).
- **Finding return.** Evidence URLs carry `findingId`; the document route now returns to that selected finding in Validator.
- **Ask.** Partial-document human corrections are labelled as operator corrections. Ask directs billing comparison questions to the current Validator without claiming that the accepted human correction is unavailable.
- **Unverified.** Authenticated rendered layout and scenario A/B action results (R-7).
