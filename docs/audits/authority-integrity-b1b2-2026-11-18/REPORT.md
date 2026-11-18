# Document authority integrity — B1 (F-2) and B2 (F-3), 2026-11-18

**Verdict:** `CORRECTED_WITH_RESIDUAL_RISKS`. Both defects are fixed in local commits and qualified offline. Nothing has been pushed, merged, deployed or activated, and there were no production reads or writes.

**Origin:** the native EML Phase A audit (`docs/audits/eml-native-support-phase-a-2026-11-18/AUDIT.md`, primary checkout, untracked).

## Baseline and commits

| | Commit | Tree |
|---|---|---|
| Baseline (`claude/gate3-complete`) | `3a8d557` | `7afd643` |
| F-2 | `5dd3265` | `05aae1b` |
| F-3 | `7a97c33` | `77ff070` |

The commits are on branch `claude/authority-integrity-b1b2`, stacked on `3a8d557`, in worktree `eightforge-os-authority-b1b2`.

`claude/gate3-complete` is being written by another session: D1 authority closure, which is uncommitted, including migration `20261117210000`. These commits stay on their own branch and must be rebased onto that work when it lands. They touch none of its files except `lib/projectFacts.ts`, where F-2 adds a small separate hunk.

## F-2: reference-only documents could govern

**Root cause.** `authorityTier('reference_only') = 1` ranked such a document lower but left it eligible. `selectGoverningDocument` and `resolveDocumentTruthCategoryIds.contract_identity` excluded nothing. As a result, a reference-only document governed the contract family, and became the validator's `contract_identity[0]`, whenever nothing outranked it. Two legacy paths repeated the defect:

- the Project Truth single-contract fallback;
- invoice and ticket intelligence's related-contract lookup.

**Correction.** One exported predicate in the existing precedence module, `isReferenceOnlyWithoutOperatorAuthority`, is used by all four paths. Only an explicit operator override makes such a document governing.

**What stays the same:**

- The document is still considered and listed.
- It still contributes to amendments.
- It is still available to diagnostics and relationship proposals.

**Before and after:**

| Scenario | Before (`3a8d557`) | After |
|---|---|---|
| Only document is reference-only | governs; `contract_identity=[ref]` | none governs; `contract_identity=[]` |
| Signed contract plus newer reference document | signed governs; `contract_identity=[signed, ref]` | signed governs; `contract_identity=[signed]` |
| Several reference documents | one governs | none |
| Project Truth with a lone reference document | "Governing Contract" = the reference document | unavailable |
| Invoice related to a reference-only "contract" | `linked_contract_present: true` | `false` |
| Operator override on a reference document | governs (`operator_override`) | unchanged |
| Supersession, draft, legacy null status, other families | — | unchanged |

**Residual risk (owner decision): superseded and archived documents.** These lose to any active candidate, but a *lone* superseded or archived contract still resolves as governing. This is deliberate legacy fallback (`orderedFamilyDocumentIds`, `selectedFamilyDocuments`). It is recorded by a characterization test and was not changed, because F-2 was scoped to `reference_only`.

**Residual risk: other families.** A reference-only rate sheet still governs the `rate_sheet` family when alone. F-2 was scoped to the contract.

## F-3: monetary magnitude

**Root cause.** Every NTE producer captured digits only (`[\d,]+(?:\.\d{1,2})?`), so "$1.5 million" became 1.5:

- `evidence_v1` `NTE_RE` + `parseMoney`;
- invoice intelligence and the rule-pack scans;
- `normalizeNode` `contract_ceiling`.

In `evidence_v1` that value also carried a `decimal` claim proof over "1.5". The A2 SQL replays that proof and **verifies** it; see the SQL control below.

**Correction.** One shared reader, `lib/extraction/money/monetaryExpression.ts` (`monetary_expression@1`):

- **Supported magnitudes** are thousand, million and billion, plus attached K and M. They are scaled by an exact decimal-string shift.
- **Withheld readings:**
  - truncated numbers and malformed grouping;
  - unsupported magnitudes;
  - ambiguous currencies;
  - non-amounts (section numbers, durations);
  - per-unit rates;
  - qualified amounts (proposed, estimated, approximate).
- **Change statements** are preserved and never withhold.

In `evidence_v1`:

- Conflicting ceilings within scope are withheld.
- A proof is emitted only for an exact amount.
- A scaled value is stored correctly but withheld with `claim_derived_value_unsupported`, a reason from the existing closed set.
- The diagnostic-only `monetary_expressions_v1` is written only for non-trivial readings.

| Input | Before | After |
|---|---|---|
| "$1,500,000" | 1500000, verified proof | unchanged (byte-identical proof) |
| "$1.5 million" | **1.5, verified proof** | 1500000, no proof, `claim_derived_value_unsupported` |
| "$750 thousand", "$2.25M" | 750, 2.25 | 750000, 2250000 |
| "$1.505 million" | 1.5 | withheld (`truncated_number`) |
| "CA$1,500,000" | 1500000 | withheld (`ambiguous_currency`) |
| two different NTEs | first one | withheld (`conflicting_amounts`) |
| "proposed not-to-exceed … $1.5 million" | 1.5 | withheld (`qualified_amount`) |
| "$25.00 per hour" | 25 | not a ceiling (`unit_rate`) |
| "…amount in Section 3.1 to $1.5 million" (legacy bare pattern) | 3.1 | 1500000 (section number skipped) |

## Qualification

- **Unit and regression tests**
  - F-2: 16 new tests; 5 failed before and all pass after.
  - F-3: 34 new tests (16 producer-level, 18 reader); 14 of the 16 producer-level tests failed before, all 34 pass after.
  - 344 related test files: 4,217 pass.
  - 3 timeouts under concurrent load each pass when rerun alone (33/33, 6/6, 9/9).
  - 1 pre-existing failure, the Golden transaction manifest, fails identically on `3a8d557`.
- **Corpus tests**
  - Command: `GOLDEN_CORPUS_ROOT` set to a scratch root with junctions to the current Golden/Goodlettsville and legacy TDOT/MDOT/MVSU folders.
  - Results are identical before and after: 19 pass, 5 skip, and 1 pre-existing Golden parity failure, which also fails on `3a8d557` because the relocated Golden folder has no workbook or manifest.
  - Goodlettsville, TDOT #89633 and MDOT parity pass.
  - Logs: `logs/corpus-tests-*.out`.
- **Frozen-corpus NTE measurement** (`logs/corpus-nte-*.json`)
  - 12 documents, with sha256 and byte length recorded: Golden contract, Goodlettsville contract and price sheet, Neenah signed contract, TDOT #89633 and four MOUs, MDOT, MVSU draft and Exhibit A.
  - The JSON files are **byte-identical** before and after: `nte_amount`, proof ids, withholdings and `contract_ceiling`.
  - The Neenah signed contract's governing NTE is $150,000 (located, replayable proof).
- **SQL controls**
  - Run in a disposable PG17 container on a 184-migration replay: `verify-gate3-claim-span-proofs` (13 PASS) and `verify-gate3-contract-fact-semantics` (2 PASS) both pass.
  - The F-3 control publishes real producer payloads through A1 and promotes them through A2:
    - Exact: `verified`, complete.
    - Scaled: `pending`, `claim_derived_value_unsupported`.
    - Legacy pre-fix artifact (1.5 over "1.5"): **`verified`**.
  - Run 1 failed on fixture shape (incomplete candidate inventory), was fixed, and run 2 passed. Both logs are kept.
- **TypeScript:** `tsc --noEmit` passes (needs an 8 GB heap).
- **Production build: not run.** Turbopack refuses the worktree's junctioned `node_modules` ("points out of the filesystem root"). This is an environment limit, not a code error.

## Residual risks

1. **SQL `decimal` transform.** The SQL replays only the captured digits, so the TS producer is the sole guard against a magnitude-truncated proof. Any payload already published by pre-fix code with an "$X million" NTE remains verifiable.
   - Gate 3 is not in production, so this affects disposable and local data only.
   - Hardening the SQL means checking the text after the capture for a magnitude word. That is a migration and needs owner scope.
2. **Scaled amounts are never verified.** Verifying them needs a new `scaled_decimal` transform, mirrored in TS and SQL, under its own ADR. Until then they are stored as unverified.
3. **Conflict detection is limited.** It applies only to the `evidence_v1` path. The legacy scans keep first-match semantics, with the new guards.
4. **Bare-number legacy patterns have no currency.** "not to exceed 1,500,000" without a "$" is still read; only magnitude, truncation and non-amount guards apply.
5. **Superseded/archived lone-document fallback and reference-only non-contract families.** These are unchanged; see F-2.
