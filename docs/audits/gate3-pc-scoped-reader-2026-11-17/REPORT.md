# Gate 3 — P-C governed scoped fact reader (2026-11-17)

Baseline: `fa78c8a` (tree `4bf01454`), verified clean before work began. Local only: nothing is pushed,
merged, deployed or activated, and no production database is touched.

**Verdict: `GATE_3_P_C_READER_WITH_BLOCKERS`.** The reader, its fact eligibility, the four separate
completeness levels and the staged consumer integration are qualified on disposable PostgreSQL and
PostgREST. The open items are listed under "Remaining limitations": the production build could not run in
this worktree, the Overview has not been checked in a browser, and Validator/Ask stay complete-only by
design.

## 1. Prerequisite defect found and fixed: party-name proofs did not prove a name

The first real-document run of the scoped reader exposed values that the claim proofs had "verified" but
that are not names:

- **Post Disaster:**
  - `vendor_name` and `contractor_name` = "crews", from "contractor crews".
  - `owner_name` = "of Bentonville", from "City of Bentonville".
- **MVSU:** `vendor_name` = "anticipates utilizing one haul-out trucks to transport…".

The `party_name` and `contract_party_name` transforms replay the extractor's capture and cleaning. That
proves where the text sits, not that it is a name. Before P-C these values were never served because
their generations never completed. A complete generation would have served them as governing facts, so
this is a verifier defect, not only a P-C concern.

**Fix.** Migration `20261117150000_gate3_party_name_proper_form.sql`:

- **What it adds.** Every party-name proof (`party_name`, `contract_party_name`, `invoice_party_name`) now
  also requires the proven value to have proper-name form:
  - the first word starts with an uppercase letter or a digit;
  - every word is capitalised, a lowercase name connector (of, and, the, …), or punctuation only.
- **What it cannot do.** It can only withhold a proof, never create one.
- **How it is applied.** The existing dispatcher is renamed and wrapped, the same pattern as
  `20261116134000`.

| Document | Before | After |
|---|---|---|
| Post Disaster | three wrong names verified | withheld as `claim_span_invalid` |
| MVSU | two wrong names verified | withheld as `claim_span_invalid` (the generation is now `pending_evidence_review`; its rates stay complete) |
| Real invoice names (e.g. "Aftermath Disaster Recovery, Inc.") | verified | still verified |

## 2. Governed reader contract

| Reader | Returns |
|---|---|
| `read_a2_scoped_document_facts(org, document)` | one state row, plus fact rows |
| `read_a2_scoped_project_facts(org, project)` | every live project document in **one snapshot** |
| `read_a2_scoped_contract_rate_rows(org, document)` | rate rows with `row_scope` and `schedule_authority` |

All three readers are `SECURITY DEFINER`, granted to `service_role` only, and do no writes. Each **wraps**
the existing guarded reader (`read_a2_current_document_facts` or `read_a2_current_contract_rate_rows`), so
one state machine still decides every authority question:

- shadow, uninitialized and pending states;
- stale publications and stale scope;
- failed and superseded attempts;
- tenancy.

No second fact assembler was built.

The TypeScript side has three parts:

- **Contract** (`lib/canonical/governedFacts.ts`): interprets the rows and fails loudly on any
  inconsistency. Covered cases:
  - mixed states within a document;
  - a withheld row carrying a value;
  - two served facts for one field;
  - a fact outside its scope;
  - a duplicate document serving a fact;
  - a missing state row.
- **Server readers** (`lib/server/governedScopedFactRead.ts`): `readScopedProjectFacts`,
  `readScopedContractRateRows` and `readGovernedProjectAuthority`.
- **Route** `GET /api/projects/[id]/governed-facts`: returns `mode: 'legacy'` unless
  `EIGHTFORGE_A2_GUARDED_SERVING_ENABLED` is on.

## 3. Fact-level eligibility rules

A fact is served only when the database says so. The three serving scopes are:

| Scope | When | Value |
|---|---|---|
| `governing` | the current generation is `complete` (the activated `document_extractions` row) | yes |
| `verified_scoped` | the current generation is `evidence_qualified_partial` and the candidate's verdict is `verified` | yes, from the candidate ledger |
| `withheld` | any other candidate of the current partial or unproven generation | **no**: key, verdict and reason only |

A served fact is replaced with `duplicate_source` when the document's current publication repeats the
source bytes of an earlier project document, ordered by `(created_at, id)`. It contributes nothing.

What makes a fact eligible:

- **Current generation only.** Only the generation pinned by the guarded reader is read: the latest
  attempt on the current, consistent A1 publication.
- **Never served.** Superseded, failed and stale generations, and any non-authoritative mode.
- **Tenancy.** Organization and project are both enforced, and deleted documents are excluded.
- **Human corrections (P-B).** `overlayHumanCorrections` applies the newest active
  `document_fact_overrides` row over whatever the machine record says, including a withheld field. The
  machine state is reported underneath, and coverage is unchanged.

## 4. Inventory and completeness rules (four separate levels)

| Level | Values | Rule |
|---|---|---|
| Fact verification | `governing` / `verified_scoped` / `withheld` | as above |
| Document coverage | `complete` / `partial` / `unproven` / `nonserving` | from the generation status |
| Inventory | `complete` / `incomplete` / `empty` / `unknown` | an empty inventory is `empty`, **never** coverage |
| Project | `complete` / `incomplete` / `nonserving` | see below |

A project is `complete` only when all of these hold:

- it has at least one contributing (non-duplicate) document;
- every contributing document is `complete`;
- every required source family is present.

Otherwise it is `incomplete`, with sorted reasons such as:

- `document_partial:<id>`
- `document_unproven:<id>:empty_inventory`
- `document_nonserving:<id>:<status>`
- `required_source_missing:<family>`
- `no_documents`

A read failure, a missing project or shadow mode makes it `nonserving`. A verified fact never upgrades
completeness, and an absent fact never becomes a negative.

**Rates.**

- **Visible rows.** `verified_scoped` rows of a partial generation are visible with their rate.
  `review_required` rows always carry `rate: null`.
- **Governing schedule.** A schedule governs only when its generation is complete.
- **Project authority.** The project is `governing` only when **every** pricing document's schedule is
  complete. Pricing documents are the caller-named ones (contract and rate-sheet documents) plus any
  document with a rate generation.
- **Validator, billing and pricing.** These are unchanged: they still read the complete-only
  `read_a2_current_contract_rate_rows`.

## 5. Consumer integration (staged)

1. **`lib/projectFacts.ts`**: new optional `governedAuthority` input.
   - The `rate_schedule` truth row comes from governed rate authority, not from the analysis blob's
     `rate_schedule_rows.length` or `rate_row_count`.
   - Possible values:
     - "Governing rate schedule verified (N rows)."
     - "Rate schedule incomplete: V of T rows individually verified, R require review. Not a governing schedule."
     - "No verified rate schedule." This is *not* "Missing".
     - "Rate authority unavailable."
   - A new `evidence_coverage` validation row appears only under governed authority.
   - Without the input, legacy output is byte-identical; the 32 existing `projectFacts` tests pass.
2. **`components/projects/ProjectOverview.tsx`** reads the route through `useGovernedProjectAuthority`.
   - Legacy mode returns `null`, so nothing changes.
   - A failed governed read shows "unavailable" rows, never the blob claim.
3. **`lib/server/truthEngine.ts` `loadContractFactHints`** previously failed the whole contract query when
   any contract document was partial.
   - It now uses verified scoped facts from one project snapshot.
   - Duplicates contribute nothing, and an unreadable project leaves the hint unknown.
4. **Unchanged on purpose** (they need complete authority):
   - Validator fact and rate reads (`readGuardedA2DocumentFacts`, `readGuardedContractRateRows`);
   - `documentExtractions.ts`;
   - Ask retrieval.

## 6. Real-document results (application path, disposable PostgreSQL, 179 migrations)

**Post Disaster** (2 uploads of one source):
- Facts: `contract_date` is `verified_scoped`; the three wrong names are withheld (`claim_span_invalid`).
- Rates: 13 hourly rows are `verified_scoped` with their rates (e.g. Bucket Trucks $36.26, ADMS $3.00),
  and 2 subtotal rows are `review_required`. The schedule is **`incomplete`** and not governing.
- Upload 2 is `duplicate_source`.
- Rate completeness was not weakened; the subtotal limitation remains an unresolved rate-serving issue.

**MVSU Exhibit A:**
- Rates: **complete**, 3 governing rows ($125/Hour twice, $110). Facts: none served after the name fix.

**Goodlettsville** (2 uploads):
- Rates: 5 `review_required` OCR rows, no rate served, schedule `incomplete`.
- Facts: the inventory is `empty`, so coverage is `unproven`. Upload 2 is a duplicate.

**Six invoices:** coverage is `partial` on every one, and no invoice is shown as fully verified.

- **Verified on all six:** total and invoice number.
- **Withheld on all six:** `current_amount_due` (`amount_due_not_explicit`) and `line_item_count`
  (`claim_derived_value_unsupported`).
- **Golden (2026-002, 2026-003):** also subtotal, vendor and period end.
- **Goodlettsville and TDOT:** also invoice date.

Legacy invoice outputs are unchanged.

Logs: `logs/real-document-qualification.out`. Inputs: `qualification/`.

## 7. Negative controls

| # | Control | Evidence |
|---|---|---|
| 1 | Verified fact in a partial generation | SQL PC1; PostgREST (invoice total, number, date) |
| 2 | Withheld fact in the same generation | SQL PC2 (no value columns); PostgREST `line_item_count` |
| 3 | Entirely unproven document | SQL PC3; MVSU after the name fix |
| 4 | Missing required source | unit test; PostgREST `required_source_missing:contract`; the route always requires a contract |
| 5 | Empty candidate inventory | SQL PC5 (`empty`, `unproven`); Goodlettsville |
| 6 | Stale publication | SQL PC6 |
| 7 | Superseded generation | SQL PC7 |
| 8 | Failed generation | SQL PC8 |
| 9 | Processing Hold | PostgREST hold phase: new publication refused, served reads unchanged |
| 10 | Duplicate source contribution | SQL PC10; PostgREST doc 18; Post Disaster and Goodlettsville upload 2 |
| 11 | Operator correction precedence | unit tests; PostgREST (correction on a withheld amount due) |
| 12 | Partial rate schedule | unit test; PostgREST project 302; Post Disaster |
| 13 | Explicitly withheld OCR rate | unit test; Goodlettsville (`review_required`, rate null) |
| 14 | Cross-project / cross-tenant | SQL PC14 (also non-service and deleted documents); PostgREST |
| 15 | Project completeness reporting | SQL PC15; unit tests; PostgREST |

**Modes:**
- **Authoritative:** all of the above.
- **Shadow:** SQL `PC_SHADOW` and the PostgREST shadow phase; nothing is served and the project is
  `nonserving`.
- **Legacy (flag off):** the route returns `legacy` and `projectFacts` is unchanged.

**Party names:** SQL PC16 checks the proper-name vectors.

## 8. Gates run

- **SQL suites** (PG17, 179 migrations), 9 suites and 105 checks:
  - P-C 14, claim spans 13, invoice 3, native tables 7, rate rows 13;
  - legacy backfill 20, shadow 15, P1–P3 13, claim binding 7.
- **Codex verifier:** 47 PASS, plus the one pre-existing FLAG-OFF finding.
- **PostgREST 14.7 end to end**, through the production client:
  - existing suites: 10 + 2 + 2;
  - P-C: 3 + 1 + 1 (authoritative, hold, shadow).
- **Real-document qualification:** 9 files, rate expectations unchanged.
- **`tsc --noEmit`:** clean.
- **vitest:** the focused set (canonical, `projectFacts`, Validator, server, Ask, claim evidence, invoices,
  Golden contract/full-chain/row drift, `projectOverview`, project components) passed 2,844 of 2,845.
  - The one failure, a 60 s timeout in `projectTruthPublicationDomain` (5,063 transactions), happened
    while Docker was loading the machine. It passes alone: 6/6.
  - The new unit tests (23 + 6) and the truth-engine tests pass.

## 9. Remaining limitations

- **Build not verifiable in this worktree.**
  - Turbopack rejects the symlinked `node_modules`, which points to another worktree.
  - `next build --webpack` fails on a pre-existing pdfjs worker import in unrelated files.
  - `tsc` is clean. A build in a checkout with real `node_modules` is still owed.
- **The Overview has not been checked in a browser.** Governed mode needs the server flag and a populated
  database.
- **Validator, Ask and `documentExtractions` remain complete-only.** Moving any of them to scoped facts
  needs its own decision. For pricing and validation they must stay fenced.
- **Required-source families are partly wired.** Only "contract" is passed by the route. The
  phase-dependent families (invoice, tickets) stay in the Validator's rules.
- **Proper-name form is a necessary check, not a sufficient one.** A capitalised non-name (e.g.
  "Contractor Crews" in a heading) would still pass. Semantic party resolution is future work.
- **Spreadsheet contribution identities (A2-S2) are not part of this reader.** That is the A2-S2 step.
- **Post Disaster subtotal rows.** The schedule stays incomplete; the aggregate-row negative is not
  implemented.

## 10. Independent Codex review targets

1. **Do the wrappers actually reuse the guarded readers?** Check that the scoped readers inherit every
   nonserving state of the two guarded readers. Pay particular attention to `scope_stale` and the rate
   reader's `ORDER BY (status = 'complete') DESC`.
2. **Duplicate-source rule:** the primary by `(created_at, id)`, for documents whose publication is stale
   or nonserving.
3. **Withheld rows leak no value**, in SQL or in TypeScript.
4. **`summarizeGovernedRateAuthority` requires all schedules complete.** Check the pricing-document set in
   `readGovernedProjectAuthority` (a named document missing from the project read).
5. **The `a2_proper_party_name` form check:** false refusals on real names, and whether the rename and wrap
   are safe for the claim-binding trigger and `a2_record_candidates`.
6. **The `projectFacts` legacy path is byte-identical** when `governedAuthority` is absent.
7. **The truth engine's hint read** under guarded serving.
