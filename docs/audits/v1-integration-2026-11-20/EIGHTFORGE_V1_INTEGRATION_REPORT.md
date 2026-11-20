# EightForgeOS V1 integration report (2026-11-20)

**Final disposition: `V1_INTEGRATED_WITH_QUALIFICATION_BLOCKERS`**

The authority work is integrated and qualified locally:

- D1, F-2 and F-3 are integrated.
- The database now independently refuses truncated or scaled monetary claims.
- One confirmed F-2 override bypass is closed.
- Native EML V1 is implemented, default-off.
- **The NTE semantic-role rule is adopted** (owner decision 2026-11-20): an NTE amount verifies only when its sentence binds it to the agreement's compensation.

These local gates pass: SQL replay, all Gate 3 suites, the upgrade paths, the PostgREST harness, the correction verifier, the real 17-document cohort, and Neenah through A1/A2.

The candidate is **not production-ready**, and is not marked so:

- the authoritative Golden full-chain gate is blocked on its input;
- the production build is not verified in this worktree;
- the end-to-end FDE pilot and live Forgewing recovery are not executable here;
- several owner decisions remain open (§E).

Nothing was pushed, merged, deployed, activated or applied to a persistent database. Only disposable containers created by this assignment were used, and all were removed.

---

## A. Repository state

| | Commit | Tree |
|---|---|---|
| Starting baseline (`claude/gate3-complete`, D1 closure) | `4855e8596f4784500b26e4cad4cd6fe3c20080dd` | `f51a0134156d5eb31aab6fb04fc89e4b8b1e73f1` |
| Final code (`claude/eightforge-v1-integration`, NTE rule commit) | `9e5943c7f2ab645e61a39cf10fa0645259b4229b` | `1fd490b9812e33b032e0e139022b76fc131b269a` |
| Final candidate | the commit that records the NTE adoption (docs only on top of `9e5943c`) | see `git log -1 --format=%T` |

- **Worktree:** `C:\Dev\eightforge-os-v1`, created from `4855e85`. `node_modules` is a junction to `eightforge-os-gate3b`; its manifests are identical to this tree's.
- **Untouched:** no other branch or worktree was modified, reset, stashed or cleaned.
- **Primary checkout:** `codex/e3-dual-ai-delegated-approval` with its uncommitted files, left as found.

### Integrated commits (oldest first, on `4855e85`)

| Commit | Tree | Content | Origin |
|---|---|---|---|
| `b97a2cb` | `e75e80e` | F-2 reference-only never governs by ranking | cherry-pick `-x` of `5dd3265` |
| `f1b4523` | `5ddcb46` | F-3 whole monetary expressions (producer) | cherry-pick of `7a97c33` |
| `3394ddc` | `03aa8b0` | B1/B2 qualification record | cherry-pick of `4171afc` |
| `1c92f92` | `eca8da1` | **F-3 SQL hardening** (migration `20261117220000`) | new |
| `09c85c9` | `1ba7713` | **F-2 override side-effect bypass closed** | new |
| `30a8a02` | `8308ac1` | **Native EML V1** (flag-gated) | new |
| `1df9d6c` | `0da5582` | Evidence, Forgewing and FDE reports, this report (docs only) | new |
| `9e5943c` | `1fd490b` | **NTE semantic role** (migration `20261117230000`), suites, fixture relabels, decision draft | new; adopted by fast-forward |
| (this commit) | — | Records the adoption in this report and the decision record (docs only) | new |

**Cherry-pick conflicts.** None. The only overlapping file, `lib/projectFacts.ts`, has independent hunks. D1 changed the governed-authority reads; F-2 changed the single-contract fallback.

### Migration ordering

There are 187 migrations. The two V1 migrations follow D1's `20261117210000` in this order:

1. `20261117220000_gate3_monetary_claim_completeness.sql`;
2. `20261117230000_gate3_nte_semantic_role.sql` (the head).

The unpushed FDE hardening r2 (`20261118120000`) sorts after both, so it can stack without renumbering. No migration was applied to any persistent database.

---

## B. Work completed

### D1 (preserved)

- The 29 D1 fields stay withheld on the real cohort, checked field by field (§C).
- Date, role, obligation and termination withholding is unchanged.
- Old-generation revocation is unchanged.
- The D1 upgrade control (UP0–UP5) passes with the new migration applied after D1.

### F-2 (preserved and one bypass closed)

**Confirmed bypass.** The precedence API's `set_governing` and manual reorder set `operator_override_precedence = true` on **every** family document: the chosen one gets rank 1, the rest rank 2. F-2 trusted that flag alone as an operator authority decision. Choosing the signed contract therefore "authorized" a reference-only email beside it:

- the email joined `contract_identity`;
- after the signed contract was marked superseded (which clears only that document's flag), the email governed without anyone choosing it.

**Fix (`09c85c9`).** The shared predicate `isReferenceOnlyWithoutOperatorAuthority` now requires the document's own explicit selection: the override flag **and** manual rank 1. All four F-2 consumers reuse the predicate. Two reproducing tests fail before the fix and pass after.

### F-3 producer (preserved)

`monetary_expression@1` is unchanged except for one addition: "trillion" joins the unsupported magnitudes. It had read "$1.5 trillion" as an exact 1.5. The frozen-corpus NTE measurement is unchanged.

### Monetary SQL hardening (`1c92f92`, migration `20261117220000`)

The database now withholds a located `decimal` (NTE) or invoice `labeled_amount` proof whenever the source text around the capture shows that the capture is not the whole amount:

- grouping errors;
- truncation (digits before or after);
- magnitude:
  - supported magnitudes are withheld as `claim_derived_value_unsupported`;
  - unsupported ones, including trillion, mm, bn and attached m/k, as `claim_value_incomplete`;
- ambiguous currency.

For the NTE ceiling it also withholds:

- non-amounts;
- unit rates;
- qualifiers (proposed, estimated, approximately, about);
- **any competing NTE-pattern amount on any page** (no precedence between ceilings).

How it is built:

- The migration is withhold-only and changes no table or constraint.
- The D1 function is kept byte-for-byte by renaming it, and the new check runs first.
- The wrapper, classifier, binding trigger and D1 guard reach it by name.
- Pre-fix verified generations are revoked through the existing D1 ledger, with history kept.
- Scaled verification ("$1.5 million" → 1500000) remains **unsupported in V1**: no transform exists, and adding one needs its own decision.

| Mandatory control | Result |
|---|---|
| `$1,500,000` → 1500000 | verified |
| `$1.5 million` → 1.5 | pending `claim_derived_value_unsupported` |
| `$1.5 million` → 1500000 (producer) | pending, no proof (no transform) |
| `$1.5 million` → 1500000 (forged proof over "1.5") | unsupported `claim_span_invalid` |
| `$750 thousand` → 750 / → 750000 | withheld / withheld (no transform) |
| `$2.25M` → 2.25 / → 2250000 | withheld / withheld (no transform) |
| Ambiguous text (`$1.505 million`, `$1,50,000`, `CA$`, `CAD`) | withheld `claim_value_incomplete` |
| Proposed amount (prefix or between) | withheld |
| Conflicting NTE (same page, cross-page) | withheld; agreeing repeats still verify |

### NTE semantic role (`9e5943c`, adopted)

Details: [nte-semantic-role-draft/DECISION-DRAFT.md](nte-semantic-role-draft/DECISION-DRAFT.md). A located `nte_amount` proof verifies only when the sentence holding the amount:

- names a compensation subject;
- names the agreement's scope;
- carries no sign the amount bounds something else (penalties, damages, deductibles, insurance, liability, retainage, interest, bid or purchase thresholds, change or task orders, expenses, mobilization, per-unit amounts, statutes).

Otherwise it is `claim_role_unproven`. Under the semantic wrapper, the monetary reason is checked first, then the NTE role, then D1. Refused verified generations are revoked through the existing ledger.

- **Lee:** the $10,000 civil penalty is now withheld by this rule, not only by the OCR conflict.
- **Neenah:** the $150,000 ceiling still verifies.
- **Accepted false withholdings:**
  - an unscoped "Fees shall not exceed $40,000.";
  - a scope stated only in the previous sentence;
  - a ceiling sentence that also mentions a disqualifier.

  The operator path for these is a region-bound human fact assertion.

### Document precedence (§4 of the brief)

| Item | Finding | Classification | Action |
|---|---|---|---|
| A. Reference-only documents | All four consumers use the shared predicate. The override exception was a side-effect bypass. | Authority blocker (confirmed) | **Fixed** (`09c85c9`) |
| B. Lone superseded or archived contract still governs | Deliberate, characterization-tested legacy fallback. No documented rule forbids it, and no data shows harm. Removing it would strip contract identity from the validator for such projects. | Known limitation (owner decision OD-1) | Not changed |
| C. Reference-only rate sheet governs `rate_sheet` when alone | Governed rate authority comes from A2 `contract_rate_rows`, bound to the contract's pricing scope record, not from which rate sheet heads its family. The legacy pricing context lists all rate documents regardless of status. | Known limitation (OD-2) | Not changed |
| D. Legacy heuristic consumers | D1 removed every `contract_completeness`, `contract_gap/missing_*`, `fema_eligibility` and `fema_eligibility_gap` decision derived from keyword excerpts, guarded or not. Unproven termination, insurance and bonding text no longer yields completeness, missing-obligation or FEMA conclusions; independent decisions are unchanged (`heuristicDecisionEngine.d1.test.ts`). | Behavior change, preserved | None |
| E. LEG-2 | Verified bootstrap exists (`43ed0a6`) and fails closed. It succeeds only for the evidence family that verifies today; the verifier probe uses a plain reserve by design. | Known limitation; activation-blocking, owner decisions open | None |
| E. FLAG-OFF | Resolved by shadow isolation (`f442dc4`); the verifier FINDING is an authoritative-mode probe by design. | Already resolved | None |
| E. LEG-3 | Verified assessment (`43ed0a6`); direct authority-row insert is reachable only inside the atomic bootstrap. | Already resolved | None |

### Native EML V1 (`30a8a02`)

The implementation follows the Phase A boundary, with one deviation: **no `postal-mime` dependency**. Installing it would have mutated the `node_modules` shared with another worktree. A bounded in-house reader replaces it, so the proposed cross-parser determinism check does not exist.

**Parsing.**

- Byte-exact `raw_range` values (latin1 view).
- Hard limits that reject: 10 MB message, 256 KB headers, 200 parts, depth 8, 1 M characters.
- Decoding: base64, quoted-printable, RFC 2047 encoded words, and a closed charset set (unknown charsets are never guessed).
- One body per `multipart/alternative` (text/plain first).
- An HTML fallback that executes and fetches nothing.
- Attachments and `message/rfc822` parts are inventoried, never extracted.
- Header injection, control characters and bidi controls are recorded as gaps.

**Evidence and provenance.**

- One A1/A2 evidence page: the parsed outer headers (`file_header`, unauthenticated) followed by the body.
- `email_message_v1` gives every page range an explicit offset basis, either `decoded_header_value` or `normalized_part_text`, never mislabeled as bytes.
- Forward and quote blocks are `claimed_in_body` segments.
- Timestamps resolve only from numeric offsets or a closed abbreviation table.

**Authority.**

- No typed fields or derivations: no NTE, party, date or rate candidate can reach A2.
- `email_observations_v1` holds a non-canonical, operator-review `proposed_compensation_change`.
- An email never infers a governing family.
- Upload: `.eml` is capped at 10 MB and stored as type `other`, role `supporting_attachment`, status `reference_only`.

**Flags.** `EIGHTFORGE_EMAIL_EXTRACTION_ENABLED` (server) and `NEXT_PUBLIC_EIGHTFORGE_EMAIL_EXTRACTION_ENABLED` (picker). Both default off; neither is set anywhere.

**Neenah email.** The pinned acceptance test (7/7) finds:

- three segments (Outlook forward, Apple forward, "On … wrote");
- timezones unresolved / CDT → 2026-08-12T18:05:16Z / unresolved;
- the City's proposal in the depth-3 quote, raising the not-to-exceed amount in Section 3.1 to $1.5 million (read as 1,500,000);
- the contractor's acceptance in the depth-2 reply;
- the City's request for acceptance kept as a request;
- formal instrument pending, because the forwarder says something more formal will follow;
- governing = false.

Through A1/A2 it publishes bound to its sha256 with **0 candidates**. Two byte-identical copies stay separate documents; the reader marks the second as `duplicate_of` the first.

### Forgewing recovery

Evaluated offline only; see [FORGEWING-RECOVERY-BOUNDARY.md](FORGEWING-RECOVERY-BOUNDARY.md). Live recovery is blocked: a provider call on customer documents through an unqualified path.

### FDE pilot

Not executed; see [FDE-PILOT-READINESS.md](FDE-PILOT-READINESS.md). It needs a billed model call, a verified isolated stack and a BotID browser session. Offline suites are in §C.

---

## C. Evidence

All logs are in [`logs/`](logs/). All database runs used disposable PG17 containers (`ef_v1_sql_*`, 1 GB cap) or the harness's own `ef-rr-*`, each removed afterwards.

### Passed

| Gate | Command | Result |
|---|---|---|
| TypeScript | `npx tsc --noEmit` (8 GB heap) | exit 0 on the integration, F-2, EML and final trees (without build artifacts; see the build row for `.next/types`) |
| Focused integration slice | `npx vitest run` on the 20 D1/F-2/F-3 files | 281 / 281 |
| Precedence, intelligence, Project Truth | 8 files | 161 / 161 |
| EML plus extraction slice | 18 files | 268 passed, 7 corpus tests skipped without env |
| Neenah EML acceptance | `NEENAH_CORPUS_ROOT=… npx vitest run lib/extraction/email/neenahEml.acceptance.test.ts` | 7 / 7 |
| Full replay and 17 SQL suites | `python scripts/verify-v1-sql-disposable.py suites …` | replay **186**; all PASS (`logs/sql-suites.out`) |
| With the NTE rule: replay and 18 suites | same, plus `verify-gate3-nte-semantic-role.sql` | replay **187**; all PASS. NR1: 7 bound ceilings verify. NR2: 16 other or unbound amounts withheld. NR3 and NR4 pass. (`nte-semantic-role-draft/logs/sql-suites.out`) |
| With the NTE rule: three upgrade controls | NTE role (cutoff `20261117220000`), monetary (`…210000`), D1 (`…200000`) | NRU0–NRU2, MU0–MU5 and UP0–UP5 all PASS |
| With the NTE rule: real cohort and Neenah contract | the 17 frozen scripts, plus the Neenah contract | 262 fields exact; 29 D1 withheld; no further change; Neenah NTE verified_scoped 150000 |
| Monetary upgrade | `… upgrade 20261117210000 verify-gate3-monetary-upgrade-pre.sql verify-gate3-monetary-upgrade-post.sql` | MU0–MU5 PASS |
| D1 upgrade with both migrations | `… upgrade 20261117200000 verify-gate3-d1-upgrade-pre.sql verify-gate3-d1-upgrade-post.sql` | UP0–UP5 PASS; ledger exactly 3 |
| Correction verifier with A2 retry | `python scripts/verify-gate3-correction-disposable.py` | replay 186; **47 PASS, 0 BAD**; 3 by-design FINDINGs unchanged |
| PostgREST guarded readers | `bash scripts/qualify-gate3-contract-rate-rows.sh` | replay 186; authoritative 13 run; hold and shadow pass; PASS; 0 containers left |
| Real 17-document cohort | 17 frozen scripts, then `check-d1-cohort-verdicts.py --expected docs/audits/v1-integration-2026-11-20/expected-cohort-verdicts-v1.json` | **262 fields exact; 29 D1 withheld**; one documented change (below) |
| Neenah contract plus 10 invoices through A1/A2 | generated scripts (scratch, not committed) | NTE $150,000 verified; all 10 invoice totals verified and exact |
| Neenah workbook through the production path | scratch measurement, run twice | identical; matches the independent profile (§C Neenah) |
| FDE, Workflow Assessment and Forgewing SQL | 16 suites on a fresh replay of 186 migrations | **13 PASS** (FDE plan approval, the WA suites, Forgewing gates, relationship proposals, budgets, telemetry, case investigations, Phase 12 and 13 recovery). 3 fail **identically on baseline `4855e85`** (pre-A1 fixtures, below). The FDE/WA unit suites pass inside the full run. |
| Full vitest | `npx vitest run --maxWorkers=2` | 705 files: 680 passed, 5 failed, 20 skipped. 8,023 tests: 7,859 passed, **6 failed**, 158 skipped. All 6 classified below; **none introduced by V1**. |

### Full-suite and SQL failures (all pre-existing or environmental)

| Failure | V1 | Baseline `4855e85` | Class |
|---|---|---|---|
| `importBoundaries`: "enforces Extraction -> Interpretation -> Validation" and "freezes the only production import into the canonical tree" | fail | fail, **identical untruncated violation lists** (e.g. `projectValidator.ts -> @/lib/canonical/d1ContractFields`, from D1 itself) | Pre-existing (Gate 3 boundary-freeze debt) |
| `replayServiceRoleFidelity`: `gate3-disposable-bootstrap.sql` duplicate_object path does not reassert BYPASSRLS | fail | fail, identical | Pre-existing |
| `linearProjectionDeliveryBoundaries`: fresh-replay gate | fail | fail | Pre-existing |
| `goldenTransactionFixtureManifest`: "contains no personal absolute path" | fail | fail | Pre-existing |
| `recoveryReviewBoundaries`: V2 loader in both entry points | timeout (5.48 s > 5 s) under the full run | — | Environment (host load); passes alone 33/33 |
| SQL `verify-forgewing-value-reading.sql`, `verify-region-bound-human-fact-assertions.sql` | "blob extraction mutation requires atomic authority publication" | identical | Pre-existing: fixtures write blobs directly, which the A1 guard refuses |
| SQL `verify-forgewing-value-reading-outcomes.sql` | "value-reading outcome source binding mismatch" | identical | Pre-existing (depends on the value-reading fixture) |

No assertion was weakened, and no test was skipped or edited to pass.

### Real-cohort change (the only one)

`lee-contract` `nte_amount` changed from `verified_scoped:10000` to `withheld:claim_value_incomplete`. **This is a correct withholding of a wrong fact.** The proven text is a statutory civil penalty in a disclosure form ("A CIVIL PENALTY NOT TO EXCEED $10,000.00", page 98), not the contract's compensation ceiling. A competing NTE-pattern amount ($3,022,273, OCR text on page 111) triggers the conflict rule. Before this rule it served as a verified ceiling. D1's frozen expectation is left untouched; the V1 expectation records the change in `v1_changes`.

### Neenah (WI26001) completed-project baseline

| Expectation (provisional) | Independent profile (openpyxl) | Production path | Status |
|---|---|---|---|
| 4,061 transaction rows | 4,061 | 4,061 (no row limit) | **confirmed** |
| 1,461 unique tickets | 1,461 | 1,461 | **confirmed** |
| 4,058 invoiced rows | 4,058 | 4,058 (3 missing invoice number) | **confirmed** |
| 3 uninvoiced zero-dollar tracking rows | 3, rate code 1Z, $0 | 3, $0 | **confirmed** |
| 12,852 CY premonitoring | 1Z "Tracking Only … Hauled to TDMS Before Monitoring": 5,250 + 3,375 + 4,227 = 12,852 | same | **confirmed** |
| Invoice totals AF35001–AF35010 | workbook sum per invoice equals each PDF total | A2-verified PDF `total_amount` matches each | **confirmed** |
| Total $1,805,288.25 | $1,805,288.25 | $1,805,288.25 | **confirmed** |

Further findings:

- **Transaction identity.** Identity is (ticket, rate code), unique for all 4,061 rows. Tickets recur across CLINs and are not duplicates.
- **Ticket grain.** Ticket-grain CYD is 188,959 (148,421 vegetation + 40,538 mulch), with no conflicting CYD across a ticket's rows.
- **Eligibility.** Raw values are preserved (4,054 "Eligible", 7 "In Scope"). The existing closed mapping counts "In Scope" as eligible.
- **Ceiling discrepancy.** Invoices exceed the emailed $1,500,000 by **$305,288.25** and the signed $150,000 by $1,655,288.25. The system preserves both and declares nothing:
  - the governing NTE stays $150,000 (signed contract);
  - the $1.5 M ceiling is an unconfirmed correspondence observation;
  - the missing evidence is an executed amendment or change order, plus an operator authority decision.
- **Rate rows.** The Neenah contract's rate table (Exhibit A, page 18, OCR-degraded) is not extracted, so contract-to-invoice rate checks cannot be governed. The workbook rates (1A $7.95 and others) are recovery candidates for operator assertion only.

### Blocked or not run

| Gate | Command | Exact blocker | Prerequisite | Reproduces on baseline |
|---|---|---|---|---|
| Golden full-chain transaction gate | `GOLDEN_CORPUS_ROOT=… vitest run lib/evaluation/canonicalGoldenFullChain*` | Supplied `ticket_query_20261118_191925.xlsx` is sha `958cbb2b…`. The manifest requires authoritative `ticket_query_20260404_191302.xlsx`, sha `86cb49a0…`, 5,063 rows; its only known variant is `241b1c4d…`. | The authoritative workbook, or an owner decision to register the new export with its own manifest | yes: the input is missing |
| Production build | `npm run build`; `npx next build --webpack` | Turbopack: "Symlink node_modules is invalid, it points out of the filesystem root" (junction). Webpack: only the pre-existing `pdfjs-dist/legacy/build/pdf.worker.mjs` ESM import; no other compile error. With the generated `.next/types` present, `tsc` also reports four pre-existing TS2344 route-export violations (routes exporting helpers: `api/ask/document`, `api/projects/[id]/document-precedence`, `api/workflow-intake`, `api/workflow-intake/[submissionId]`), all unchanged by V1 (`logs/tsc-final.out`). | A checkout with real (non-junctioned) `node_modules`, the pdfjs worker import fix, and moving those helpers out of the route modules | yes (D1, B1/B2) |
| End-to-end FDE pilot | see FDE-PILOT-READINESS | billed model call, isolated stack, BotID | owner authorization | n/a |
| Live Forgewing recovery | — | provider call on customer data, unqualified path | owner authorization plus qualification | n/a |

### Source hashes

| File | sha256 |
|---|---|
| Neenah signed contract | `81f32c35c3d5879ce0a97fb73096689a118a0b57e20c692f74792e119d1ce493` |
| Neenah email | `05907e6adb247ca5e8541b877611dae1027fe229ee02379d51fda3c6885d7c8b` |
| Neenah workbook | `9e0d0da593c5956fe6c01f41759b26277bc57ac2c83fca53c217661fd21f1b05` |
| Neenah invoices | `logs/neenah-source-hashes.txt` (all 13 Neenah files) |
| Golden supplied workbook (not the manifest's) | `958cbb2bd3a5e73205304e09385c1f527b2fc162181eb882080cc7a9093ac5f7` |

---

## D. Authority integrity

| Statement | Basis |
|---|---|
| No unsupported fact became verified | Every change is withhold-only. Real cohort: 0 promotions. MC1/MC2 and the upgrade controls pass. The EML path emits 0 A2 candidates. |
| No reference-only document became governing without proper authority | F-2 preserved; the side-effect bypass is closed (`09c85c9`); email precedence tests and N-9 pass |
| No truncated monetary expression became authoritative | MC1 (26 cases), MC2 (34 parity readings), MC3 (forged row refused), MC4 (invoice), MU0–MU5 |
| No "not to exceed" amount for something else became the contract ceiling | NR2 (16 cases including the Lee penalty), NR4, NRU1 |
| No withheld D1 field silently reappeared | Cohort checker: all 29 D1 fields withheld; UP0–UP5 PASS |
| No invoice or rate regression | Cohort: invoice, rate and coverage values exact; Goodlettsville, Post Disaster and MVSU rate-row expectations PASS; Neenah 10/10 totals verified |
| No operator correction was overwritten | Correction verifier 47 PASS, 0 BAD; no code path writes corrections |
| No historical evidence was destroyed | Revocation keeps rows and candidates (MU1/UP1 history checks); no deletes; frozen expectations untouched |

---

## E. Remaining blockers

| # | Item | Class |
|---|---|---|
| 1 | Golden authoritative workbook (`86cb49a0…`) absent; new export unregistered | Qualification blocker |
| 2 | Production build unverified (junctioned `node_modules`; pre-existing webpack pdfjs worker failure) | Qualification blocker |
| 3 | End-to-end FDE pilot not executed | Qualification blocker |
| 4 | ~~NTE semantic role~~. **Resolved**: the rule was adopted (`9e5943c`). Remaining: the accepted false withholdings, and a closed disqualifier list that needs a migration to change. | Known limitation |
| 5 | OD-1: lone superseded or archived contract fallback | Known limitation, owner decision |
| 6 | OD-2: lone reference-only rate sheet heads `rate_sheet` | Known limitation, owner decision |
| 7 | LEG-2 bootstrap covers only the evidence family that verifies today | Known limitation (activation) |
| 8 | Scaled monetary verification (`scaled_decimal` transform) | Deferred enhancement |
| 9 | EML: no cross-parser determinism check; attachments not extracted; no email-to-proposal path; no duplicate diagnostic beyond the governed reader's `duplicate_of` | Deferred enhancement |
| 10 | Neenah contract rates (OCR-degraded Exhibit A) not extracted | Known limitation (extraction) |
| 11 | Forgewing: no provider-free recovery diagnostic | Deferred enhancement |
| 12 | FDE pilot `README.md` checksum stale (`5d39054`) | Qualification blocker (pilot package) |
| 13 | FDE hardening r2 `1dc2c74` not in this candidate (stacks after `20261117220000`) | Known limitation (sequencing) |
| 14 | Pre-existing test debt: 2 import-boundary freezes, replay service_role fidelity, Linear fresh-replay gate, Golden manifest path, 3 SQL fixtures that predate A1 | Qualification blocker (pre-existing, not V1) |

---

## F. Independent Codex handoff

**Boundaries.**

- Local and disposable only.
- Never connect to production.
- Never apply migrations to `ef-fde-pilot-isolated` or `supabase_db_drift`.
- Never set the email or Forgewing flags outside a disposable environment.
- Do not commit corpus contents.

```bash
git -C C:/Dev/eightforge-os worktree add C:/Dev/codex-v1-audit claude/eightforge-v1-integration   # or audit C:/Dev/eightforge-os-v1 read-only
cd C:/Dev/codex-v1-audit && git log --format='%h %T %s' 4855e85..HEAD      # expect the table in §A
npm ci                                   # real node_modules (needed for the build gate)
NODE_OPTIONS=--max-old-space-size=8192 npx tsc --noEmit
npm run build
npx vitest run lib/extraction/email lib/server/documentExtraction.email.test.ts lib/documentPrecedence lib/extraction/money lib/server/documentEvidencePipelineV1 --reporter verbose
NEENAH_CORPUS_ROOT="C:/Users/ADMS Thompson/Desktop/EightForgeTrainingDocsV1/Neenah" npx vitest run lib/extraction/email/neenahEml.acceptance.test.ts
npx vite-node --config vitest.config.ts scripts/gate3/generate-monetary-claim-completeness-sql.ts   # must reproduce the committed SQL byte-for-byte
npx vite-node --config vitest.config.ts scripts/gate3/generate-nte-semantic-role-sql.ts   # must reproduce the committed SQL byte-for-byte
python scripts/verify-v1-sql-disposable.py suites verify-gate3-nte-semantic-role.sql verify-gate3-monetary-claim-completeness.sql verify-gate3-contract-fact-semantics.sql verify-gate3-claim-span-proofs.sql verify-gate3-a2-claim-binding.sql verify-gate3-pc-scoped-reader.sql verify-gate3-invoice-claim-proofs.sql verify-gate3-contract-rate-rows.sql verify-gate3-native-table-rate-rows.sql verify-gate3-active-project-lifecycle.sql verify-gate3-section-signals.sql verify-gate3-text-word-coverage.sql verify-gate3-pc-spreadsheet-coverage.sql verify-gate3-a2-p1-p3.sql verify-gate3-a1-pointer-consistency.sql verify-a2-normalization-promotion.sql verify-gate3-shadow-isolation.sql verify-gate3-legacy-backfill.sql
python scripts/verify-v1-sql-disposable.py upgrade 20261117220000 verify-gate3-nte-role-upgrade-pre.sql verify-gate3-nte-role-upgrade-post.sql
python scripts/verify-v1-sql-disposable.py upgrade 20261117210000 verify-gate3-monetary-upgrade-pre.sql verify-gate3-monetary-upgrade-post.sql
python scripts/verify-v1-sql-disposable.py upgrade 20261117200000 verify-gate3-d1-upgrade-pre.sql verify-gate3-d1-upgrade-post.sql
python scripts/verify-gate3-correction-disposable.py        # needs the primary checkout's gate3-independent-audit-2026-11-16/sql
bash scripts/qualify-gate3-contract-rate-rows.sh
# real cohort: the 17 scripts in docs/audits/gate3-existing-project-cohort-2026-11-18/qualification, then
python scripts/gate3/check-d1-cohort-verdicts.py --expected docs/audits/v1-integration-2026-11-20/expected-cohort-verdicts-v1.json <run.log>
python scripts/gate3/check-d1-cohort-verdicts.py <run.log>   # negative control: must FAIL with exactly the Lee nte_amount line
```

**Audit focus.**

1. The ARE regexes in `a2_monetary_claim_withholding`, against monetary_expression@1. MC2 is the parity contract; look for any producer proof the SQL would now refuse.
2. The Lee change, and the NTE role rule's subject, scope and disqualifier lists (DECISION-DRAFT.md).
3. The F-2 rank-1 rule against how operators actually set governing documents.
4. EML limits and rejection paths, and whether `claimed_in_body` text can reach any fact path.
