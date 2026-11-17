# ADR: evidence-qualified canonical contract rate rows (P-E), 2026-11-16

**Status:** proposed design for implementation. The policy is decided by the founder (P-E); this ADR records only engineering choices. Nothing is implemented yet.

## What exists (code facts)

- **Rate rows are records, not facts.** `ContractRateScheduleRow` (`lib/contracts/types.ts:205-270`) carries:
  - description, unit, rate, category and canonical category;
  - page, `row_id` (`page_priced_schedule:p{page}:r{row}`), `source_kind` and `rate_authority`;
  - `pricing_cell_evidence[{source_cell_role, source_observation_ids, authored_raw_text}]`;
  - `source_category_evidence`, `geometry_refs`, `inherited_header` (cross-page continuation) and `table_segment`.
- **The rows are not persisted as their own canonical table.**
  - They are built at read time by `buildContractRateScheduleRows` (`lib/contracts/contractRateScheduleRows.ts:1580`), from `content_layers_v1.pdf.priced_schedule_reconstruction_v1` in the A1-published blob.
  - Assemblies are stored inside the blob (`extraction.diagnostics.canonicalContractRateScheduleAssembly`).
  - Consumers read `documents.intelligence_trace`.
- **Evidence strength by `source_kind`:**
  - **`page_priced_schedule`: strong.**
    - Each cell's `source_refs[].observation_id` names a `pdf_layout_token` observation in `pdf.layout_observations_v1`.
    - Those ids are content-hashed over document, artifact, page, index, parser and page-representation digest (`layoutObservationIdentity.ts:32-58`).
    - A TS verifier exists (`refMatchesObservation`, `validatePdfLayoutObservationClosure`, `layoutObservationEvidence.ts:316-480`).
  - **`exhibit_a_*`, `structural_table`, `professional_services_table`, `tdot_*`, `mdot_*`: weak.** Anchors come from substring-matching candidate text (up to 3 per row, `contractRateScheduleRows.ts:911-968`). That isn't proof.

## Decision

1. **A new A2 candidate family, `contract_rate_row`, in the same generation as the document's facts.**
   - One candidate per row, with:
     - `source_path` = `["extraction","content_layers_v1","pdf","priced_schedule_reconstruction_v1","pages",p,"rows",r]`;
     - `fact` = the canonical row record: description, unit, rate, category, page, continuation and segment, and cell evidence.
   - A document's generation is `complete` only when every fact candidate **and** every rate-row candidate verifies. One authority unit, no parallel truth path.
   - Verified rows are served from the generation's candidate rows through one guarded reader (`read_a2_current_contract_rate_rows`). They do **not** become `document_extractions` field rows.
2. **The proof is a closure over observations, replayed in SQL.** A rate-row candidate is `verified` only if all of these hold:
   - Every cell's `source_observation_ids` exist exactly once in the published payload's `layout_observations_v1.observations`, on the row's page, with the layer's `source_artifact_id` equal to the publication's verified artifact.
   - Each cell's `authored_raw_text` equals the observations' `raw_text` joined in order with single spaces. The exact join rule must be confirmed against `pagePricedScheduleReconstruction` before implementation; if the reconstruction joins differently, the SQL mirror follows it.
   - The rate equals the `decimal` transform of the rate cell's `structured_rate.amount_text`, the amount text is the `raw_text` of `amount_source_ref`, and `rate_authority` is not `review_required`.
   - The unit and description values equal their cells' authored text after the existing normalization (to be read from `buildPagePricedScheduleRows`, not re-invented).
   - **Continuation:** a row with `inherited_header` must reference a header whose observations exist on `carried_from_page`, and whose `signature_digest` matches the page it was carried from.
3. **Rows that can't be proven are kept, not discarded.**
   - Weak-anchor `source_kind`s, OCR-sourced rates without observations, and `review_required` rates stay candidates with `withholding_reason`. The reasons are `rate_source_unbound`, `rate_review_required` and `rate_observation_mismatch`.
   - Diagnostics count them per document, so a missing row is always visible.
4. **Duplicate sources (Goodlettsville).**
   - The same source bytes uploaded as two documents produce identical `source_sha256` artifacts.
   - Project-level rate truth deduplicates rows by `(source_sha256, page, ordered observation ids)` and records the duplicate document as `duplicate_source` instead of counting it twice. This matches the established finding: the legacy count's 10 rows are 5, each counted twice.
   - That dedup belongs to the project serving layer (P-C contract), not to A2, which stays per document.
5. **Categories.**
   - `canonical_category` stays the existing categorizer's output: it is the categorizer's decision, not an observation.
   - It is served alongside the verified row with `category_resolution_status`.
   - A `requires_review` category does not block row verification, but it blocks conclusions that depend on the category, per P-C.

## Implementation slices

1. **SQL mirror** of the observation join and the rate transform, plus `a2_rate_row_proves(snapshot, path, fact)`. Disposable forgery tests:
   - an observation from another page or artifact;
   - altered raw text;
   - a missing observation;
   - a changed rate;
   - a `review_required` rate.
2. **TypeScript:** `buildNormalizationCandidates` adds rate-row candidates from `buildContractRateScheduleRows` on the published payload. This is reuse, not a second builder. The `a2_expected_paths` inventory adds one path per reconstruction row, with the A3 parity test extended.
3. **Guarded rate-row reader;** Validator and contract pricing read through it under guarded serving (the P-C scoped contract).
4. **Goodlettsville qualification** against the real corpus (Desktop corpus root, env vars per the project runbook):
   - the pricing sheet's rows verify;
   - the duplicate upload deduplicates;
   - every unproven row appears with its reason.

   **This needs the corpus documents, so it is not runnable from fixtures alone.**

## Open engineering questions (no policy needed)

- The exact `raw_text` join rule in the reconstruction (spaces vs. gap-aware joining). Read it from `pagePricedScheduleReconstruction.ts`, then mirror it.
- Whether `layout_observations_v1` survives in the A1-published blob for every PDF route (OCR fallback merge). The audit flagged it as unverified (`mergeOcrFallbackLayout`).

## Implementation status and findings (2026-11-16)

**Built:**

| Commit | Content |
|---|---|
| `6d8169c` | Database half. Migration `20261116131000`, owner `contract_rate_rows`, observation-closure proof, inventory, promotion, guarded reader. Disposable suite 6/6. |
| (this commit) | TypeScript candidate builder `lib/server/contractRateRowPublication.ts`, reusing the exported `buildPagePricedScheduleRows`, plus a unit suite. |

**Verified mapping** (`pagePricedScheduleReconstruction.ts:1588-1606`). A cell's `raw_text` is its tokens' trimmed text, with empty tokens dropped, joined by single spaces in `source_refs` order. An observation's `raw_text` is the token's text. The SQL mirror (`a2_observation_text`) follows that rule. The pricing projection (`pricingAuthoritativePage`) only removes observations from cells, so served observations must be a subset of the reconstruction cell's.

**Finding 1: the canonical rows must be the consumer's row family.**
- `buildContractRateScheduleRows` returns exactly one family, in precedence order: professional services, Exhibit A, MDOT, priced schedule, structural, typed, canonical assembly, fallback.
- Promoting priced-schedule rows on their own could mark a generation `complete` while consumers use Exhibit A rows.
- **So the promotion is not wired into the authoritative binding yet.** No generation is produced until the alignment slice lands.

**Finding 2: Goodlettsville.**
- Its five rates come from the OCR table layer (a structural table), not the priced-schedule reconstruction. Page 2 reconstructs with 0 rows and only 2 observations.
- The real-document qualification (`qualification/goodlettsville-rate-rows.sql`, run `qualification/goodlettsville-run.out`) shows 0 canonical rows, with the generation `pending_evidence_review`. That is fail-closed but not yet visible row by row.
- Under the existing rate-authority rule, these OCR rates are `review_required`. Their authoritative values come through the existing human-review supersession (P-B), not machine evidence.

**Next slice, 2b: alignment.**
1. Promote rate rows from contract intelligence (`analyzeContractIntelligence` → `pricingResult.rows`), which is the consumer row set and the production scoping.
2. Bind them to the A1 publication that is current *after* intelligence's diagnostics write.
3. Required order:
   - Facts bind on the A1 publication.
   - Contract intelligence then computes the rows.
   - The diagnostics write re-advances A1 (coverage matrix, reader gap 5).
   - Rate rows bind to that final publication.
4. Rows from families other than the priced schedule become candidates under `["extraction","rate_rows_unbound",row_id]`. Each is always `unsupported` (`rate_source_unbound`, or `rate_review_required` for scans), so the generation can't complete.
5. The SQL inventory then needs one extension: unbound candidates are allowed, never verify, and block `complete`.

## Slice 2b and consumer integration: implemented (2026-11-16)

| Commit | Content |
|---|---|
| `ebd7159` | Pricing scope record (`contract_pricing_scope_v1`) bound into the A1 publication; candidates are exactly the consumer's rows; migration `20261116132000` (scope-bound inventory, unbound families withheld, completes only for `page_priced_schedule` with every required row verified). |
| `db9bd70` | `generateAndPersistCanonicalIntelligence` binds rate rows after the inspection snapshots (authoritative mode only; failure logged, never fails persistence). |
| `7519f91` | End to end through the real path (disposable PG17 + PostgREST 14.7, `scripts/qualify-gate3-contract-rate-rows.sh`): priced complete + exact replay, scope change (new A1 version, history kept), source-precedence change, scanned review-required row, incomplete inventory, forged cell text, shadow refusal. Found and fixed: (1) re-bind compared the jsonb-round-tripped record with raw `JSON.stringify` and re-published A1 every run (now canonical JSON); (2) the reader hid every row of a `pending_evidence_review` generation (now lists them with `withheld_fact`, rate forced null). |
| `567f589` | Validator consumer gate: under guarded serving every pricing source's machine rows price only as far as the current generation verified them (same id, description, unit, rate, page); the finalized contract context's rows are governed too (a compatibility path read them). Withheld rows surface as `FINANCIAL_AUTHORED_RATE_ROW_UNVERIFIED` (critical); byte-identical re-uploads (same source SHA) collapse to one entry with alias documents; a row any upload of the same source verified is not flagged. Logical-source dedup and human-review supersession run after the gate unchanged. |
| `eb8abb3` | Rate facts (`rate_table`, `hauling_rates`, `tipping_fees`) never price around the gate under guarded serving. |

Goodlettsville through the guarded reader: listed 5, served 0, candidate rates 27 / 5 / 9.24 / 1 / 135 withheld `rate_review_required`.

**Native table families (structural, professional services, Exhibit A table): not yet bindable.** Native `pdf.tables` cells drop their tokens' observation ids, and `layout_observations_v1` materializes only reconstruction-referenced tokens. The fail-closed adapter is (a) cells keep `source_observation_ids` (single-cell text splits lose the mapping and stay unbindable), (b) a separate table-observation sidecar (the existing layer's `materialization_scope` is checked by three readers and its counts feed compliance shadow and E3), (c) facts whose description/unit/rate are a whitespace or decimal transform of their own cells. **Decision needed (founder):** Exhibit A descriptions are interpretive (inherited categories, context hints, OCR word repair); may an interpreted label ride on an exactly proven rate and unit, or must such rows stay withheld? Census (`logs/rate-row-family-census*.json`): with no operator guidance every corpus document prices nothing; the guided pass measures which families occur.

## Native-table rate rows (founder decision 2026-11-17: evidence-bound interpreted descriptions)

**Provenance (extraction, additive):** table cells carry `source_observation_ids`, the content-hashed ids of exactly the tokens their text was built from, only when every token has one. Continuation merges extend them only when every appended token is identified; text-rebuilt cells (single-cell splits) carry none. A separate sidecar `pdf.table_observations_v1` materializes those tokens (same identity and shape as `layout_observations_v1`) for money-bearing rows; the priced layer, its closure and its `materialization_scope` are unchanged. Real documents: Goodlettsville 42/42 cells identified (OCR), Post Disaster 65/65, MVSU Exhibit A 14/14 (native).

**Authority (migration `20261116136000`):** a structural consumer row with complete cell provenance and a natively read rate is a `table_priced` candidate bound to its published `pdf.tables` row; the database verifies:
- `column_roles@1`: an aligned header row (one header per cell) whose header at positions 0..3 names description / unit (exact unit header) / origin-destination / rate, unambiguously. **Position alone is not a verified relationship.**
- each cell cites exactly its table cell's observation ids; its text equals both the observation join and the table cell text;
- description, unit and origin/destination are replays of `structural_table.description@1/clean_text@1` (the extractor's `cleanText`, including its fixed OCR repairs); the fact marks `description_basis: derived` and names the rule;
- the rate is `parse_number@1` of the cleaned rate cell, from native observations only;
- every money row of a bound table is represented (its own candidate or a `not_priced` placeholder): `table_inventory_mismatch` otherwise.
Scanned rows stay on the review path (`rate_review_required`, candidate rate visible). Family `structural_table` completes only when every row verifies.

**Finding (existing business logic, unchanged):** `extractCleanStructuralRateRows` assigns roles by position. On the corpus's native structural tables (Post Disaster, MVSU: staffing tables, position / rate+staff / hours / days / total) this yields units like "13" and descriptions containing amounts. These rows are now refused (`rate_row_column_roles_unverified`); under legacy serving they still reach consumers as before.

**Superseded 2026-11-17 by `structural_table.semantic_roles@2` (migration `20261117120000`, Codex `BLOCKED_ON_TABLE_EVIDENCE`):** `column_roles@1` trusted header *strings* by position and accepted a "Total Amount" fourth column as a rate. v2 binds every column to its source header observations (multirow headers allowed), classifies roles with a closed vocabulary (`table_column_roles@1`; aggregate columns are never a unit rate), associates tokens to rows and aligns them to columns by geometry, and the database recomputes all of it from the sidecar. The builder reads native tables by role; a native table without a source-established role map is review-only (`column_roles_unverified`), never priced by position. See `docs/audits/gate3-native-table-semantic-roles-2026-11-17/REPORT.md`.

**Not bindable by design:** `fallback_source_entries` (roles assigned by text-column heuristics, e.g. category = first column: no source relationship to verify); Exhibit A table rows (row variants, inherited category/context: the only corpus instance, Golden, is OCR and review-required regardless); MDOT and text recovery (spec constants).
