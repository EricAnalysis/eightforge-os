# Golden / Williamson County: full-chain qualification (2026-11-21)

**Result:** `QUALIFIED_ON_COMPLETE_EXPORT_WITH_BLOCKERS`.

- **Qualified:** the complete transaction population, as preserved and reconciled through the production extraction path, after a crash was found and fixed.
- **Not qualified:**
  - the pinned authoritative full-chain gate, because its workbook is absent;
  - Golden contract pricing in governed mode, because it is fail-closed without an operator pricing page range (pre-existing);
  - invoice 2026-007, because its PDF is absent.

Golden stays a project separate from Goodlettsville.

## Sources and identity

| Source | File | sha256 | Status |
|---|---|---|---|
| Contract and price sheet | `Williamson Co TN Fern 0126_…Contract and Price Sheet_1.pdf` | `922161a5…1e8f` | manifest-pinned; present |
| Invoice 2026-002 | `…ROW and LH .xlsx - 2026-002_01INV_InvoiceCover.pdf` | `af399fea…3282` | manifest-pinned; present |
| Invoice 2026-003 | `…thru 3.4.26.xlsx - 2026-003_01INV_InvoiceCover.pdf` | `a530233b…55c0` | manifest-pinned; present |
| Complete export (owner-supplied) | `ticket_query_20261118_191925.xlsx` | `958cbb2bd3a5e73205304e09385c1f527b2fc162181eb882080cc7a9093ac5f7` | present; **not** the manifest's file |
| Authoritative fixture export | `ticket_query_20260404_191302.xlsx` | `86cb49a0…516e` (manifest) | **absent** from every searched local corpus |
| Invoice 2026-007 | — | — | **absent** (rows exist in the export) |

The complete export was not substituted into the pinned gate. Its relationship to the pinned fixture was instead **proved from the data** (G5 below): the export minus the 170 invoice 2026-007 rows reproduces every pinned authoritative rollup exactly.

## Defect found and fixed

Production extraction of the complete export crashed with `RangeError: Maximum call stack size exceeded` in `lib/extraction/xlsx/buildSpreadsheetEvidence.ts`.

- **Cause:** per-cell evidence, one object per record per mapped field, was appended with `push(...spread)`. Golden's 5,233 rows × 89 columns exceed V8's argument limit; Neenah's 4,061 rows did not.
- **Fix (`16f33e7`):** append in a loop. The objects and their order are identical.
- **Regression test:** a synthetic 8,000-row export (184k cells). It fails with the `RangeError` before the fix and passes after.

Before the fix, **no complete Golden export could be extracted at all**.

## Qualification (`scripts/evaluation/golden/qualify-golden-complete-export.ts`, production path, run twice)

| Check | Expected (from the source) | Actual | Result |
|---|---|---|---|
| G1 workbook identity | sha256 `958cbb2b…` | match | PASS |
| G2 every row survives | 5,233 data rows, no row limit | 5,233 records | PASS |
| G2 unique source rows | 5,233 | 5,233 | PASS |
| G2 tickets not collapsed | 2,558 distinct ticket numbers (tickets recur across rate codes) | 2,558 | PASS |
| G2 exact duplicate source row | ticket `330077-2664-53159` appears twice (void, $0, identical cells) | 2 records, 2 source rows | PASS (row grain kept; ticket-grain quantities count it once: CYD 0) |
| G3 eligibility as written | Eligible 5,150 · In Scope 77 · Void 4 · Out of Scope 2 | identical per record | PASS. The rollup's closed mapping counts Eligible + In Scope as eligible (5,227) and Void + Out of Scope as ineligible (6). |
| G3 uninvoiced kept | 283 | 283 | PASS |
| G4 workbook invoice totals | 2026-002 $534,757.10 · 2026-003 $280,802.25 · 2026-007 $60,120.50 | identical | PASS |
| G4 invoice 2026-002 PDF | equals the workbook | extracted total $534,757.10, number `2026-002` | PASS |
| G4 invoice 2026-003 PDF | equals the workbook | extracted total $280,802.25, number `2026-003` | PASS |
| G4 invoice 2026-007 PDF | — | source unavailable | BLOCKED |
| G5 lineage to the pinned fixture | manifest rollups | see below | PASS |
| G6 repeatability | byte-identical second extraction | records `0fc6980d…015e`, rollups `85471057…9a89`, identical | PASS |

### G5 lineage: the complete export without invoice 2026-007

| Rollup | Manifest (authoritative, 2026-04-04 export) | Derived from the complete export |
|---|---:|---:|
| Rows | 5,063 | 5,063 |
| Extended cost | $815,559.35 | $815,559.35 |
| Transaction quantity | 216,610 | 216,610 |
| Tickets | 2,388 | 2,388 |
| Uninvoiced rows | 283 | 283 |
| Ticket-grain CYD | 74,617 | 74,617 (void and out-of-scope tickets excluded) |

Including out-of-scope tickets, the ticket-grain CYD is 74,737. The 120 CY difference is exactly the 2 out-of-scope tickets, so the manifest's definition excludes them. The production normalizer agrees: on the full export it gives 90,639, which is 90,759 − 120.

### Complete-population production rollups

- 2,558 tickets.
- Extended cost $875,679.85 (= $534,757.10 + $280,802.25 + $60,120.50).
- Transaction quantity 232,632.
- Ticket-grain CYD 90,639.
- 283 uninvoiced lines.
- Invoices 2026-002, 2026-003 and 2026-007.

The export also carries 6 columns that the 2026-04-04 export lacks: Disaster Number, ROE/APN, Project Specific Detail, DMS Load Origin Site, Processing Status, Transaction Contractor.

## Existing gates

| Gate | Command | Result |
|---|---|---|
| Authority cutover acceptance (Golden) | `vitest run lib/canonical/authority/authorityCutoverAcceptanceGate.test.ts` | 22/22 PASS |
| Full-chain real-fixture parity (pinned) | `GOLDEN_CORPUS_ROOT=<Golden> RUN_GOLDEN_REAL_FIXTURE_TESTS=1 vitest run lib/evaluation/canonicalGoldenFullChainRealFixtureParity.test.ts` | **SKIPPED: the required artifact `ticket_query_20260404_191302.xlsx` is absent** |
| Pricing real-fixture parity | same root | Goodlettsville, TDOT and MDOT PASS; **Golden FAIL** ("authored-correction row 6.9 must survive assembly"). Identical on the D1 baseline `4855e85`. |

### The pricing-parity failure (pre-existing, investigated)

The production pipeline produces **0** rate-schedule rows for **every** fixture:

| Fixture | Source tables | Production rate rows |
|---|---:|---:|
| Golden | 57 | 0 |
| Goodlettsville | 6 | 0 |
| TDOT | 13 | 0 |
| MDOT | 366 | 0 |

- The reference route without the pdf tables still yields 39 Golden rows.
- **Cause:** since `eead5c0` and `9c3c027` (2026-08-13), pricing scope is fail-closed (`lib/contracts/pricingSourceScope.ts`). Without an operator-confirmed page range, machine-detected pages are only `provisional`, never canonical-eligible.
- The parity test (`bf51956`, 2026-08-02) predates that rule and runs without guidance. Its Golden assertions therefore fail, and the other three fixtures pass **vacuously**.
- This is correct withholding pending an operator decision, not a regression. The test's inputs were not changed and no page range was invented.
- **Needed:** an operator-confirmed Golden pricing page range (`contract_upload_guidance`), then the parity test supplied with that same guidance.

## Remaining blockers

1. The pinned authoritative workbook `ticket_query_20260404_191302.xlsx` (`86cb49a0…`). Alternatively, an owner decision to register the complete export in the manifest, with the G5 lineage as its basis.
2. The invoice 2026-007 PDF.
3. A Golden pricing page range from the operator, so governed Golden pricing (and the parity test) can run.
