# EightForgeOS V1 canonical authority boundary closure

Branch `claude/v1-authority-final-closure`, worktree `C:\Dev\eightforge-os-v1-build`. Local only. Nothing was pushed, merged, deployed or activated, and no feature flag was changed. Every database was a disposable WSL PostgreSQL 18.4 cluster that the runner created and removed. No Docker environment and no persistent database was touched. No role, permission tier or RBAC migration was added.

**Disposition: `V1_AUTHORITY_CLOSURE_READY_FOR_REAUDIT`.** Every reproduced Codex defect in Audits A, B and D is corrected at a shared boundary and qualified locally. The owner's precedence-rank decision (2026-11-24) is implemented (§7a). The PostgREST gate now runs, Docker-free, and passes (§13). The remaining items (§15) are inherited Golden input gaps and items outside this closure's scope, not open authority defects in the reproduced classes. This is not a production-readiness declaration.

## 1. Starting point

| Item | Value |
| --- | --- |
| Audited implementation | `9c937e7d44cc006764437d9740c7288594233b9a`, tree `356a025de69075f420572e5918872050bbb06431` (verified) |
| Audited documentation | `6ec5ad2` (`6ec5ad2377983ccfb0479d9da90b0c7af8cc3a7c`, tree `b4beb1aa`) on `claude/v1-authority-remediation` |
| Migrations at start | 188, head `20261117240000_gate3_semantic_applicability.sql` (verified) |
| Source of findings | `Documents/Codex/2026-11-24/eightforge-v1-authority-reaudit/INDEPENDENT-AUTHORITY-REAUDIT.md` |
| Remediation base | `6ec5ad2` (all earlier fixes preserved; nothing reverted) |

## 2. Reproduced Codex findings (failing before)

| Finding | Failing-before evidence |
| --- | --- |
| A-02 stored contract id → lone invoice as Governing Contract; stale response rendered as current after a key change | `lib/governingAuthorityFinalClosure.test.ts` Audit A-02 block; hook state keyed to read (`lib/useGovernedProjectAuthority.ts`) |
| A-04 / OD-1 linked reference-only/superseded/archived amendment supplies the $73,125 NTE; attached inactive price sheet supplies the $250 row and rate-present state | 17 of 23 controls in `governingAuthorityFinalClosure.test.ts` failed on `6ec5ad2` (commit `2448544`) |
| Stored validation summary bypassing current precedence; invoice in the stored contract slot | same file, "stored summary" controls |
| Conflicting eligible schedules (F01 $50 vs $100) summarized as `governing` | `92df0e0` controls (P-C summary + Project Truth row) |
| B: active correction survives a source replacement; legacy Validator and Ask apply unbound overrides/reviews; region assertions not compared with the current artifact | Validator Audit B controls, Ask `retrieval.test.ts` hold controls, governed overlay tests; all served the old value before |
| D: deactivation before insert, journal after commit, compensation can fail, concurrent replacement, partial precedence family writes | `verify-v1-atomic-authority.sql` AT1–AT15 (the RPCs do not exist before `20261117260000`); route tests rewritten for the atomic model |
| D-01, M-01, M-02, M-03 semantic and monetary vectors (`$500 000` → 500, board-signoff ceiling, nonbinding next sentence, component cap, signs, spaced currency/magnitude, per-unit, competing `limited to` / `capped at … including all expenses`, availability parity) | `scripts/sql/verify-gate3-semantic-closure.sql`, committed first (`8fd606f`): **73 of 128 probes fail** on the 188-migration tree |

## 3. Root causes

1. **Eligibility applied at selection, not at every merge.** The family predicate `isCurrentGoverningEligibleDocument` excluded ineligible documents from selection. Relationship merges (amends, attached pricing), the Validator's attached-pricing union, stored-summary context and the stored contract-id fallback then re-added endpoints without re-applying it.
2. **Conflict collapsed into a single governor.** The P-C rate summary reported any complete schedule set as `governing`, even when two complete schedules disagreed.
3. **Human decisions carried document identity only.** Overrides and reviews recorded document/field, not the source they were reviewed against. Every reader treated an active decision as current regardless of source replacement.
4. **Authority mutation and audit were separate commits.** Application-level writes plus compensation cannot be atomic or concurrency-safe.
5. **Monetary capture was a prefix match.** The reader stopped at the first digit group or token boundary it recognized and did not test what followed or preceded (grouping, sign, currency, magnitude, unit). The SQL mirror had the same shape.
6. **Operative-clause classification was windowed.** Conditions, nonbinding statements and component caps outside the keyword window, or in the following sentence, were not seen. The conflict scanner knew fewer ceiling phrasings than the claim rule and classified competitors differently.

## 4. Shared architectural corrections

**Phase B: one eligibility decision (`2448544`, `92df0e0`, `3dd9760`, `cef57de`).** Truth categories re-apply current eligibility after every relationship merge. The Validator's attached-pricing union and excluded set use the same predicate. A stored validation summary contributes context only for its own current, eligible contract identity and otherwise stays history. Project Truth refuses a stored contract id whose document resolves to another family. Conflicting complete schedules report `conflicting` with both documents kept as evidence; upload recency is never a tie-break. The governed-authority hook keys its state to the exact read and is pending synchronously on a key change. No second selection mechanism was added.

**Phases C and D: source-bound, atomic decisions (`e4a42e0`, `77fe487`, `60a775e`, `3cec05c`).**
- Migration `20261117260000_v1_source_bound_atomic_authority.sql` adds the reviewed source (SHA-256, artifact, publication, binding origin, request id) to the existing override and review tables.
- `extraction_authority_private.document_current_source` defines the current source: the current A1 publication, else the latest source artifact.
- `apply_document_fact_correction`, `record_document_fact_review` and `apply_document_precedence_decision` each lock the document(s) and check the expected predecessor set or decision state. Each applies the change and appends `activity_events` in one transaction, is idempotent by request id, and refuses a correction with no current source.
- The direct write boundary is closed. `anon`/`authenticated` lose INSERT/UPDATE on overrides and reviews, and a trigger refuses their changes to document authority fields.
- The override, review and precedence routes keep validation, organization-member access and audit payloads, and write only through the RPCs. Compensation is removed.
- `lib/server/currentSourceIdentity.ts` mirrors `document_current_source` in TypeScript. Project Truth's governed overlay, the legacy Validator, Ask (project retrieval and the document route) and region-bound assertions serve a decision only when its binding is `current`.

**Phases E–H: token and clause integrity (`b85a0ee`, `3027a06`).** `lib/extraction/money/monetaryExpression.ts` and migration `20261117250000_gate3_semantic_closure.sql` read a capture as one complete token with explicit boundaries. Anything else withholds. `a2_nte_role_withholding` adds component caps, following conditions and nonbinding statements, and referring next sentences, across paragraph and page breaks. The conflict scan reads more ceiling phrasings and classifies each competitor with the same function the claim uses. Approval is never inferred. Function names and signatures are unchanged, so the wrapper, the claim-span predicate, the classifier, the binding trigger and the D1 guard all reach the new rules.

## 5. Commits (in order on `6ec5ad2`)

| Commit | Scope |
| --- | --- |
| `2448544` | No linked, attached, stored or fallback path restores an ineligible source |
| `92df0e0` | Conflicting eligible rate schedules are not a governing schedule |
| `3dd9760` | A governed response is bound to the read it answers (A-02) |
| `cef57de` | Authority read key separator spelled as an escape |
| `e4a42e0` | DB: source-bound human decisions and atomic authority mutations (+ AT and ATU controls) |
| `77fe487` | Correction, review and precedence routes write through the atomic RPCs |
| `60a775e` | Readers serve a human decision only while bound to the current source |
| `3cec05c` | A re-approved correction's carried value passes the typed check |
| `8fd606f` | Semantic closure suite (failing-before, 73/128) |
| `b85a0ee` | Monetary capture read as one complete token; producer withholds conditional/component/nonbinding NTE |
| `3027a06` | DB semantic closure + historical revocation (+ SCU upgrade control) |
| `89f0c2a` | Review route test moved onto the atomic call; the review record reports its source binding |
| `071385d` | DB: a manual precedence rank is bound to its source (owner decision; + PB and PBU controls) |
| `b395d0c` | PostgREST: atomic authority mutations end to end; Docker-free WSL runner for the committed harness |
| `3ff2ce9` | Build: the competing-ceiling regex uses the RegExp constructor (the `d` flag is ES2022 literal syntax; target is ES2017). The first `tsc`/`next build` on the integrated tree failed on it. Behaviour is unchanged: the regenerated closure suite is byte-identical. |

The semantic work was developed on a sibling worktree (`claude/v1-final-closure-semantic`) and cherry-picked unchanged. Migration filenames sort `…250000` before `…260000`, as replay and upgrade apply them.

Files changed since `6ec5ad2`: 43 (`git diff --name-only 6ec5ad2..HEAD`).

## 6. New migrations

| Migration | Kind |
| --- | --- |
| `20261117250000_gate3_semantic_closure.sql` | Withhold-only redefinition of existing functions; revokes affected verified generations through the existing revocation path. No table, constraint or grant change except REVOKEs. |
| `20261117260000_v1_source_bound_atomic_authority.sql` | Additive columns on `document_fact_overrides` / `document_fact_reviews`; three RPCs; private source-identity functions; revokes direct writes; authority-field trigger. No role or permission tier. |

| `20261117270000_v1_precedence_source_binding.sql` | Additive `documents.precedence_source_sha256`; the decision RPC binds it; the authority-field guard covers it; source-changing writes retire a stale rank in the same transaction with a journal entry; historical binding/retirement. No role or new event type. |

Total: 191 migrations, head `20261117270000_v1_precedence_source_binding.sql`.

## 7. Source-version correction semantics

| Situation | Binding | Serves? |
| --- | --- | --- |
| Same source, repeated extraction or retry | reviewed SHA = current SHA | yes (AT7) |
| Identical bytes re-uploaded | same SHA-256 | yes |
| Changed contents (new artifact) | `source_changed` | no; history kept (AT6) |
| New A1 publication on a different source | `source_changed` (publication-first) | no |
| New publication on the same source | same SHA | yes |
| Decision recorded before binding existed | `unbound` | no, until re-approved |
| Current source unreadable / no source | `source_unavailable` | no (fail closed) |
| Superseded document | eligibility excludes it from governing (Phase B); its decisions stay history | no |

- **Historical upgrade.** An existing row is bound only where the source in force when the decision was made is still the current source (`in_force_at_review`). Every other row stays unbound and is held. Nothing is deleted (ATU0–ATU4).
- **Revalidation.** `reapprove: true` on the existing override route re-binds the active value to the current source in one audited transaction. The carried value must pass the typed check (`3cec05c`).
- **Reviews.** A new review is bound when recorded.

## 7a. Precedence rank source binding (owner decision 2026-11-24)

The owner approved invalidating a manual precedence rank on material source replacement, under the same source-identity rule as corrections.

The rank's governing effect is retired in the database, inside the write that changes the source. Every reader then sees the correct state. That includes the browser, which reads `documents` directly. There is no read-time filter that one consumer could miss, and no second selection mechanism.

| Situation | Effect | Control |
| --- | --- | --- |
| Rank set through `apply_document_precedence_decision` | bound to `document_current_source` | PB1 |
| Reprocessing / republication over the same SHA | rank kept, no journal entry | PB2 |
| Identical-byte re-upload (new object version) | rank kept | PB3, PostgREST |
| Changed bytes, republished | rank and override cleared in the same transaction; previous rank, override and bound SHA journaled (`document_precedence_changed`, `reason: source_replaced`, `changed_by` null) | PB4, PostgREST |
| Changed bytes on a document without a publication (artifact path) | retired the same way; a published document's rank follows its publication (publication-first, as for corrections) | PB6, PostgREST |
| Re-ranking after replacement | a new decision binds to the replacement source | PB5, PostgREST |
| Direct write of the binding by an authenticated caller | refused (42501) | PB7 |
| Journal failure during retirement | the source write rolls back; the rank stays (fail closed) | PB8 |
| Rank cleared by a decision | binding cleared | PB9 |
| Existing rank, single source identity in its whole history | bound, kept | PBU1 |
| Existing rank over a changed or unverifiable history | retired with journal (`source_history_unverifiable`) | PBU2 |
| Existing rank on a document with no source | kept unbound; its first source retires it | PBU3, PBU5 |

Ranking still never makes a reference-only, superseded or archived document govern. That is the shared family predicate, unchanged. No route or reader change was needed: after a retirement the rank is null, so the route's "unchanged order" check cannot skip the new decision.

## 8. Atomicity guarantees (AT1–AT15, ATU0–ATU4)

| Control | Guarantee |
| --- | --- |
| AT1 | Correction source-bound and journaled |
| AT2 | Replacement leaves exactly one active, chained |
| AT3 | Concurrent predecessor refused; no partial state |
| AT4 | Retry idempotent; changed payload under the same request id refused |
| AT5 | Journal failure rolls the correction back |
| AT6 | Source replacement holds; re-approval re-binds and journals |
| AT7 | Identical source keeps binding |
| AT8 | One active assertion across field aliases |
| AT9 | Correction without a source refused |
| AT10 | Cross-tenant refused |
| AT11 | Review source-bound, atomic, idempotent; stale predecessor refused |
| AT12 | Precedence decision revision-checked, atomic, project-scoped (cross-project refused) |
| AT13 | Precedence journal failure rolls the family update back |
| AT14 | Authenticated callers cannot change document authority fields |
| AT15 | Direct correction writes revoked |

Database interruption and retry after uncertain completion: the transaction either committed (a retry with the same request id replays the recorded result) or did not (a retry applies once). Standalone documents (null project) are journaled too.

## 9. Monetary normalization evidence

| Input | TypeScript reading | SQL claim |
| --- | --- | --- |
| `$500,000`, `$500000`, `US$500,000`, `$500,000 USD` | 500000 | verified |
| `$500.00`, `$1,500,000.00` | 500 / 1500000 | verified |
| `$500 000`, `$500 000` (NBSP, NNBSP, thin, figure), `$500'000` | `malformed_grouping` | withheld `claim_value_incomplete` |
| `-$500,000`, `−$500,000`, `($500,000)` as a ceiling | `signed_amount` | withheld |
| `CAD $500,000`, `euro $…`, `chf$…`, `$500,000 SEK`, `$500,000USD0` | `ambiguous_currency` | withheld |
| `$1.5 million`, `$1.5M`, `$750K` | scaled 1500000 / 750000 | withheld `claim_derived_value_unsupported` (F-3: a scaled value never self-verifies) |
| `$1.5 T`, `$1.5 M` (spaced), `trillion`, `bn` | unsupported magnitude | withheld |
| `$500 a cubic yard`, `per`, `each`, `daily` … `yearly` | unit rate | withheld |
| Ranges, percent, partial spans, forged truncated span | withheld / refused | `claim_span_invalid` / 55000 (MC3) |

SQL independently rejects an incorrect value the producer might supply (MC3, SC forged probes): a verified claim whose span does not prove the candidate is refused with 55000. TS/SQL parity is asserted by MC2 (34 readings) and by running every SC vector through both the production producer and the pre-F-3 prefix artifact.

## 10. Conditional-verification results

All of these withhold, and their positive controls verify (SC1–SC3: every probe PASS, producer and prefix variants; the suite had 128 probes when committed failing-before and gained three controls with the fix):
- a ceiling "if the board signs off";
- "effective only after the board signs" in the next sentence, including across a paragraph or page break;
- "is for illustration only and is not binding";
- "has no force or effect";
- "an estimate only";
- a component cap ("Compensation … includes a storage charge not to exceed …");
- a fuel surcharge cap;
- a competing `limited to $600,000` or `capped at $600,000 including all expenses`;
- `Under Sec. 4 it is capped at $600,000`.

Positive controls:
- `including travel and expenses`;
- `including reimbursable expenses, if any`;
- `unless mutually agreed …` followed by a numbered paragraph (the Neenah shape);
- an unrelated next sentence;
- an unrelated equipment-rental cap;
- a statutory penalty on page two or three.

D-01 vectors (date "has no force or effect", comparison-only next sentence, reference-only effective date, provisional contractor) withhold. The D1 41-case control set (CF1–CF3) still passes.

## 11. Historical-generation impact

The upgrade control `verify-gate3-semantic-closure-upgrade-{pre,post}.sql` works as follows:
- **SCU0:** 14 generations are served before the fix.
- **SCU1:** the upgrade revokes the 10 counterexample generations (each named field at `20261117250000_gate3_semantic_closure`) and keeps their history.
- **SCU2:** revoked nonserving controls keep authority.
- **SCU3:** all 10 regenerated generations withhold.
- **SCU4:** the ledger is stable.

Earlier upgrade controls (D1, monetary, NTE role, semantic applicability) pass on the new tree. The source-binding upgrade (ATU) binds only decisions whose source is unchanged.

`verify-gate3-semantic-authority-remediation.sql` was regenerated by its generator. Six `producer`-variant rows drop out because the producer no longer emits those proofs. Their pre-F-3 `prefix` variants still assert SQL withholding. No expectation was changed.

## 12. Real-document corpus

| Gate | Result |
| --- | --- |
| Frozen existing-project cohort | **PASS**: 17 documents, 19 copies, 262 fields exact, all 29 D1 fields withheld (190 migrations, and again on 191) |
| Neenah signed contract | **PASS**: `nte_amount` verified, served `verified_scoped` 150000 (real PDF through the production producer; 190 and 191 migrations) |
| Neenah EML | **PASS**: 28/28 (7 real-file + 21 parser), no skips |
| Golden November export | **12 PASS / 1 FAIL**: `G4_invoice_2026-007_pdf`, source PDF absent (inherited, same as Codex) |
| Golden contract pricing (opt-in) | **FAIL, inherited**: "Golden authored-correction row 6.9 must survive assembly", identical to Codex's reproduction on pre-V1 baseline `4855e85`; 102 other tests pass |
| Golden pinned full chain | **Not run**: April workbook `ticket_query_20260404_191302.xlsx` (SHA `86cb49a0…`) unavailable |

## 13. Database qualification (disposable WSL PostgreSQL 18.4)

Final tree (191 migrations, head `20261117270000`), each on its own fresh cluster:

| Gate | Result |
| --- | --- |
| Fresh replay | **PASS**, 191 migrations |
| 18 Gate 3 suites + `verify-gate3-semantic-closure.sql` + `verify-v1-atomic-authority.sql` + `verify-v1-precedence-source-binding.sql` | **21/21 PASS** on one replay |
| Upgrade: precedence binding (pre at `…260000`) | **PASS** PBU0–PBU5 |
| Upgrade: source binding (pre at `…250000`) | **PASS** ATU0–ATU4 |
| Upgrade: semantic closure (pre at `…240000`) | **PASS** SCU0–SCU4 |
| Upgrade: semantic applicability / D1 / monetary / NTE role | **PASS** ×4 |
| A2 retry verifier (`verify-gate3-correction-disposable.py`) | **PASS**, exit 0, 0 BAD |
| PostgREST 14.7 (`scripts/qualify-gate3-postgrest-wsl.py`) | **PASS**: fresh replay of 191; authoritative 10 + 3 + **4 new** (atomic authority mutations), Processing Hold 1 + 2, shadow 1 + 2; every stage ran tests; cluster and server removed afterwards |

**PostgREST binary provenance.** The runner refuses any tarball whose SHA-256 differs from the digest GitHub publishes for the official release asset. This run's tarball, `postgrest-v14.7-linux-static-x86-64.tar.xz` (4,320,424 bytes), matched `sha256:3fb8d83b10b964d0258cf47d3b1775d8c38e4b8fae791f9efb0e7550973c6960`, from `gh api repos/PostgREST/postgrest/releases/tags/v14.7`. It was a copy of the file Codex had downloaded, verified against that digest before use and extracted fresh. Docker was not started. The runner reads its SQL blocks and vitest stages from `scripts/qualify-gate3-contract-rate-rows.sh` itself, so the Docker and WSL paths cannot drift. The database was PostgreSQL 18.4 in WSL; the Docker harness uses 17.

The first WSL run's log was overwritten stage by stage (a runner defect), so per-stage counts could not be shown. The runner now captures each stage whole and fails a stage that ran no tests. The counts above come from the rerun.

The earlier 190-migration database results at `3cec05c` are unchanged and superseded by these.

## 14. Application qualification

| Gate | Result |
| --- | --- |
| `tsc --noEmit` (8 GB heap) | **PASS** on `b395d0c` (failed once on the integrated tree before `3ff2ce9`, see §5) |
| `npm run build` (8 GB heap) | **PASS** on `b395d0c`: compiled, type-checked, 69/69 static pages; the same two PDF-worker ESM externalization warnings Codex recorded |
| Focused authority suites (validator, ask, api, server, canonical, project facts, precedence, corrections, region assertions) | **PASS** 286 files / 3,084 tests (11 env-gated files skipped) |
| Monetary + producer + extraction | **PASS** 83 files / 1,097 tests |
| Full Vitest (`--maxWorkers=2 --testTimeout=120000`) | On `b395d0c`: 716 files, 691 passed, 4 failed, 21 skipped. 8,255 tests: 8,088 passed, 5 failed, 162 skipped. The 4 additional skips are the new `authorityMutations.postgrest.test.ts`, which runs only under the PostgREST harness (§13). **All 5 failures are pre-existing (below); no regression.** |

Pre-existing failures, each also failing without this work:
- `importBoundaries.test.ts` ×2: identical unexpected-edge lists on the pre-change base. No edge involves a file added here.
- `linearProjectionDeliveryBoundaries.test.ts`: matches Codex's run on `9c937e7`.
- `replayServiceRoleFidelity.test.ts`: matches Codex's run on `9c937e7`.
- `goldenTransactionFixtureManifest.test.ts`: fails identically on the pre-change base in this checkout. Codex saw it pass in an isolated checkout, so this is checkout-specific (line endings / local corpus path), not this change.

A regression the first full run caught and that is now fixed: `lib/documents/documentFactReviewRoute.test.ts` still mocked the pre-RPC insert. It was rewritten in `89f0c2a` with the same audit assertions moved onto the atomic call, plus an assertion that no separate journal write happens.

The run also rewrites `lib/extraction/xlsx/__snapshots__/normalizeTransactionData.test.ts.snap` with line-ending churn only (empty content diff); it was restored.

## 15. Remaining known defects and blockers

1. **Closed since the first report:** the PostgREST gate (now run and passing, §13) and precedence rank across a source replacement (owner decision implemented, §7a).
2. **Production effect of the rank upgrade.** When `20261117270000` is applied, every existing manual rank whose document has more than one recorded source identity is retired, with a journal entry, and must be re-ranked. That is the approved behaviour, but it changes governing selection for those documents. Count them before release with `SELECT count(*) FROM documents d WHERE (d.operator_override_precedence OR d.precedence_rank IS NOT NULL) AND (SELECT count(DISTINCT s) FROM (SELECT source_sha256 s FROM extraction_source_artifacts WHERE source_document_id = d.id UNION SELECT source_sha256 FROM document_extraction_publications WHERE document_id = d.id) x) > 1;` (read-only; not run against production here).
3. **Audit C authorization.** Per explicit owner scope, no role gating was added. Organization members keep the existing access model. The database direct-write boundary is closed (AT14, AT15).
4. **Inherited corpus gaps.** Golden 2026-007 PDF and the pinned April workbook are unavailable. The Golden authored-correction row 6.9 pricing failure predates V1.
5. **Not release-blocking, unchanged:** V-01 (guarded cutover flag, default off) and E-01 (EML native parser, default off) stay on their activation gates.
6. **Naming.** `document_current_source` and the RPC errors say "verified source". The artifact fallback is the latest source artifact, the same definition the Validator snapshot already used.

## 16. Final identity

| Item | Value |
| --- | --- |
| Final implementation commit | `b395d0c` (`b395d0cb7eec2c516f2753ca4251868899c116ca`) |
| Final implementation tree | `b5f64651d3be0b815f304d21ab4133b5a11f661b` |
| Branch | `claude/v1-authority-final-closure` (local, unpushed) |
| Migrations | 191, head `20261117270000_v1_precedence_source_binding.sql` |
| Documentation | this report, committed separately on top of the implementation. The earlier report commit `d586251` described `89f0c2a` and is superseded by this one. |

The database gates (§13), the PostgREST gate and the cohort and Neenah gates ran on the 191-migration tree. The SQL ran at `071385d`; PostgREST at `b395d0c`, which adds only the PostgREST test, its fixture and the runner. Typecheck, build and full Vitest ran at `b395d0c`. The Golden and Neenah EML runs (§12) ran at `3cec05c`. Later commits change neither the producer nor the spreadsheet path.

## 17. Codex re-audit commands

Run from a fresh worktree at the implementation commit with real `node_modules`. `V1_SQL_BACKEND=wsl` needs WSL Ubuntu with PostgreSQL 18; omit it for Docker.

```bash
git log --oneline 6ec5ad2..<impl> ; git diff 6ec5ad2..<impl> --stat
npm ci
NODE_OPTIONS=--max-old-space-size=8192 npx tsc --noEmit
NODE_OPTIONS=--max-old-space-size=8192 npm run build
npx vitest run lib/governingAuthorityFinalClosure.test.ts lib/governingAuthorityClosure.test.ts lib/ask/retrieval.test.ts \
  lib/server/documentFactOverrideRoute.atomicReplacement.test.ts lib/server/documentPrecedenceRoute.governanceAudit.test.ts \
  lib/validator lib/canonical lib/projectFacts lib/documentPrecedence lib/extraction/money lib/server/documentEvidencePipelineV1
# Failing-before semantic suite: check out 8fd606f^ migrations (188) and run verify-gate3-semantic-closure.sql (73/128 fail).
V1_SQL_BACKEND=wsl python scripts/verify-v1-sql-disposable.py suites verify-gate3-a1-pointer-consistency.sql \
  verify-gate3-a2-claim-binding.sql verify-gate3-a2-p1-p3.sql verify-gate3-active-project-lifecycle.sql \
  verify-gate3-claim-span-proofs.sql verify-gate3-contract-fact-semantics.sql verify-gate3-contract-rate-rows.sql \
  verify-gate3-invoice-claim-proofs.sql verify-gate3-legacy-backfill.sql verify-gate3-monetary-claim-completeness.sql \
  verify-gate3-native-table-rate-rows.sql verify-gate3-nte-semantic-role.sql verify-gate3-pc-scoped-reader.sql \
  verify-gate3-pc-spreadsheet-coverage.sql verify-gate3-section-signals.sql verify-gate3-semantic-authority-remediation.sql \
  verify-gate3-shadow-isolation.sql verify-gate3-text-word-coverage.sql verify-gate3-semantic-closure.sql verify-v1-atomic-authority.sql \
  verify-v1-precedence-source-binding.sql
V1_SQL_BACKEND=wsl python scripts/verify-v1-sql-disposable.py upgrade 20261117260000 verify-v1-precedence-binding-upgrade-pre.sql verify-v1-precedence-binding-upgrade-post.sql
V1_SQL_BACKEND=wsl python scripts/verify-v1-sql-disposable.py upgrade 20261117240000 verify-gate3-semantic-closure-upgrade-pre.sql verify-gate3-semantic-closure-upgrade-post.sql
V1_SQL_BACKEND=wsl python scripts/verify-v1-sql-disposable.py upgrade 20261117250000 verify-v1-atomic-authority-upgrade-pre.sql verify-v1-atomic-authority-upgrade-post.sql
V1_SQL_BACKEND=wsl python scripts/verify-v1-sql-disposable.py upgrade 20261117230000 verify-gate3-semantic-applicability-upgrade-pre.sql verify-gate3-semantic-applicability-upgrade-post.sql
V1_SQL_BACKEND=wsl python scripts/verify-v1-sql-disposable.py upgrade 20261117200000 verify-gate3-d1-upgrade-pre.sql verify-gate3-d1-upgrade-post.sql
V1_SQL_BACKEND=wsl python scripts/verify-v1-sql-disposable.py upgrade 20261117210000 verify-gate3-monetary-upgrade-pre.sql verify-gate3-monetary-upgrade-post.sql
V1_SQL_BACKEND=wsl python scripts/verify-v1-sql-disposable.py upgrade 20261117220000 verify-gate3-nte-role-upgrade-pre.sql verify-gate3-nte-role-upgrade-post.sql
V1_SQL_BACKEND=wsl python scripts/verify-gate3-correction-disposable.py
# Cohort: the suite paths are relative to scripts/sql; expand them from there (an unexpanded glob fails to open).
V1_SQL_BACKEND=wsl python scripts/verify-v1-sql-disposable.py suites $(cd scripts/sql && ls ../../docs/audits/gate3-existing-project-cohort-2026-11-18/qualification/*.sql) > cohort.log
python scripts/gate3/check-d1-cohort-verdicts.py --expected docs/audits/v1-integration-2026-11-20/expected-cohort-verdicts-v1.json cohort.log
npx vite-node --config vitest.config.ts scripts/gate3/generate-document-qualification-sql.ts -- "<corpus>/Neenah/Neenah, WI Contract Emergency Signed.pdf" scripts/sql/zz-neenah.sql contract
V1_SQL_BACKEND=wsl python scripts/verify-v1-sql-disposable.py suites zz-neenah.sql   # then delete scripts/sql/zz-neenah.sql
NEENAH_CORPUS_ROOT="<corpus>/Neenah" npx vitest run lib/extraction/email
GOLDEN_COMPLETE_EXPORT_ROOT="<corpus>" npx vite-node --config vitest.config.ts scripts/evaluation/golden/qualify-golden-complete-export.ts out.json
GOLDEN_CORPUS_ROOT="<corpus>/Golden Project-Williamson" npx vitest run lib/evaluation/canonicalPricingRealFixtureParity.test.ts
# PostgREST, Docker-free (verify the tarball digest yourself: gh api repos/PostgREST/postgrest/releases/tags/v14.7):
V1_POSTGREST_TARBALL=<path>/postgrest-v14.7-linux-static-x86-64.tar.xz python scripts/qualify-gate3-postgrest-wsl.py
bash scripts/qualify-gate3-contract-rate-rows.sh   # the same harness through Docker (not run here)
```

`<corpus>` is `C:\Users\ADMS Thompson\Desktop\EightForgeTrainingDocsV1`. Re-probe with variants of your own:
- a source replacement between read and write;
- a re-approval of a pre-binding correction;
- a publication on a different source than the latest artifact;
- a ranked document whose source is replaced through each write path;
- new conditional wordings;
- new grouping separators.
