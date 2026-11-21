# EightForgeOS V1 final qualification report (2026-11-21)

**Final disposition: `V1_PARTIALLY_QUALIFIED_WITH_BLOCKERS`**

## 1. Executive summary

**Completed:**

- **Production build.** `npm run build` (Turbopack) now passes on the exact final tree. The earlier failure was environmental: a junctioned `node_modules`. No code change was needed. The webpack `pdfjs-dist` error is not on the production bundler path; the worker is emitted and traced.
- **Defect found and fixed.** Extracting the complete Golden export crashed production (`RangeError`). The cause was a `push(...spread)` of 120k+ cell evidence objects. It is fixed in `16f33e7`, with a regression test that fails before and passes after.
- **Golden.** The complete owner-supplied export is qualified through the production path:
  - all 5,233 rows and 2,558 tickets preserved;
  - eligibility values kept as written;
  - 283 uninvoiced rows kept;
  - invoices 2026-002 and 2026-003 reconcile to the cent;
  - the export is proved to be the pinned authoritative population plus invoice 2026-007;
  - byte-identical reruns.
- **Authority invariants.** D1, F-2, F-3, the NTE role rule, generation revocation, governed readers and legacy consumers were re-validated (matrix). No governed-mode bypass was found.
- **Native EML V1.** Confirmed present and default-off; 28/28 email tests, including the 7 pinned Neenah tests.
- **Forgewing.** Recovery qualified offline: 12 source-backed classifications and 0 unsupported promotions.
- **Full vitest.** 7,861 passed; the 5 failures are identical on the D1 baseline.

**Blocked, with no pass claimed:**

- **Synthetic FDE end-to-end pilot:** the Docker daemon is stopped, credential access was denied to this session, and a billed model call is required.
- **Pinned Golden full-chain gate:** its authoritative workbook is absent.
- **Governed Golden pricing:** fail-closed without an operator page range (pre-existing).
- **Re-run of the database suites on this session's tree:** Docker is down. The SQL is byte-identical to the tree that passed on 2026-11-20.

**Codex audit:** the candidate is ready for an independent Codex audit of what is qualified. The disposition is held at partial because the mandatory FDE pilot gate is not executed.

## 2. Repository identity

| | Commit | Tree |
|---|---|---|
| Starting point (`claude/eightforge-v1-integration`, verified) | `1afec478faf5480fdac8821e381a43a15d3c225f` | `f3a1c1550447ac960609efce6acb45045c2de1d5` |
| `16f33e7` | fix(xlsx): append per-cell evidence in a loop | — |
| **Final implementation commit** (`claude/eightforge-v1-qualification`) | `c0f2009` | **`c22bc5a241f2ce0aa19b81b876fb3106b0e291e0`** |
| Documentation commit | the commit adding this report (docs only on top of `c0f2009`) | — |

- **Migrations:** 187; head `20261117230000_gate3_nte_semantic_role.sql`.
- **Changes since the qualified NTE tree `9e5943c`:** 5 files. No migration or SQL suite changed.
- **Branches not incorporated:** `claude/fde-plan-approval-hardening-r2` (`20261118120000`, need coverage in the database) and `codex/unified-db-qualification` (Compose harness).
- **Already incorporated:** `claude/gate3-complete`, `claude/authority-integrity-b1b2` (patch-identical) and `claude/v1-nte-semantic-role-draft`.

## 3. Authority integrity

See [AUTHORITY-INTEGRITY-MATRIX.md](AUTHORITY-INTEGRITY-MATRIX.md).

| Area | Result |
|---|---|
| D1 | PASS: 29 fields withheld; UP0–UP5; CF1–CF3 |
| F-2 | PASS: reference-only and side-effect override; OD-1 (lone superseded or archived fallback) open |
| F-3 | PASS: MC1–MC4, MU0–MU5 |
| NTE role | PASS: NR1–NR4, NRU0–NRU2; Neenah $150,000 verified; Lee penalty withheld |
| Revocation | PASS |
| Governed readers | PASS: P-C, PostgREST, tenant isolation |
| Legacy consumers | Unchanged legacy paths (serving off), documented. No governed bypass. |

## 4. Production build

| Step | Result |
|---|---|
| Environment | Node 24.13.1, npm 11.8.0, Next 16.1.6, pdfjs-dist 5.5.207 |
| Dependencies | Dedicated worktree `eightforge-os-v1-build`; `npm ci --offline --no-audit --no-fund` from the repository lockfile; 468 packages; a real directory, not a junction |
| Initial failures (earlier sessions) | Turbopack refused the junctioned `node_modules` ("points out of the filesystem root"). Webpack failed on the `pdfjs-dist` worker ESM import. |
| Root cause | Environment (junction). Webpack is not `next build`'s bundler in Next 16. |
| Correction | None needed in code |
| `npm run build` at `1afec47` | **exit 0**: compiled in 29.2 s; TypeScript step passed; 69/69 pages |
| `npm run build` at final `c0f2009` | **exit 0**: compiled in 16.4 s; TypeScript passed; 69/69 pages |
| PDF worker | Emitted as `.next/static/media/pdf.worker.*.mjs`; traced into `/api/documents/process` |
| Warnings | 2 Turbopack warnings: `pdfjs-dist can't be external` for the client worker URL. Non-fatal: the client bundles the worker. |
| `tsc --noEmit` on the final tree | exit 0 |

## 5. Golden qualification

See [GOLDEN-FULL-CHAIN-QUALIFICATION.md](GOLDEN-FULL-CHAIN-QUALIFICATION.md).

**Sources:**

- the complete export `958cbb2b…`, which the owner supplied and which is not the manifest's file;
- contract and invoices 002/003, at the manifest-pinned hashes.

**Missing:** the authoritative `ticket_query_20260404_191302.xlsx` (`86cb49a0…`) and the invoice 2026-007 PDF.

**Results:**

- **G1–G6:** PASS. Only the 2026-007 PDF is blocked.
- **Lineage:** the export minus 2026-007 reproduces the pinned rollups exactly (5,063 rows; $815,559.35; 216,610 quantity; 2,388 tickets; 283 uninvoiced; 74,617 CYD).
- **Pricing parity:** Golden FAIL, identical on `4855e85`. Cause: the fail-closed pricing scope (2026-08-13) leaves 0 production rate rows without an operator page range. Goodlettsville, TDOT and MDOT pass only vacuously.
- **Pinned full-chain gate:** SKIPPED (artifact absent).

## 6. Native EML

| Item | State |
|---|---|
| Implementation | Present (`30a8a02`); default-off (`EIGHTFORGE_EMAIL_EXTRACTION_ENABLED`, `NEXT_PUBLIC_…`). Neither is set anywhere. |
| Parsing | Bounded in-house MIME reader. One body per alternative. HTML is converted to text without execution. Attachments are inventoried only. |
| Provenance | Byte-exact `raw_range`; page ranges labelled `decoded_header_value` or `normalized_part_text`; forwarded headers are `claimed_in_body` |
| Security | Size, header, parts and depth limits reject; closed charset set; header injection, control and bidi characters recorded as gaps |
| Neenah | 7/7 pinned acceptance tests on the final tree: proposal of $1.5 M (Section 3.1) at depth 3, acceptance at depth 2, formal instrument pending, governing false |
| Neenah A1/A2 (2026-11-20, identical SQL) | Publishes bound to its sha with 0 candidates; duplicates stay separate |
| Tests on the final tree | 28/28 |

## 7. Forgewing

See [FORGEWING-V1-RECOVERY-QUALIFICATION.md](FORGEWING-V1-RECOVERY-QUALIFICATION.md).

- **Scenarios:** 12 across Golden, Goodlettsville, Neenah and Lee, each with a source-backed class.
- **Promotions:** 0 unsupported promotions and 0 false promotions.
- **Live recovery:** BLOCKED (provider call; credentials denied).
- **Database fixtures:** 2 operator-path SQL fixtures pre-date A1 (identical on the baseline).

## 8. Synthetic FDE pilot

See [FDE-SYNTHETIC-PILOT-RESULTS.md](FDE-SYNTHETIC-PILOT-RESULTS.md).

**Status:** NOT EXECUTED. The Docker daemon is stopped (not restarted by this session), credential access was denied, and BotID requires a browser. The package integrity check passes, except `README.md` (stale since `5d39054`). The FDE and Workflow Assessment unit and SQL suites pass, and they are not counted as a pilot.

## 9. Database qualification

**Run 2026-11-20** in disposable PG17 containers (`postgres:17-alpine`, 1 GB cap; PostgREST 14.7 for the harness), on SQL byte-identical to this tree:

| Gate | Result |
|---|---|
| Replay, 187 migrations, plus 18 Gate 3 suites | PASS |
| Upgrade controls (NTE role, monetary, D1) | PASS |
| PostgREST: authoritative, hold, shadow | PASS |
| Correction verifier with A2 retry | 47 PASS / 0 BAD |
| FDE, WA and Forgewing SQL | 13/16 PASS; 3 pre-existing fixture failures (identical on `4855e85`) |
| Cleanup | All `ef_v1_sql_*` and `ef-rr-*` containers were removed |

**Known findings:** FLAG-OFF resolved (shadow isolation); LEG-3 resolved; LEG-2 an activation limitation.

**Re-run on this session's tree:** blocked, because the Docker daemon is not running.

## 10. Regression results

| Test | Command | Result | Evidence | Notes |
|---|---|---|---|---|
| Full vitest (final tree, real install) | `npx vitest run --maxWorkers=2` | 706 files: 682 pass / 4 fail / 20 skip. 8,024 tests: 7,861 pass / **5 fail** / 158 skip. | `logs/vitest-full-final.out` | All 5 fail identically on `4855e85`. Import-boundary violation lists are identical (`logs/import-boundary-violations-final.lst`). |
| Large-workbook regression | `vitest run lib/extraction/xlsx` | 16/16 | — | Fails before `16f33e7` (RangeError) |
| Extraction, PDF, email, Word, xlsx, money | `vitest run lib/server/documentExtraction lib/extraction/{pdf,email,word,xlsx,money} lib/architecture/nextConfigTracing.test.ts` | 539/539 (+7 corpus skips) | — | On the real install |
| Neenah EML acceptance | `NEENAH_CORPUS_ROOT=… vitest run lib/extraction/email` | 28/28 | — | Final tree |
| Golden complete export | `GOLDEN_COMPLETE_EXPORT_ROOT=… vite-node scripts/evaluation/golden/qualify-golden-complete-export.ts` | 12 PASS, 1 source-unavailable | `logs/golden-complete-export-qualification.json` | Repeatable across sessions |
| Authority cutover acceptance (Golden) | `vitest run lib/canonical/authority/authorityCutoverAcceptanceGate.test.ts` | 22/22 | — | — |
| Pricing parity (real fixtures) | `GOLDEN_CORPUS_ROOT=… vitest run lib/evaluation/canonicalPricingRealFixtureParity.test.ts` | Goodlettsville, TDOT, MDOT PASS (vacuous); Golden FAIL | `logs/golden-pricing-parity.out` | Pre-existing; fail-closed scope |
| Full-chain parity (pinned) | `RUN_GOLDEN_REAL_FIXTURE_TESTS=1 …` | SKIPPED | — | Authoritative workbook absent |
| Production build | `npm run build` | exit 0 | `logs/build-final.out` | Turbopack |
| TypeScript | `npx tsc --noEmit` | exit 0 | — | Final tree |
| Database suites | see §9 | PASS (2026-11-20) | `docs/audits/v1-integration-2026-11-20/**/logs` | SQL unchanged |

## 11. Outstanding issues

| Issue | Class |
|---|---|
| Synthetic FDE end-to-end pilot not executed (Docker, credentials, billed call, browser) | **Release blocker** (mandatory gate) |
| FDE approval hardening r2 (`1dc2c74`) not in V1 | Release blocker (owner sequencing decision) |
| Pinned Golden authoritative workbook (`86cb49a0…`) absent; the complete export is unregistered (owner may register it using the G5 lineage) | Qualification blocker |
| Governed Golden pricing needs an operator page range; the parity test predates the fail-closed rule and passes vacuously on 3 fixtures | Qualification blocker |
| Invoice 2026-007 PDF absent | Qualification blocker (source) |
| Database suites not re-run on this tree (daemon stopped) | Qualification blocker (environment; SQL identical) |
| 5 pre-existing test failures and 3 SQL fixtures predating A1 | Qualification blocker (pre-existing debt) |
| OD-1 superseded/archived fallback; OD-2 reference-only rate sheet | Nonblocking limitation (owner decisions) |
| LEG-2 bootstrap coverage | Nonblocking limitation (activation) |
| NTE rule's accepted false withholdings | Nonblocking limitation |
| Scaled monetary verification; EML attachments and proposal link; provider-free recovery diagnostic | Deferred V2 enhancement |
| Critical authority blockers | **None found** |

## 12. Codex audit handoff

**Exact target:** branch `claude/eightforge-v1-qualification`, implementation `c0f2009`, tree `c22bc5a241f2ce0aa19b81b876fb3106b0e291e0`. The migration head is `20261117230000` (187 migrations).

```bash
git -C C:/Dev/eightforge-os worktree add C:/Dev/codex-v1-final claude/eightforge-v1-qualification
cd C:/Dev/codex-v1-final && npm ci            # real node_modules, never a junction
npm run build && NODE_OPTIONS=--max-old-space-size=8192 npx tsc --noEmit
npx vitest run --maxWorkers=2                 # expect the 5 pre-existing failures only
npx vitest run lib/extraction/xlsx/buildSpreadsheetEvidence.largeWorkbook.test.ts
GOLDEN_COMPLETE_EXPORT_ROOT="<Desktop>/EightForgeTrainingDocsV1" npx vite-node --config vitest.config.ts scripts/evaluation/golden/qualify-golden-complete-export.ts out.json
NEENAH_CORPUS_ROOT="<Desktop>/EightForgeTrainingDocsV1/Neenah" npx vitest run lib/extraction/email
# with Docker running (disposable only):
python scripts/verify-v1-sql-disposable.py suites verify-gate3-nte-semantic-role.sql verify-gate3-monetary-claim-completeness.sql verify-gate3-contract-fact-semantics.sql verify-gate3-claim-span-proofs.sql verify-gate3-a2-claim-binding.sql verify-gate3-pc-scoped-reader.sql verify-gate3-invoice-claim-proofs.sql verify-gate3-contract-rate-rows.sql verify-gate3-native-table-rate-rows.sql verify-gate3-active-project-lifecycle.sql verify-gate3-section-signals.sql verify-gate3-text-word-coverage.sql verify-gate3-pc-spreadsheet-coverage.sql verify-gate3-a2-p1-p3.sql verify-gate3-a1-pointer-consistency.sql verify-a2-normalization-promotion.sql verify-gate3-shadow-isolation.sql verify-gate3-legacy-backfill.sql
python scripts/verify-v1-sql-disposable.py upgrade 20261117220000 verify-gate3-nte-role-upgrade-pre.sql verify-gate3-nte-role-upgrade-post.sql
python scripts/verify-v1-sql-disposable.py upgrade 20261117210000 verify-gate3-monetary-upgrade-pre.sql verify-gate3-monetary-upgrade-post.sql
python scripts/verify-v1-sql-disposable.py upgrade 20261117200000 verify-gate3-d1-upgrade-pre.sql verify-gate3-d1-upgrade-post.sql
python scripts/verify-gate3-correction-disposable.py && bash scripts/qualify-gate3-contract-rate-rows.sh
```

**Most important authority boundaries:**

- The database decides verification; every V1 migration is withhold-only.
- A2 is fed only by located, replayable claim proofs.
- Email is never governing and produces no A2 candidates.
- Pricing is fail-closed without an operator range.

**Scrutinize:**

- the ARE regexes in `a2_monetary_claim_withholding` and `a2_nte_role_withholding`;
- the F-2 rank-1 rule against real operator flows;
- the EML limits;
- the Golden G5 lineage argument before registering the export;
- whether vacuous pricing-parity passes hide regressions.

**Known failures:** the 5 vitest and 3 SQL failures in §10 and §9, all identical on `4855e85`.

**Release restrictions:**

- Do not push, merge or deploy from this report.
- A merge to main deploys migrations to production.
- Activating guarded serving or any flag is an owner release step.
- The FDE pilot must run before V1 release.
