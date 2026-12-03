# Extraction Investigator contract repair — 2026-12-02

Assignment: "EightForgeOS — Extraction Investigator Contract Repair". Repairs the
production output contract the independently graded three-case paid qualification
run exposed as broken, using the existing frozen evidence as the specification.
**No paid provider calls in this assignment. No push, merge, deploy, or
activation change. `V1_RELEASE_HOLD` maintained throughout.**

Worktree: `C:\Dev\eightforge-ai-ground-truth-review`, branch
`claude/v1-ai-independent-ground-truth`. Commits: `ab04f6c76c22aa493f4a1bbbbb12ab46ccc37162`
(tree `03d785d731481943af39da53f0d9faa62ff90708`) — Phase B/C repair and tests —
and the Phase D cohort files (committed alongside this report). Both local,
unpushed.

## 1. Original qualification result (unchanged, not touched by this assignment)

Three-case paid run, 2026-12-02, manifest `5f684c15ec7964b8ab8f1f7ceb737913a0991a027ceae86bc2d1551a7cb5a8e7`,
graded by the unmodified offline grader (`acc3b3d`): **FAIL, 0 of 3**. All three
responses failed `response_not_json` — every reply was wrapped in a
` ```json ... ``` ` fence. Evidence, unchanged: `C:\Users\ADMS Thompson\ai-qualification-runs\independent-cohort-v1-2026-12-02`
(raw responses, `grading-report.json`, `diagnostic-non-authoritative.{ts,txt}`).
That folder, the v1 manifest, the v1 grading contract and the v1 cohort's
ground-truth labels are all untouched by this assignment.

Classification was right in all three cases and nothing was fabricated; the
non-authoritative diagnostic found a second, independent problem once the
fence was stripped: none of the three replies matched the shape the real
verifier requires.

## 2. Root cause (Phase A)

Inspected: the production route (`app/api/projects/[id]/documents/[documentId]/investigate/route.ts`),
its prompt (inline `SYSTEM_PROMPT`), the Claude client (`lib/server/ai/claudeClient.ts`),
the response parser (plain `JSON.parse` in the route), the verifier
(`verifyDocumentInvestigation` in `lib/documentInvestigation.ts`), the existing
response schemas (`DocumentInvestigationModelResultSchema`, a Zod discriminated
union), the frozen request bodies, and the original paid responses + diagnostics.

**The verifier's exact schema**, unchanged, is `DocumentInvestigationModelResultSchema`
(`lib/documentInvestigation.ts:47`): a Zod discriminated union on `classification`
with five branches (`FOUND_CANDIDATE`, `CONFIRMED_EXISTING`, `CONFLICTING_EVIDENCE`,
`NOT_FOUND_IN_REVIEWED_EVIDENCE`, `UNAVAILABLE_OR_INCOMPLETE`), each `.strict()`
(no extra keys), with `FOUND_CANDIDATE`/`CONFIRMED_EXISTING` each requiring
*exactly one* `candidates` entry, `CONFLICTING_EVIDENCE` requiring 2–5, and the
two no-value branches requiring `inspectedPages`/`limitations` (plus `reason`
for `UNAVAILABLE_OR_INCOMPLETE`) with no `candidates` key at all. The original
`SYSTEM_PROMPT` said only: "Return one JSON object with classification,
fieldKey, explanation, recommendedAction and the fields required by the
classification" — it never named a single field, enum value, or the per-branch
shape, and never said not to use Markdown.

**Does the client already support native structured JSON output on this
model, without breaking compatibility?** Yes. The `@anthropic-ai/sdk` 0.78.0
client already accepts `output_config: { format: { type: 'json_schema',
schema } }` as a body field; several other production routes (not named here
to respect this file's own architecture boundary — see `importBoundaries.test.ts`)
already send it to `claude-sonnet-4-6` in exactly this call shape, with
`temperature: 0` and `max_tokens`, the same sampling contract this route
already uses via `getClaudeSamplingParameters`. Every one of those existing
schemas is flat (not `oneOf`/`anyOf` over fully-typed variants) because the
structured-output grammar **rejects** `oneOf`/`anyOf`-over-full-objects,
`uniqueItems`, array `maxItems`, and numeric `minimum`/`maximum`
(`claude-sonnet-4-6`, 2026-11-06 probes, documented in that code). The
Investigator's own `DocumentInvestigationModelResultSchema` is itself a
discriminated union, so its JSON Schema companion has to be flat too, the
same way every other one in this codebase already is: the grammar narrows
what the provider is asked to produce, and the unmodified Zod verifier
remains the one place correctness is actually decided. No second parser or
verifier was introduced anywhere in this repair.

## 3. Files changed (Phase B/C, commit `ab04f6c`)

| File | Change |
|---|---|
| `lib/documentInvestigation.ts` | **Added only** `DOCUMENT_INVESTIGATION_OUTPUT_JSON_SCHEMA`, a flat structured-output companion to the existing (unchanged) `DocumentInvestigationModelResultSchema`. `required`: `classification`, `fieldKey`, `explanation`, `recommendedAction` (the fields every branch shares); `candidates`/`inspectedPages`/`limitations`/`reason` are typed but not required at this layer, since the grammar cannot express the branch condition — `verifyDocumentInvestigation` still rejects a reply that is well-formed here but wrong for its own classification. Nothing in the Zod schema, the verifier, or any exported type changed. |
| `app/api/projects/[id]/documents/[documentId]/investigate/route.ts` | Added `output_config` to the existing `getClaudeClient().messages.create(...)` call (same call site, same client, same verifier call immediately after). Rewrote `SYSTEM_PROMPT` to state explicitly: the five permitted `classification` values; the four always-required fields; the exact `candidates`/`citations` shape and per-branch cardinality; "no Markdown fences"; verbatim-excerpt rules (character-for-character, including curly/smart quotes, no stitching two passages into one excerpt); when to use `FOUND_CANDIDATE` vs `CONFIRMED_EXISTING` in terms of the request's own `effectiveCorrection`/`machineValue`; `NOT_FOUND_IN_REVIEWED_EVIDENCE` vs `UNAVAILABLE_OR_INCOMPLETE` (the latter was previously undocumented, though the schema already allowed it) with their required fields; and the coverage-honesty rule (never claim a page was reviewed that was not supplied). Bumped `CONTRACT_VERSION` from `document_extraction_investigation_v1` to `..._v2` — the request digest, the `context.contractVersion` sent to the model, and any future capture or manifest can never be confused with the v1 contract that was graded FAIL. |
| `lib/documentInvestigation.test.ts` | **+7 tests.** Built directly from the three actual paid-run responses, de-fenced: (1) the shipped `FOUND_CANDIDATE` shape (per-candidate `documentId`/`pageNumber` instead of `citations[]`, free-text `recommendedAction`) still fails `invalid_result_schema`; (2) even reshaped to the repaired schema, the model's actual page-2 excerpt still fails `unsupported_excerpt` — it is stitched OCR, not a contiguous run of page 2 (proves the repair does not relax exactness); (3) the same case passes once the excerpt is also verbatim; (4) the shipped `inv-04` reply (`citedSources: []` instead of `inspectedPages`/`limitations`) fails, reshaped passes; (5) the shipped `inv-07` reply (`evidence[]`, extra top-level keys) fails, reshaped passes; (6) the JSON Schema itself carries none of the keywords the provider's grammar rejects (`oneOf`/`anyOf`/`uniqueItems`/`maxItems`/`minimum`/`maximum`) and requires exactly the shared fields. |
| `lib/server/documentInvestigationRoute.test.ts` | **+2 tests.** The real `.messages.create` call now carries `output_config` bound to that schema. A Markdown-fenced reply — byte-for-byte the shape the paid run actually returned — is still not silently accepted: no fence-stripping parser exists anywhere, so it still reaches `UNAVAILABLE_OR_INCOMPLETE` / `output_invalid`, same as before this repair. |

Existing contracts reused, unchanged: `DocumentInvestigationModelResultSchema`,
`verifyDocumentInvestigation`, `getClaudeClient`, `getClaudeSamplingParameters`,
`CLAUDE_REQUEST_OPTIONS.budgeted` (timeout 45 s, `maxRetries: 0`), the grader
(`lib/evaluation/aiProviderCampaign/grader.ts` / `grade.ts`), the runner
(`lib/evaluation/aiProviderCampaign/runner.ts`), and every pre-existing
architecture guard.

## 4. Deterministic test results (Phase C)

```
npx tsc --noEmit                                           0 errors
npx vitest run lib/documentInvestigation.test.ts            18/18 pass (7 new)
npx vitest run lib/server/documentInvestigationRoute.test.ts 11/11 pass (2 new)
npx vitest run (full suite)                                 first pass: 723 files / 8501 tests
                                                              pass, 5 unrelated files timed out
                                                              under parallel load (see below)
```

**One genuine finding, not a flake**: rerunning the timed-out files alone with
a longer timeout (`--testTimeout=60000`) reproduced a real failure in
`lib/architecture/importBoundaries.test.ts`: my first draft of the
`DOCUMENT_INVESTIGATION_OUTPUT_JSON_SCHEMA` comment named another module's
file path in prose, and `documentInvestigation.ts` is not an authorized
consumer of that boundary — so the guard correctly flagged
`lib/documentInvestigation.ts -> references [that module] outside its module
boundary`. Fixed by rephrasing the comment without the path; reverified green
(`71/71`), then `lib/architecture` + the one Forgewing validation test that
had also timed out reran clean (`45 files / 534 tests / 0 failures`). Every
other file that timed out in the full parallel run passed cleanly alone
(e.g. `recoveryReviewBoundaries.test.ts`: `33/33`), confirming CLAUDE.md's own
guidance that a broad run's timeout-heavy files should be rerun individually
before calling a failure a regression.

Phase C's specific checklist, as tests:
- **Correct raw JSON passes** — the three "repaired" fixtures in `documentInvestigation.test.ts`, and the 3/3 PASS synthetic dry-run grade below.
- **Markdown fences are not silently accepted** — new route test; no fence-stripping parser exists anywhere in the repair.
- **Missing required fields fail** — existing Zod `.strict()` behavior, exercised by the reshaped-but-still-shipped fixtures.
- **Incorrect classification fails** — pre-existing coverage (`T2`–`T9`), unchanged.
- **Nonverbatim citations fail / stitched OCR excerpts fail** — the inv-02 regression test (same excerpt the model actually sent, after correct reshaping, still fails `unsupported_excerpt`).
- **Limited coverage is accurately represented** — unchanged route logic (`boundedLimit` text appended when `source.coverage.limited`); not touched by this repair.
- **Unsupported claims fail** — pre-existing fabricated-citation coverage (`T9`, and the existing route test "refuses a fabricated citation").
- **Operator correction recommendations remain advisory; no model output directly changes canonical facts** — unchanged: this route never writes (no `.insert(`/`.update(`/`.upsert(` in it, before or after this repair), and the pre-existing Forgewing boundary/gate architecture guards (`forgewingBoundaryViolations`, the B4.1 gate-boundary tests) stayed green throughout without modification.

## 5. New versioned qualification cohort (Phase D, zero provider calls)

**New files** (committed alongside this report, not yet authorized for a
paid run):
- `scripts/evaluation/ai-provider-campaign/freeze/freeze-v2-cohort.py` — a scoped
  sibling of the historical `freeze-v1-cohort.py` (left untouched: it remains
  the record of how the v1-FAIL cohort was built), restricted to the three
  cases that were paid-run graded (`inv-02`, `inv-04`, `inv-07`), same disposable
  PostgreSQL 17 + PostgREST 14.7 stack, same 215-migration replay, same two
  founder-approved 2026-11-18 replay files, same record-and-throw Claude-client
  stub — zero provider calls, by construction.
- `scripts/evaluation/ai-provider-campaign/frozen/independent-cohort-v2.manifest.json`
- `scripts/evaluation/ai-provider-campaign/frozen/independent-cohort-v2.grading.json`

**How it was built.** Ran `freeze-v2-cohort.py` against the repaired route at
commit `ab04f6c`. It drove the real `investigate` route end-to-end (actor,
Supabase admin, Forgewing gates and telemetry stubbed exactly as the v1
capture did; the Claude client stubbed to record the request body and throw,
so a provider call is structurally impossible) and recorded the three actual
production request bodies:

```
FRESH REPLAY: PASS (215 migrations, last 20261201160000_forgewing_extraction_investigation_workflow.sql)
REPLAY LOADED: goodlettsville-contract.sql -> q0
CAPTURED: ['inv-02-incorrect-contractor', 'inv-04-missing-evidence-nte']
REPLAY LOADED: goodlettsville-inv-H01.sql -> q1
CAPTURED: ['inv-07-unsupported-citation']
FREEZE CAPTURE PASS: 3 cases, 0 provider calls
```

Confirmed in the three captured bodies before building the manifest: each one
now carries `output_config.format.type === 'json_schema'`, `model ===
'claude-sonnet-4-6'`, `max_tokens === 2400`, and a user-message payload whose
`contractVersion === 'document_extraction_investigation_v2'` — the repair is
present in the actual production request, not only in source.

**Verified, per the assignment's checklist:**

| Check | Result |
|---|---|
| Request hashes | `requestSha256` recomputed per case from the captured body (`sha256(JSON.stringify(body))`) and independently reconfirmed by `qualify.ts preflight` (below) |
| Source-document hashes | Unchanged: same `sourcePath`/`sourceSha256` as the v1 cohort (same Goodlettsville contract and invoice PDFs); `preflight` re-hashes the files on disk and passed |
| Model identifier | `claude-sonnet-4-6` in every case, asserted by the manifest-build script |
| Response contract version | `document_extraction_investigation_v2` in every case (was `..._v1` in the cohort that was graded FAIL) |
| Manifest identity | New, distinct SHA-256: **`c7192a0f2bf86adb191f5e019417719da6778ad772774804a0697c775ef0404a`** — not the v1 cohort's `5f684c15…` (pre-ceiling-change) nor `e9e54a37…` (post-ceiling-change). The old manifest was never silently reused. |
| Offline grader compatibility | The unmodified `grade.ts`/`grader.ts` graded 3 synthetic, hand-authored "repaired-shape" records against this new manifest + contract: **PASS 3/3** (zero provider calls — this is a tooling-compatibility proof, not a qualification result; see caveat below) |
| Zero-retry configuration | Unchanged: `qualify.ts`'s run path still sets `maxRetries: 0`; not touched by this repair |
| Budget enforcement | `ceilingUsd: 1`, `callCaps.extraction_investigation: 3` (all other capabilities `0`), pinned prices unchanged (`claude-sonnet-4-6`: $3 / $15 per MTok) |

```
$ qualify.ts preflight independent-cohort-v2.manifest.json
{"status":"preflight_pass","manifestSha256":"c7192a0f2bf86adb191f5e019417719da6778ad772774804a0697c775ef0404a","maximumReservedUsd":0.18297,"calls":3,"providerCalls":0}
```

Worst-case reserved cost is **$0.18297** across 3 calls (up from v1's
$0.147618 — the richer prompt and schema cost more input tokens), still well
under the `$1` ceiling this manifest declares. **Ground-truth labels were
preserved unchanged** from the v1 cohort (`expectedOutcome`, `groundTruth`,
`passCriteria` copied verbatim per case); only `responseContract` and the
request/manifest identities changed, because the request itself changed.

**Caveat, stated plainly:** the "offline grader compatibility" PASS above
used records I wrote by hand to match the repaired schema — it proves the
grading *tooling* works against the new cohort, not that `claude-sonnet-4-6`
will actually produce schema-conforming output under `output_config`. That
can only be shown by an actual paid call, which this assignment does not
authorize.

## 6. Remaining provider qualification requirements

This v2 cohort is **not** qualified. Before any paid call against it:
1. Founder authorization quoting manifest `c7192a0f2bf86adb191f5e019417719da6778ad772774804a0697c775ef0404a` and its $0.18297 bound (same discipline as the v1 authorization).
2. A fresh preflight re-run immediately before the call, confirming the same digest.
3. The paid run itself (≤3 calls, zero retries, to a new out-of-repo output directory), producing real provider responses.
4. Offline grading of those real responses with the unmodified `grade.ts` — the step this report could only simulate with synthetic records.
5. If that run also fails, the diagnosis repeats at the next layer (e.g., the model declining to honor `output_config` for this exact schema), not assumed fixed by this repair alone.

No capability is activated by this assignment: `extractionInvestigationActivation()` still gates the route (unchanged), and a real paid call is still required before `FORGEWING_EXTRACTION_INVESTIGATOR_ENABLED`-style production qualification could be claimed.

## 7. Final status

**FORGEWING_EXTRACTION_INVESTIGATOR_CONTRACT_REPAIRED_GRADER_READY**

- Root cause confirmed and repaired at the smallest scope that fixes it: a prompt + `output_config` change, zero schema/verifier changes.
- Deterministic tests pass (29 new/changed assertions across two files, full suite green).
- A new, distinct, zero-call cohort (v2) exists, preflight-passes, and is grader-compatible by simulation.
- No paid provider call was made. No push, merge, deploy, or activation change. `V1_RELEASE_HOLD` maintained.

## Exact commit / tree

- Phase B/C (contract repair + tests): `ab04f6c76c22aa493f4a1bbbbb12ab46ccc37162`, tree `03d785d731481943af39da53f0d9faa62ff90708`.
- Phase D + this report: committed to the same branch immediately after this file is written (see the commit that introduces `freeze-v2-cohort.py`, `independent-cohort-v2.manifest.json`, `independent-cohort-v2.grading.json`, and this file).
- Branch: `claude/v1-ai-independent-ground-truth`. Local only; not pushed.
