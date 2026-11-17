# Gate 3 — Native PDF table semantic role integrity (2026-11-17)

Response to Codex `BLOCKED_ON_TABLE_EVIDENCE` (audit of `claude/gate3-complete` at
`12af992208fd918d9fd93d8cf7ca2b26d8f234a8`, tree `7f17217ef829ba63d30010066985f4482a0b08ad`).

## 1. Implementation baseline

The branch HEAD was exactly the audited commit (`12af992`, tree `7f17217e`); no
newer work existed. An unrelated in-progress invoice-proof change was set aside
in a local stash (`invoice-proofs-wip`) before this work began and is not part
of this change.

## 2. Root causes and corrections

| Codex finding | Root cause (confirmed) | Correction |
|---|---|---|
| Positional roles | `extractCleanStructuralRateRows` read sorted cells 0..3 as description / unit / origin / rate after a loose keyword gate | Native tables are read **by role** from a source-established column model; a native table without one is **review-only** (`column_roles_unverified`), never priced by position |
| Merged source columns | the gap splitter merged `$98.98` and staff count `1` into one cell; a centred two-line description was attached to the row above | Cells are not trusted: **tokens** are associated to rows by geometry and aligned to header columns; a token spanning two columns withholds the row |
| Header strings, not evidence | `pdf.tables` kept header strings and dropped header token ids and geometry | `PdfTable.column_model` (`pdf_table_column_model_v1`): header observations per column, multirow labels, spans; rows carry `anchor_observation_ids` and `aligned_cells` |
| "Total Amount" as a rate | v1 SQL accepted any `rate|price|cost|amount` fourth header | `table_column_roles@1`: aggregate words (total, extended, extension, amount, subtotal, sum, budget, NTE, not to exceed) are **never** a unit rate |
| SQL trusted caller structure | v1 replayed positions and header regexes | v2 SQL recomputes columns, roles, association, alignment and values from the sidecar and refuses any difference |

## 3. Files and migrations

- `lib/extraction/pdf/tableColumnRoles.ts` (new): closed role vocabulary, header unit basis, role map.
- `lib/extraction/pdf/tableColumnModel.ts` (new): header block, column model, row association, band alignment.
- `lib/extraction/pdf/extractTables.ts`: the existing detector computes the model for native money tables (additive optional fields only).
- `lib/extraction/pdf/layoutObservationEvidence.ts`: the table sidecar also materializes header tokens and all row tokens of modelled tables.
- `lib/contracts/exhibitARateTableRows.ts`: `semanticStructuralRows` in the existing structural builder; positional native rows become review candidates; rule `structural_table.semantic_roles@2/clean_text@1`.
- `lib/contracts/rateAuthority.ts`: review basis `column_roles_unverified`.
- `lib/contracts/types.ts`: `table_cell_evidence.unit_basis`.
- `lib/server/contractRateRowPublication.ts`: only v2 evidence binds; the fact carries `unit_basis`.
- `supabase/migrations/20261117120000_gate3_native_table_semantic_roles.sql`: `a2_table_column_role_v1`, `a2_table_unit_basis_v1`, `a2_table_obs`, v2 `a2_table_rate_row_reason` (v1 rule retired).
- Tests: `tableColumnRoles.test.ts`, `tableColumnModel.test.ts`, `structuralSemanticRateRows.test.ts`, `nativeTableSemanticRoles.real.test.ts` (env-gated real PDFs), updated `contractRateRowPublication.test.ts`, rewritten `scripts/sql/verify-gate3-native-table-rate-rows.sql`.

No table, constraint, RLS or reader change. No rate assembler was added.

## 4. Evidence and semantic-role contract (`structural_table.semantic_roles@2`)

A `table_priced` fact verifies only when the database, from the A1 snapshot alone:

1. **Header evidence.** Each column of `column_model` cites ≥1 header observation; every one resolves to exactly one native sidecar observation on the table's page (bbox numeric, consistent with the layout layer when present), is never a data cell of **any** table, lies above the first row within 72pt, and never starts left of the table's data. A column's observations form one horizontal overlap chain; columns do not overlap; the stored label equals the observations read top-down, left-right.
2. **Roles (never the caller's).** `table_column_roles@1` over the recomputed labels: exactly one description and one unit-rate column, no unknown label, ≤1 unit, ≤1 origin/destination; exactly one unit basis — a unit column **or** the rate header's own basis ("Hourly", "per Hour", "/Day", …), never both, never ambiguous. Aggregate and quantity columns (staff, hours, days, weeks, qty, units) are never the rate or unit.
3. **Row inventory.** Every row of the table: each cell cites observations, all resolve; each row names its anchor (first-line) observations among its own.
4. **Association.** Each observation belongs to the nearest row anchor by a 1.5× margin (beyond the outermost anchors, to that row); observations between two consecutive anchors must all go to one of them; otherwise both rows are `rate_row_association_ambiguous`.
5. **Alignment.** Each of the row's observations lies strictly between the neighbouring header spans of exactly one column (`rate_row_cell_unaligned` otherwise).
6. **Cells and values.** The fact's cells equal the recomputed role cells exactly (description, rate, unit, origin/destination; column, text, observation ids in reading order). Description / unit / origin are `clean_text@1` replays; a unit must contain a letter. The rate column holds exactly one native amount token (`$` in the token or the header), `parse_number@1` equals the fact.
7. **Completeness.** Every money row of a bound table is represented (its own candidate or a `not_priced` placeholder); unrepresented → `table_inventory_mismatch`.

Staffing policy (founder item 4): an hourly rate verifies when the source header establishes the hourly basis and steps 1–6 hold. Estimated totals sit in aggregate columns and are never rates. Nothing extends a staffing rate to other contract work: rows keep their own description and table identity.

## 5. Real-document results (application path: real artifact → extraction → pipeline → A1 → A2 → guarded reader)

| Document | Rows verified | Generation | Served | Notes |
|---|---|---|---|---|
| MVSU Exhibit A (sha `f76c4a98…`, 54,162 B) | 3/3 | `complete` | 3 | Operations Manager **$125.00 / Hour**; Data Manager $110.00; Operations Manager (Mobilization/Demobilization) **$125.00 / Hour** — its **$2,000.00** estimated total is never the rate |
| Post Disaster (sha `840b698a…`, 813,207 B), 2 uploads | 13/13 per upload | `evidence_qualified_partial` | 0 | Page 2: Debris Monitors (Bucket Trucks) **$36.26 / Hour** (total $377,104 not a rate); Automated Debris Monitoring System **$3.00 / Hour** (total $138,240 not a rate); centred "Debris Monitors (Bucket Trucks) Parks and Trails" $36.26 associated to its own row. Page 1 (grant management): 4 hourly rates. Two `Est. Subtotal` money rows are placeholders → partial → nothing served (complete-only serving) |
| Goodlettsville (sha `a9a0e653…`, 825,904 B), 2 uploads | 0 (OCR) | `pending_evidence_review` | 0 | Frozen expectation unchanged: 5 review-required rows, candidates 27 / 5 / 9.24 / 1 / 135 |

Before this change (audited commit): Post Disaster selected 3 malformed rows (rate `377104`, unit `"13"`), MVSU 1 (rate `2000`, unit `"8"`).

Expectations are frozen in `qualification/*.expect.json` and asserted by the generated SQL (`logs/real-document-qualification.out`).

## 6. Negative controls (`scripts/sql/verify-gate3-native-table-rate-rows.sql`)

Positive controls: aligned rate table (NT1, serves), reordered columns (NT2), multirow hourly staffing header (NT3).

| # | Control | Result |
|---|---|---|
| 1 | Positional guessing (header strings, no column model) | `rate_row_header_missing` |
| 2 | Missing headers | `rate_row_header_missing` |
| 3 | Ambiguous headers (unknown label; two rate columns) | `rate_row_column_roles_unverified` |
| 4 | Reordered columns | **verifies** (positive) |
| 5 | Numeric value as unit | `rate_row_text_mismatch` |
| 6 | Extended totals as rates ("Total Amount", "Extended Cost"; staffing total cited as rate) | `rate_row_column_roles_unverified` / `rate_row_cells_invalid` |
| 7 | Shifted header observations (overlapping; off-column; left of data) | `rate_row_header_unaligned` / `rate_row_cell_unaligned` |
| 8 | Cross-table header substitution | `rate_row_header_observation_invalid` |
| 9 | Missing source-token observation | `rate_row_observation_incomplete` |
| 10 | Merged token holding two semantic values | `rate_row_cell_unaligned` |
| 11 | Multirow header (positive NT3); multirow label not matching its observations | verifies / `rate_row_header_mismatch` |
| 12 | Continuation table (no header on its page) | `rate_row_header_missing` |
| 13 | Missing monetary rows | `table_inventory_mismatch`; placeholder → partial |
| 14 | Wrong unit/rate association (another row's unit; equidistant line) | `rate_row_cells_invalid` / `rate_row_association_ambiguous` |
| — | Forged role label, retired v1 rule, forged unit basis, forged rate, scanned rate, unrepaired text, forged metadata, wrong row, direct trigger insert | each refused |

## 7. Remaining unsupported cases

- **Aggregate rows in a bound table** (Post Disaster `Est. Subtotal`): accounted as `not_priced` placeholders, so the generation is partial and serves nothing. Serving Post Disaster needs a verified aggregate-row negative (money only in aggregate columns) — not implemented; not forced.
- **Continuation tables** without a header on their own page, and headers inherited from an earlier table: review-only.
- **Header and data that both start at the page margin** with a paragraph directly above the header: the paragraph joins the header block, the label becomes unknown, the table is refused (fail-closed).
- **Scanned (OCR) tables**: unchanged; review-required by the scanned-source rule, never semantic.
- **Unit-of-measure columns whose header is outside the closed vocabulary** (e.g. "Per"): refused until the vocabulary is extended deliberately.
- Legacy pricing **does change** for the two native documents: the malformed positional rows are replaced by role-read hourly rows (Post Disaster 13, MVSU 3), and any native positional row without a role map is now review-only. Census: no other corpus document has a native structural table that passes admission.

## 8. Gates (logs/) and final commit

- Disposable PG17, 176 migrations replayed. Native-table suite 7/7 groups (3 positive, 25 negative controls); contract rate rows 13; claim spans 13; legacy backfill 20; shadow isolation 15; P1–P3 13; claim binding 7 (`gate3-sql-suites.out`).
- Codex correction verifier: 47 `qa` PASS / 0 FAIL, 19 notices, 3 suites (pointer consistency, retry), identical to the pre-change baseline (`codex-disposable-verifier.out`).
- PostgREST 14.7 end to end, authoritative / hold / shadow: 8 + 1 + 1 (`rate-rows-postgrest-e2e.out`).
- Real documents: Post Disaster ×2, MVSU, Goodlettsville ×2 against frozen expectations (`real-document-qualification.out`).
- `tsc --noEmit` clean. Focused vitest (PDF extraction, contracts, validator, pipeline, Golden shadow chain, Golden full-chain parity, Golden row drift; real PDFs enabled): 1720 passed; three timeout-only failures under Docker load each pass alone (`vitest-focused.out`, `vitest-failed-rerun.out`).

The commit and tree are given in the handoff (this report is part of the commit).

## 9. Independent review targets (Codex)

1. `a2_table_rate_row_reason` (v2): can any fact verify with a total, quantity or foreign-table observation in the rate or unit cell? Floating-point parity of the 1.5× association margin between JS doubles and PG numeric (divergence must only withhold).
2. `tableColumnModel.ts` header block rule (digit-free lines, 18pt gap, not left of data): recall on other native tables.
3. `table_column_roles@1` vocabulary: anything classed as `unit_rate` that can be an aggregate.
4. Review-only conversion of positional native rows: confirm no legacy consumer re-derives a rate from `candidate_rate`.
5. Sidecar size growth for modelled tables (all row tokens + header tokens).
