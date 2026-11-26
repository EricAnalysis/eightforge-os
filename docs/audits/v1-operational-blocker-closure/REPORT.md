# EightForge V1 operational blocker closure

**Disposition — `V1_OPERATIONAL_BLOCKERS_WITH_BLOCKERS`**

Corrects the three release blockers in [the V1 operational readiness audit](../v1-operational-readiness/REPORT.md)
(V1-S1, V1-S2 conditional ceilings; V1-S3 unrelated sublimit; V1-R1 abandoned validation ownership), and applies
the product owner's later clarification on contract NTE semantic authority (2026-11-26). Local commits only:
nothing pushed, merged, deployed or activated; no production reads or writes; no RBAC change. Every database
run used a disposable WSL PostgreSQL 18.6 cluster.

## 1. Starting point

| Item | Verified |
| --- | --- |
| Worktree | `C:\Dev\eightforge-os-v1-opblock`, new branch `claude/v1-operational-blocker-closure` from `e9bc814` (clean) |
| Readiness HEAD | `e9bc814368faa99cf3eb9edda40feaffdfd54288`, tree `f59eafb0d10264669bbf5df55df7fcb3e9eb857a` |
| Implementation baseline | `2beb045aaa6efb2399fab9d0306ae3f0dcf62c2b`, tree `7160fd088363ada3259832f335c571e8ef64029a` |
| Readiness branch claim | Verified: `2beb045..e9bc814` changes only `.gitattributes`, docs and tests (no application or migration code) |
| Migrations at start | 199, through `20261117320300_v1_precedence_validation_admission.sql` |

Unrelated worktrees were left untouched, including `C:\Dev\eightforge-os-v1-operational-blocker-closure` (an
existing, empty `codex/` worktree) and `C:\Dev\eightforge-os-v1-build` (three superseded uncommitted edits from an
earlier pass, preserved).

## 2. Independent reproductions (failing before, on 199 migrations)

| Defect | Fixture (unchanged) | Before | After |
| --- | --- | --- | --- |
| V1-S1 funding condition in a later article | `docs/audits/v1-operational-readiness/semantic-scope.sql` | predicate verified, promotion complete, guarded read served $410,000 | withheld, `claim_authorization_conditional` |
| V1-S2 uppercase Board roll-call condition split across lines | same | served $410,000 | withheld, `claim_authorization_conditional` |
| V1-S3 $45,000 warranty limit restated beside the $410,000 aggregate | same | `claim_value_incomplete`, not served | verified and served |
| V1-R1 abandoned running run | `docs/audits/v1-operational-readiness/validation-admission-crash.sql` | exact and changed retries `in_flight` forever | `ABANDONED_RUN_RECOVERY=PASS` |

Evidence: `failing-before-e9bc814-semantic-scope.log`, `failing-before-e9bc814-validation-admission-crash.log`.

## 3. Root causes

- **S1/S2.** A distant clause counted as naming the ceiling only when the reference was the leading subject or
  followed a few connectors (`a2_final_named_claim`); "up to the stated ceiling" in mid-sentence did not.
  A funding condition ("unless the County appropriates funds") never qualified, because only approval vocabulary
  did. The uppercase scan stayed split at "BOARD\nAPPROVES" because the unwrap joined only after a word list.
- **S3.** The renewal scanner decided "other subject versus compensation" once per sentence, then compared every
  captured cap in it: the presence of "aggregate compensation" anywhere made the $45,000 warranty cap compete.
- **R1.** Admission reclaimed only stale `pending` reservations. A worker lost after `running` left a row that
  blocked admission forever, and nothing fenced the old worker's later writes.

## 4. Corrections

**Contract semantic applicability (`20261117320400_v1_operational_semantic_scope.sql`).** Reuses the existing
claim-span predicate (`a2_claim_span_proves` → `a2_contract_claim_withholding`); no parallel verifier.
- A clause that names the ceiling (`a2_final_ceiling_reference`: "the stated ceiling", "this cap", "the
  not-to-exceed amount"; a cap or limit on another subject is excluded) together with a condition-precedent
  connector in the same clause (`a2_final_condition_precedent`) withholds as `claim_authorization_conditional`.
  The condition is read structurally (unless, only if/after/upon, subject to, contingent/conditioned/dependent on,
  provided that, pending, in the event, prior to, must first, to the extent, except as, absent, when and if,
  requires, awaits, not yet, yet to be, has not been) rather than from a list of approving bodies.
- Carve-outs are not conditions: modification mechanisms (`a2_final_modification`), parties-agree and
  termination carve-outs, "requires no", "without further approval", boilerplate "subject to the terms of".
- A long soft-wrapped line joins its continuation, and a sentence continues across a page break; headings and
  paragraph breaks stay boundaries (offsets preserved).
- The renewal scanner compares each amount within its own clause; warranty, liability, insurance, deductible,
  damages, retainage, repair, bond, coverage and task limits are not competing compensation ceilings. An
  explicitly scoped cap after the claim ("this cap on repair liability") keeps its own subject in the role rule.

**Owner decision: NTE amount and authorization are separate judgments.**
- *Case A* (the established ceiling may later increase under funding or amendment): the condition governs the
  increase. `a2_final_modification` recognizes the passive and funding forms ("may be increased", "additional
  funding may be authorized", "any increase in", "may not be exceeded"), and the role rule's next-sentence check
  no longer withholds on a modification mechanism. The $410,000 verifies and serves.
- *Case B* (the initial amount itself waits on a condition): withheld as `claim_authorization_conditional`. The A2
  candidate keeps the stated amount, its claim span and its source location (`source_output_generation_candidates`).
- *Unsupported proposed increase*: an amount the document only proposes, requests or would set neither becomes
  authoritative nor competes with the established ceiling (producer `nteProspectiveChange` in
  `lib/server/documentEvidencePipelineV1.ts`, SQL `a2_nte_prospective_change` in the monetary competitor scan).
  An executed change in the same document still competes.

**Validation ownership (`20261117320500_v1_validation_run_ownership.sql`).** Reuses the existing admission row,
request journal and project lock; no scheduler.
- `claim_precedence_validation_run` moves the reservation to running with a fresh lease token and a 15-minute
  lease (longer than the longest declared function `maxDuration`, 660 s).
- `renew_precedence_validation_lease` extends it only for the current token of a running run inside its lease.
  Persistence renews before each write phase.
- `complete_precedence_validation_run` publishes the project summary and the run completion in one transaction
  requiring the current token and an unexpired lease; an exact repeat is a no-op. A worker that lost ownership
  throws `ValidationOwnershipLostError` before Decisions, Execution, approvals or events.
- Admission retires an admitted run whose lease expired: `failed`, `terminal_reason = lease_expired`, and a
  `status_changed` event on the run. The original run row and its `validation_run_requested` journal are kept.
  A run inside its lease is never retired. Ordinary (non-admitted) runs are unchanged.

## 5. Commits and files

| Commit | Tree | Change |
| --- | --- | --- |
| `ff21835ae7ffaf655a5ef5a617eb753ef53943c2` | `8f44f9a76915adf7630b503ed1faec7e195336ce` | fix(authority): qualify aggregate ceiling conditions by clause (S1, S2, S3; 20261117320400) |
| `51a9a1fde48198cfa9ff2d243c9f00f4cad4f251` | `7531568e913b166ca0b60b553e460fbdcbbf466d` | fix(validator): fence and recover abandoned precedence runs (R1; 20261117320500) |
| `3f508b67712752075bc625ab574a704df4765d42` | `3543e6b3c66cd75c7956e86fe4331a7ed19bfeda` | fix(authority): withhold ceilings under unsatisfied conditional grammar (phase 8 self-challenge) |
| `401f2234d0aa4473f71a0650a93613c0b7b90d46` | `d774420ad67bf46151d9fc5d49a2cb88113059ca` | fix(authority): separate NTE amount from its authorization (owner decision) |

`20261117320400` was created in this closure and has run only on disposable databases; the last two commits
amend it in place. 201 tracked migrations.

Files: two migrations; `lib/server/documentEvidencePipelineV1.ts`; `lib/validator/persistValidationRun.ts`,
`lib/validator/triggerProjectValidation.ts` and their specs; generators
`scripts/gate3/generate-v1-operational-semantic-sql.ts`, `generate-v1-operational-semantic-upgrade-sql.ts`,
`generate-v1-nte-authority-matrix-sql.ts`; suites `verify-v1-operational-semantic-scope.sql`,
`verify-v1-nte-authority-matrix.sql`, `verify-v1-validation-run-ownership.sql`, four upgrade files; the two-session
script `scripts/verify-v1-validation-ownership-concurrency.sh`; this report.

One existing assertion changed: `verify-v1-precedence-validation-admission.sql` PVA4 asserted that an unowned
`running` row an hour old is never reclaimed, which is the defect the readiness crash fixture rejects. It now
claims its run first and keeps its intent: a renewing long-running worker is never reclaimed.

## 6. Regressions (before and after)

| Suite | Content | Result |
| --- | --- | --- |
| `verify-v1-operational-semantic-scope.sql` | 49 cases × (producer span, historical digits-only span) = 98 probes: audit verbatim, conditional variants, unrelated limits, competing ceilings, OS5 self-challenge | **PASS** 98/98 (49 before the self-challenge cases; 9 of the 14 phase 8 variants failed before 3f508b6) |
| `verify-v1-nte-authority-matrix.sql` | owner's ten cases (15 rows); extracted amount and authorization status asserted separately through A1 publication, A2 promotion and the guarded reader | **PASS** 15/15 (3 mismatches before the owner-decision commit: case 1 role rule, case 6 competitor scan, case 10 fixture wording) |
| `verify-v1-validation-run-ownership.sql` | VO1–VO9: normal fenced completion, death before and after claim, partial result, slow worker, transfer, duplicates, atomic completion, scoping | **PASS** 9/9 |
| `verify-v1-validation-ownership-concurrency.sh` | two real sessions: concurrent recovery, renewing worker vs reclaim, stale completion vs retire (lock waits observed) | **PASS** OC1, OC2, OC3, each with an observed lock wait |
| Readiness fixtures | `semantic-scope.sql` 6/6, `validation-admission-crash.sql` 2/2 | **PASS** (3 of 6 and 0 of 1 recovery assertions failed on e9bc814) |
| Codex probe sets | Nov 25 independent (51), Nov 26 novel regenerated with the current producer (66) | **PASS** 0 mismatches in both (the Nov 26 set had 11 on its audited tree) |

NTE authority matrix (owner cases):

| # | Case | Amount | Authorization |
| --- | --- | --- | --- |
| 1 | Established NTE, increase permitted subject to funding (2 wordings) | $410,000 | authorized, served |
| 2 | Established NTE, increase requires an executed amendment (2 wordings) | $410,000 | authorized, served |
| 3 | Initial NTE conditional on Board approval | $410,000 kept as evidence | conditional (`claim_authorization_conditional`), not served |
| 4 | Initial NTE conditional on funding | $410,000 kept | conditional, not served |
| 5 | Executed amendment establishing $480,000 (separate document) | $480,000 | authorized on the amendment; base $410,000 authorized on the base |
| 6 | Unsupported proposed increase (base; draft amendment) | $410,000; $480,000 | base authorized; draft not authoritative (`claim_role_unproven`) |
| 7 | $45,000 warranty limitation (2 wordings) | $410,000 | authorized, served |
| 8 | Genuine competing maximum payable | producer withholds; historical span $410,000 | unresolved scope (`claim_value_incomplete`) |
| 9 | Renewal-specific ceiling ($510,000) | $410,000 kept | unresolved scope |
| 10 | Initial-term ceiling, initial vs renewal unresolved | $410,000 kept | unresolved scope |

## 7. Historical generations

Upgrade controls publish each case at the checkpoint through the ordinary A1/A2 path, then apply the remaining
migrations (`verify-v1-operational-semantic-upgrade-{320300,300000}-{pre,post}.sql`):
- From 320300 (the readiness baseline): the funding, Board and written-amendment ceilings were verified and served;
  `20261117320400` revokes them in the ledger (rows and evidence kept) and republication withholds them as
  `claim_authorization_conditional`. The restated aggregate, the multiple-limits aggregate, Case A and the
  unsupported-proposal base were held at the checkpoint and recover through republication.
- From 300000: the November 26 warranty aggregate was revoked by `20261117310000`; that immutable ledger row is
  kept and republication serves the ceiling again. The Comptroller case revoked by `20261117320000` stays withheld.
- Every earlier ledger row and publication digest is unchanged (OU1); no post-upgrade write adds a ledger row (OU5).

## 8. Validation ownership guarantees

| Scenario | Evidence |
| --- | --- |
| 1 normal completion; idempotent repeat | VO1; persistence spec |
| 2 dies before claiming | VO2 (`reservation_expired`) |
| 3 dies after running | VO3 (`lease_expired`, status event, journal kept); readiness crash fixture |
| 4 dies after a partial result | VO4 (findings stay on the abandoned attempt) |
| 5 slow, not dead | VO5; OC2 (renewal wins over a concurrent reclaim) |
| 6 replacement acquires ownership | VO6 |
| 7 original worker completes late | VO6; OC3 (`complete` returns false, nothing published); persistence spec (no Decisions, Execution, approvals or events) |
| 8 new inputs while abandoned | VO3, VO7 |
| 9 exact duplicate follow-up | VO7 (`unchanged` / `in_flight`) |
| 10 concurrent recovery | OC1 (one admits, one waits on the project lock; one retirement, one new journal) |

## 9. Database qualification

All on the final code commit `401f223` (tree `d774420`), 201 migrations. Logs in
`C:\Dev\eightforge-os-v1-acceptance-evidence\opblock\` (`db-gates.sh` → `db-gates.log`).

| Gate | Result | Log |
| --- | --- | --- |
| Fresh replay + suites | 201 migrations; 36/36 PASS (29 baseline incl. the amended PVA4, 3 new, 2 readiness fixtures, 2 Codex probe sets) | `suites.log` |
| Historical upgrade controls | 20/20 PASS: the 18 readiness pairs (270000 uses the committed reviewed-source fixture) and the two new operational controls | `upgrade-*.log` |
| A2 retry / correction harness | PASS, 47 | `correction.log` |
| Two-session controls | validation ownership OC1–OC3; source identity CX1–CX3; Codex source lifecycle (identity_matches t) and relationship scope (repo path line changed only) — all PASS | `ownership-concurrency.log`, `concurrency.log`, `codex-*.log` |
| PostgREST 14.7 | 7/7 stages: authoritative 10+3+7, Processing Hold 2+1, shadow 2+1 | `postgrest.log` |

Migration properties checked: replay order (both new migrations sort last); upgrade from 300000 and 320300 with
ledger and publication digests unchanged; atomic completion (VO8, a rejected summary leaves the run running and
the project unchanged); tenant and project scoping and service-only grants (VO9); audit preservation (original run,
request journal and a status event on retirement).

## 10. Real-document qualification

| Gate | Result |
| --- | --- |
| Frozen cohort + comparator | PASS: 17 documents, 19 copies, 262 fields exact, 29 D1 withheld (`cohort.log`) |
| Neenah signed contract (fresh producer SQL, deleted after) | NTE $150,000 `verified_scoped` (`neenah.log`) |
| Neenah EML | 28/28 (`neenah-eml.log`) |
| Golden complete export | 12/13; FAIL G4_invoice_2026-007_pdf (input absent, inherited) (`golden-export.log`) |
| Golden pricing parity | FAIL inherited (row 6.9 must survive assembly; expectation predates the page-range contract, per the readiness report); TDOT/MDOT skipped (`golden-pricing.log`) |

No source facts or expected verdicts were changed.

## 11. Application qualification

| Gate | Result | Log |
| --- | --- | --- |
| Focused Vitest (`--maxWorkers=1 --testTimeout=180000`, list in `app-gates.sh`) | 127 files, 1651/1651 | `focused-vitest.log` |
| TypeScript `tsc --noEmit --incremental false` | exit 0 | `tsc.log` |
| Production build (8 GB heap, placeholder public env) | exit 0, 69/69 static pages | `build.log` |
| Full Vitest (`--maxWorkers=2 --testTimeout=180000`) | 8204 passed, 165 skipped, 4 failed: the four baseline assertions the readiness report lists (import boundaries ×2, Linear replay text, service-role fixture); spec files unchanged and no new imports | `full-vitest.log` |
| `git diff --check e9bc814 HEAD` | clean | — |

The runs re-save `lib/extraction/xlsx/__snapshots__/normalizeTransactionData.test.ts.snap` with LF endings
(content identical); that runner artifact was restored, not committed.

## 12. Remaining release blockers and owner decisions

1. **Display of a stated-but-conditional ceiling (owner decision, Case B).** The governed serving contract forbids
   a value on a withheld fact (`lib/canonical/governedFacts.ts`: "withheld facts carry no value";
   `read_a2_scoped_project_facts` and the reader enforce it). The stated $410,000 and its condition are kept on the
   A2 candidate, but Project Truth can show only "withheld: claim_authorization_conditional", not the amount.
   Smallest backward-compatible change (proposed, not implemented): for `claim_authorization_conditional` only,
   let the scoped read return the stated value and the claim span quote as a non-governing `stated_conditional`
   entry; the reader keeps it out of every calculation and every "verified" count, and Project Truth renders
   "Stated $410,000 — authorization conditional: <quoted condition>". Needs owner approval (it relaxes a reviewed
   invariant) and an update to the PostgREST and P-C reader suites.
2. **Case A operator notation.** The required qualification text ("Additional funding may be authorized subject
   to …") needs the increase-condition clause carried as evidence beside the verified fact. No existing field
   carries a clause-level qualification for a verified fact; same proposal shape as item 1 (a non-governing
   qualification entry quoting the source clause). Not generated anywhere today, so no unsupported notation appears.
3. **Reason-code consistency.** Approval conditions caught by the pre-existing rules (for example "This cap
   applies only if the Comptroller certifies…", "THIS CAP REQUIRES A FAVORABLE VOTE OF THE BOARD") still report
   `claim_role_unproven`, while the new rule reports `claim_authorization_conditional`. Harmonizing them changes
   reason codes asserted by sealed upgrade fixtures and by 15 entries in the frozen cohort's expected verdicts;
   needs owner approval to update those fixtures.
4. **Initial-versus-renewal scope (cases 9, 10).** The text does not establish which term is current, so the
   amount is kept and withheld as unresolved. Operator decision needed: which term governs, from the contract's
   dates or an executed renewal.
5. **Conservative over-withholding found in the self-challenge.** "The stated ceiling requires no further approval"
   is withheld by a pre-existing approval-word rule (not by this change). Left as fail-closed; recorded.
6. **Inherited.** Golden pinned workbook and the 2026-007 cover are missing; Golden pricing parity's expectation
   predates the operator-approved page-range contract (readiness report). Four baseline Vitest assertions outside
   this change (import boundaries ×2, Linear replay text, service-role fixture) are unresolved.
7. **Release.** The production delta, revocation census and validation-admission inventory need an authorized
   isolated snapshot (readiness report, release plan). Activation stays out of scope.

## 13. Final commit

Qualified code commit `401f2234d0aa4473f71a0650a93613c0b7b90d46`, tree
`d774420ad67bf46151d9fc5d49a2cb88113059ca`. This report is a separate documentation commit on top of it, on
branch `claude/v1-operational-blocker-closure`.

## 14. Independent review commands

From `C:\Dev\eightforge-os-v1-opblock` (PowerShell `$env:V1_SQL_BACKEND='wsl'`, or Bash `V1_SQL_BACKEND=wsl`):

```
npx vite-node --config vitest.config.ts scripts/gate3/generate-v1-operational-semantic-sql.ts
npx vite-node --config vitest.config.ts scripts/gate3/generate-v1-nte-authority-matrix-sql.ts
npx vite-node --config vitest.config.ts scripts/gate3/generate-v1-operational-semantic-upgrade-sql.ts
python scripts/verify-v1-sql-disposable.py suites verify-v1-operational-semantic-scope.sql verify-v1-nte-authority-matrix.sql verify-v1-validation-run-ownership.sql verify-v1-precedence-validation-admission.sql
python scripts/verify-v1-sql-disposable.py upgrade 20261117320300 verify-v1-operational-semantic-upgrade-320300-pre.sql verify-v1-operational-semantic-upgrade-320300-post.sql
python scripts/verify-v1-sql-disposable.py upgrade 20261117300000 verify-v1-operational-semantic-upgrade-300000-pre.sql verify-v1-operational-semantic-upgrade-300000-post.sql
wsl -d Ubuntu -- bash -c "tr -d '\r' < /mnt/c/Dev/eightforge-os-v1-opblock/scripts/verify-v1-validation-ownership-concurrency.sh | REPO=/mnt/c/Dev/eightforge-os-v1-opblock bash"
npx vitest run --maxWorkers=1 --testTimeout=180000 lib/validator lib/server/documentEvidencePipelineV1.test.ts lib/extraction/money
```

The generators must reproduce the committed SQL byte-for-byte (`git diff --exit-code scripts/sql`). The readiness
fixtures run unchanged: `python scripts/verify-v1-sql-disposable.py suites <absolute path to semantic-scope.sql>`.
Gate scripts and logs: `C:\Dev\eightforge-os-v1-acceptance-evidence\opblock\` (`db-gates.sh`, `app-gates.sh`).
