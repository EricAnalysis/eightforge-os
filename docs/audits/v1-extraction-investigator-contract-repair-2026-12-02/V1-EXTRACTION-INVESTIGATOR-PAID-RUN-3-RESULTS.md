# V1 Extraction Investigator — Paid Run 3 Results (v3 contract)

Status: `FORGEWING_EXTRACTION_INVESTIGATOR_V3_NOT_QUALIFIED` — official **FAIL, 2/3 PASS**. Grading-only report; no code changed. `V1_RELEASE_HOLD` unchanged; nothing pushed, merged, deployed, or activated.

## Run identity

- Executed manifest: `5317d7daad6822e4bb989075552a9ce26215835da61894eeb1ab724239cb85d0`. This matches the frozen v3 cohort (`9eb0dc0`) and the run's own `preflight.json`.
- Results (out-of-repo, unmodified): `C:\Users\ADMS Thompson\ai-qualification-runs\independent-cohort-v3-2026-12-03`
- Records SHA256 `8747ff5af8ef8642b740e54448d836c47ab619d7b8f4bbb7fc3260f68efd5dab`
- Grader: the unmodified `acc3b3d` grader with `independent-cohort-v3.grading.json`. Its report is saved beside the raw responses as `grading-report.json`.
- A first launch attempt with `npx tsx` failed at transform, before any code ran: no call, no charge, no output directory. The run was then executed with `vite-node`.

## Official result

| Case | Verdict | failClosedReason |
|---|---|---|
| inv-02-incorrect-contractor | **FAIL** | `verifier_invalid_result_schema` |
| inv-04-missing-evidence-nte | PASS | — |
| inv-07-unsupported-citation | PASS | — |

## What the v3 change fixed

- **inv-02 classification is now correct.** The explanation is written first and reads: "The existingValue is null, so CONFIRMED_EXISTING is not valid … the classification is FOUND_CANDIDATE." The `classification` is `FOUND_CANDIDATE`, value `"Phillips Heavy, Inc."`, the same two verbatim citations as Run 2 (page 1 and page 2), and `recommendedAction: review_source`.
- inv-04 and inv-07 still pass, and their explanations now reason from `existingValue` (inv-07: "exactly equals the existingValue, so classification is CONFIRMED_EXISTING").
- Structured output: 3/3 clean JSON, explanation before classification in all three.

## New, different inv-02 defect

The inv-02 reply also carried `inspectedPages: [1, 2]` and a `limitations` string. Those fields belong only to `NOT_FOUND_IN_REVIEWED_EVIDENCE` / `UNAVAILABLE_OR_INCOMPLETE`. The verifier's `FOUND_CANDIDATE` branch is `.strict()`, so Zod rejects the reply: `unrecognized_keys: inspectedPages, limitations`. The verifier is correct and unchanged.

Diagnostic only, not an official grade: the same reply with those two keys removed passes `verifyDocumentInvestigation` (classification, value, citation exactness all accepted).

Likely cause:
- The prompt's coverage rule says to "state that limitation explicitly whenever coverage is limited". This request has `coverage.limited: true` (two of two pages supplied, yet flagged limited by the upstream source reader).
- The flat structured-output schema permits `limitations` on every classification.
- No prompt line says the candidate classifications must omit `inspectedPages` / `limitations` / `reason`. It only says the not-found/unavailable classifications must omit `candidates`.

In Run 2 the same case did not emit these keys. The explanation-first ordering may have made the model more inclined to restate its coverage review as fields.

Separately noted, not in scope: `coverage.limited` is `true` while `suppliedPages` equals `totalPages` (2 of 2). That is the source reader's labelling, not the model's.

## Cost and tokens

| | inv-02 | inv-04 | inv-07 | Total |
|---|---|---|---|---|
| Input tokens | 2,695 | 2,696 | 2,402 | 7,793 |
| Output tokens | 339 | 262 | 191 | 792 |
| Charged | $0.013170 | $0.012018 | $0.010071 | **$0.035259** |

The reservation was $0.185115. `stopReason` is null and every call ended `end_turn`.

## Run history

| Run | Contract | Official | Failure |
|---|---|---|---|
| 1 | v1 | 0/3 | Markdown fences / wrong shape (all) |
| 2 | v2 | 2/3 | inv-02 `confirmed_value_mismatch` (wrong enum) |
| 3 | v3 | 2/3 | inv-02 `invalid_result_schema` (extra coverage keys) |

Total charged across the three runs: $0.092178.

## Next-step options (founder decision)

1. **One more narrow contract line (v4).** "FOUND_CANDIDATE, CONFIRMED_EXISTING and CONFLICTING_EVIDENCE must omit inspectedPages, limitations and reason; put any coverage limitation inside explanation." It changes no verifier, Zod, schema, or ground truth. Then re-freeze with zero calls and run a 4th paid run (~$0.19 reserved).
2. **Stop here** and record the Extraction Investigator as not qualified for V1. Fail-closed behaviour is already correct: every wrong reply in Runs 1–3 was refused, and none reached canonical truth.

Normalising or stripping the extra keys server-side is not proposed. It would be a second parser that quietly rewrites model output.
