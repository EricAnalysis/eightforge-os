# Gate 3 completion: evidence-family coverage matrix (2026-11-16)

**Base:** `claude/gate3-gate2-integration` at `f38ab88` (tree `7f8f326c`; the CI-qualified tree `3f284ccd` is its parent `4ee6a06`). This matrix was built from a code read of the base, with file:line references. It does not measure the corpus.

**Bottom line.** A real document cannot reach a `complete` A2 generation today, because every candidate must verify and only one family can. Even that family is weaker than the label suggests:
- `form_field` is a heuristic over colon-labelled text lines. Its `weak` flag is hard-coded false (confidence fixed at 0.86, `lib/extraction/pdf/extractForms.ts:69`).
- The typed value it is matched against comes from a different text source: a regex over the whole pdf-parse string. A match is coincidental equality, not a record of where the value came from.
- `source_artifact_id` is stamped onto every evidence entry after the fact (`lib/server/documentExtraction.ts:1547-1556`). It is not a content-hash binding.

## Matrix

Columns: existing behavior · source evidence available · missing claim evidence · normalization · authority check today · readers · minimum for complete operation · regression needed.

### PDF form field (`fields.typed_fields.*` + `pdf.evidence[kind=form_field]`)
- **Behavior:** a colon/dash/dot-leader line parser (`extractForms.ts:20-69`) produces `pdf.evidence` `form_field` entries with a positional id `pdf:form:p{page}:f{n}`.
- **Evidence:** page and label, plus `nearby_text`. No span offsets or bounding box.
- **Missing:** the link from the typed value to this line. Typed values come from regexes over `extractedText` (`documentExtraction.ts:572-718`).
- **Normalization:** scalar typed fields at confidence 0.7 (`extractionNormalizer.ts:116-131`).
- **Authority today:** exact label and value equality, `LIMIT 1` in the classifier, `count = 1` in the trigger.
- **Readers:** rule engine, Validator, Ask.
- **Minimum:** the extractor records the located span its regex matched (see the ADR), and verification replays it. The coincidental `form_field` match should not stay the proof.
- **Regression:** forged label or value, a value on another page, a duplicate observation.

### PDF text fields (contract, report and invoice `typed_fields`)
- **Behavior:** regexes over the whole text. Contract dates are the 1st, 2nd and 3rd `DATE_RE` match anywhere (`documentExtraction.ts:579-582`). Clauses are 150- or 200-character slices.
- **Evidence:** `evidence_v1.page_text[]`, the per-page text that the regexes effectively search (`documentEvidencePipelineV1.ts:10-56`), and `pdf.text.pages[].plain_text_blocks`.
- **Missing:** match offsets, which `firstGroup` (`documentEvidencePipelineV1.ts:127-131`) throws away.
- **Authority today:** unsupported. Only `typed_fields` paths can be `verified` (`20261116124000:138-140`).
- **Minimum:** record a located span (page, offsets into `page_text`, exact quote) plus a named, replayable transform. Verify by substring identity and replaying the transform in SQL.
- **Regression:** Golden values unchanged, span forgery, offsets past the page, unlocated synthetic pages refused.

### PDF tables and continuation rows
- **Behavior:** `buildPdfTableExtraction` merges continuation lines into `raw_text`. Evidence keeps cell text only (`extractTables.ts:1071-1333`).
- **Evidence:** `table`, `table_row` and `metadata.cells` with positional ids; there are no token or observation ids.
- **Missing:** which observation contributed which cell after merging.
- **Normalization:** none. Table content never becomes a fact row; `rate_table` objects are skipped (`extractionNormalizer.ts:83-93`).
- **Readers:** the Validator and pricing read rows from the blob or `intelligence_trace`.
- **Minimum:** decide whether table rows become canonical facts at all (see the policy questions). If they do, bind cells to `pdf_layout_token` observations, which are content-hashed.
- **Regression:** continuation merge, cross-page header inheritance.

### Contract rates and units (`priced_schedule_reconstruction_v1`)
- **Behavior:** reconstruction cells carry `source_refs` to `pdf_layout_token` observations (`pagePricedScheduleReconstruction.ts:198-348`). Rate rows carry `source_anchor_ids` (`contractRateScheduleRows.ts:1466-1577`).
- **Evidence:** **strong.** Observation ids are hashed over document, artifact, page, index, parser and the page-representation digest (`layoutObservationIdentity.ts:32-58`), and a verifier exists (`refMatchesObservation`, :316-351). Only reconstruction-referenced tokens are stored.
- **Missing:** non-priced-schedule source kinds anchor by substring match, capped at 3 (`contractRateScheduleRows.ts:911-968`). They are not proofs.
- **Normalization:** no fact rows. Rates live in `documents.intelligence_trace` and in assemblies inside the blob diagnostics. There is no SQL rate table.
- **Authority today:** none. They ride the A1 blob, but A2 never sees them.
- **Readers:** Validator pricing, invoice rate links, reviewed contract pricing (human supersession by observation id).
- **Minimum:** a canonical rate-row family whose cells close against the content-hashed observations.
- **Regression:** Golden rate rows unchanged; cell forgery; page-digest change.

### `evidence_v1` structured fields
- **Behavior:** regexes over `combined` (all pages joined, whitespace-normalized) or the first pages (`documentEvidencePipelineV1.ts:728-936`). Runs only when the type hint contains "contract". `effective_date` is computed but never written (:817-822).
- **Evidence:** `page_text[]` only.
- **Missing:** per-value spans (the match index, page and quote are discarded) and the name-cleaning trace.
- **Normalization:** `evidence_v1` source, confidence 0.85. Only ISO strings become `date`.
- **Authority today:** unsupported.
- **Readers:** Validator key sets (`projectValidator.ts:208-234`), contract-invoice reconciliation, Ask reasoning keys.
- **Minimum:** a located span with a replayable transform. This is the first family this checkpoint implements.
- **Regression:** Golden contract values unchanged; P-1 duplicate keys with typed `expiration_date` and `vendor_name`.

### `evidence_v1` section signals
- **Behavior:** booleans, counts, page lists and keyword lists computed over `combined`.
- **Evidence:** none per signal. `rate_section_pages` is an output, not proof.
- **Missing:** positive spans; for `false` values, complete-coverage absence semantics.
- **Normalization:** booleans are emitted even when false; lists are joined into text; counts become numbers.
- **Readers:** Validator rate-schedule keys. These alias to each other and conflict (`effectiveFacts.ts:55-74`).
- **Minimum:** a positive span for `true` values. `false` values need an absence policy (P-A). Counts and lists need a derivation rule replayed over the spans.
- **Regression:** absence on OCR or unlocated pages must refuse.

### Document classification (`document_type`)
- **Behavior:** the uploader's `documents.document_type` first, at 0.98 when it maps to a family. Otherwise a keyword haystack built from the filename, preview, section labels and headers (`classifyDocumentFamily.ts:64-234`). The model path is disabled.
- **Evidence:** the declared type is in the `documents` row. Keyword hits are not recorded.
- **Minimum:** this is policy question P-D. Either the declared type is human authority the database can check against `documents.document_type`, or the keyword rule records spans.
- **Readers:** **none** read the `document_type` fact row.

### Mention-derived booleans (`has_rate_mentions`, `has_compliance_mentions`)
- **Behavior:** substring keyword hits over whitespace-collapsed sentence chunks. They give false positives ("rate" matches "corporate"; "ash" matches "cash").
- **Evidence:** snippet strings only, and they are not exact substrings of the raw text.
- **Readers:** **none** read these fact rows. `heuristicDecisionEngine` reads the blob arrays.
- **Minimum:** policy question P-D (drop them, or prove them). If proved: located spans plus a word-boundary rule.

### Spreadsheet tables, rows and cells
- **Behavior:** SheetJS parse. `sheet`, `sheet_row` and `sheet_cell` evidence with no `source_artifact_id`. `row_number` is an ordinal, not the Excel row. Display text is lost when values are coerced (`parseWorkbook.ts:63-148`).
- **Transaction-data documents publish no blob**, so in authoritative mode they have no facts and stay `uninitialized` (`processDocument.ts:492-503`).
- Ticket exports publish a blob, but compaction drops all cell evidence (`processDocument.ts:92-162`).
- A2-S1/S2 is a separate source-bound chain (`spreadsheet_*`) that no application code or reader calls. `coverage_state='reviewed'` has no writer.
- CSV goes down the text path.
- **Minimum:**
  - real cell addresses and display text;
  - artifact binding;
  - a decision whether transaction spreadsheets join A1/A2 or are served from A2-S2;
  - serving wiring for A2-S2.
- **Readers:** the Validator reads `transaction_data_rows` with no generation filter.

### Nonpaginated documents
- **Text/CSV/HTML:** a 12k-character preview, then a synthetic page 1 that is not marked `synthetic_unlocated`. No offsets.
- **Word and email:** not extracted at all (binary fallback, `capture_failed`).
- **Minimum:**
  - byte or character offsets into the full decoded text, with no 12k cap for claim verification;
  - Word extraction (`word-extractor` is already a dependency, but only for assessments);
  - email support is a product scope question.

### Operator-reviewed corrections
- **B3 region assertions:** append-only, chain-linear, verified against page digest and source region. The effective value is resolved at read time with precedence over machine values (`effectiveFacts.ts:31-41`). Never written as fact rows. PDF only.
- **Overrides and reviews:** `document_fact_overrides` is **mutable** (`is_active` is flipped), so history is not preserved.
- **Minimum:**
  - keep human authority as a separate layer over the canonical generation (no relabeling as A2);
  - make overrides append-only;
  - extend assertions beyond PDF.

## Reader integration gaps (checkpoint 2)

1. **One switch for the whole process.** `EIGHTFORGE_A2_GUARDED_SERVING_ENABLED` turns guarded reads on everywhere. With it on, **any** non-complete document fails the whole Validator, trigger or Ask read (`projectValidator.ts:1229`, `triggerProjectValidation.ts:334`, `retrieval.ts:75-79`).
2. **The Validator injects blob values unconditionally** as `legacy_*` facts (`projectValidator.ts:1689-1735`), so withheld A2 facts still reach it.
3. **About 15 readers pick the preferred blob unguarded** (intelligence persistence, precedence, reviewed truth, resolution queue, value reading, browser hooks). `intelligencePersistence` uses the raw newest blob rather than the preferred one (`:314-332, 398-406`).
4. **The override route reads facts directly** (`app/api/documents/[id]/facts/override/route.ts:98-104`).
5. **Re-advancing A1 on every diagnostics write.** In authoritative mode, each canonical-intelligence diagnostics write is an A1 update. It advances the version and invalidates the facts that A2 bound moments earlier (`blobExtractionPublication.ts:480-519`).
6. **The Validator's input hash covers counts, not values** (`triggerProjectValidation.ts:185-208`). Its run persistence is not transactional.

## Policy questions (founder)

- **P-A, absence claims.** Can a `false` or absent signal ever be authoritative? If so, only with complete located coverage (every page located, none unlocated or synthetic, no OCR gaps)?
- **P-B, human precedence under canonical serving.** The code already applies human authority over canonical values at read time. Confirm that this stays a read-time overlay and is never written into A2 generations.
- **P-C, serving granularity.** When a project has some non-complete documents, should Validator and Ask run on the complete ones and report the rest as not authoritative, or refuse the whole run? The latter is today's behavior.
- **P-D, candidates with no consumer.** `document_type`, `has_rate_mentions` and `has_compliance_mentions` have no fact-row reader. Should they be removed from the fact inventory (a legacy output change), or proved?
- **P-E, tables and rates as facts.** Should canonical rate and table rows become an A2 family (a new canonical table), or stay blob-borne with observation-hash anchors?
- **P-F, transaction spreadsheets.** Should they be served from the A2-S2 chain, or brought into A1/A2?
