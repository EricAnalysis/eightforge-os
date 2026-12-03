# V1 A–D real-corpus qualification

**Date:** 2026-11-28
**Release:** `V1_RELEASE_HOLD` maintained. Golden is **not accepted**.
**Code under test:** `75d0535944803cfe5e34981f27ffa9fe53beaf27` (tree `bcbe83c27535b0fe8758bb7e93c1de2139c4b6fa`). The tracked worktree was clean at the start and end of every run. The reported `e0ea267` is an ancestor.
**Environment:** offline local corpus only.
- No production access, push, merge, deployment, feature activation or source-document modification.
- No expected value, page range or document was fabricated or changed.

**Authors.** Codex began this qualification. It ran pinned Golden, Golden pricing parity, geometry, DN, the remaining real suites and the complete export, and left an uncommitted draft of this file. Claude completed it:
- the untracked sources Codex had not run;
- source identity for the geometry corpus;
- a bisect of the DN change;
- the Phase B and Forgewing diagnostics;
- the classification below.

Codex's draft is preserved byte-for-byte at `C:/Dev/eightforge-real-corpus-evidence/2026-11-28/claude-continuation/codex-draft-V1-REAL-CORPUS-QUALIFICATION.md` (SHA-256 `d637fe8b…`). Codex's evidence files are hashed as found in `claude-continuation/codex-evidence-as-found.sha256`.

**Result.** 5 real-corpus failures, plus 2 suites blocked by missing input. **No confirmed product defect.** No product code was changed by this qualification.

## 1. Corpus inventory

Corpus roots (outside the repository; reached only through environment variables):
- `<V1>` = `C:/Users/ADMS Thompson/Desktop/EightForgeTrainingDocsV1` (Golden, Goodlettsville, Neenah, Escambia);
- `<DT>` = `C:/Users/ADMS Thompson/Desktop/EightForgeDocTrainning` (TDOT, MDOT, MVSU, ST Louis, Contract and Rates).

The originals were only read. Codex made hashed copies of TDOT and MDOT under `golden/legacy-pricing-mirror/`; those copies were not used here.

| Source | SHA-256 | Classification |
|---|---|---|
| Golden contract and price sheet PDF | `922161a5…1e8f` | Available, verified (matches the manifest pin) |
| Golden invoice 2026-002 cover | `af399fea…3282` | Available, verified |
| Golden invoice 2026-003 cover | `a530233b…55c0` | Available, verified |
| Golden complete export `ticket_query_20261118_191925.xlsx` | `958cbb2b…c5f7` | Available, identity verified. **Substituting it for the pinned workbook requires owner approval.** |
| Golden pinned workbook `ticket_query_20260404_191302.xlsx` (`86cb49a0…`) | — | **Missing.** Searched again 2026-11-28 under both roots. No substitute was used. |
| Golden invoice 2026-007 cover PDF | — | **Missing** |
| Golden operator pricing page range | — | **Requires operator approval.** Machine hints are provisional only. |
| TDOT SWC 820 contract #89633 | `7e60675c…e58a` | Available, verified (matches the test pin) |
| TDOT Phase 0 package `v1.0.0-draft` | constituent manifest `74b640fe…` | Available, verified by the harness's own package checks |
| MDOT executed contractor agreement | `ab8cf606…34ca` (12,365,092 bytes) | Available, **identity unverified**: the repository has no pinned hash |
| DN12189513 contract | `69247bff…b272` | Available, verified (matches the test pin) |
| Custom Tree contract (ST Louis) | `7db7f724…f4a9` | Available, unpinned |
| Bentonville Horner IFB-24-63 | `fa92143f…666a` | Available, unpinned |
| Hillsdale FEMA demo price sheet | `596adacc…7537` | Available, unpinned |
| Post Disaster (Bentonville) | `840b698a…7e12` | Available (Codex run) |
| MVSU Exhibit A | `f76c4a98…58f8` | Available (Codex run) |
| Neenah EML | `05907e6a…7c8b` | Available (Codex run) |
| Goodlettsville price sheet | in-repo fixture `lib/contracts/__fixtures__/goodlettsville_price_sheet.pdf` | Available, verified in-repo |

## 2. Tests executed

Logs are under `C:/Dev/eightforge-real-corpus-evidence/2026-11-28/`: Codex's in `golden/`, `geometry/` and `dn-amendments/`, Claude's in `claude-continuation/`. Each Claude run records its command, environment (paths shortened to `<V1>`/`<DT>`) and exit code in `<name>.cmd.txt`, and the code identity in `identity.txt`. No secret values are recorded.

| # | Suite and command | Environment | Result | By |
|---|---|---|---|---|
| 1 | `canonicalGoldenFullChainRealFixtureParity.test.ts` | `RUN_GOLDEN_REAL_FIXTURE_TESTS=1`, `GOLDEN_CORPUS_ROOT=<V1>/Golden Project-Williamson` | **1 skipped, 0 run**: the pinned workbook is absent. A skip is not a pass. | Codex |
| 2 | Golden complete-export qualification (`scripts/evaluation/golden/qualify-golden-complete-export.ts`) | `GOLDEN_COMPLETE_EXPORT_ROOT` | 12 of 13 checks pass. **`G4_invoice_2026-007_pdf` fails: source missing.** Every row survives (5,233), duplicates are kept, eligibility is preserved, workbook invoice totals match, G5 lineage holds, the run repeats. | Codex |
| 3 | `canonicalPricingRealFixtureParity.test.ts` (Golden root) | `GOLDEN_CORPUS_ROOT=<V1>/Golden Project-Williamson` | **1 failed** (Golden row 6.9), 1 passed (Goodlettsville), 2 skipped (TDOT and MDOT are not siblings of the moved Golden root) | Codex |
| 4 | same suite, TDOT and MDOT | `GOLDEN_CORPUS_ROOT=<DT>/Training Projects/Golden Project-Williamson`, a deliberately absent Golden dir so TDOT and MDOT resolve as real siblings | **3 passed** (Goodlettsville, TDOT, MDOT), 1 skipped (Golden, absent by construction) | Claude |
| 5 | `canonicalGeometryCorpusQualification.test.ts` | `E2_CUSTOM_TREE_PDF`, `E2_HORNER_PDF`, `E2_MDOT_PDF`, `E2_HILLSDALE_PDF` | **12/12 passed.** Codex's run recorded no source paths; Claude re-ran it with identified sources (above). | Codex, Claude |
| 6 | `canonicalGeometryDnIdentityStability.test.ts` | `DN_PRICED_SCHEDULE_SOURCE_PDF` | **1 failed** (layer hash) | Codex |
| 7 | `pagePricedScheduleDnCorpusRegression.test.ts` | `DN_PRICED_SCHEDULE_SOURCE_PDF` | **1 failed** (persisted count), 15 passed | Codex |
| 8 | `forgewingPricingProposalV2PhaseB.real.test.ts` | `TDOT_PHASE1_SOURCE_PDF`, `DN_PRICED_SCHEDULE_SOURCE_PDF` | **1 failed** (non-deterministic replay) | Codex |
| 9 | `pagePricedScheduleCorpusRegression.test.ts` | TDOT source and package | 3/3 passed | Codex |
| 10 | `nativeTableSemanticRoles.real.test.ts` | `GATE3_POST_DISASTER_PDF`, `GATE3_MVSU_EXHIBIT_A_PDF` | 2/2 passed | Codex |
| 11 | `contractIntelligence.realFixtures.audit.test.ts` | in-repo real fixtures | 5/5 passed | Codex |
| 12 | `neenahEml.acceptance.test.ts` | `NEENAH_CORPUS_ROOT` | 7/7 passed | Codex |
| 13 | `tdotPhase1Harness.test.ts` | TDOT source and package | **18/18 passed** | Claude |
| 14 | `benchmarkSourceLayer.real.test.ts` | Golden root, DN source | **3/3 passed** | Claude |
| 15 | `forgewingPricingCorpusRun.test.ts` | `RUN_FORGEWING_PRICING_REAL_FIXTURE_TESTS=1` | **1 failed** (Goodlettsville smoke), 18 passed | Claude |

Every real-corpus test that can run locally has now been run. The single exception is Golden full-chain, which is blocked by the missing workbook.

## 3. Discrepancy classification

| # | Failure | Class | Demonstrated behavior |
|---|---|---|---|
| F-1 | Golden pricing parity: "authored-correction row 6.9 must survive assembly" | **Unapproved operator page scope**, plus an expectation that predates the scope rule | The test was last changed 2026-08-02. Pricing scope became fail-closed on 2026-08-13 (`lib/contracts/pricingSourceScope.ts`). Without an operator-confirmed page range, the 57 source tables and 212 table rows yield 0 canonical-eligible rate rows. The test supplies no guidance. The three expected rows (6.9, 3.25, 5.4) are authored-value corrections, and the test itself asserts `approval.eligible === false` for them. This is correct withholding, not a defect. The Goodlettsville zero-row pass in run 3 is vacuous. |
| F-2 | DN closure: `persisted_observation_count` 189, expected 78 | **Stale expected fixture after an intentional change** | Bisected over `lib/extraction` from `98d345d` (good, 78) to HEAD. The first bad commit is `8c055ec` (2026-10-04, "durable unresolved priced-page evidence"), whose message states that role-less cells, unattached role-less tokens and withheld-page rows "are now materialized as durable observations … never closure". All 111 added tokens are on the reconstructed page 106; none is missing. Accepted refs (63), diagnostic refs (15), closure status, observation IDs, reconstruction hash and proposals are unchanged. The suite skips without its environment variable, so the change was never measured on DN. |
| F-3 | DN identity: `observationLayerHashWithoutE2Sidecar` changed | **Stale expected fixture**, the same cause as F-2 | The layer hash follows the persisted set. Every ID, digest, proposal ID, reconstruction hash and token-geometry hash in the same assertion is unchanged. |
| F-4 | Phase B: `forgewing_v2_phase_b_non_deterministic_replay` | **Test infrastructure defect** (evaluation script, not product) | The only differing values are `page_extraction_coverage_v1.performance.{native_extraction_ms, preflight_ms, total_through_reconciliation_ms}`, wall-clock timings added 2026-09-14 (`ac9a7b1`). `scripts/evaluation/runForgewingPricingCorpus.ts` hashes the whole extraction payload into its opaque `extractionSnapshotId`, and from that every `candidateId`. No product identity or digest hashes these fields. The established primitive for this already exists, `stripVolatileExtractionFields` (`lib/evaluation/pinnedEvaluationCapture.ts`). **Not changed here**: it would change every corpus snapshot and candidate ID that the label-linkage evidence pins. That needs its owner's review. |
| F-5 | Forgewing Goodlettsville smoke: `promptTemplateVersion` v3 (expected v1), `smokeStatus` `measured_forgewing_smoke` (expected zero candidates) | **Stale expected fixture** | The prompt has been `v3` since `7149168` (2026-08-24); the test was last changed 2026-08-23. The run stays `authority: non_authoritative_measurement`, `promotionEvidence: false`, `pricingCorrectnessEvaluated: false`, with an injected deterministic provider. |
| B-1 | Golden full-chain skipped | **Missing source evidence** | The pinned April workbook is absent |
| B-2 | Complete export `G4_invoice_2026-007_pdf` | **Missing source evidence** | The invoice 2026-007 cover PDF is absent |

**Confirmed product defects: none.** F-2, F-3 and F-5 are opt-in fixtures that were not updated after intentional, documented changes. Refreshing them would change expected values, so it is left for an explicit review rather than done to make the tests pass. F-4 is an evaluation-script determinism defect with a known one-line correction, also left for review.

## 4. Golden closure

| Item | Status | What the owner must provide or decide |
|---|---|---|
| Row 6.9 (with 3.25 and 5.4) | Not qualified (F-1) | An operator-confirmed Golden pricing page range (`contract_upload_guidance`) bound to contract SHA-256 `922161a5…1e8f`. The positive and withholding parity tests must then run with that same guidance. Expected values stay unchanged. |
| Invoice 2026-007 cover | Missing (B-2) | The source PDF |
| Pinned April workbook | Missing (B-1) | Either the file (`86cb49a0…`), or an approved, versioned manifest change registering the complete export `958cbb2b…c5f7`. The equivalence evidence is the G5 lineage: the export minus invoice 2026-007's 170 rows reproduces every pinned rollup (see run 2 and `docs/audits/v1-final-qualification/GOLDEN-FULL-CHAIN-QUALIFICATION.md`). Accepting it is an owner decision. |
| **Golden acceptance** | **Not accepted** | All three items above |

## 5. Authority safety on real sources

| Property | Real-corpus evidence | Coverage limit |
|---|---|---|
| No unsupported rate promoted | Golden: 0 canonical-eligible rows without an operator range (F-1, fail-closed). DN: "excludes Extended Amount and every other unnamed column", "keeps the trailing bid total out", "publishes every authored priced row and no others". Post Disaster: "estimated totals are never rates". TDOT and MDOT parity pass. | Extraction and assembly level; the rows were not served through A1/A2 in these runs |
| No invoice rows lost silently | Complete export G2 (every one of 5,233 rows survives, distinct tickets not collapsed, an exact duplicate is kept twice) and G3; the parity ledger checks that every row is emitted, suppressed or attributed as lost | Workbook path only |
| Authoritative totals unchanged without evidence | Complete export G4 workbook totals (2026-002 $534,757.10, 2026-003 $280,802.25, 2026-007 $60,120.50) and G5 lineage | 2026-007 has no PDF (B-2) |
| No unverified trace promoted | **No real-corpus test.** Covered by the synthetic integrated harness: A–D completion report, a1–a5 | — |
| Governing amendment precedence not bypassed | **No real-corpus amendment case.** None of the available real sources is a base-plus-amendment set. Covered synthetically: harness a3, b03, s5, e5–e7, the 208 matrix and the SQL cross-document suite. | Reported separately |
| Operator corrections attributed correctly | **No real-corpus test.** Covered synthetically: S3, harness e1/e2/e4, PostgREST correction route | — |
| Date or compensation applicability not hidden | **No real-corpus test.** Covered synthetically: SQL Case A/B 83/83, availability 7/7, cross-document 13/13 | — |
| Identity and determinism | DN IDs, digests and reconstruction byte-stable; TDOT Phase 1 invariant to manifest identity; geometry 12/12 | F-4 (evaluation script only) |

## 6. Remaining operator decisions

1. Golden pricing page range (F-1).
2. Pinned workbook, or approve the complete-export manifest substitution (B-1).
3. Invoice 2026-007 cover (B-2).
4. Approve refreshing the stale opt-in fixtures F-2, F-3 and F-5, using this evidence and the `8c055ec` and `7149168` rationale.
5. Approve the F-4 evaluation-script correction (strip volatile fields before hashing), accepting that corpus snapshot and candidate IDs change.

## 7. Codex acceptance additions

1. Verify the code identity (`75d0535` / `bcbe83c`, or a later descendant whose `git diff --stat` against it touches no `lib/extraction`, `lib/contracts`, `lib/evaluation` or `scripts/evaluation` file), and that the source hashes match §1.
2. Re-run runs 4, 13, 14 and 15 from `claude-continuation/*.cmd.txt` (each with its environment), and Codex's runs from its `*-command.txt` files.
3. Reproduce F-2's cause with `claude-continuation/bisect-step.sh` (good = 78), or by checking out `8c055ec^` and `8c055ec`.
4. Reproduce F-4 with `claude-continuation/phaseb-replay-diff.ts` and `extract-payload-diff.ts` (`npx vite-node --config vitest.config.ts <file>`). Only `performance.*_ms` should differ.
5. Do not count any skipped suite as passing. Do not accept Golden until §4 is closed.

The disposable bisect worktree `C:/Dev/eightforge-dn-bisect-20261128` (detached, `node_modules` junction to this worktree) is kept and can be removed once the evidence is accepted.
