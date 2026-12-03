# Gate 3 — Existing-project cohort qualification (2026-11-18)

**Disposition: `GATE_3_COHORT_QUALIFIED_WITH_BLOCKERS`** (existing projects only; the two new cohort
projects are not configured yet, see `FOUNDER-READINESS-CHECKLIST.md`).

## Scope and source

- **Tested source:** `claude/gate3-complete` at `eeeb4e1` (tree `623c8bc5`). The only change on top is the
  runner's committed bootstrap and optional memory cap. No migration or application code changed.
- **Projects:** Golden (Williamson) and Goodlettsville, plus the available real contract and invoice corpus:
  Post Disaster, MVSU Exhibit A, the Williamson 2026-02-19 contract, the TDOT contract, the Lee contract, and
  TDOT invoices CLA-H01 and DAV-H01.
- **Not done, by founder instruction:** the new complete project and the new ongoing project. No
  production project was modified and no document was uploaded.
- **Sources:**
  - Golden and Goodlettsville were read from `Desktop\EightForgeTrainingDocsV1`. The rest of the corpus was
    read from `Desktop\EightForgeDocTrainning`.
  - Every file was hashed. Each hash matches its pin, or the hash used in earlier Gate 3 runs.
  - The tools read named copies in a scratch folder, so the source folders were only read.

## Method

1. **Generation.** `scripts/gate3/generate-document-qualification-sql.ts` ran on each real file through
   the production extractor and pipeline. The output is in `qualification/` (17 scripts) and the log is
   `logs/gen-cohort.log`.
   - Every script uses the document's real SHA-256 and byte length.
   - Each script promotes both A2 owners and reads the P-C readers back.
   - Goodlettsville, Post Disaster and MVSU carry the frozen expectations from
     `gate3-section-signals-2026-11-17`.
2. **Database run.** One disposable `postgres:17-alpine` container, capped at `--memory 1g`. The runner is
   `scripts/verify-gate3-legacy-backfill-disposable.py` with `GATE3_QUAL_MEMORY=1g`.
   - The bootstrap now comes from the committed `scripts/sql/gate3-disposable-bootstrap.sql`.
   - Replay: **PASS, 182 migrations.** All 17 scripts PASS, in 163 s (`logs/cohort-run.out`).
   - Attempt 1 failed before any database work because of a runner edit I made. It is kept in
     `logs/cohort-run.attempt1-runner-defect.out` and counts for nothing.
3. **Golden regression gates** (`logs/golden-regression-gates.out`), run in vitest with real fixtures from a
   scratch mirror of the corpus layout. Results are below.
4. **Cross-project integrity.** The SQL suites run today at `eeeb4e1` on the same 182 migrations cover it:
   - P-C reader 14 of 14;
   - spreadsheet coverage 7 of 7;
   - rate rows 13 of 13;
   - shadow isolation 15 of 15;
   - lifecycle LC1–LC7 (`gate3-active-project-lifecycle-2026-11-17/logs/gate3-lifecycle-run3.out`).

## Golden (Williamson)

| Document (sha256) | A2 normalization | Served (`verified_scoped`) | Withheld | Rates |
|---|---|---|---|---|
| Contract and Price Sheet (`922161a5`) | partial, 9 of 13 verified | vendor, contract_date, effective_date, expiration_date, termination, insurance, FEMA true, T&M true, permit true | owner_name, contractor_name, contractor_name_source, bonding (`claim_evidence_missing`) | no pricing scope (no guidance range given): `incomplete`, 0 governing |
| Invoice 2026-002 (`af399fea`) | partial, 9 of 15 | total 534,757.10, invoice number, vendor, period end and through | client, invoice date, period start (`claim_label_not_found`); amount due (`amount_due_not_explicit`); line-item count (`claim_derived_value_unsupported`) | none (not a pricing document) |
| Invoice 2026-003 (`a530233b`) | partial, 9 of 16 | total 280,802.25, invoice number, vendor, period end and through | as 2026-002, plus invoice status | none |

- **Completeness:** every document is `partial`, and the project's rate schedule is `incomplete`.
- **Pricing and billing:** nothing is eligible.
- **Transaction authority: not qualified (source missing).** The pinned workbook
  `ticket_query_20260404_191302.xlsx` (sha `86cb49a0…`, 5,063 rows) is not on this machine. It is absent
  from the new corpus folder and was not found anywhere under the user profile or `C:\Dev`.
  - The full-chain transaction parity test was **skipped**, and a skip is not a pass.
  - Not verified: source transaction identity, quantity grain, row survival, duplicate prevention, and A2-S2
    publication of the real workbook.
  - Only the in-memory row-drift diagnostic ran (6 of 6).
- **Golden pricing parity: FAIL, pre-existing.** The failure is "Golden authored-correction row 6.9 must
  survive assembly". It fails identically on `56a3906` (production main) and on `1d856df`
  (`logs/golden-pricing-parity-bisect.out`), so Gate 3 did not introduce it. TDOT, MDOT and the
  Goodlettsville pricing parity pass.
- **Legacy versus governed:** A2 candidates are taken from the same extraction payload, so by
  construction the governed reader serves a subset of the legacy values. The withheld fields show as
  "unavailable" in governed mode. This run did not do a separate field-by-field diff against the legacy
  readers.

## Goodlettsville

| Document (sha256) | Result |
|---|---|
| Price sheet (`a9a0e653`), uploaded twice | OCR `structural_table`, priced page 2: 5 candidates, all `unsupported / rate_review_required` (e.g. $27/CY, $5/CY). 0 served. Generation `pending_evidence_review`, schedule `incomplete`, review_required 5. Normalization inventory is empty, so coverage is `unproven`. Upload 2 is `duplicate_of` upload 1. The frozen expectation PASSES for both copies, and `DUPLICATE_UPLOADS_ONE_SOURCE_SEPARATE_AUTHORITY` passes. |
| Contract (`84b37ff3`), **first qualification** | partial, 4 of 11. Served: contract_date and executed_date (February 9, 2026), bonding, insurance. Withheld: vendor and contractor (`claim_span_invalid`), owner and contractor source (`claim_evidence_missing`), the three negative signals (`claim_negative_coverage_incomplete`, OCR). No rates (price sheet is a separate document). |
| Invoices GOD-H01 to H04 and T01 (H02–H04 first qualified today) | each partial, 5 of 15. Served: invoice date, total, invoice number. Totals: H01 266,516.92; H02 2,099,961.92; H03 2,880; H04 354,921.48; T01 107,989. Withheld: period fields (`claim_label_not_found`), client (`claim_value_incomplete`), vendor (`claim_value_differs_from_label`), amount due, line-item count. |
| Ticket export `Goodlettsville ticket_query_20260616_150734.xlsx` (`3d5f39d2`) | not run: no pinned expectation exists for it. |

- **OCR rates are never treated as governing.** No unsupported rate is served, the schedule is not
  falsely complete, and every row requires operator review.
- **Source coordinates:** the rows carry structural-table cell identities. The OCR rate values stay
  unverified by design.

## Rest of the real contract and invoice corpus

| Document | Result |
|---|---|
| Post Disaster (2 uploads) | 13 rates `verified_scoped`, 2 `rate_row_not_priced_by_extractor`. Schedule `incomplete` (0 governing). Upload 2 is `duplicate_source`. Expectation PASS. |
| MVSU Exhibit A | rates **complete**: 3 governing ($125, $110, $125 per hour). Expectation PASS. Facts: 3 negative signals served; names withheld. |
| Williamson 2026-02-19 contract (`82a9e493`) | same facts as the Golden contract (same contract text; served dates have the problem described below). |
| TDOT contract (`7e60675c`) | 11 of 13 verified; see confirmed defects. |
| Lee contract (`59410d60`) | 10 of 15; `expiration_date` withheld as `duplicate_field_key_conflict` (P-1). See confirmed defects. |
| TDOT invoices CLA-H01, DAV-H01 | 5 of 15 each, the same pattern as Goodlettsville (totals 97,928.16 and 73,575). |

## Confirmed product defects

### D1 — Wrong extractor values served as `verified_scoped` contract facts

These were checked against the source text in the generated payloads.

| Document | Field | Served value | What the source says |
|---|---|---|---|
| TDOT | `effective_date`, `expiration_date` | `12-3-309` | "Tenn. Code Ann. § 12-3-309": a statute citation. Rule `typed.contract.date_ordinal_2@1`, transform `verbatim`. |
| TDOT | `owner_name` | `Billing Address` | "State Agency Billing Address" |
| Lee | `owner_name` | `Board Approval Date` | a form label |
| Lee | `bonding_requirements` | "Bond” and “Formal Written Protest” must be filed…" | a bid-protest clause, not bonding requirements |
| Golden and Williamson | `effective_date`, `expiration_date` | January 24, 2026 (both) | Jan 24 is the federal emergency declaration date; the contract runs "for a period of ninety (90) days beginning on…" |
| TDOT, Goodlettsville | `insurance_requirements` | the ACA tax/penalty clause; non-renewal language | not insurance requirements |

- **Expected:** a governed fact that consumers read as `verified_scoped` should not carry a value its
  field cannot hold. That includes a non-date in a date field, and a label or address heading as a party
  name.
- **Actual:**
  - The proofs replay the extractor's rule exactly, and the database accepts them.
  - `ADR-CLAIM-PROOF.md` §4 states that a proof "does not prove semantics": the extractor rule carries the
    meaning.
  - So this is not a proof-contract violation. The proof works as written, and in these documents it
    certifies the extractor's misreads.
  - Governed and legacy return the same wrong values. Governed mode adds no protection for these fields.
- **Smallest responsible boundaries:**
  1. The typed contract date rules (`date_ordinal_N`: a positional choice of date, with no label) and the
     `verbatim` transform for date fields. The latter accepts text that is not a calendar date.
  2. The `evidence_v1` party-name rule. The proper-name check (`1cb5755`) accepts title-case labels.
  3. The keyword-anchored clause excerpts (insurance, bonding).
- **Minimal correction to recommend (founder decision; proof policy, like the label-bound invoice rule):**
  - Make positional date rules and unlabelled party-name rules ineligible for `verified`. Withhold them with
    a specific reason until they are label-bound.
  - Require date claims to parse to a calendar date in both the producer and the SQL mirror.
  - Treat clause excerpts as diagnostic until a section-bound rule exists.
  - Each change narrows `verified`; none widens it. No fix was made in this qualification.
- **Earlier evidence:** the 2026-11-17 section-signals run logged the same values
  (`gate3-section-signals-2026-11-17/logs/real-document-qualification.out`), but its report did not flag them.
- **Impact:**
  - Contract-fact authority for these field families is **not qualified**.
  - Rate-row authority is unaffected.
  - Invoice fields use label-bound proofs (`fa78c8a`), which is the protection D1 lacks. I did not
    cross-check each served invoice value against its source document in this run.

## Not defects (intentional withholding or source limits)

- **Source-evidence limitations:**
  - OCR rates are `review_required`.
  - OCR negatives are withheld for incomplete coverage.
  - Labels are missing on invoices.
- **Unsupported or derived values:** `current_amount_due` (founder decision) and `line_item_count` are
  withheld by design.
- **Incomplete coverage:** every document is `partial`, so every project is `partial` or `incomplete`. No
  project is complete, and none is shown as complete.
- **Qualification environment:** the Golden workbook is missing.

## Consumer bypass and lifecycle

- **Consumer bypass:** nothing new was exercised. These remain open from earlier reports:
  - `heuristicDecisionEngine` reads decision inputs from the extraction blob;
  - the route passes only the contract required-source family;
  - Validator and Ask readers need complete authority.
- **Lifecycle:** covered by LC1–LC7 on `eeeb4e1`.
  - New source-file upload for an existing document: **not exercised.** It needs the ongoing project or a
    founder-approved fixture.
  - Rebind liveness and A1 churn: open.

## Blockers

1. D1 must be decided and fixed before contract facts can be served as governing.
2. The Golden transaction workbook must be restored to qualify Golden transaction authority.
3. The pre-existing Golden pricing parity failure (also on main) needs its own investigation.
4. The two new cohort projects are not configured yet.
5. LEG-2, FLAG-OFF and LEG-3 are still open.

## Readiness for independent Codex review

- **Rate-row, invoice, duplicate, OCR-withholding and lifecycle behavior:** ready for review.
- **Contract facts:** not ready until D1 is decided.
- **Complete cohort:** not ready until the founder sets up the two new projects.
