# V1 final authority defect closure

**Disposition: V1_FINAL_AUTHORITY_CLOSURE_READY_FOR_REAUDIT**

Branch `claude/v1-final-defect-closure` in worktree `C:\Dev\eightforge-os-v1-build`. Local only: nothing pushed, merged, deployed or activated. No production reads or writes. Every database run used a disposable WSL PostgreSQL 18.4 cluster created and destroyed by the runner. No roles or permission tiers were added.

## 1. Starting point

| Item | Value |
| --- | --- |
| Implementation audited by Codex | `b395d0cb7eec2c516f2753ca4251868899c116ca` (tree `b5f64651d3be0b815f304d21ab4133b5a11f661b`), 191 migrations |
| Branch base | `422c7f4` (b395d0c plus its closure report; docs only) |
| Final implementation | `742a6bf1d2fa0deb3d3aaa2dadf9ad63b62c77c9` (tree `b0e1a149c073bb07004c69461eb56a76ad724209`), 193 migrations |

## 2. Codex inputs

`C:/Users/ADMS Thompson/Documents/Codex/2026-11-24/eightforge-v1-final-authority-reaudit/INDEPENDENT-V1-AUTHORITY-FINAL-REAUDIT.md` (verdict `V1_AUTHORITY_DEFECTS_REMAIN`). It reports:

- governing and source-binding defects G-01 to G-05;
- reviewed-source and write-path defects B-01 to B-03;
- relationship and retry defects D-01A and D-02A;
- the semantic and monetary variant classes M-01, D-01, M-02 and M-03;
- the rank-migration forecast and the release sequencing.

Codex's own probe artifacts under `AppData/Local/Temp/eightforge-v1-final-*` were not re-read. Every defect below was reproduced here from the report's description.

## 3. Reproduced defects (failing before the fix)

Every case below is committed as a test that remains in the tree. Each was failing before its fix commit and passes after it, with two exceptions. D-01A and D-02A were source traces in Codex's report: the old route stitched writes together in application code, so no database control could fail on it. Those two rows are proven by new tests of the new atomic entry points, plus the route-boundary test that now finds no direct relationship writers.

| ID | Failing-before control (committed) | Before | After |
| --- | --- | --- | --- |
| B-01 | `verify-v1-reviewed-source-race-pre.sql`, run on the 191-migration functions: a publication changes the SHA between review and commit | the correction, the review and the rank bind the replacement bytes | `-post.sql` after upgrade: refused 55000 `reviewed source changed` |
| B-02 | same pre script: a fresh manual rank with no current source | commits unbound | refused |
| B-03 | same pre script: an `authenticated` INSERT carrying `authority_status`, rank or source fields | accepted | refused 42501 |
| D-01A | (source trace) RS5, plus `relationshipProposalBoundaries` (no direct writers) and `duplicateDisposition` (atomic contract) | the edge commits, then refresh and audit run separately, with compensation | the edge and its journal commit as one RPC; journal failure rolls the edge back |
| D-02A | (source trace) RS4/RS5a: a retried move and a stale view | recomputed against the already-moved order; no durable receipt | the receipt is keyed on the intent and view, so an exact retry replays, a changed intent is refused and a stale view is refused |
| G-01 | `lib/ask/retrieval.test.ts` G-01 block (3 cases) | Ask serves the saved $55,555 NTE as "Governing contract" | the value is held unless the contract is eligible and on the recorded source |
| G-02 | `governingAuthorityFinalClosure.test.ts` G-02 block (3 cases) | the Validator prices a $27 historical row; flag-off Project Truth resolves $55,555 | the summary is history; no rate is priceable and no NTE is served |
| G-03 | G-03 block (8 cases) | Hour $50 / HR $100 reported as governing; route bands conflated; P-C ignores the explicit project decision | conflicting; bands kept distinct; the operator selection is honoured |
| G-04 | DI view model (3 cases), execution outcome route (1) | an old-source correction renders as `human_corrected` and counts as outcome evidence | inactive history; not counted as evidence |
| G-05 | region flow (2 cases) | a $73,125 old-artifact assertion stays effective with no current identity | held as `source_identity_unavailable` or `replaced` |
| M-01/D-01/M-02/M-03 | `verify-gate3-semantic-final.sql` at `bd6eebc` (192 migrations) | 66 of 109 probes fail | 97 of 97 pass (see §9) |

One further defect was found during qualification and is described in §5.7.

## 4. Root causes

1. **The source was read, never compared (B-01, B-02).** Each decision RPC bound whatever source was current once it held the lock. The source the operator had reviewed never reached the database.
2. **The guard covered UPDATE only (B-03).** Protected authority fields could be set on INSERT.
3. **The application stitched relationship writes together (D-01A, D-02A).** Edge, refresh and audit were separate statements with compensation. The precedence RPC had no request identity and no complete view.
4. **No single current-source identity (G-01, G-02, G-04, G-05).** Each reader decided "current" its own way: latest artifact, page digest, stored summary or a timestamp. Stored validation summaries kept no record of which source they had read.
5. **Rate overlap was compared on raw text (G-03),** not on the billing grain the Validator uses, and it ignored the project's precedence decision.
6. **The semantic rules looked only at the claim's own clause (M-01, D-01, M-03),** not at its lead-in, short headings or neighbouring sentences. The money reader accepted a token that was still continuing, or that had a separated or trailing sign or an ISO code attached (M-02).

## 5. Corrections

### 5.1 Reviewed-source identity (Phase B): `e4d6e79`, `2091f0b`, `a361c95`
- `documents.current_source_sha256` and `current_source_artifact_id` materialize `document_current_source()` (current A1 publication first, else the latest artifact). Triggers keep them up to date in the same transaction as every artifact insert and publication-pointer change. Existing rows are backfilled.
- Corrections, reviews, manual ranks and governing selections require `p_reviewed_source_sha256` (or `p_reviewed_sources`). Under the lock, the database compares it with the current source:
  - missing → 22023;
  - no current source → 55000;
  - mismatch → 55000 `reviewed source changed`.
- The database never substitutes the current source. A committed request replays before the check, so a same-bytes retry is idempotent. Cross-project and cross-tenant requests are refused.
- A decision that leaves a manual rank in place needs a current source (B-02).
- The INSERT guard covers every protected field (B-03).
- The routes require `reviewedSourceSha256` (64 hex characters) and answer 409 when it is stale. The document page sends the source as loaded, plus a request id that stays stable for the same intent (`lib/intentRequestIds`).

### 5.2 Atomic relationship authority (Phase C): `e4d6e79`, `a361c95`
- `apply_document_relationship_decision` performs link or unlink together with its journal entries in one transaction:
  - under the precedence project ordering;
  - with the same reviewed-source, view-revision and receipt rules;
  - including every governing change that results, computed by the route in memory.
- The route no longer writes or deletes rows and no longer compensates.
- A relationship is not authority: eligibility still comes from the source-bound decision.
- Precedence decisions carry `p_request_id`, `p_intent`, the complete project view (every document's authority fields and the relationship ids) and the reviewed sources. Receipts are stored in `authority_decision_receipts`.

### 5.3 Current-source consumers (Phase D): `7468d4b`, `5c41fd2`
- `lib/server/currentSourceIdentity` reads the materialized columns and holds when the read fails. Nothing recomputes publication-first identity any more.
- **Ask, Project Truth, the Validator and governed readers:** stored validation summaries record `source_identity` (`validator_source_identity_v1`). `resolveCanonicalProjectFacts` serves stored contract facts only while the contract is still on the recorded source, and holds them when no identity is supplied. Ask additionally requires the contract to be governing-eligible. The Validator's persisted-context fallback follows the same rule.
- **Document Intelligence and the execution outcome:** only decisions bound to the current source apply. Older ones stay visible as inactive history.
- **Region reviewed values:** effective only on the current source artifact; otherwise held.

### 5.4 Billing grain (G-03): `cb65f9c`
- Overlap is judged at billing grain: the shared rate key, the unit-equivalence class, the route band and the category.
- A dimension known on one side only cannot prove two rows distinct.
- An explicit rate-sheet operator selection sets the family's other sheets aside as rate sources, the same way the Validator does. Automatic ordering never settles a conflict.

### 5.5 Semantic proof (Phase E): `09731db`, `eb5a040`
- **TS reader (`monetaryExpression.ts`):** in a strict ceiling, the token must be complete. These withhold:
  - a digit continuing the token after a space (`$50 0000`);
  - a sign separated from the marker;
  - a trailing sign;
  - an upper-case ISO 4217 code on either side (AED, THB, NGN, BHD…).

  Codes that read as common all-caps English words (ALL, TOP, TRY, CUP…) are excluded. A dash leading into a second amount stays a range.
- **SQL (`20261117290000`):**
  - `a2_final_operative_context_withholding` checks the lead-in and tail of the claim's own sentence or line, short headings above it (up to five lines without end punctuation), the previous sentence and the next two (across headings and a page break). It withholds on approval dependence (board or council, written authorization, future execution, amendment approval), discussion, assumptions, drafts and tentative or proposed items.
  - `a2_final_monetary_token_withholding` mirrors the token rules.
  - `a2_final_competing_ceiling_withholding` withholds when there is an alternative amount in the tail, or a differing "maximum (total) (amount) payable".
  - All three are added to `a2_contract_claim_withholding`.
  - Positive controls stay verified: modification clauses ("any increase requires Council approval"), approval of the agreement itself, "unless mutually agreed in writing" and same-amount restatements.

### 5.6 Historical generations (Phase F): `eb5a040`, `094e0cd`
Migration 290000 scans existing generations through the D1 revocation ledger (`a2_d1_revoked_generations`, `revoked_by_migration = '20261117290000_v1_semantic_final_closure'`). Evidence is preserved and only the serving authority is revoked. The upgrade control publishes 16 generations under the pre-closure rules (12 Codex variants and 4 controls) and proves three things:
- exactly the 12 are revoked;
- regeneration withholds them;
- the ledger is stable.

### 5.7 Defect found during qualification: `742a6bf`
`verify-gate3-pc-spreadsheet-coverage.sql` (SC6) failed on the first 193-migration run. An artifact inserted on a member's JWT reaches the SECURITY DEFINER sync trigger, and the guard treated the member claim as a direct write, so it refused the derived current-source update. The same path also refused a due rank retirement, a latent gap since 20261117270000.

Inside definer code, the guard now allows exactly two things, each checked against `document_current_source()`:
- recording the derived current source;
- retiring a rank whose bound source no longer matches.

A direct member write and any value the caller supplies stay refused. RS7 covers the sync, the retirement, same bytes keeping the rank, and three refused forgeries. 280000 is unreleased, so it was amended in place.

## 6. Migrations

| File | Purpose |
| --- | --- |
| `20261117280000_v1_reviewed_source_authority.sql` | current-source columns and sync; reviewed-source wrappers (the prior bodies move to `*_bound` private functions); INSERT and UPDATE guard; receipts; relationship RPC; revision check; FOR NO KEY UPDATE retirement (removes the key-share deadlock risk Codex noted) |
| `20261117290000_v1_semantic_final_closure.sql` | final operative-context, token and competing-ceiling guards; ledger revocation |

No other schema change. Both migrations are unreleased.

## 7. Source-identity transaction tests

`verify-v1-reviewed-source-authority.sql` (8 PASS lines):

| Control | What it proves |
| --- | --- |
| RS1 | current source is maintained publication-first |
| RS2 | correction: reviewed source enforced; retry idempotent |
| RS3 | review: reviewed source enforced |
| RS4 | precedence: reviewed source, revision and receipt |
| RS5a | link: atomic; a duplicate request replays; a changed intent is refused |
| RS5 | link/unlink atomic and audited; audit failure rolls back; stale source, cross-project and cross-tenant refused |
| RS6 | INSERT/UPDATE guard |
| RS7 | a member upload syncs the source and retires only a stale rank |

Also run:
- the race pre/post upgrade control;
- the atomic and precedence-binding suites, through the new entry points;
- PostgREST through the real HTTP boundary (§11).

## 8. Consumer tests

| Consumer | Tests |
| --- | --- |
| Ask | `lib/ask/retrieval.test.ts` G-01 |
| Validator and Project Truth | `governingAuthorityFinalClosure.test.ts` G-02/G-03, plus the projectFacts, projectOverview, decisionContext and askOperationsChips fixtures |
| Document Intelligence | `documentIntelligenceViewModel` G-04 |
| Execution outcome | execution outcome route test |
| Region reviewed values | region assertion flow G-05, plus reviewedTruthRead and resolution queue |
| Routes | override, review and governance-audit route tests; duplicate disposition; relationship boundaries (no direct writers) |

Fixtures that model a decision reviewed on the current source now state that source explicitly. Without it they would hold, which is the intended fail-closed behaviour, not a weakened expectation.

## 9. Semantic tests

`verify-gate3-semantic-final.sql`, generated by `scripts/gate3/generate-semantic-final-sql.ts` through the production producer, contains Codex's 36 inputs verbatim plus variants of each class and positive controls.
- At `bd6eebc` (before the fix) it ran 109 probes and 66 failed.
- At the final tree it runs 97 probes and all pass (30 expect verified, 67 withheld).

The 12-probe difference is the producer variant. It is emitted only when the producer proposes a span, and after `09731db` the producer withholds the M-02 shapes before proposing one. Each of those cases keeps its independent prefix-artifact probe, which withholds in SQL. SQL and TS parity is also pinned by `monetaryExpression.finalClosure.test.ts` (14 vectors).

Earlier suites still pass: semantic closure (112 probes), semantic authority remediation (57), NTE role, monetary completeness and contract-fact semantics.

## 10. Historical impact

- **Generations.** Any published generation whose claim now fails the 290000 guards is revoked through the ledger with its evidence kept. No production inventory was taken, so the production count is unknown.
- **Stored validation summaries.** Summaries written before this release have no `source_identity`, so their document-sourced contract facts (`nte_amount`, `contract_document_id`) are held as history until the next validation run.
- **Decisions.** Corrections and reviews that are not bound to the current source stay in history as inactive (unchanged from b395d0c).
- **Ranks.** Rank dispositions follow 20261117270000 as Codex forecast. 280000 adds no retirement on upgrade. It backfills `current_source_*` and refuses fresh source-less ranks.
- **Release sequencing.** Codex's sequencing still applies:
  1. preview winners on a snapshot;
  2. pause authority and publication writes;
  3. apply the database first;
  4. deploy the matching application. Older writers do not send the reviewed source and are refused (they fail closed, not open).
  5. verify and lift the pause.

## 11. Qualification (final tree `742a6bf`)

Logs are in `qualification/` next to this report. The scratchpad copy of the first pass was lost when the session ended, so everything below was rerun on the final tree.

Database gates used disposable WSL PostgreSQL 18.4. WSL Ubuntu upgraded its PostgreSQL packages to 18.6 during the session, and the PostgREST gate ran on 18.6.

| Gate | Result | Log |
| --- | --- | --- |
| Fresh replay | **PASS**, 193 migrations (head `20261117290000`) | `suites.log` |
| Named SQL suites | **23/23 PASS**: 18 Gate 3 suites, semantic closure, V1 atomic authority, V1 precedence source binding, V1 reviewed-source authority (RS1–RS7), semantic final (97/97) | `suites.log` |
| Upgrade controls | **9/9 PASS** from pre-states 20261117200000, 210000, 220000, 230000, 240000, 250000, 260000, 270000 and 280000, each upgraded to 193 | `upgrade-*.log` |
| A2 retry / correction harness | **PASS**, 47 checks | `correction.log` |
| Frozen cohort | **PASS**: 17 documents, 19 copies, 262 fields exact, 29 D1 fields withheld | `cohort.log` |
| Neenah signed contract (fresh production extraction, A1/A2, governed read) | **PASS**: NTE $150,000 `verified_scoped`. Rate authority is `incomplete`, as before (no rate rows). The new operative-context rules do not over-withhold. | `neenah.log` |
| Neenah EML | **PASS**, 28 tests in `lib/extraction/email` | — |
| PostgREST 14.7 (official binary, sha256 verified) | **PASS**, all 7 stages: authoritative 10+3+6 (including the 6 authority-mutation tests), hold 2+1, shadow 2+1. Mode-gated skips are expected. | `postgrest.log`, `postgrest-logs/` |
| RS7 failing-before | **FAIL as expected** on the 094e0cd migrations with the final RS suite (`document authority fields change only through the audited precedence decision`) | `rs7-failing-before.log` |
| `tsc --noEmit` | **PASS** | `tsc.log` |
| `npm run build` (8 GB heap) | **PASS**: compiled, 69/69 static pages | `build.log` |
| Full Vitest (`--maxWorkers=2 --testTimeout=120000`) | 8,139 passed, 164 skipped, **5 failed, all pre-existing** (see §12) | `full-vitest.log` |
| Focused Vitest (authority, routes, Ask, Validator, canonical, money, server) | 3,214 passed. 1 load timeout (`documentProcessingHold`, fixed 30 s limit) passes 40/40 in isolation. | `focused-vitest.log` |
| Money and extraction | 136/136 money tests and 1,074 extraction tests pass | — |
| Golden complete export | 12/13 PASS. `G4_invoice_2026-007_pdf` FAIL (input absent, inherited). | — |
| Golden pricing parity | the inherited authored-correction row 6.9 failure | — |

Transient infrastructure during the run, each retried with the unchanged harness:
- one WSL transport drop (`Wsl/Service/0x8007274c`) during the first 250000 upgrade replay;
- one stalled PostgREST Vitest stage, killed by the outer timeout. A streaming copy of the harness then showed the stage passing in seconds, and the committed harness passed on rerun.

## 12. Blockers and residuals

No authority blocker remains. All four failure classes (reviewed-source race, sourceless rank and relationship audit gaps, current-source consumers, semantic proof) are closed with failing-before controls. Residuals, none of which this branch introduced:

1. **Golden evidence inputs absent (inherited).**
   - The invoice 2026-007 PDF and the April workbook `ticket_query_20260404_191302.xlsx` (sha256 `86cb49a0…`) are not in the corpus.
   - The Golden authored-correction row 6.9 parity failure predates this branch.
2. **Five pre-existing Vitest failures.** Each edge or condition below exists at `422c7f4`:
   - `importBoundaries` ×2: five edges, all present at baseline;
   - `linearProjectionDeliveryBoundaries` (harness text);
   - `replayServiceRoleFidelity`;
   - `goldenTransactionFixtureManifest` (absolute path).
3. **The TS producer does not mirror the operative-context guard.** The SQL predicate is the authority and withholds at publication. The producer may still propose such a span, which the database then withholds.
4. **Pre-release validation summaries** hold their contract facts until revalidated (fail closed; §10).
5. **No production inventory** of generations revoked by 290000 or of ranks affected by 270000. Running one needs an authorized read-only snapshot (Codex's preflight query).
6. **Release sequencing is required** (§10): database first, under a write pause. Pre-release application writers are refused until the matching application is deployed.
7. **Supplementary Forgewing, FDE and Workflow Assessment value-reading SQL** (Codex: 11/13) was not rerun here. It is outside the authority scope.

## 13. Final commit

| Item | Value |
| --- | --- |
| Implementation | `742a6bf1d2fa0deb3d3aaa2dadf9ad63b62c77c9` |
| Tree | `b0e1a149c073bb07004c69461eb56a76ad724209` |
| Migrations | 193 (adds `20261117280000`, `20261117290000`) |
| Commits since `422c7f4` | `e4d6e79`, `2091f0b`, `a361c95`, `7468d4b`, `5c41fd2`, `cb65f9c`, `bd6eebc`, `09731db`, `eb5a040`, `094e0cd`, `742a6bf` |
| Documentation | this report and `qualification/`, committed separately on top |
| State | local only; not pushed, merged or deployed; no features activated |

## 14. Re-audit commands

Run from a fresh worktree at `742a6bf` with real `node_modules`. `<corpus>` is `C:\Users\ADMS Thompson\Desktop\EightForgeTrainingDocsV1`.

```bash
git log --oneline 422c7f4..<impl>; git diff 422c7f4..<impl> --stat
npm ci
NODE_OPTIONS=--max-old-space-size=8192 npx tsc --noEmit
NODE_OPTIONS=--max-old-space-size=8192 npm run build
npx vitest run --maxWorkers=2 --testTimeout=120000
# Every database gate (suites, nine upgrade controls, A2 retry, cohort, Neenah) — writes logs beside the script:
npx vite-node --config vitest.config.ts scripts/gate3/generate-document-qualification-sql.ts -- "<corpus>/Neenah/Neenah, WI Contract Emergency Signed.pdf" scripts/sql/zz-neenah.sql contract
bash docs/audits/v1-final-independent-defect-closure/qualification/final-db.sh   # then delete scripts/sql/zz-neenah.sql
python scripts/gate3/check-d1-cohort-verdicts.py --expected docs/audits/v1-integration-2026-11-20/expected-cohort-verdicts-v1.json <cohort.log>
# Failing-before semantic suite: replay the 192 migrations before 20261117290000 and run verify-gate3-semantic-final.sql (66/109 fail at bd6eebc).
V1_SQL_BACKEND=wsl python scripts/verify-v1-sql-disposable.py upgrade 20261117270000 verify-v1-reviewed-source-race-pre.sql verify-v1-reviewed-source-race-post.sql
V1_POSTGREST_TARBALL=<path>/postgrest-v14.7-linux-static-x86-64.tar.xz python scripts/qualify-gate3-postgrest-wsl.py   # sha256 3fb8d83b10b964d0258cf47d3b1775d8c38e4b8fae791f9efb0e7550973c6960
NEENAH_CORPUS_ROOT="<corpus>/Neenah" npx vitest run lib/extraction/email
GOLDEN_COMPLETE_EXPORT_ROOT="<corpus>" npx vite-node --config vitest.config.ts scripts/evaluation/golden/qualify-golden-complete-export.ts out.json
GOLDEN_CORPUS_ROOT="<corpus>/Golden Project-Williamson" npx vitest run lib/evaluation/canonicalPricingRealFixtureParity.test.ts
```

Suggested probes of your own:
- a publication between page load and submit, for each of correction, review, rank and link;
- a retried move after a lost response;
- an upload on a member JWT to a ranked document;
- a summary written before this release;
- new approval and heading wordings;
- new trailing currency codes.
