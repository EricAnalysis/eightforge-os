# Gate 3 — Validator rate-schedule state from rate-row authority (2026-11-17)

Baseline: `48e16a1` (tree `74ac5b3b`). Local only: nothing is pushed, merged, deployed or activated.

## Problem

Under guarded serving, the Validator decided whether a rate-based contract has a rate schedule from:

- **(a)** a served `rate_schedule_present` fact;
- **(b)** the contract-analysis **blob** flag `pricing_model.rate_schedule_present`;
- **(c)** any rate schedule item, including quarantined (authored-unverified) ones.

Its follow-on rules also read heuristic inputs:

- the row count from rate count facts or quarantined items;
- pages from `rate_section_pages` / `rate_schedule_pages` (a P-D diagnostic since `48e16a1`);
- units from `rate_units_detected` (also a diagnostic).

Two consequences:

- **False presence.** A schedule with no verified row could count as present, and the presence-gated rules
  then ran on it.
- **Collapsed states.** Every non-present state was reported as `actual: missing`. That includes partial
  and review-required schedules (P-A violation).

## Design

### A projection of the governed reader contract (not a second authority engine)

`governedRateScheduleAuthority` (`lib/validator/guardedContractRateRows.ts`) reads only:

- each `GuardedContractRateRowRead` (the reader's status and per-row verdicts);
- the pricing gate's own outcome: which items are priceable, and how many consumer rows it withheld.

It decides nothing the reader and the gate have not already decided; it names the state.

| State | Projection | `FINANCIAL_RATE_BASED_SCHEDULE_REQUIRED` |
|---|---|---|
| `governing` | a priceable item exists: verified by a complete generation, or human-reviewed (P-B); quarantined items never count | no finding |
| `verified_incomplete` | a verified row in a generation that is not complete. **Post Disaster:** 13 verified hourly rows, 2 unresolved subtotal rows | critical, `actual: verified_rows_schedule_incomplete` |
| `review_required` | rate rows exist (candidates, or rows the gate withheld), none verified. **Goodlettsville** OCR rows | critical, `actual: rate_rows_review_required` |
| `unknown` | no known rate row, and some rate document is unread, nonserving, or has an **empty inventory**. An empty inventory is not evidence of absence (P-A) | critical, `actual: rate_authority_unknown` |
| `missing` | evidence-qualified absence: the project has no rate-source document at all | critical, `actual: missing` |

Each state has its own operator note. Every non-governing state is still a blocker, so the project is never
clean, and a withheld row keeps its own `FINANCIAL_AUTHORED_RATE_ROW_UNVERIFIED` finding.

### Every rate-presence input under guarded serving

The guarded values are computed by `governedRateScheduleLookups`. The legacy expressions are unchanged and
are overridden only when `guardedRateRowsOnly` is set.

| Lookup | Guarded value | Rule(s) affected |
|---|---|---|
| `rateSchedulePresent` | `true` only when `governing`, else `null` | SCHEDULE_REQUIRED and every presence-gated rule |
| `rateSchedulePresentFact` | `null`: a served presence fact never overrides the authority | evidence |
| `rateRowCount` / `rateRowCountFact` | priceable (non-quarantined) item count when governing, else `null` / `null` | ROWS_REQUIRED, UPLOAD_GUIDANCE_HINT_MISMATCH |
| `rateSchedulePagesDisplay` / `rateSchedulePagesFact` | source-qualified references (see below) / `null`: no heuristic or fact page | PAGES_REQUIRED |
| `governedRatePages` (new) | `{documentId, page, rowId, basis, generationId, assertionId}` per verified row of a complete generation, and per human-reviewed priceable item | PAGES_REQUIRED (evidence) |
| `rateUnitsDetected` / `rateUnitsDetectedFact` | unit types of the priceable items when governing, else `[]` / `null` | UNIT_COVERAGE_INCOMPLETE |
| `hasRateScheduleFacts` | `governing` | none (diagnostic) |
| `rateScheduleAuthority` (new) | the state | SCHEDULE_REQUIRED `actual` and note; `CROSS_DOCUMENT_CONTRACT_RATE_EXISTS` `actual` |

Source-qualified pages are displayed as `p.<page> (<documentId> / <rowId>)`. They come from:

- verified rows served by a complete generation (with the generation id);
- human-reviewed priceable items (with the assertion id).

### Downstream rules audited (`rateBasedContractValidation.ts`, `crossDocumentRateVerification.ts`, `contractInvoiceReconciliation.ts`)

- **SCHEDULE_REQUIRED:** as in the state table above.
- **ROWS_REQUIRED and PAGES_REQUIRED:** gated on presence (`governing` only). They use the priceable count
  and the governed pages.
- **UPLOAD_GUIDANCE_HINT_MISMATCH:** needs `rateRowCount === 0`, which is never the case under guarded
  serving. Absent and unverified rows are reported by SCHEDULE_REQUIRED and the withheld-row findings, not
  as "0 extracted".
- **PRICING_APPLICABILITY_UNCLEAR:** still reads the analysis-blob `pricing_applicability` field. It is
  gated on `governing` and can only add a finding; it cannot create presence. Left as is.
- **UNIT_COVERAGE_INCOMPLETE:** the invoice-line path uses the governed schedule items. The no-invoice
  path now uses the priceable items' units, not the heuristic list.
- **ACTIVATION_GATE_UNRESOLVED:** reads analysis activation and execution fields. It is gated on
  `governing`.
- **CROSS_DOCUMENT_CONTRACT_RATE_EXISTS:** under guarded serving, "Rate schedule exists but requires review
  before approval" now follows the state (`verified_incomplete` / `review_required`) instead of a row count.
- **Contract–invoice reconciliation** evidence uses `rateScheduleFacts`: served A2 facts (verified typed
  lists), not blob data. Unchanged.

### Preserved

- **Legacy (flag off) is byte-identical:** the legacy expressions in `buildFactLookups` are unchanged
  (the diff against HEAD is additions only), and no guarded fields are emitted.
- **Human corrections:** human-reviewed rows are priceable and carry their assertion page.
- **Pricing and source identity:** complete-only pricing eligibility (the gate is unchanged), A1/A2 source
  identity, and duplicate-source collapsing.

## Evidence

- **`lib/validator/governedRateScheduleAuthority.test.ts`** (7 tests), through the public source-snapshot
  boundary (`deriveValidatorSourceSnapshot` → `buildValidatorInputFromSourceSnapshot` →
  `executeProjectValidation`; no export added for tests). Every run asserts that **no rule pack failed**,
  so no assertion can pass vacuously.
  - **Helper:** each state is distinct, an empty inventory is `unknown`, `missing` means no rate document,
    and page references (verified row and human-reviewed) are exact.
  - **Legacy:** the blob presence stands and no state is projected.
  - **Governing:** present; count 1; units `Cubic Yard`; pages `p.2 (aaaa-price-sheet / structural_table:…)`.
    No SCHEDULE_REQUIRED or PAGES_REQUIRED finding; ROWS_REQUIRED fires with the governed count `"1"`.
  - **Post Disaster shape:** `verified_incomplete`, not present (although the blob claims it), count and
    pages and units null/empty. SCHEDULE_REQUIRED `verified_rows_schedule_incomplete` (critical); no
    ROWS/PAGES finding; the withheld-row finding is present.
  - **Goodlettsville shape:** `review_required`, with SCHEDULE_REQUIRED `rate_rows_review_required` and the
    same conditions.
  - **Unread authority with no known row:** `unknown`, `rate_authority_unknown`.
- **`rateBasedContractValidation.test.ts`:** the four non-governing `actual` values (all critical) and no
  finding for `governing`. 13 tests.
- **Regression:** Validator + canonical + `projectFacts` + truth engine: 87 files, 1,099 of 1,100 passed.
  The one failure is a 5-second timeout in `documentReferences.test.ts`, which passes 7/7 alone.
- **`tsc --noEmit`:** clean.
- **PostgREST 14.7 end to end:** `bash scripts/qualify-gate3-contract-rate-rows.sh`, fresh replay of the
  180 migrations in this commit, run alone with ~1.6 GB host memory available.
  - Existing suites (authoritative / hold / shadow): 10 + 2 + 2 passed.
  - P-C reader: 3 + 1 + 1 passed.
  - The real reader output for the partial (Post Disaster-shaped) document projects to
    `verified_incomplete`; the complete document projects to `governing`, with source-qualified page-3
    references bound to its generation id.
  - Log: `logs/postgrest-e2e.out`; exit 0; no disposable resources left behind.
  - **Log provenance.** The first passing run's log was overwritten before `65cca18` was committed: an
    orphaned wait loop started a duplicate run, which was then killed and its resources removed. So
    `65cca18` holds only that run's first line. The committed log is a single rerun on the same tree
    (`HEAD 65cca18`, 180 migrations, 15:09), with the same results: 10 + 2 + 2 and 3 + 1 + 1.

## Remaining blob reads under guarded serving (not changed)

- **`contractCeilingType`.** It falls back to `analysis.pricing_model.contract_ceiling_type` when no served
  fact exists.
  - It cannot simply be removed: an unknown ceiling type would skip the rate-based rules entirely, a clean
    result by absence.
  - The fix is a governed ceiling-type fact plus a finding when the type is unverified, as its own reviewed
    change.
- **`pricing_applicability`, activation and execution fields.** These are read from the analysis by rules
  that run only on a governing schedule.
