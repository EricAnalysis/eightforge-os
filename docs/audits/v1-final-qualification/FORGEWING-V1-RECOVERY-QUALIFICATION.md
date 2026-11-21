# Forgewing V1 recovery qualification (2026-11-21)

**Result:** `QUALIFIED_OFFLINE; LIVE_RECOVERY_BLOCKED`. No provider call was made, and no Forgewing switch, entitlement, data policy, budget or persistent row was changed.

This extends `docs/audits/v1-integration-2026-11-20/FORGEWING-RECOVERY-BOUNDARY.md` with Golden and Goodlettsville.

## What exists, verified in code and tests at this candidate

| Capability | Verified by | State |
|---|---|---|
| Recovery V2 proposal → persistence → review → confirmation (Phases 12–15) | SQL `verify-phase12-recovery-review.sql` and `verify-phase13-recovery-v2.sql` PASS (2026-11-20, 186 migrations); `recoveryReviewBoundaries.test.ts` 33/33 | Built and gated off. A confirmation narrows an abstention and never overwrites. |
| Review boundaries | `recoveryReviewBoundaries.test.ts` | The browser cannot supply confirmed observations; canonical and validator paths are unaware of recovery; no "regenerate proposal" control exists. |
| Relationship proposals plus human review | `verify-forgewing-relationship-proposals.sql` PASS | Built |
| Budgets, gates, telemetry | `verify-forgewing-gates.sql`, `…shadow-recovery-budgets.sql`, `…provider-telemetry.sql` PASS | Built; caps default to 0 |
| Value reading | `verify-forgewing-value-reading*.sql` | **Fixture pre-dates A1**: fails identically on `4855e85` ("blob extraction mutation requires atomic authority publication") |
| Region-bound human fact assertions (the operator path) | `verify-region-bound-human-fact-assertions.sql` | **Fixture pre-dates A1**: fails identically on `4855e85` |
| Live recovery run | — | **BLOCKED.** Needs a provider call. Local credential access was denied to this session, and the run would send customer documents through a path not qualified for this use. |

## Scenario classification (source-backed)

| Project | Item | Current outcome | Class | Evidence | Suggested recovery | Remaining requirement |
|---|---|---|---|---|---|---|
| Golden | Contract pricing (57 tables) | 0 canonical rate rows | **Correctly withheld (scope)**, recoverable | Fail-closed pricing scope; no operator page range; the reference route reads 39 rows | Operator records the pricing page range in `contract_upload_guidance`, then re-run | Operator decision; A2 `contract_rate_rows` verification |
| Golden | Invoices 2026-002/003 ↔ transactions | Totals equal to the cent ($534,757.10 / $280,802.25) | **Supported relationship** | Invoice number on the PDF equals `Invoice #` on 2,061 and 2,719 workbook rows | — | — |
| Golden | Invoice 2026-007 | 170 rows, $60,120.50, no PDF | **Missing source document** | Export only | Upload the invoice PDF | The source |
| Golden | Contract dates and parties | Withheld (D1) | **Correctly withheld** | Cohort: `claim_role_unproven` | Labelled re-extraction or operator assertion | D1 proof |
| Goodlettsville | Price-sheet rates (5) | `rate_review_required`; 0 served | **Evidence-verification failure (review required)** | Candidate rates $27, $5, … read from p2 t3 | Operator review of each candidate row | A2 verification after review |
| Goodlettsville | Duplicate price-sheet upload | 2 copies, same source, separate authority | **Correctly handled** | `DUPLICATE_UPLOADS_ONE_SOURCE` | Propose `duplicate_of` | Operator decision |
| Neenah | Contract NTE | $150,000 verified | Verified | Located, bound proof | — | — |
| Neenah | Email $1.5 M ceiling | Non-canonical observation | **Missing source document** (formal amendment) | `email_observations_v1`: proposal at depth 3, acceptance at depth 2, formal instrument pending | Request the executed amendment or change order | Operator authority decision |
| Neenah | Invoices vs ceiling | $1,805,288.25 vs $150,000 signed / $1.5 M emailed | **Unresolved authority question** (not a billing finding) | A2 totals | Present to the operator; no automatic conclusion | The amendment evidence above |
| Neenah | Premonitoring 12,852 CY | 3 uninvoiced 1Z rows, $0 | **Correctly preserved** | Production rollups | — | — |
| Neenah | Exhibit A rates | `rate_table` empty | **Extraction failure** (OCR-degraded scan) | "CY 57.95" for $7.95; the workbook rate 528,706.80 / 66,504 = 7.95 | Region-bound operator assertion on p18 | Operator confirmation |
| Lee | `nte_amount` $10,000 | Withheld by the NTE role rule | **Correctly withheld** (statutory penalty) | NR2 control and cohort | — | — |

## Rates

| Measure | Value |
|---|---|
| Unsupported authoritative promotions | **0** (no recovery write path was exercised; every change this session is withhold-only) |
| False promotions | **0** |
| Correctly detected failures (offline classification) | 12 of 12 listed items have a source-backed class |
| Missed failures | Unknown without a live run. The Golden "0 production rate rows" is the item most likely to be missed by an operator, because the other three parity fixtures passed vacuously. |
| False positives / live repeatability | Not measurable: no model run |

## Remaining limitations

- Recovery is model-gated only; no provider-free diagnostic exists.
- Two operator-path SQL fixtures (value reading, region-bound assertions) pre-date A1 and need re-fixturing before the operator assertion path can be re-qualified in a database.
- Email observations are not yet linked to the relationship-proposal queue (deferred in EML V1).
