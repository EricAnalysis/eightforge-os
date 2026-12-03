# V1 Extraction Investigator — v4 Classification-Key Contract

Status: `FORGEWING_EXTRACTION_INVESTIGATOR_V4_PAID_RUN_READY` — zero provider calls in this assignment. `V1_RELEASE_HOLD` unchanged; nothing pushed, merged, deployed, or activated.

## Why

Paid Run 3 (v3, official FAIL 2/3) fixed inv-02's classification. But the reply also carried `inspectedPages` and `limitations` on a `FOUND_CANDIDATE` result, and the verifier's strict `FOUND_CANDIDATE` branch rejects them (`invalid_result_schema`). See `V1-EXTRACTION-INVESTIGATOR-PAID-RUN-3-RESULTS.md`.

Root cause: no prompt line said which keys a candidate classification may carry. The coverage rule also said to "state that limitation explicitly" without saying where, and the request had `coverage.limited: true`. The flat output schema allows those keys on every classification, because the provider grammar cannot express the per-classification union.

## Change (`aef37a2`)

`app/api/projects/[id]/documents/[documentId]/investigate/route.ts` only:

- `CONTRACT_VERSION` → `document_extraction_investigation_v4`.
- New prompt line, after the candidate-cardinality line: "FOUND_CANDIDATE, CONFIRMED_EXISTING and CONFLICTING_EVIDENCE must omit inspectedPages, limitations and reason entirely; those keys exist only for NOT_FOUND_IN_REVIEWED_EVIDENCE and UNAVAILABLE_OR_INCOMPLETE. Any extra key makes the whole reply invalid."
- Coverage line now ends: "— in limitations for NOT_FOUND_IN_REVIEWED_EVIDENCE and UNAVAILABLE_OR_INCOMPLETE, and in explanation for every other classification."

Unchanged: verifier, Zod schemas, output JSON Schema, `existingValue`, explanation-first ordering, ground truth, grader. Nothing strips or rewrites extra keys server-side.

## Tests

- `lib/documentInvestigation.test.ts` → `v4: inv-02 run-3 reply — correct FOUND_CANDIDATE with extra inspectedPages/limitations still fails closed`. It covers the Run 3 shape, plus each of `inspectedPages`, `limitations`, and `reason` on its own; every variant is `invalid_result_schema`.
- `lib/server/documentInvestigationRoute.test.ts`: the request carries `document_extraction_investigation_v4` and the new key rule.
- Gates: 6 files / 134 tests pass (verifier, route, grader suite, `lib/architecture/importBoundaries.test.ts`); `npx tsc --noEmit` clean.

## Requalification cohort (zero calls)

- Capture: `freeze/freeze-v4-cohort.py` (v1–v3 scripts untouched), on the same disposable PG17 + PostgREST stack with 215 migrations, the same two founder-approved Goodlettsville replays, and the Claude client stubbed: **`FREEZE CAPTURE PASS: 3 cases, 0 provider calls`** at route commit `aef37a2`.
- Capture checks on all 3 bodies:
  - `contractVersion` is v4.
  - `existingValue` equals `effectiveCorrection ?? machineValue` (inv-02 null, inv-04 null, inv-07 `"GOD-H01"`).
  - The schema orders explanation before classification.
  - The v4 key rule is present in the system prompt.
- Manifest `frozen/independent-cohort-v4.manifest.json`: **SHA256 `8010838c8ef24b46343f3f7c3021c1e09bb63255f410d38a17dba1ea504413b6`**.
  - Request SHA256: inv-02 `078118e8…1555b`, inv-04 `e6dd55f7…d8c76`, inv-07 `188f04bb…35201`.
  - Model `claude-sonnet-4-6`, `maxOutputTokens` 2400, ceiling $1, 3-call cap, zero retries.
  - Source paths and hashes, expected outcomes, ground truth, and pass criteria are carried over unchanged.
- Grading contract `frozen/independent-cohort-v4.grading.json`: same expectations (inv-02 FOUND_CANDIDATE "Phillips Heavy, Inc." p1; inv-04 NOT_FOUND nte_amount; inv-07 CONFIRMED_EXISTING "GOD-H01" p1), re-pinned to the v4 hashes.
- **Zero-call preflight:** `{"status":"preflight_pass","manifestSha256":"8010838c…13b6","maximumReservedUsd":0.188616,"calls":3,"providerCalls":0}`. The v3 control is unchanged (`5317d7da…`, $0.185115). The v1–v3 manifests, grading contracts, and paid-run evidence are untouched.
- Grader compatibility (unmodified `acc3b3d` grader, all inputs copied to scratch):

  | Replies graded under v4 | Result |
  |---|---|
  | Synthetic correct | PASS 3/3 (wiring only) |
  | Real Run 2 | FAIL 2/3, inv-02 `verifier_confirmed_value_mismatch` |
  | Real Run 3 | FAIL 2/3, inv-02 `verifier_invalid_result_schema` |

  Both earlier failures are still rejected, so no criterion was weakened.

## Paid-run readiness

Ready for a founder-authorized 4th paid run: exactly 3 calls on manifest `8010838c…`, ≤ $0.188616, zero retries, into a new out-of-repo directory. Spend so far is $0.092178 across Runs 1–3. As before, a pass covers these three cases only; activation remains a separate decision.
