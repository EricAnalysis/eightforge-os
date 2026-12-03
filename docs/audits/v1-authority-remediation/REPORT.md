# V1 Authority Remediation — Report

**Disposition: `V1_AUTHORITY_REMEDIATION_WITH_BLOCKERS`**

The code for every confirmed authority defect is in place and can be re-audited. Three items keep this from `READY_FOR_REAUDIT`, and none is an open code defect:

- **PostgREST was not run here (unverified).** The Docker daemon is stopped. This session does not start it, because restarting Docker Desktop can restart existing containers. No PostgREST binary of verifiable origin is available in WSL. The governed-reader, rate-row and invoice-claim PostgREST harness has not run on this tree.
- **Owner decision: corrections after source replacement.** An active human correction is keyed to its document and field, not to the source artifact or the A1 publication. The audit's release signoff requires an owner policy for whether it still applies after a same-document source replacement. Nothing here backfills or expires an existing correction.
- **Owner decision: actor role for precedence and corrections.** Both routes still authorize any authenticated member of the tenant. The audit assumed no role-policy change, and none was made.

Branch `claude/v1-authority-remediation`, worktree `C:\Dev\eightforge-os-v1-build`. All work is local: nothing was pushed, merged, deployed or activated, and no feature flag was changed. Every database was a disposable WSL PostgreSQL 18.4 cluster that the runner created and removed. No Docker environment was touched.

This report has two parts:

- **Part A** is the final closure pass (this session).
- **Part B** is the first remediation pass. It is kept unchanged, apart from its old disposition line and §10 and §11, which Part A now supersedes.

---

# Part A — Final authority closure (2026-11-24)

## A1. Starting and final identity

| | Commit | Tree |
|---|---|---|
| Starting point (first-pass report) | `e7af17d2e86a5f52158c91e119615d18e4a2daa0` | `2b05f134c8fc27a991b8e460e316575b6e34f5de` |
| First-pass implementation | `a06ad453838b201235e2b94b5b1a5927add22b42` | `c7be4caf05e5bb7b9d0eba4190dba12d35f5eabb` |
| **Final implementation (this pass)** | **`9c937e7d44cc006764437d9740c7288594233b9a`** | **`356a025de69075f420572e5918872050bbb06431`** |

**Baseline checks at start:**

- The working tree was clean.
- The 6 first-pass commits on top of `7af760c` were intact: `2e4a6a1`, `2c4f742`, `adc45f9`, `6b4b7d0`, `a06ad45`, `e7af17d`.
- The reflog showed activity from this branch only. No other worktree has this branch checked out.

**Migration order:**

- 188 migrations; the head is `20261117240000_gate3_semantic_applicability.sql`.
- It sorts after `20261117230000` and before FDE r2's `20261118120000`, which is not in this tree.
- The "24" hour is not a valid clock time, but versions sort as strings and replay and upgrade both apply it in order.
- This pass adds **no** migration and changes no SQL.

**Code commits in this pass (each one is a single logical change):**

| Commit | Tree | Change |
|---|---|---|
| `0c23e7c` | `ae08da5c` | A-03 + OD-1: one current-governing eligibility predicate; recency is not pricing authority |
| `e3ca078` | `2b4ed98e` | A-03 route: a selection is bound to its classification; audit is mandatory |
| `957a433` | `f6c0860b` | flagged-04: versioned authority correction; sealed freezes untouched |
| `be3113c` | `155c8bfb` | A-05: correction replacement, typed values, audit is mandatory |
| `5a651a8` | `029be076` | T-01: datasets and rollups are gated with canonical rows |
| `339bd10` | `2da6459d` | Test infra: WSL backend for the A2 retry verifier |
| `9c937e7` | `356a025d` | ticket_conflict cases: versioned authority correction 2 for T-01; sealed freezes untouched |

`9c937e7` changes only `frozenRequests.test.ts` and adds one correction record. Every production source file is byte-identical to `339bd10`. The database, corpus and build gates in §A7 ran on `339bd10`. TypeScript, the operator-guidance suite and the individual reruns of the full-suite failures ran on `9c937e7`.

This report is committed separately on top and changes no code.

## A2. Findings reproduced

The source is Codex's `INDEPENDENT-V1-AUDIT.md` (2026-11-21), read from `C:\Users\ADMS Thompson\Documents\Codex\2026-11-21\eightforge-v1-independent-qualification\`. Every finding was read in full; none was inferred from its identifier.

| ID | Audit severity | Reproduced how | Persisted after pass 1? | Release blocker? | Action |
|---|---|---|---|---|---|
| A-03 | High | Source trace, then failing controls. Generic reorder and `set_governing` assign rank 1. A reclassification to `reference_only` kept rank 1 and override, so the document **stayed governing** under the F-2/A-04 exception. The route checks authentication and tenant only, and audits after the mutation on a best-effort basis. | Yes | Yes | Fixed (fail closed) |
| OD-1 | Owner decision | `orderedFamilyDocumentIds`, `selectGoverningDocument` (every family) and the Validator's family membership all fell back to superseded or archived documents. | Yes | Yes (owner decision given) | Fixed |
| A-05 | High | Source trace, then failing controls. The route deactivated the active override, then inserted the replacement as a separate write. A failed insert left **no active assertion**. The audit was best-effort. The guarded D1 overlay served any nonempty string as a date. | Yes | Yes | Fixed (compensated) |
| T-01 | High | Source trace, then a failing control. With canonical assembly blocked or failed, rows were `[]` but the legacy `datasets` were kept. `row_count` suppressed `SOURCES_NO_TICKET_DATA`, and `summary_json` fed the rollups. | Yes | Yes | Fixed |
| missing-05, flagged-01, action-04 | Regression (found by the full suite after T-01) | The `ticket_conflict` fixture runs canonical, and its conflicting repeated ticket blocks canonical assembly. The sealed requests counted the legacy dataset as ticket coverage and carried two findings built from its stale rollups. The pre-T-01 validator reproduces all three sealed bodies exactly. | n/a | n/a | Versioned correction 2 |
| flagged-04 | Regression | The sealed v1/v2 freeze holds body `4569fedc…`. Commit `7af760c` reproduces it exactly. The diff shows the reference-only "Sample Unit Price Sheet" as `isGoverning: true`, with the `rate_sheet` family naming it governing by `role_priority`. | n/a | n/a | Versioned correction |
| V-01 | Medium (guarded cutover) | Source trace confirmed. Under `EIGHTFORGE_A2_GUARDED_SERVING_ENABLED`, `loadExtractionFactRows` reads complete generations only, and one partial or stale document throws `A2AuthorityUnavailable`, which aborts the run (fail closed). Invoice rows and lines are still assembled from legacy extraction rows. | Yes | **No.** The audit leaves it off the must-close list; it fails closed and never promotes authority. It is a precondition of the guarded Validator cutover, which stays gated. | Documented; no code change |
| E-01 | Medium (opt-in) | Reproduced with a scratch probe that was not committed. (1) After truncation, `text.length` is 1,000,000 while the largest `rendered_map` end is **1,005,090**. (2) A `multipart/mixed` part with `Content-Disposition: attachment` is traversed as body: its text ("not to exceed $999,999") is emitted as body, `attachments=[]`, `gaps=[]`, `complete: true`. | Yes | **No.** It sits behind `EIGHTFORGE_EMAIL_EXTRACTION_ENABLED` (default off) and produces zero typed A2 candidates. It is a precondition of EML activation. | Documented; no code change |

Every other audit finding (A-01, A-02, A-04, D-01, M-01–M-03) was closed in pass 1 (Part B), and those controls still pass (§A7).

## A3. Corrections made

### A-03 — Governing authority decision (`0c23e7c`, `e3ca078`)

**Investigation.** Precedence is resolved in TypeScript only (`lib/documentPrecedence.ts`). It reads `documents.authority_status`, `operator_override_precedence` and `precedence_rank`. The only decision infrastructure is that pair of columns plus `activity_events`:

- **Authorization:** authentication and tenant only (`projectExists` with `organization_id`). There is no role check.
- **Provenance:** the event is written after the mutation and only logged on failure.
- **Finality:** none. `move` writes rank 1 even when the order is unchanged.
- **Source identity:** none. The selection is not bound to the source artifact, the A1 publication or the authority status.

None of this can express an authorized, auditable governing selection of a reference-only document. As instructed, it fails closed rather than creating another precedence engine.

**The shared boundary.** `isCurrentGoverningEligibleDocument(document)` is true when the document is not `superseded`, not `archived` and not `reference_only`. The override flag and rank no longer affect it. `isReferenceOnlyWithoutOperatorAuthority` and `isRateAuthorityEligibleDocument` now delegate to it, and their signatures are unchanged. Every current consumer uses it:

- Precedence winners in **every** family. Reference-only permit, invoice and ticket documents no longer govern either.
- Truth categories.
- Project Truth contract selection, including a stored `contract_document_id` and the single-contract fallback.
- Project Truth pricing and amendment context. Without this, the legacy "Rate schedule present" could rest on a sheet the Validator refuses.
- Document intelligence's linked contract.
- The Validator's pricing scope and contract-term facts (`contractInvoiceReconciliation`).
- The governed rate authority.

**Route (`e3ca078`).**

- Any `authority_status` change retires that document's own override and rank, so a stale rank 1 never survives a reclassification.
- `set_governing`, `move`, `revert_to_automatic` and `set_authority_status` stand only if their audit event is written. Otherwise the prior status, override and rank of every affected document are restored, the request fails closed (503), and revalidation is not requested. This reuses `enforceRequiredActivityEvent`.

**Not done, and why:**

- **Single transaction:** that would need an RPC, which is a schema change and out of scope.
- **Role gating:** the audit assumes no change to role policy.
- **Pricing control added:** upload recency (`upload_recency_fallback`) no longer settles which of several eligible pricing schedules governs the Validator. This is the C3 rule the duplicate-authority module already applies.

### OD-1 — Inactive-document fallback (`0c23e7c`)

- Owner decision applied: a superseded or archived document never becomes the current governing source by elimination.
- It stays in `family.documents` and `considered_document_ids` with its status. That is the historical lookup, and nothing is deleted or rewritten.
- The Validator's local fallback (`buildDocumentIdsByFamily`) is removed. Only the shared boundary decides.
- Existing human corrections are not modified. A correction on a superseded document does not make that document current.

### Frozen operator guidance: flagged-04 (`957a433`) and the ticket_conflict cases (`9c937e7`)

- `operator-guidance-v1/freeze.json` and `operator-guidance-v2/freeze.json` are unchanged. Their content digests are now re-verified in the test: `fb602e34…` and `6cf96355…`.
- A new, separately versioned record, `scripts/evaluation/artifacts/operator-guidance-authority-correction-1/correction.json`, binds flagged-04's **sealed** digests to its **corrected** digests:
  - body `ff3a4b51…`
  - context `4f6453b8…`
  - floor `64ed497d…`, unchanged
- **Correction 2.** `operator-guidance-authority-correction-2/correction.json` covers `missing-05`, `flagged-01` and `action-04`. In each of these requests T-01:
  - adds "Work support data is missing" (`SOURCES_NO_TICKET_DATA`);
  - removes "No transaction support for billed line" and "Work category needs confirmation", which came from the legacy rollups;
  - keeps the focus finding "Repeated ticket has conflicting values".

  The floors and the transmitted context change with the finding set.
- The test loads both records and refuses a case listed in both.
- Every other case must still match its sealed entry exactly.
- A new invariant over all 24 cases checks that no request presents a reference-only document as governing.
- The v1 VOID and v2 FAIL verdicts are not reinterpreted.
- `scripts/evaluation/operator-guidance/dumpCaseRequest.ts` reproduces any case's request without calling a provider.
- Any future guidance qualification is a new contract; `qualify.ts` parity with v1 now fails by design.

### A-05 — Human correction replacement (`be3113c`)

- **Unique index constraint.** A partial unique index allows one active override per organization, document and field, so inserting first is impossible. The route therefore compensates: if the insert fails or the required audit event is not written, it deletes its own row and reactivates **exactly** the rows it deactivated, by id. Superseded rows are never deleted.
- **Typed values.** `validateCorrectionValue` requires a calendar `YYYY-MM-DD` for the governed date fields and a positive finite number for `nte_amount` and `contract_ceiling`. It runs before any write.
- **Reader side.** The guarded D1 date overlay serves a correction only when it is valid. An invalid correction, or two or more, serves nothing and never falls back to the machine value it was meant to replace.
- **Optional reason:** left optional (operator policy, unchanged).
- **Applicability after same-document source replacement:** this remains an owner policy (see the blockers at the top).

### T-01 — Canonical transaction failure (`5a651a8`)

`resolveValidatorTransactionData` gates datasets, rows and rollups as one unit. When canonical assembly is blocked or failed, all three are empty, so `SOURCES_NO_TICKET_DATA` is raised. Legacy mode and established canonical runs are unchanged.

### Test infrastructure (`339bd10`)

`scripts/verify-gate3-correction-disposable.py` gains `V1_SQL_BACKEND=wsl`, the same disposable contract as the V1 runner. This makes `verify-gate3-a2-retry.sql` runnable without Docker.

## A4. Before/after controls (failing before the fix, passing after)

| Control | Before | After |
|---|---|---|
| `lib/governingAuthorityClosure.test.ts` (A-03, OD-1, pricing) | 10 of 21 fail | 21/21 |
| `lib/server/documentPrecedenceRoute.governanceAudit.test.ts` (A-03 route) | 5 of 6 fail | 6/6 |
| `lib/server/documentFactOverrideRoute.atomicReplacement.test.ts` (A-05) | 9 of 12 fail | 12/12 |
| `lib/validator/transactionAuthorityGate.test.ts` (T-01) | 5 of 5 fail at `e7af17d` (no helper); 2 of 5 fail with the old inline semantics* | 5/5 |
| `frozenRequests.test.ts` flagged-04 corrected regression + invariant | 2 fail at `7af760c` | pass |
| `frozenRequests.test.ts` correction 2 (ticket_conflict ×3) | the T-01 code fails all 3 against the sealed digests; the pre-T-01 validator reproduces the sealed digests | 166/166 |

\*T-01: the helper is new; the second "before" run restored the old inline semantics inside it.

The "before" counts were run against a disposable worktree at the pre-fix commit `e7af17d`, with only the new test files copied in. For flagged-04 the worktree was at `7af760c`. Both worktrees have since been removed.

**Characterization tests updated, each with an explicit marked comment:**

- `documentPrecedence.referenceOnly.test.ts`: the F-2 override exception, the OD-1 "lone superseded still resolves" case, and "other families unchanged".
- `projectValidator.referenceOnlyPricing.test.ts`: the A-04 rank-1 exception.

**Pricing-authority controls (all in `governingAuthorityClosure.test.ts`):**

- Conflicting active schedules are unresolved on recency and resolved by effective date, in either input order.
- A reference-only schedule has no authority.
- An explicitly selected active schedule governs.
- Superseded and archived schedules are excluded.
- Cross-project and null-project relationship edges are ignored.
- Partial verified rate rows give `incomplete`; they never govern.
- With no schedule, the result is `none` / `null`.
- Validator and Project Truth agree on all of the above.

**Tenant scoping:** the precedence loader, governed-facts route and governed reader all filter by `organization_id`, and the P-C scoped-reader SQL suite covers cross-tenant references (§A7).

## A5. Remaining authority risks

1. **PostgREST not run** (blocker; see the top).
2. **Correction applicability after a same-document source replacement** (owner policy, blocker).
3. **Actor role** for precedence and correction mutations is any authenticated tenant member (owner policy; unchanged by design).
4. **Compensation, not transactions.** A concurrent reader can see the window between the mutation and its compensation, and a failed compensation returns 500 with the state named. A single transaction needs an RPC (schema change).
5. **Conflicting active selections.** Two active documents that both hold rank 1 resolve deterministically through tier, role, effective date and recency. They never resolve to a reference-only or inactive document. `set_governing` for the contract family still scopes the rank-2 reset by `document_type`, which can leave two rank-1 contracts of different types (pre-existing behavior).
6. **V-01:** the guarded Validator cutover stays gated until publication and invoice-line binding are proven.
7. **E-01:** EML activation stays gated until truncated offsets are clamped and attachment classification is separated from body traversal.
8. **Operator-visible change (A-05).** The fact panel sends date corrections as typed text. A governed date field (contract, executed, effective, expiration, term start/end) now has to be entered as `YYYY-MM-DD`; other formats get a 400 that names the expected format. Free-form fields are unchanged.
9. **The pass-1 risks still apply:** lexical, withhold-only NTE and applicability rules can withhold some genuine values (Part B §10.6).

## A6. Historical-generation impact

- This pass changes no SQL and no migration, so the semantic-applicability revocation from pass 1 is unchanged.
- All four historical upgrade controls were re-run on this tree (§A7).
- TypeScript-side changes affect current selection only. The sealed operator-guidance evidence is preserved, and no ledger, generation, correction or relationship row is rewritten or deleted.
- Documents that are now ineligible stay readable as evidence.

## A7. Regression, build and database results (production sources of `339bd10` = `9c937e7`)

**Database gates.** Each ran on its own disposable WSL PostgreSQL 18.4 cluster, created and removed by the runner.

| Gate | Result |
|---|---|
| Fresh replay | **PASS**, 188 migrations, head `20261117240000` |
| Gate 3 SQL suites | **18/18 PASS** |
| Semantic-applicability controls | **PASS:** SR remediation suite (63 probes); upgrade SAU0–SAU4 |
| Historical upgrade controls | **PASS:** D1 (UP1–UP5), monetary (MU1–MU5), NTE role (NRU0–NRU2), semantic applicability (SAU0–SAU4), all against the 188 head |
| A2 retry verifier (`verify-gate3-correction-disposable.py`, WSL) | **PASS**; detail below |
| Flag-off and shadow controls | **PASS:** `verify-gate3-shadow-isolation` (15), PC/SC/RR/CS shadow probes, legacy backfill (20) |
| A2, FDE, Workflow Assessment and Forgewing SQL | **13/16 PASS**; 3 fail, all pre-existing |
| PostgREST governed reader, rate rows and invoice claims | **NOT RUN (unverified).** There is no Docker daemon and no PostgREST binary of verifiable origin. PostgreSQL-only results are not counted as PostgREST qualification. |

The 18 Gate 3 suites:

- a1-pointer-consistency
- a2-claim-binding
- a2-p1-p3
- active-project-lifecycle
- claim-span-proofs
- contract-fact-semantics
- contract-rate-rows
- invoice-claim-proofs
- legacy-backfill
- monetary-claim-completeness
- native-table-rate-rows
- nte-semantic-role
- pc-scoped-reader
- pc-spreadsheet-coverage
- section-signals
- semantic-authority-remediation
- shadow-isolation
- text-word-coverage

A2 retry verifier detail:

- 188-migration replay.
- Audit t1–t4, inv2 and t4d all exit 0.
- `verify-gate3-a2-claim-binding`: 7/7.
- `verify-gate3-a1-pointer-consistency` and `verify-gate3-a2-retry` (A4 series) pass.
- A3 parity passes.
- 47 PASS, 0 BAD. The 3 `FINDING` rows (LEG-2, FLAG-OFF, LEG-3) are observations the original Gate 3 audit fixtures record.

The 3 pre-existing failures among the A2/FDE/WA/Forgewing suites:

- `verify-forgewing-value-reading.sql`: "blob extraction mutation requires atomic authority publication".
- `verify-forgewing-value-reading-outcomes.sql`: "value-reading outcome does not match its proposal".
- `verify-rpc-refusals-final-behavior.sql`: "R3 FAIL: historical B8.2/B3 state missing".

All three are identical on `4855e85` (V1 final qualification, §10; Codex audit "two Forgewing value-reading suites failed"). The FDE plan approval, Workflow Assessment evidence, gates and fencing, Forgewing gates, proposals, budgets, telemetry and case investigations, Phase 12, Phase 13, A2 normalization promotion and A2 current-generation read all pass.

**Corpus gates:**

| Gate | Result |
|---|---|
| D1 frozen cohort | **PASS:** 17 documents, 19 copies, 262 fields exact; **all 29 D1 fields remain withheld** |
| Neenah contract | sha256 `81f32c35…`, regenerated from the corpus by the production pipeline into scratch (not committed). `nte_amount` = **`verified_scoped` 150000**. Owner, contractor, dates, insurance and termination are withheld. 13 normalization candidates, 0 rate rows. |
| Neenah EML (`NEENAH_CORPUS_ROOT`) | **28/28** |
| Golden complete export | Output JSON **identical** to `docs/audits/v1-final-qualification/logs/golden-complete-export-qualification.json`. G1–G6 PASS. `G4_invoice_2026-007_pdf` FAIL (the PDF is absent from the corpus; known). The spreadsheet stack-overflow fix holds. |
| Golden transaction (pinned workbook `86cb49a0…`) | Blocked: the workbook is absent (unchanged, known). |

**Application gates:**

| Gate | Result |
|---|---|
| `npx tsc --noEmit` | exit 0 with an 8 GB heap. The default 2 GB heap OOMs, as in pass 1. |
| `npm run build` | **exit 0** with `NODE_OPTIONS=--max-old-space-size=8192`: TypeScript passed, 69/69 pages, plus the 2 known Turbopack PDF-worker ESM warnings |
| Focused vitest | 115 files / 1,677 tests pass across `lib/validator`, `lib/canonical`, `lib/contracts` and the closure suite. 36 files / 622 tests pass across `lib/projectFacts*`, `lib/documentFact*`, `lib/effectiveFacts`, `lib/canonical`, A-05 and the closure suite. Precedence and reference-only pricing: 43/43. Precedence routes and architecture boundaries: 52/52. Operator guidance: 166/166. Validator and canonical after T-01: 87 files / 1,089 tests. |
| Full `npx vitest run --maxWorkers=2` (at `339bd10`) | 713 files: 686 pass / 7 fail / 20 skip. 8,136 tests: 7,968 pass / 10 fail / 158 skip. The 10 failures are triaged below. |

**Triage of the full-suite failures (failed files rerun individually with `--testTimeout=120000 --maxWorkers=1`):**

1. **3 real regressions in `frozenRequests`.** The sealed ticket_conflict requests encoded T-01's defect. Fixed by correction 2 (`9c937e7`); now 166/166.
2. **Value-reading and recovery-review boundaries.** These were 5-second load timeouts and pass with headroom.
3. **5 failures remain, all the known baseline, identical on `4855e85`:**
   - `importBoundaries` ×2
   - `replayServiceRoleFidelity`
   - `linearProjectionDeliveryBoundaries`
   - `goldenTransactionFixtureManifest`
4. **Snapshot file.** The run rewrote `lib/extraction/xlsx/__snapshots__/normalizeTransactionData.test.ts.snap` with line-ending churn only (empty content diff). It was restored, and that test passes 9/9.

## A8. Exact Codex re-audit commands

Run from a fresh worktree at `9c937e7` with real `node_modules`. `V1_SQL_BACKEND=wsl` needs WSL Ubuntu with PostgreSQL 18; omit it to use Docker.

```bash
git diff e7af17d..9c937e7 --stat
npm ci
NODE_OPTIONS=--max-old-space-size=8192 npx tsc --noEmit
NODE_OPTIONS=--max-old-space-size=8192 npm run build
npx vitest run lib/governingAuthorityClosure.test.ts lib/server/documentPrecedenceRoute.governanceAudit.test.ts \
  lib/server/documentFactOverrideRoute.atomicReplacement.test.ts lib/validator/transactionAuthorityGate.test.ts \
  lib/documentPrecedence lib/validator lib/projectFacts lib/evaluation/operatorGuidance lib/extraction/money
# Failing-before evidence: restore the pre-fix sources (e.g. git checkout e7af17d -- lib/documentPrecedence.ts
# lib/projectFacts.ts lib/documentIntelligence.ts lib/validator/projectValidator.ts
# lib/validator/rulePacks/contractInvoiceReconciliation.ts "app/api/projects/[id]/document-precedence/route.ts"
# "app/api/documents/[id]/facts/override/route.ts" lib/documentFactOverrides.ts) and rerun the four new files.
npx vite-node --config vitest.config.ts scripts/evaluation/operator-guidance/dumpCaseRequest.ts flagged-04
V1_SQL_BACKEND=wsl python scripts/verify-v1-sql-disposable.py suites verify-gate3-a1-pointer-consistency.sql \
  verify-gate3-a2-claim-binding.sql verify-gate3-a2-p1-p3.sql verify-gate3-active-project-lifecycle.sql \
  verify-gate3-claim-span-proofs.sql verify-gate3-contract-fact-semantics.sql verify-gate3-contract-rate-rows.sql \
  verify-gate3-invoice-claim-proofs.sql verify-gate3-legacy-backfill.sql verify-gate3-monetary-claim-completeness.sql \
  verify-gate3-native-table-rate-rows.sql verify-gate3-nte-semantic-role.sql verify-gate3-pc-scoped-reader.sql \
  verify-gate3-pc-spreadsheet-coverage.sql verify-gate3-section-signals.sql verify-gate3-semantic-authority-remediation.sql \
  verify-gate3-shadow-isolation.sql verify-gate3-text-word-coverage.sql
V1_SQL_BACKEND=wsl python scripts/verify-v1-sql-disposable.py upgrade 20261117230000 verify-gate3-semantic-applicability-upgrade-pre.sql verify-gate3-semantic-applicability-upgrade-post.sql
V1_SQL_BACKEND=wsl python scripts/verify-v1-sql-disposable.py upgrade 20261117200000 verify-gate3-d1-upgrade-pre.sql verify-gate3-d1-upgrade-post.sql
V1_SQL_BACKEND=wsl python scripts/verify-v1-sql-disposable.py upgrade 20261117210000 verify-gate3-monetary-upgrade-pre.sql verify-gate3-monetary-upgrade-post.sql
V1_SQL_BACKEND=wsl python scripts/verify-v1-sql-disposable.py upgrade 20261117220000 verify-gate3-nte-role-upgrade-pre.sql verify-gate3-nte-role-upgrade-post.sql
V1_SQL_BACKEND=wsl python scripts/verify-gate3-correction-disposable.py
bash scripts/qualify-gate3-contract-rate-rows.sh      # PostgREST 14.7; needs Docker (not run in this pass)
# Real cohort + Neenah (save the log; the generator writes a self-rolling-back script):
npx vite-node --config vitest.config.ts scripts/gate3/generate-document-qualification-sql.ts -- "<corpus>/Neenah/Neenah, WI Contract Emergency Signed.pdf" neenah.sql contract
V1_SQL_BACKEND=wsl python scripts/verify-v1-sql-disposable.py suites ../../docs/audits/gate3-existing-project-cohort-2026-11-18/qualification/*.sql > cohort.log
python scripts/gate3/check-d1-cohort-verdicts.py --expected docs/audits/v1-integration-2026-11-20/expected-cohort-verdicts-v1.json cohort.log
NEENAH_CORPUS_ROOT="<corpus>/Neenah" npx vitest run lib/extraction/email
GOLDEN_COMPLETE_EXPORT_ROOT="<corpus>" npx vite-node --config vitest.config.ts scripts/evaluation/golden/qualify-golden-complete-export.ts out.json
```

`<corpus>` is `C:\Users\ADMS Thompson\Desktop\EightForgeTrainingDocsV1`. Re-probe A-03 against variants of your own: a reclassification, a reorder, a refused audit, a cross-family selection. Re-probe OD-1 and the reference-only invariant at every consumer named in §A3.

---

# Part B — First remediation pass (e7af17d), kept for the record

Pass 1's disposition was `V1_AUTHORITY_REMEDIATION_WITH_BLOCKERS`. Its §10 (remaining risks) and §11 (final commit) are superseded by Part A. The rest is unchanged.

Branch `claude/v1-authority-remediation`. Local only: nothing pushed, merged, deployed or activated. Every database used was disposable (a WSL PostgreSQL 18.4 cluster per run, created and removed by the runner). No persistent Docker environment was touched.

### 1. Audited baseline

| | Commit | Tree |
|---|---|---|
| Codex audit baseline | `1afec478faf5480fdac8821e381a43a15d3c225f` | `f3a1c1550447ac960609efce6acb45045c2de1d5` |
| Latest qualified candidate (Golden spreadsheet fix `c0f2009`) | `7af760c` (contains `c0f2009`, tree `c22bc5a` lineage) | `1409925` |

The remediation branch starts from `7af760c`, so the Golden spreadsheet correction is preserved. The Golden output was re-verified as byte-identical (§9).

Source audit: `INDEPENDENT-V1-AUDIT.md` (Codex, 2026-11-21), read from the reported location.

### 2. Reproduced defects (failing controls before any fix)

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

### 3. Exact root causes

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

### 4. Files changed (code commits)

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

### 5. Authority boundaries corrected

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

### 6. Before/after test outcomes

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

### 7. Historical-generation impact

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

### 8. Migration changes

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

### 9. Corpus regression results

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

### 10. Remaining risks and blockers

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

### 11. Final implementation commit / tree

- Final code commit: `a06ad45`, tree `c7be4caf05e5bb7b9d0eba4190dba12d35f5eabb`.
- This report is committed separately on top and changes no code.

### 12. Independent Codex re-review commands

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
