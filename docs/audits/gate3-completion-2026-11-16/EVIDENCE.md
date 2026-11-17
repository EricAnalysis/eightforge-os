# Gate 3 completion, checkpoint 1 (partial): located-span claim proofs

**Disposition: `GATE_3_IMPLEMENTATION_WITH_BLOCKERS`**

- **Base:** `claude/gate3-gate2-integration` at `f38ab88`. Its parent `4ee6a06` carries the CI-qualified tree `3f284ccd`.
- **Branch:** `claude/gate3-complete` (worktree `C:\Dev\eightforge-os-gate3-complete`).
- **Mission:** "Complete Canonical Authority and Fresh-Cohort Qualification" (founder decisions A and B, 2026-11-16).

## What this checkpoint establishes

1. **A coverage matrix** of every required family (`COVERAGE-MATRIX.md`), built from a code read with file:line references.
   - Finding: no real document can reach a `complete` A2 generation today.
   - Finding: the one "verified" family (`form_field`) proves only coincidental equality inside the payload.
2. **One claim-proof contract** for every observed-claim family (`ADR-CLAIM-PROOF.md`). A located span plus a closed, replayable transform, recorded at extraction time and replayed by the database.
3. **The contract implemented end to end** for its first value, `evidence_v1.structured_fields.nte_amount`, in this chain:
   1. Extractor records the proof.
   2. Normalizer emits the reference.
   3. Verified A1 publication.
   4. The A2 classifier and the claim-binding trigger replay the proof.
   5. `complete` generation.
   6. Served by `read_a2_current_document_facts`.

   In shadow mode the same proof appears as a verified diagnostic, with no authority.

**This checkpoint does not complete the evidence families.** One value of one family has a proof. The remaining families are listed under Blockers.

## Implementation

| File | Change |
|---|---|
| `lib/extraction/claimEvidence/claimSpans.ts` | New. `buildNormalizedIndex` rebuilds the parsers' whitespace normalization while keeping raw page and offset origins. It fails closed (null) if the rebuilt text differs. `firstGroupWithClaimSpan` returns the same value as the parsers' `firstGroup` plus a located proof. Also `claimSpanEvidenceRef` and `claimSpanId`. |
| `lib/server/documentEvidencePipelineV1.ts` | `normalizeWhitespace` delegates to the shared function (identical behavior). The NTE search keeps the same two passes, first pages then all pages, and records the winning match's proof. `evidence_v1.claim_spans` is added **only when a proof exists**. No extracted value changes. |
| `lib/server/sourceBoundNormalizationPublication.ts` | `evidence_v1` candidates take their `evidence_ref` from `claimSpanEvidenceRef`; typed fields keep the form-field rule. |
| `supabase/migrations/20261116127000_gate3_claim_span_proofs.sql` | New `extraction_authority_private.a2_claim_span_proves`. `a2_record_candidates` and `validate_a2_claim_candidate` are re-created from their `20261116125000` definitions with one added branch each, generated with asserted exact substitutions. |
| `scripts/sql/verify-gate3-claim-span-proofs.sql` | New disposable checks. |
| `scripts/verify-step0-migration-replay.sh` | Also runs the new suite. |
| `scripts/verify-gate3-legacy-backfill-disposable.py` | Accepts suite names as arguments. |

**Verification rule.** A candidate on an `extraction.evidence_v1.*` path is `verified` only when its reference names exactly one claim span that satisfies all of the following:
- the same path, on layer `evidence_v1.page_text`;
- one located page, not `synthetic_unlocated`;
- integer offsets within bounds;
- a quote exactly equal to the stored page text at those offsets;
- a capture within the quote;
- a closed transform (`decimal` or `verbatim`) that reproduces both the candidate's typed value and the value stored at the path.

Outcomes:
- A reference that is not a claim span keeps the P-2 reason, `evidence_family_unsupported`.
- A failing claim span is `claim_span_invalid`.
- The candidate inventory, P-1, the form-field rule, mode, Processing Hold and tenant checks are unchanged.

## Verification

Disposable `postgres:17-alpine`, 166-migration replay. Logs are in `logs/`.

| Suite | Result |
|---|---|
| `verify-gate3-claim-span-proofs.sql` | **5/5.** CS1: a valid proof completes and serves. CS2: ten forgeries or mismatches are withheld as `claim_span_invalid` (quote, offset, page, bounds, path, unlocated page, candidate value, snapshot value, capture, unknown transform). CS3: no reference, not verified. CS4: the trigger independently refuses a forged `verified` row with the exact claim-span message. CS5: shadow diagnostics record it as verified, with no authority. |
| Shadow isolation | 15/15 |
| Legacy backfill | 20/20 |
| Claim binding | 7/7 |
| P-1..P-3 | 13/13. The first run caught the P-2 reason change, which was fixed by routing only claim-span references. |
| Pointer consistency | pass |
| Codex authority verifier | exit 0: audit t1–t4, t4d, inv2, A4 retry, **A3 inventory parity**; 47 PASS, 0 BAD, and the 3 known authoritative-mode FINDINGs |
| `tsc --noEmit` | 0 errors (8 GB heap) |
| Claim-span unit tests | 5/5. Normalization index, located capture, unlocated or cross-page proofs refused while the value is kept, values unchanged, reference forgeries refused. |
| Golden canonical gates + evidence, normalizer and processDocument tests | 32 files, 532/532 |
| Broad `lib/extraction`, `lib/server`, `lib/validator`, `lib/ask` | Under host load: 300 files, 3072 passed, 11 failed in 13 files, all 5-second timeouts or load-sensitive (`logs/vitest-broad.out`). Run individually (`logs/vitest-failed-rerun.out`), 5 files passed. The remaining 8 pass with `--testTimeout=60000` on both this branch and the untouched baseline `f38ab88` (`logs/vitest-baseline-compare.out`). One showed "3 skipped" once and passes 3/3 on rerun. **No regression attributable to this change.** |
| Local CI fresh replay (`step0`) | **Not run for this tree.** The harness now includes the new suite; reproduce with the container recipe in the integration evidence. |

## Blockers (remaining work for "complete")

**Engineering**, with the proof contract now in place:
1. **The rest of the `evidence_v1` structured fields.**
   - The dates read from `combined` can take `verbatim` proofs the same way as `nte_amount`.
   - Party names are read from a transformed search text (`partySearchText`); that parser must keep offsets first.
2. **Typed fields** (contract, report, invoice). They run over the pdf-parse `extractedText`, which is not `evidence_v1.page_text`. Either run the typed regexes over `page_text` (a Golden-value risk that needs a row-by-row diff), or carry proofs into the text they actually read.
3. **Section signals** with `true` values: positive spans plus count and list derivation rules.
4. **Spreadsheets:**
   - real cell addresses and display text;
   - artifact binding;
   - keeping cell evidence through compaction;
   - wiring A2-S2 serving (policy P-F).
5. **Nonpaginated text:** offsets into the full decoded text (the 12k preview cap); Word extraction.
6. **Readers** (checkpoint 2):
   - per-document fail-closed instead of failing the whole run (P-C);
   - the Validator's unconditional `legacy_*` blob injection;
   - about 15 unguarded blob readers;
   - the override route;
   - the A1 re-advance on every diagnostics write;
   - the value-blind Validator input hash.
7. **Active-project lifecycle and fresh-cohort tooling** (checkpoints 2–3): not started.

**Policy (founder):** P-A (absence claims), P-B (human precedence stays a read-time overlay), P-C (serving granularity), P-D (`document_type` and mention candidates without consumers), P-E (rates and tables as facts), P-F (transaction spreadsheets). All are in `COVERAGE-MATRIX.md`.

## Independent review targets

1. `buildNormalizedIndex` reproduces `normalizeWhitespace` exactly or returns null. A wrong mapping must never produce a proof.
2. `firstGroupWithClaimSpan` returns the identical value to the parsers' `firstGroup` (the same flags apart from `d`), and the `??` fall-through between the first-pages and all-pages searches is preserved.
3. `a2_claim_span_proves` cannot be satisfied by:
   - a span on another page, or an unlocated page;
   - a quote not literally in the stored page text;
   - a capture outside the quote;
   - a value that differs from the snapshot or the candidate;
   - JS/PG character-count differences (characters outside the Basic Multilingual Plane fail closed);
   - a duplicate id.
4. The re-created functions differ from `20261116125000` only by the two added branches. Diff the generated file against the source.
5. P-2 behavior is unchanged for non-claim-span references.

## Later commits on this branch

| Commit | Content |
|---|---|
| `8ff4d59` | Contract-date proofs: `executed_date`, effective `term_start_date`, `expiration_date`. Migration `20261116128000`. |
| `9cd37a8` | Party-name proofs: contractor and owner. Shadow-traced; migration `20261116129000`. |
| `5ab0bde` | Validator guarded-reader boundary: no `legacy_*` blob facts under guarded serving. |
| `f65fd35` | Typed-field proofs: contract dates and clauses, report fields. Shadow-traced over the combined page text; migration `20261116130000`. |
| `b74bb13` | Cherry-pick of Codex `925d374`: physical Excel row identity, incomplete workbook generations refused. |
| `ecf82e0` | Cherry-pick of Codex `601e089`: Validator freshness fingerprints resolved effective inputs. |

### Codex integration (2026-11-16)

**Pre-checks:**
- HEAD before the cherry-picks was `f65fd35` (tree `4b1643e`), with a clean worktree.
- Codex's base `8ff4d59` is an ancestor of HEAD.
- **No file overlap.**
  - Codex touched `parseWorkbook`, `spreadsheetGenerationProcessing` and `triggerProjectValidation`, plus their tests.
  - Claude's changes since `8ff4d59` touch none of them.
- Both cherry-picks applied cleanly. The integrated HEAD is `ecf82e0` (tree `1637582`).

**How the two Validator changes compose:**
- Codex's fingerprint is computed from `loadValidatorSourceSnapshot` → `buildValidatorInputFromSourceSnapshot`, which is the pipeline that calls `buildFactsByDocumentId` with `injectLegacyBlobFacts: !guardedA2ServingEnabled()`.
- So under guarded serving, a withheld A2 value neither reaches the Validator nor changes its freshness hash.
- A change to a governed fact changes the effective input, and therefore the hash.

**Tests** (`logs/integration-vitest.out`, `logs/tsc.out`):

| Suites | Result |
|---|---|
| Spreadsheet (`lib/extraction/xlsx`, spreadsheet generation processing, transaction persistence) | pass |
| Publisher (blob publication, source-bound normalization, legacy backfill) | pass |
| Validator (`lib/validator`) | pass |
| Extraction and claim proofs (`claimEvidence`, evidence pipeline, normalizer inventory, `documentExtraction*`) | pass |
| Golden canonical (`lib/canonical`) and `processDocument` | pass |
| **Total** | **98 files, 1164/1164, 0 failures** |
| `tsc --noEmit` | 0 errors |

### Rate-row slice 2b, consumer gate, P-D, typed lists (2026-11-16, continued)

| Commit | Content |
|---|---|
| `ebd7159` `db9bd70` `7519f91` | Slice 2b, persistence wiring, end-to-end PostgREST qualification (see ADR-RATE-ROWS). |
| `567f589` `eb8abb3` | Validator rate-row gate under guarded serving; rate facts cannot price around it. |
| `2452da9` | P-D: classified document type, mention flags and keyword-mention typed fields are not A2 fact candidates (TS `deriveA2FactCandidates`, SQL `a2_is_diagnostic_path`, migration `20261116133000`). Legacy normalization unchanged. |
| `13f1a3e` | Claim proofs for `vendor_name` (`contract_party_name`, mirror vectors CS13) and joined lists `hauling_rates` / `tipping_fees` (`verbatim_list`, CS12); migration `20261116134000` (scalar replay renamed, body unchanged). |
| `a1d1a85` | Document qualification generator and rate-row family census. |

**Gates:** `tsc` 0 errors; Validator/contracts/pipeline/server/canonical/extraction suites pass (load-only timeouts rerun individually: documentReferences, persistValidationRun, normalizeNode, projectTruthPublicationDomain, analysisJobClaim, gitAncestry, intelligencePersistence.*). Disposable: replay 173; claim spans 13/13; rate rows 7/7; legacy backfill 20; shadow isolation 15; correction verifier 77 PASS lines with A3 parity 8/8 (adapted t3 A2-3 keeps its intent under P-D; the auditor's informational `inv2` probe still lists pre-P-D paths and diverges by design); rate-row e2e 5 authoritative + 1 shadow; Goodlettsville rate-row and document qualifications.

**Findings for the reader / P-C step:**
- A normalization generation with zero candidates is `pending_evidence_review`, never `complete` (P-A). Goodlettsville (only a diagnostic document type) therefore never completes, and `readGuardedA2DocumentFacts` throws unless every project document is `complete`, so one such document fails a project's guarded validation outright. P-C (scoped results) needs a reader that serves verified facts per document with an explicit incompleteness scope.
- `heuristicDecisionEngine` drives decisions from blob typed fields (`fema_reference`, `compliance_status`), not fact rows; under P-D these are decision-driving blob reads that the governed-reader step must cover.

**Decisions needed (founder):**
1. Exhibit A interpreted descriptions over an exactly proven rate (ADR-RATE-ROWS).
2. Derived invoice fields: `current_amount_due` falls back to `total_amount` when no due line is found; may that inference be served when the total is proven, or must it stay withheld?
