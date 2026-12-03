# V1 Extraction Investigator — Classification Repair (v3 contract)

Status: `FORGEWING_EXTRACTION_INVESTIGATOR_V3_PAID_RUN_READY` — zero provider calls in this assignment. `V1_RELEASE_HOLD` unchanged; nothing pushed, merged, deployed, or activated.

## Founder decision recorded

Paid Run 2's official result is accepted as **FAIL — 2/3 PASS**. inv-02 stays a genuine failed qualification case. Run 1 (0/3) and Run 2 (2/3) evidence directories, the v1/v2 manifests, and both grading reports are unmodified (v2 manifest still `c7192a0f…`, v2 grading contract still `7abda0d6…`; Run 2's `000*.json` / `grading-report.json` hashes re-checked after this work).

## Phase A — exact root cause

Scope: `machineValue = null`, `effectiveCorrection = null`, supported candidate present → expected `FOUND_CANDIDATE`.

1. **Generation order.** The provider emits structured-output properties in schema order — observed in all three Run 2 records. The v2 schema listed `classification` first and `explanation` third, so the model committed to the enum *before* writing its reasoning. In inv-02 the explanation then said "this is a FOUND_CANDIDATE situation" but the enum was already `CONFIRMED_EXISTING`. Nothing after generation reconciles the two, by design.
2. **The decision rule was not unambiguous for the empty record.** v2 said "Use FOUND_CANDIDATE only when the supported value differs from effectiveCorrection (or machineValue if there is no effectiveCorrection)". When both are null the model must compute the fallback itself and then decide whether a value "differs from" null; the prompt never said what to do when nothing is on record.
3. **The verifier is correct.** `verifyDocumentInvestigation` rejects `CONFIRMED_EXISTING` when the existing value is null (`confirmed_value_mismatch`). That fail-closed rejection is what Run 2 recorded, and it is unchanged.

## Phase B — minimal contract change (`e531283`)

- `lib/documentInvestigation.ts`
  - `DOCUMENT_INVESTIGATION_OUTPUT_JSON_SCHEMA` property order: `fieldKey, explanation, classification, …` (was `classification, fieldKey, explanation, …`). Same keys, types, enums, and `required`. Zod schemas untouched.
  - New `investigationExistingValue(scope)` = `effectiveCorrection ?? machineValue`. The verifier now calls it instead of computing the same expression inline, so the route and the verifier share one derivation, with no parallel truth path.
- `app/api/projects/[id]/documents/[documentId]/investigate/route.ts`
  - `CONTRACT_VERSION` → `document_extraction_investigation_v3`.
  - Request context adds `existingValue: investigationExistingValue(scope)`.
  - The two v2 FOUND/CONFIRMED prompt lines are replaced by four:
    - existingValue is the value on record; null when nothing is on record.
    - Write explanation before choosing classification: state existingValue, the supported value, and whether they are exactly equal; classification must agree with it. (Directive rule 6.)
    - If existingValue is null, CONFIRMED_EXISTING is never valid: a supported value is FOUND_CANDIDATE. (Rules 1–2.)
    - If existingValue is not null, CONFIRMED_EXISTING only on exact equality, FOUND_CANDIDATE when it differs. (Rule 3.)
  - Not-found, conflicting, and unavailable/limited-coverage prompt lines are unchanged. (Rules 4–5.)
- Not done, on purpose: no automatic rewriting of a model's classification, no verifier relaxation, no Zod or authority change, no grading-contract change beyond re-pinning hashes.

## Phase C — deterministic verification

Directive scenario → test (all in `lib/documentInvestigation.test.ts` unless noted):

| Scenario | Test |
|---|---|
| Null machine + null correction + valid candidate → FOUND_CANDIDATE accepted | `v3: empty record …` (synthetic); `v3: the same run-2 citations pass once classified FOUND_CANDIDATE` (real Run 2 inv-02 citations) |
| Existing machine value supported | T1 (existing) |
| Existing correction supported | T6, T7 (existing) |
| Missing evidence | T4 (existing), inv-04 fixtures |
| Limited / unreadable evidence | `v3: limited/unreadable evidence stays UNAVAILABLE_OR_INCOMPLETE …` (new) |
| Conflicting evidence | T5 (existing) |
| Incorrect classification rejected | `v3: inv-02 run-2 reply — CONFIRMED_EXISTING against an empty record still fails closed`; `v3: empty record …` |
| Correct classification accepted | as row 1 |
| Contract wiring | `lib/server/documentInvestigationRoute.test.ts` → `v3 repair: sends contract v3 with existingValue …` |
| Schema order | `v3: schema orders explanation before classification …` |

Exact-citation checks are untouched; the Run 2 inv-02 citations pass only because they are genuine contiguous substrings.

Gates: `lib/documentInvestigation.test.ts` + route test 36/36; with the grader suite and `lib/architecture/importBoundaries.test.ts` 131/131 (6 files) before the two matrix tests were added; `npx tsc --noEmit` clean.

## Phase D — versioned requalification (zero calls)

- Capture: `scripts/evaluation/ai-provider-campaign/freeze/freeze-v3-cohort.py` (a sibling of the v2 script, with v1/v2 scripts untouched). Disposable PG17 + PostgREST, 215 migrations replayed, same two founder-approved 2026-11-18 Goodlettsville replays, Claude client stubbed record-and-throw: **`FREEZE CAPTURE PASS: 3 cases, 0 provider calls`**, captured at route commit `e531283`.
- Capture checks: every body carries `contractVersion: document_extraction_investigation_v3`, `existingValue` equal to `effectiveCorrection ?? machineValue` (inv-02 `null`, inv-04 `null`, inv-07 `"GOD-H01"`), and a schema with explanation before classification.
- New manifest: `scripts/evaluation/ai-provider-campaign/frozen/independent-cohort-v3.manifest.json`
  - **SHA256 `5317d7daad6822e4bb989075552a9ce26215835da61894eeb1ab724239cb85d0`**
  - `responseContract: document_extraction_investigation_v3`; model `claude-sonnet-4-6`; `maxOutputTokens` 2400; ceiling $1; `callCaps.extraction_investigation` 3; zero retries (runner one attempt per case).
  - Request SHA256: inv-02 `97ab7ca4…fdada`, inv-04 `a41f8ab6…2386e`, inv-07 `70443c25…bc764`.
  - `sourcePath`/`sourceSha256`, `expectedOutcome`, `groundTruth`, `passCriteria` copied unchanged from v2 (which copied v1). The independent source-grounded expectations are preserved.
- Grading contract: `independent-cohort-v3.grading.json`, with the same expected classification/value/page as v2 (inv-02 FOUND_CANDIDATE "Phillips Heavy, Inc." p1; inv-04 NOT_FOUND nte_amount; inv-07 CONFIRMED_EXISTING "GOD-H01" p1), re-pinned to the v3 manifest and request hashes.
- **Zero-call preflight:** `{"status":"preflight_pass","manifestSha256":"5317d7da…85d0","maximumReservedUsd":0.185115,"calls":3,"providerCalls":0}`. Preflight re-hashes every source document and request body. v2 preflight re-run as a control: still `c7192a0f…`, $0.18297.
- **Recomputed budget:** $0.185115 maximum reservation (was $0.18297 for v2; the longer prompt and context add 236–243 bytes per request). For scale, Run 2 actually charged $0.033066.
- Offline grader compatibility (unmodified `acc3b3d` grader):
  - Synthetic correct replies → **PASS 3/3** (proves wiring only, not model quality).
  - Run 2's real replies regraded under v3 (copied to scratch, originals untouched) → **FAIL 2/3, inv-02 `verifier_confirmed_value_mismatch`**. The same wrong answer is still rejected, so no criterion was weakened.

## Phase E — paid-run readiness

Ready for a founder-authorized paid run of exactly 3 calls on manifest `5317d7da…`, ≤ $0.185115, zero retries, to a new out-of-repo directory. A pass would show that this classification failure mode is fixed on these three cases. It would not be broad qualification: three cases, one of them targeted by this change. Activation stays a separate decision under `V1_RELEASE_HOLD`.
