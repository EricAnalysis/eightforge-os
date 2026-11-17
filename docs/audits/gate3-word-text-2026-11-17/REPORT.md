# Gate 3 — Word and plain-text documents (2026-11-17)

Baseline: `3e7507b` (tree `32debb5a`). Local only: nothing is pushed, merged, deployed or activated, and
Word extraction stays off unless `EIGHTFORGE_WORD_EXTRACTION_ENABLED=1`.

## Audit findings

1. **Word documents (`.docx`, `.doc`) had no extraction path.** Project uploads fell to `binary_fallback`:
   no text and no evidence, so they were invisible to Gate 3. `word-extractor` and hardened archive/OLE
   validation already existed, but only the workflow-assessment supporting-file path used them.
2. **Plain-text evidence was silently cut to 12,000 characters.** `decodeTextPreview` truncates, and the
   evidence page was built from that preview with no record of the cut. Any coverage-based conclusion on
   such a document would have been unsafe.
3. **Pre-existing defect: every plain-text document crashed the document pipeline.**
   - The extractor declares `physical_page_provenance_v1.capture_state = 'not_applicable_non_paginated'`.
   - `extractNode` nevertheless required a physical-page coordinate for every evidence page, and threw
     `Rejected required physical-page provenance: missing_required_coordinate`.
   - Spreadsheets escaped only because they carry no evidence pages. Word documents would have hit the
     same error.

## Changes

- **`lib/extraction/word/wordDocumentText.ts`** (new). It reads a Word document's body text through
  `validateArchive` / `validateOle` (exported from `assessmentSupportingFile.ts`, behaviour unchanged) and
  `word-extractor`, with an explicit coverage result. Coverage is complete only when none of these apply:
  - text outside the body (headers, footers, footnotes, endnotes, comments, text boxes);
  - embedded media or objects (`word/media/`, `word/embeddings/`);
  - a legacy `.doc` (its embedded media cannot be inspected).
- **`documentExtraction.ts`**
  - **Plain text.** Evidence holds the whole decoded file (bounded at 1,000,000 characters), with
    `content_layers_v1.document_text_coverage_v1`: parser, source method, page count 1, characters (code
    points), `complete`, and `gaps` (`text_truncated`, `text_decoding_lossy`, `text_nul_removed`,
    `text_empty`). NUL is removed because `jsonb` cannot hold it. The legacy 12k preview still feeds the
    legacy derived fields, unchanged.
  - **Word.** A new `word` extraction mode behind `EIGHTFORGE_WORD_EXTRACTION_ENABLED=1` (**default off**,
    so production is unchanged). The body becomes one evidence page (`source_method: 'word'`) with the same
    coverage record. A file the reader refuses falls back exactly as before.
- **`extractNode.ts`.** A `not_applicable_non_paginated` source no longer needs physical-page coordinates:
  its pages are logical, and page-range scope is inapplicable. Every other declared state (`captured`,
  `capture_failed`, …) still requires them; a test pins `capture_failed`.
- **Migration `20261117180000_gate3_text_word_coverage.sql`.** A P-A verified negative (section signals)
  may rest on a single-body text only when the record is complete **and** agrees exactly with the stored
  evidence:
  - one page; a known parser/method pair; no PDF layer;
  - page 1 with that method, located and non-blank;
  - exactly the recorded number of characters.

  The PDF rule is kept by renaming it. No table, constraint or reader change.
- **Tooling.** `generate-document-qualification-sql.ts` passes the real media type for `.docx` / `.doc` /
  `.txt`. New: `scripts/gate3/word-text-census.ts`.

## Real documents (production extraction path, Word enabled for the run)

| Document | Body characters | Coverage | Signals proposed | A2 candidates (with proof) |
|---|---|---|---|---|
| FEMA Demo Agreement, Hillsdale (`.docx`) | 129,959 | incomplete: embedded media, text outside the body | FEMA true ("FEMA"), permit true ("permit"); T&M false is only an absence claim and will be withheld | 10 (6) |
| 4 disposal-site checklists (`.docx`, permit) | about 2,000 each | incomplete: media, parts | none | 0 (empty inventory, so `unproven`) |
| Synthetic operations SOP (`.docx`) | 2,377 | **complete** | none | 0 |
| Legacy `.doc` test fixture | 187 | incomplete: legacy `.doc` | none | 0 |

The Hillsdale contract also carries located proofs for `executed_date`, `contract_date` and
`vendor_name`. Database verdicts are pending (below).

## Gates

- **`tsc --noEmit`:** clean.
- **vitest:**
  - extraction, evidence pipeline, claim evidence, normalizer and supporting-file suites: 103/103;
  - pipeline, provenance and pricing-scope suites, plus Word/text: 195/195;
  - Word/text: 11/11, including the pipeline regression and the `capture_failed` refusal.
- **SQL (PG17, 182 migrations).** One gated run at 16:34 with 1,905 MB available, one container, nothing
  left behind (`logs/gate3-sql-suites.out`):
  - `verify-gate3-text-word-coverage.sql`, 4 checks:
    - **TW1:** a complete plain-text record proves the negatives;
    - **TW2:** a complete Word body record proves them too;
    - **TW3:** nine incomplete or inconsistent cases withhold the negatives while the positive still
      verifies: truncated, legacy `.doc`, parts outside the body, characters differ, method differs,
      parser differs, two pages, PDF layer mixed in, no record;
    - **TW4:** a keyword occurring anywhere contradicts a negative.
  - Section signals: 7. Claim spans: 13.
  - Real Word documents: all four published and promoted.
    - **Hillsdale agreement.** The generation is `evidence_qualified_partial`: 10 candidates, 4 verified.
      - **Verified:** `contract_date`, `executed_date`, FEMA true, permit true.
      - **Withheld by design:** T&M false, as `claim_negative_coverage_incomplete` (embedded media and text
        outside the body).
      - **Refused:** `vendor_name` is `claim_span_invalid`. The extractor's value runs on into "…LLC, a
        Missouri limited liability company…" and fails the proper-name check, which is correct.
      - **Unproven:** the remaining fields are `claim_evidence_missing`.
    - **The three permit-type documents:** an empty inventory, so `unproven`.
