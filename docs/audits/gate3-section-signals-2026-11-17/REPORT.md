# Gate 3 — Section signal authority (2026-11-17)

Baseline: `277a1af` (tree `41c287c9`). Local only: nothing is pushed, merged, deployed or activated, and no
production database is touched.

## 1. What section signals are, and what was wrong

`evidence_v1.section_signals` are eleven contract signals that the evidence parser computes from the whole
document text.

**How they were used.** All eleven were in the A2 normalization inventory, but none had a proof. Every one
therefore stayed `pending / claim_evidence_missing`, so **no contract generation could ever complete**.

**Why they couldn't simply be proven.** Most of them are not claims a located span could prove:

- six are page-scoring heuristics about rate schedules (scores, label guesses, counts);
- two are loose keyword guesses with no consumer ("liability" counts as insurance).

## 2. Decision per signal (P-A, P-D)

| Signal | Class | Authority |
|---|---|---|
| `rate_section_present`, `rate_section_label`, `rate_section_pages`, `rate_items_detected`, `rate_units_detected`, `unit_price_structure_present` | **diagnostic** (P-D) | Rate-schedule presence is governed by the `contract_rate_rows` authority, served through the P-C rate reader. Project truth already reads it there. |
| `insurance_requirements_present`, `federal_clause_signals` | **diagnostic** (P-D) | No consumer; the keyword rule is not a claim. |
| `time_and_materials_present`, `fema_reference_present`, `permit_or_tdec_reference_present` | **proven** (decision-driving: Validator T&M facts, contract intelligence) | See below. |

**Diagnostic** means the signal is never an A2 candidate. It stays in the published blob and the legacy
rows, and it no longer blocks completion. Both lists are mirrored in TypeScript and SQL:
`isA2DiagnosticSourcePath` and `a2_is_diagnostic_path`.

**Proven signals:**

- **True** is proven by one located whole-word keyword occurrence on one page (transform
  `section_signal`). The database replays three things:
  - the quote at its offsets;
  - that the quote is exactly one of the signal's closed keywords, mirrored from the parser;
  - that no ASCII word character touches it on either side.
- **False** is proven only as a **P-A verified negative** (transform `section_signal_absent`):
  - **complete coverage:** the PDF text layer's page count is N; `page_extraction_coverage_v1` lists pages
    1..N, every one `native_complete` and without `large_image_coverage`; `evidence_v1.page_text` holds
    pages 1..N exactly once, natively extracted (`pdf_text`), located and non-blank;
  - **no occurrence** of any keyword anywhere in the joined text, not even inside a longer word.
- **Precise withholdings:**
  - `claim_negative_coverage_incomplete`: coverage is not complete;
  - `claim_negative_contradicted`: the parser said false, but a keyword occurs, for example "permitted";
  - `claim_signal_span_unlocated`: true, but no single-page whole-word occurrence (e.g. split across pages).

  None of these can ever verify. Forged or mismatched claims are `claim_span_invalid`.

## 3. Implementation

- **Migration `20261117160000_gate3_section_signal_proofs.sql`:**
  - extends `a2_is_diagnostic_path`;
  - adds the keyword sets, the coverage rule, `a2_section_signal_proves`, and a new dispatcher layer (the
    previous dispatcher is renamed and wrapped, as before);
  - adds `a2_record_candidates` = `20261117130000`'s definition with two marked changes: the
    negative-withholding reasons, and `claim_signal_span_unlocated` added to the closed producer-reason set.

  It makes no table, constraint, reader, fence or history change.
- **Producer** `lib/extraction/claimEvidence/sectionSignalClaims.ts`, called from `buildEvidenceV1` for
  contract-like documents. It proposes; the database decides.
- **Claim types** (`claimSpans.ts`): transform `section_signal`, record `ClaimSignalAbsence`, and evidence
  references that are only ever offered for the matching value.

## 4. Real-document results (application path, disposable PostgreSQL, 180 migrations)

| Document | Pages / coverage | T&M | FEMA | Permit/TDEC | Normalization |
|---|---|---|---|---|---|
| Post Disaster (Bentonville) | 3, all `native_complete` | verified **false** | verified true ("Federal Emergency Management") | verified **false** | partial (the 3 non-name party fields stay withheld) |
| MVSU Exhibit A | 1, `native_complete` | verified false | verified false | verified false | partial |
| Williamson (Golden) contract | 15, all `ocr_complete` | verified true ("TIME-AND-MATERIALS") | verified true | verified true ("permit") | partial (9 of 13 verified) |
| Lee Co. contract | 132, mixed native and OCR | verified true | verified true ("FEMA") | verified true | partial (P-1 `expiration_date` conflict) |
| TDOT SWC 820 contract | 46, all `native_complete` | verified **false** | verified true | verified true | partial (11 of 13 verified) |
| Goodlettsville price sheet | — | — | — | — | empty inventory (not a contract parse) |

- **Cross-check:** every verified negative is on a fully native document where an independent scan of the
  joined page text finds no keyword. Every true signal carries a located whole-word quote.
- **No corpus contract completes yet.** The remaining blockers are other fields, not signals:
  `contractor_name_source` and `contractor_name`, `bonding_requirements`, `owner_name`, and the P-1
  duplicate. Each is withheld with its own reason.
- **Rate-row expectations** (Post Disaster, MVSU, Goodlettsville) are unchanged.
- **Not run:** the Bentonville IFB-24-44 contract. Its OCR extraction did not finish in 45 minutes and was
  stopped. Scanned contracts are covered by Williamson (all OCR) and Lee (mixed).

## 5. Gates

- **SQL suites** (PG17, 180 migrations): 10 suites, 112 checks.
  - New section signals suite (SS1–SS7): 7.
  - Unchanged: P-C 14, claim spans 13, invoice 3, native tables 7, rate rows 13, legacy backfill 20,
    shadow 15, P1–P3 13, claim binding 7.
- **Codex verifier:** 47 PASS, with the same three pre-existing findings as every earlier run (LEG-2,
  FLAG-OFF, LEG-3).
  - Correction: the P-C report called this "one pre-existing finding"; there are three.
- **`tsc --noEmit`:** clean.
- **vitest:**
  - New producer tests: 5.
  - Focused set (extraction, server, pipeline, contracts, canonical, Validator, document intelligence,
    `projectFacts`, Golden full-chain and row drift): 4,284 passed; 38 failed, all timeouts under machine
    load.
  - The 16 affected files re-run alone (serially) pass 184/184.
- **PostgREST 14.7 end to end** (180 migrations replayed), through the production client:
  - existing suites: 10 + 2 + 2;
  - P-C reader: 3 + 1 + 1 (authoritative, hold, shadow).
  - Log: `logs/postgrest-e2e.out`.
- **`a2_record_candidates` copy:** checked by diffing it against `20261117130000`. Only the two marked
  changes differ.

## 6. Consumers and remaining limitations

- **Validator under guarded serving.** Rate-schedule presence still has one blob read:
  `contract_validation_context.analysis.pricing_model.rate_schedule_present`. The rate-structure signals
  were never served as A2 facts, so reclassifying them changes no Validator input.
  - Replacing that blob read with governed rate authority changes finding semantics. A partially
    verified schedule must not become "schedule missing" (P-A). That needs its own reviewed change.
  - Project truth already reads rate presence from governed rate authority (P-C).
- **OCR pages.** OCR text can prove a true signal (a located OCR word), but never a negative.
- **Text and Word documents** (`source_method` `text`) cannot carry verified negatives yet. That is the
  Word/plain-text step.
- **Contract completion** still depends on other unproven fields (see §4).

## 7. Codex review targets

1. **The `a2_record_candidates` copy:** the diff against `20261117130000` must contain only the two marked
   changes.
2. **The coverage rule** `a2_signal_coverage_complete`: page count anchor, `native_complete` without
   `large_image_coverage`, natively extracted, located and non-blank. Could any gap pass?
3. **Keyword parity.** The parser's whole-word JavaScript regexes vs the SQL sets:
   - the negative uses unbounded substring matching, deliberately stricter;
   - Unicode word characters vs ASCII boundaries.
4. **Precise reasons can never verify.** `claim_negative_*` and `claim_signal_span_unlocated` are always
   `pending`.
5. **The rename-and-wrap dispatcher chain** (`a2_claim_span_proves` → `_named` → `_located` → …), including
   the claim-binding trigger.
