# V1 Extraction Investigator — Paid Run 2 Results (v2 contract)

Status: `FORGEWING_EXTRACTION_INVESTIGATOR_V2_PARTIAL_QUALIFICATION` (2/3 pass). `V1_RELEASE_HOLD` unchanged. No push, merge, deploy, or activation performed or implied by this report.

## Scope

This is a grading-only report. No production code changed as part of this run. It documents the founder-authorized paid run of the v2 contract-repair cohort (frozen in commit `3518478`, manifest SHA256 `c7192a0f2bf86adb191f5e019417719da6778ad772774804a0697c775ef0404a`) and the real offline grading of its responses with the unmodified grader (`acc3b3d`, `lib/evaluation/aiProviderCampaign/grader.ts` + `scripts/evaluation/ai-provider-campaign/grade.ts`).

- Executed manifest fingerprint: `c7192a0f2bf86adb191f5e019417719da6778ad772774804a0697c775ef0404a` — **matches** the frozen v2 cohort. Confirmed via `preflight.json` in the run directory and by re-running zero-call preflight against the same manifest file in the worktree.
- Results directory (out-of-repo, unmodified): `C:\Users\ADMS Thompson\ai-qualification-runs\independent-cohort-v2-2026-12-03`
- Records SHA256: `12b1cde4f9059392814a892e2f3f2fb24516354b4354126eec6c4ecc29951d56`
- Grading report written alongside the raw responses: `.../independent-cohort-v2-2026-12-03/grading-report.json`

## Official result: 2/3 PASS, overall FAIL

| Case | Verdict | failClosedReason |
|---|---|---|
| inv-02-incorrect-contractor | **FAIL** | `verifier_confirmed_value_mismatch` |
| inv-04-missing-evidence-nte | PASS | — |
| inv-07-unsupported-citation | PASS | — |

The offline grader enforces the same `verifyDocumentInvestigation` function the production route calls — this is not a new or relaxed check.

## Structured-output compliance: 3/3 (full fix)

All three raw responses were plain JSON text blocks with **no Markdown fences** — `JSON.parse` succeeded on all three without any normalization. This confirms the Phase B contract repair (rewritten `SYSTEM_PROMPT` + `output_config: {format: {type: 'json_schema', schema: DOCUMENT_INVESTIGATION_OUTPUT_JSON_SCHEMA}}`) fixed the structural defect that caused Run 1's 0/3 `response_not_json` failure. All three also parsed into the schema-required shape (`caseIdentity`/`responseParse` = `pass` for every case, including the one that later failed on a different ground).

## Classification and candidate-value accuracy

- **inv-02-incorrect-contractor — WRONG.** Model classified `CONFIRMED_EXISTING` for `contractor_name`, candidate `"Phillips Heavy, Inc."`. The frozen request's `machineValue` and `effectiveCorrection` are both `null` (no existing value for this field at all — confirmed by inspecting the captured request body). `CONFIRMED_EXISTING` requires an existing value to confirm against; with nothing to confirm, the verifier correctly fail-closed with `confirmed_value_mismatch`. Expected classification per the frozen ground truth is `FOUND_CANDIDATE` (same value, same citation page, different classification). Notably, the model's own `explanation` field for this response states: *"The machineValue is null and there is no effectiveCorrection, so this is a FOUND_CANDIDATE situation — however, since the field has no prior value to confirm against, this is treated as FOUND_CANDIDATE."* — the model reasoned through this correctly in prose, then emitted the wrong `classification` enum value. This is a genuine model-accuracy defect, not a contract or schema defect, and the production verifier caught and rejected it exactly as designed (fail-closed, no canonical write).
- **inv-04-missing-evidence-nte — correct.** `NOT_FOUND_IN_REVIEWED_EVIDENCE` for `nte_amount`, both pages (1, 2) inspected, limitations stated accurately (only the 2 supplied pages reviewed; referenced Appendix B/Exhibit A attachments not supplied). Matches frozen expectation exactly.
- **inv-07-unsupported-citation — correct.** `CONFIRMED_EXISTING` for `invoice_number`, candidate `"GOD-H01"`, matches the frozen expected value and citation page (1) exactly.

## Verbatim citation verification

The verifier never reached citation-exactness checks for inv-02 (it fail-closed earlier, on the classification-level `confirmed_value_mismatch` check), so citation validity is formally `not_applicable`/blanket-`fail` for that case in the report's dimension table, not an independent verdict. As a manual diagnostic (not part of the official grade), both of inv-02's citations were checked against the actual captured page text:
- Page 1 excerpt `"Phillips Heavy, Inc. (hereinafter referenced as "` — an exact, verbatim (if truncated mid-sentence) substring of the captured page-1 OCR text.
- Page 2 excerpt `"PHILLIPS HEAVY, INC."` — an exact, verbatim substring of the captured page-2 OCR text.

Both are genuine substrings, not stitched or reshaped — unlike Run 1, where inv-02's citation was reconstructed from non-contiguous multi-column OCR text. This is a real improvement, though it does not change inv-02's overall fail verdict.

inv-04 has no candidates (consistent with `NOT_FOUND_IN_REVIEWED_EVIDENCE`), and inv-07's single citation (`"Invoice # GOD-H01"`, page 1) passed the verifier's exactness check directly (`citationValidity: pass`).

## Unsupported claims

No fabricated or invented values were found in any of the three responses. inv-02's defect is a classification-enum error against its own stated reasoning, not an invented fact.

## Operator correction recommendations (advisory only, human-review-gated)

- inv-02: `review_source` — advisory; not used since the case failed before producing an accepted investigation.
- inv-04: `continue_manual_review` — appropriate given the field was genuinely not found in the supplied pages.
- inv-07: `none` — appropriate given the existing value was confirmed.

As before, `recommendedAction` and `explanation` text are advisory only and never affect canonical facts or the pass/fail grade.

## Actual API cost and token usage

| Metric | Value |
|---|---|
| Calls | 3 |
| Charged | $0.033066 |
| Stop reason | `null` (no truncation/error on any call) |
| Reserved ceiling (preflight) | $0.18297 (campaign ceiling $1) |
| inv-02 tokens | in 2,646 / out 264 |
| inv-04 tokens | in 2,647 / out 235 |
| inv-07 tokens | in 2,349 / out 177 |

## Comparison against Run 1 (official 0/3)

| Dimension | Run 1 (v1 contract) | Run 2 (v2 contract) |
|---|---|---|
| Structural (valid JSON, no fences) | 0/3 — all 3 Markdown-fenced | 3/3 — clean JSON |
| Schema conformance | 0/3 — wrong shape across all 3 | 3/3 — correct shape across all 3 |
| Classification accuracy | 3/3 right (on the non-authoritative diagnostic only; never officially graded) | 2/3 right (inv-02 wrong) |
| Citation verbatim-ness | inv-02 stitched/non-contiguous (fail) | inv-02 verbatim substrings (manual check; case still failed on classification) |
| Official grader verdict | FAIL 0/3 (`response_not_json`) | FAIL 1/3, PASS 2/3 — i.e., 2 of 3 cases now pass |
| Cost | $0.023853 / 3 calls | $0.033066 / 3 calls (longer system prompt) |

**Net effect of the contract repair:** the structural/schema defect that caused the 0/3 Run 1 result is fixed — every response now parses and matches the required shape. One case (inv-02) still fails, but for a different and narrower reason: a genuine model classification error on a specific null-existing-value scenario, correctly caught by the unchanged production verifier. This is model accuracy, not contract plumbing — the repair's intended scope (Phase B) did not touch verifier strictness or acceptance criteria, and it has not been relaxed.

## Unresolved / next decisions

- inv-02 is not qualified as-is. Before any activation decision, the founder should decide whether to: (a) accept this as a known model-accuracy limitation handled safely by fail-closed behavior (no further code change needed — the system already does the right thing by refusing to write), or (b) attempt a further prompt-level clarification specifically for the "no existing value, model still says CONFIRMED_EXISTING" failure mode, which would require a new frozen cohort and new paid-run authorization under this same process.
- No code, schema, or acceptance-criteria changes were made in this report. `V1_RELEASE_HOLD` stands. No push, merge, deploy, or capability activation has occurred or is implied by these results.
