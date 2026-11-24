# V1 Critical Authority Remediation — Report

**Disposition: `V1_AUTHORITY_REMEDIATION_WITH_BLOCKERS`**

Branch `claude/v1-authority-remediation`. Local only: nothing pushed, merged, deployed or activated. Every database used was disposable (a WSL PostgreSQL 18.4 cluster per run, created and removed by the runner). No persistent Docker environment was touched.

## 1. Audited baseline

| | Commit | Tree |
|---|---|---|
| Codex audit baseline | `1afec478faf5480fdac8821e381a43a15d3c225f` | `f3a1c1550447ac960609efce6acb45045c2de1d5` |
| Latest qualified candidate (Golden spreadsheet fix `c0f2009`) | `7af760c` (contains `c0f2009`, tree `c22bc5a` lineage) | `1409925` |

The remediation branch starts from `7af760c`, so the Golden spreadsheet correction is preserved. The Golden output was re-verified as byte-identical (§9).

Source audit: `INDEPENDENT-V1-AUDIT.md` (Codex, 2026-11-21), read from the reported location.

## 2. Reproduced defects (failing controls before any fix)

| Finding | Control | Before | After |
|---|---|---|---|
| A-01: Project Truth resolves a withheld, stale, duplicate or conflicting NTE | `lib/projectFactsGovernedCeiling.test.ts` (A-01 part) | 10/12 fail (2 controls pass) | 12/12 |
| A-02: a stored `contract_document_id` bypasses precedence; the hook serves legacy while loading | same file (A-02 part) | (included above) | pass |
| A-04: reference-only pricing governs the Validator; reference-only "amendments" supply terms | `lib/validator/projectValidator.referenceOnlyPricing.test.ts` | 5/10 fail | 10/10 |
| D-01: nonbinding dates and parties verify | `scripts/sql/verify-gate3-semantic-authority-remediation.sql` SR1 | fail | pass |
| M-01: unbound, conditional or abbreviation-split NTE verifies | same suite, SR2 | fail | pass |
| M-02: `cad$`, `$1.5T`, ranges, and a "capped at" conflict missed | same suite SR3/SR4, and `monetaryExpression.remediation.test.ts` | fail | pass |
| M-03: a penalty elsewhere suppresses a valid ceiling; `$5%` read as money | same suite SR4, and TS test | fail | pass |

- The SQL remediation suite has 63 probes. Every payload comes from the production `evidence_v1` producer, plus pre-F-3 digits-only NTE artifacts. 33 probes failed before the migration and all pass after. Logs are in the session scratchpad; rerun with §12.
- TS reader test: 16 of 21 failed before the fix, 21 of 21 pass after.
- New finding: the effective date is stored as `evidence_v1.term_start_date`, which was outside D1 entirely. A located "Proposed effective date" verified with formal proof alone.

## 3. Exact root causes

- **A-01.** The `contract_ceiling` truth row fell back to extraction and Validator summary values even when governed authority was in force.
- **A-02.**
  - The stored `contract_document_id` was accepted before the precedence governing document.
  - The authority hook returned `null` (legacy) while a governed read was in flight.
  - The hook never refreshed on document or precedence changes.
- **A-04.**
  - The F-2 predicate applied only to the contract family.
  - The `rate_sheet` family, the single-source fallback and amendment selection all admitted reference-only documents.
  - Governed rate aggregation did not filter by precedence eligibility.
- **D-01.**
  - `a2_contract_claim_withholding_d1` binds only the label to the capture. It never reads applicability: qualifiers on the label line, "does not apply", or a following "for comparison only".
  - `term_start_date` and `term_end_date` had no semantic rule at all.
- **M-01.**
  - `a2_nte_role_withholding` accepted the subject and scope anywhere in the sentence.
  - Sentences were cut at any period, including "Sec.".
  - Following conditions ("if … approved") were ignored.
- **M-02.**
  - The currency prefix check was upper-case only (SQL and TS).
  - "T" was not a magnitude.
  - There was no range detection.
  - The conflict scan knew only the not-to-exceed, NTE and maximum grammars.
- **M-03.**
  - The conflict loop compared every amount, including penalties.
  - In the TS non-amount pattern, `%\b` never matched.

## 4. Files changed (code commits)

- `2e4a6a1` A-01/A-02:
  - `lib/projectFacts.ts`
  - `lib/useGovernedProjectAuthority.ts`
  - `components/projects/ProjectOverview.tsx`
  - test `lib/projectFactsGovernedCeiling.test.ts`
- `2c4f742` A-04:
  - `lib/documentPrecedence.ts`
  - `lib/validator/projectValidator.ts`
  - `lib/server/governedScopedFactRead.ts`
  - `app/api/projects/[id]/governed-facts/route.ts`
  - tests: `lib/validator/projectValidator.referenceOnlyPricing.test.ts`, and `lib/documentPrecedence.referenceOnly.test.ts`, where one F-2 characterization test was replaced with a marked A-04 expectation.
- `adc45f9` runner: `scripts/verify-v1-sql-disposable.py` gains the `V1_SQL_BACKEND=wsl` disposable backend. The Docker path is unchanged.
- `6b4b7d0` D-01/M-01/M-02/M-03:
  - `supabase/migrations/20261117240000_gate3_semantic_applicability.sql`
  - `lib/extraction/money/monetaryExpression.ts`
  - `lib/server/documentEvidencePipelineV1.ts`
  - `lib/documentIntelligence.ts`
  - `lib/rules/registry.ts`
  - generator and suite: `scripts/gate3/generate-semantic-authority-remediation-sql.ts`, `scripts/sql/verify-gate3-semantic-authority-remediation.sql`
  - test `lib/extraction/money/monetaryExpression.remediation.test.ts`
- `a06ad45` upgrade control:
  - `scripts/gate3/generate-semantic-applicability-upgrade-sql.ts`
  - `scripts/sql/verify-gate3-semantic-applicability-upgrade-{pre,post}.sql`

## 5. Authority boundaries corrected

- **Project Truth (A-01/A-02).** Under governed authority, the contract ceiling comes only from:
  - one authorized numeric human correction, or
  - one served `nte_amount` on the governing, non-duplicate document.

  Otherwise it shows *Unavailable*. A pending governed read is nonserving. The hook refreshes on a document or precedence revision. The legacy (flag-off) path is unchanged.
- **Precedence and Validator (A-04).**
  - A reference-only document governs pricing only with an explicit operator selection: override plus rank 1.
  - This uses the existing F-2 predicate; no new algorithm was added.
  - Reference-only documents stay available as diagnostic evidence.
  - The Validator and the governed-facts rate aggregation share `isRateAuthorityEligibleDocument`.
- **A2 claim predicate (D-01/M-01..M-03).** These rules are withhold-only and are reached through the existing wrapper. That wrapper serves the classifier, the binding trigger and the D1 guard. The order of reasons is monetary, NTE role, D1, then applicability. Existing D1 reasons are unchanged. The TS producer mirrors the monetary token rules (`strictCeiling` on the NTE paths); the database remains the authority.

## 6. Before/after test outcomes

| Gate | Result |
|---|---|
| New SQL remediation suite (63 probes) | before: 33 fail; after: PASS |
| New TS reader tests | before: 16/21 fail; after: 21/21 |
| A-01/A-02 tests | before: 10/12 fail; after: 12/12 |
| A-04 tests | before: 5/10 fail; after: 10/10 |
| All Gate 3 SQL suites on the 188-migration replay | 18/18 PASS (all except `verify-gate3-a2-retry.sql`, see §10) |
| Related vitest groups (money, pipeline, email, rules, intelligence, precedence) | 14 files, 229 tests pass |
| `npx tsc --noEmit` | exit 0, no output |
| `npm run build` | default heap: **OOM** (exit 134, 2 GB V8 limit in the build worker). With `NODE_OPTIONS=--max-old-space-size=8192`: exit 0, TypeScript passed, 69/69 pages. No code change. |
| Full `npx vitest run` | 32 failed / 7,877 passed / 158 skipped. 26 were timeouts under load. Rerunning the 15 failed files individually left 5 files failing: see below. |

The 5 files still failing in isolation:

- **4 are the known baseline**, identical on 4855e85:
  - `importBoundaries` (2 tests)
  - `linearProjectionDeliveryBoundaries`
  - `replayServiceRoleFidelity`
  - `goldenTransactionFixtureManifest`
- **1 is new and expected:** `lib/evaluation/operatorGuidance/frozenRequests.test.ts > flagged-04`.
  - It passes at 7af760c and fails from 2c4f742 (A-04).
  - The floor is unchanged. The request body differs only in that the reference-only price sheet is no longer `isGoverning: true` / `role_priority` for the rate_sheet family.
  - The sealed v1/v2 operator-guidance freeze recorded the defective context. It was **not** rewritten.
  - **Owner decision:** re-freeze, or keep the freeze as a historical record. Project intelligence is switched off.

## 7. Historical-generation impact

Migration 20261117240000 runs a generic upgrade scan. It records, in the existing ledger `extraction_authority_private.a2_d1_revoked_generations`, every complete or partial normalization generation that holds a verified claim-span candidate the current predicate refuses. Candidates and evidence are kept, and readers treat a ledgered generation as `stale`.

The new upgrade control `20261117230000 → 240000` passed SAU0–SAU4:

- **SAU0:** 7 producer-built generations were complete and served before the migration.
- **SAU1:** exactly the 5 nonbinding generations were revoked, with history kept.
  - contractor listed for comparison
  - proposed effective date
  - negated expiration date
  - penalty after "Sec."
  - unrelated deposit cap
- **SAU2:** the revoked generations serve nothing, and the bound ceiling and operative owner keep their authority.
- **SAU3:** regeneration through a new A1 publication yields pending `claim_role_unproven`.
- **SAU4:** the ledger is stable afterwards.

The existing D1, monetary and NTE-role upgrade controls all still pass with 20261117240000 in the applied set.

Real-cohort impact: no generation in the frozen cohort changes (§9).

## 8. Migration changes

Only `20261117240000_gate3_semantic_applicability.sql` was added. It sorts after 230000 and before FDE r2's 20261118120000.

- **New private functions:**
  - `a2_nte_masked`
  - `a2_nte_long_pre`
  - `a2_nte_long_post`
  - `a2_nte_sentence_disqualified`
  - `a2_claim_applicability_withholding`
- **Re-created:**
  - `a2_nte_role_withholding`
  - `a2_monetary_claim_withholding`
  - the wrapper `a2_contract_claim_withholding`
- All functions are REVOKEd from PUBLIC, anon, authenticated and service_role.
- There are no table, constraint or grant changes; the only write is the ledger upgrade scan.
- Note: PostgreSQL regex repetition is capped at 255, so the long-sentence post window is 255 characters.
- **Merging this migration to `main` is a production deploy** (the Supabase integration auto-applies it), and the upgrade scan runs on production at that point.

## 9. Corpus regression results

- **Real cohort.** The 17 frozen scripts were checked with `check-d1-cohort-verdicts.py --expected docs/audits/v1-integration-2026-11-20/expected-cohort-verdicts-v1.json`.
  - Result: **PASS**: 17 documents, 19 copies, 262 fields exact.
  - **All 29 D1 fields remain withheld.**
  - No invoice, rate or transaction value changed.
- **Neenah contract** (sha256 `81f32c35…`, regenerated from the corpus into scratch and not committed). The same script was run before and after the migration in one upgrade run:
  - served and withheld sets are identical;
  - `nte_amount` is `verified_scoped` 150000.
- **Neenah EML** (`NEENAH_CORPUS_ROOT`): 28/28.
- **Golden export qualification.** The output JSON is identical to the V1 final-qualification output.
  - G1–G6 pass.
  - `G4_invoice_2026-007_pdf` still fails because that PDF is absent from the corpus. This is unchanged and known.

## 10. Remaining risks and blockers

1. **Not addressed (outside the reproduced-defect phases, still open):**
   - **A-03:** rank 1 is not an audited operator decision. The A-04 exception relies on override plus rank 1, so this boundary is only as strong as A-03.
   - **A-05:** non-atomic human-correction replacement.
   - **T-01:** legacy dataset coverage counts after canonical failure.
   - **V-01:** Validator authority and invoice inputs.
   - **E-01:** EML offset clamping and nested multipart handling.
2. **OD-1 (owner):** the inactive-document fallback is unchanged. `orderedFamilyDocumentIds` still falls back to superseded or archived documents when no active one exists, including for amendments. The audit asks the owner to decide this.
3. **Phase 3 test gaps:** "conflicting rate schedules" and "cross-project/tenant documents" have no new A-04 unit tests. Tenant and project scoping is covered by the existing P-C scoped-reader SQL suite only.
4. **Not run (Docker daemon stopped; persistent Docker environments deliberately untouched):**
   - `scripts/verify-gate3-correction-disposable.py`, which is the only runner of `verify-gate3-a2-retry.sql`;
   - the PostgREST harness `scripts/qualify-gate3-contract-rate-rows.sh`.

   Classify both as unverified, not passing.
5. **`frozenRequests > flagged-04`:** awaiting an owner decision (§6).
6. **Rule nature:** the new rules are lexical and conservative (withhold-only). They will withhold some genuine values, for example a ceiling clause containing ", including expenses,". The TS producer does not mirror the NTE role or conflict grammar; the database refuses what it proposes.
7. **Unchanged from earlier qualification:** the FDE pilot is blocked, the Golden pinned workbook stands, and the Golden 2026-007 PDF is missing.

## 11. Final implementation commit / tree

- Final code commit: `a06ad45`, tree `c7be4caf05e5bb7b9d0eba4190dba12d35f5eabb`.
- This report is committed separately on top and changes no code.

## 12. Independent Codex re-review commands

Run from the worktree root. `V1_SQL_BACKEND=wsl` needs WSL Ubuntu with PostgreSQL 18; omit it to use the Docker backend.

```bash
git diff 7af760c..a06ad45 --stat
npx vitest run lib/projectFactsGovernedCeiling.test.ts lib/validator/projectValidator.referenceOnlyPricing.test.ts lib/documentPrecedence lib/extraction/money lib/server/documentEvidencePipelineV1
V1_SQL_BACKEND=wsl python scripts/verify-v1-sql-disposable.py suites verify-gate3-semantic-authority-remediation.sql verify-gate3-nte-semantic-role.sql verify-gate3-monetary-claim-completeness.sql verify-gate3-contract-fact-semantics.sql
V1_SQL_BACKEND=wsl python scripts/verify-v1-sql-disposable.py upgrade 20261117230000 verify-gate3-semantic-applicability-upgrade-pre.sql verify-gate3-semantic-applicability-upgrade-post.sql
V1_SQL_BACKEND=wsl python scripts/verify-v1-sql-disposable.py upgrade 20261117200000 verify-gate3-d1-upgrade-pre.sql verify-gate3-d1-upgrade-post.sql
# Before/after evidence: check out 20261117230000 as the last migration (or revert 6b4b7d0's migration) and rerun the remediation suite; 33 probes fail.
# Real cohort: pass the 17 scripts in docs/audits/gate3-existing-project-cohort-2026-11-18/qualification (as ../../docs/... paths) to `suites`, save the log, then:
python scripts/gate3/check-d1-cohort-verdicts.py --expected docs/audits/v1-integration-2026-11-20/expected-cohort-verdicts-v1.json <run.log>
NEENAH_CORPUS_ROOT="<corpus>/Neenah" npx vitest run lib/extraction/email
GOLDEN_COMPLETE_EXPORT_ROOT="<corpus>" npx vite-node --config vitest.config.ts scripts/evaluation/golden/qualify-golden-complete-export.ts out.json
npx tsc --noEmit && NODE_OPTIONS=--max-old-space-size=8192 npm run build
```

Re-probe the Codex semantic cases against the new suite's SR1–SR4 rows, and against variants of your own.
