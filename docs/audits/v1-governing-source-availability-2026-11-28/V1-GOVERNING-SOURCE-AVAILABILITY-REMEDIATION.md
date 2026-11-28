# V1 governing source availability and final freshness closure

**Disposition: `V1_AUTHORITY_AVAILABILITY_READY_FOR_REAUDIT`.** `V1_RELEASE_HOLD` remains. This is a local result, not independent acceptance.

## 1. Verified baseline identity

- **Starting commit and tree (verified directly):** `64344c09f791ef5a644c44c4fe6080a4ae218467`, tree `6b80fa81803a7e2edfaab8db9ed63d9212cc5e0e`, 207 migrations, branch `claude/v1-cross-document-authority`.
- **Latest baseline migration:** `20261128010000_v1_cross_document_ceiling_qualification.sql`, SHA-256 `d5978fadf2698ba694a40664aab4da311173484bb132f849a571ae80ec98cb05`. This matches the independent report.
- **Isolated checkout:** `C:/Dev/eightforge-os-availability`, new branch `claude/v1-governing-source-availability`. No existing worktree was modified.
- **Evidence:** `C:/Dev/eightforge-availability-evidence`.
- **Inputs read:**
  - `C:/Dev/eightforge-crossdoc-207-audit-evidence/INDEPENDENT-V1-CROSS-DOCUMENT-AUTHORITY-ACCEPTANCE.md`;
  - its `finance/e2e-finance.py`, `finance/e2e-stale.py`, `finance/consumers/out-after207/*`, and `precedence/ask-refresh-probe.ts` with its log.

## 2. Original reproduced failures

All of these were reproduced on the unchanged 207 checkout or a fresh 207 replay, before any change.

**A1, stale governing amendment.** The amendment says the base ceiling "of $833,640 is provisional". It is linked to the base by `amends`, and its generation is then revoked through `a2_d1_revoked_generations`, which makes its guarded status `stale`.
- `read_contract_ceiling_qualifications` returns no row for it.
- The resolver falls back to the base.
- Project Truth and Overview show `$833,640` as resolved.
- All three Ask routes answer "Current authorized contract ceiling: $833,640."
- The strict loader refuses the project with `A2AuthorityUnavailable` (`stale`).

Evidence: `consumers/out-baseline207/*`, `consumers/before-run.log`, and `consumers/summary.txt` (first table). The audit's own recordings show the same results: `finance/consumers/out-after207/real-revoked-qualifier.log`.

**A2, failed governing amendment.** The same scenario, with the amendment generation marked `failed`, gives the identical outcome; the loader reports `failed`. The same fallback was also reproduced for three more scenarios:
- a governing amendment that was uploaded but never published (`uninitialized`);
- a stale replacement amendment (its own $918,200 revoked);
- a partial replacement whose own NTE is held as `verified_scoped`.

**A3, Ask final freshness.** The audit's probe drives the actual `readAskContractCeiling`, the actual loaders and the scoped interpreter over a mocked transport.
- If the initial qualification read succeeds and only the final recheck fails, Ask answers "Current authorized contract ceiling: $833,640." with a `comparableCeiling`.
- A qualification that appears only at the recheck gives the same answer.

Evidence: `before-ask-refresh.log` (`ASK_REFRESH_BEFORE=REPRODUCED`).

## 3. Root causes

1. **Unavailable became indistinguishable from absent at the SQL boundary.** The 207 RPC only scanned documents whose current publication is `complete`, `evidence_qualified_partial` or `pending_evidence_review`, which is the serviceable set. A stale, failed or unpublished amendment therefore returned nothing, exactly like an amendment that says nothing about the ceiling. In `resolveContractCeilingSource` (`lib/documentPrecedence.ts`), an applicable amendment with no value and no qualification was dropped from the candidates. The amended scope then resolved to the base.
2. **The same loss happened in TypeScript for a held ceiling claim.** `resolveGovernedContractCeiling` (`lib/projectFacts.ts`) discards an amendment's NTE when it is only `verified_scoped` (partial generation) or withheld. That is correct, because the amount is not governing. But it left the amendment with no candidate, and the resolver again fell back to the base.
3. **The final recheck discarded its own failure.** `isCurrentRead` in `lib/ask/currentContractCeiling.ts` compared only document ids, revisions and relationships. It ignored `ceilingQualificationsUnavailable` from the reload, changes to the qualification set, and the ceiling documents' generation identity. The sibling `samePrecedence` in `lib/server/contractCeilingPresentation.ts` had the same omission. The audit flagged that one from source only; it was corrected under the same contract and not reproduced separately.

Existing representations were checked before any change:
- the resolver already returns `unavailable` for unreadable qualifications;
- generation status already carries `stale`, `failed` and `uninitialized`;
- the strict loader already refuses non-complete documents.

No new status was introduced.

## 4. Files and functions changed

| File | Change |
|---|---|
| `supabase/migrations/20261128030000_v1_governing_source_availability.sql` (new) | Recreates `read_contract_ceiling_qualifications` with two more columns, `availability` and `generation_status`. Serviceable documents return their qualifying sentences as before, with `availability='current'`. Every other present, non-duplicate document returns one row with `availability='unavailable'`, its status and generation identity, and no sentence. Grants are unchanged (service_role only). |
| `lib/documentPrecedence.ts` | `ContractCeilingQualification` gains optional `availability` and `generationStatus`, and its publication and generation ids may be null. Adds `isUnavailableCeilingSource`. Changes `resolveContractCeilingSource`: an applicable amendment with no value and no current qualification but an unavailable marker is a candidate; when it decides, the result is `unavailable`; unavailable lower amendments still hold the amended scope. Adds `sameContractCeilingAuthority`, the shared final-freshness contract. |
| `lib/server/documentPrecedence.ts` | The qualification row parser accepts `unavailable` rows (identity and status only) and still requires a sentence for `current` rows. Re-exports `sameContractCeilingAuthority`. |
| `lib/projectFacts.ts` (`resolveGovernedContractCeiling`) | A document whose own NTE is `verified_scoped` or withheld contributes an unavailable marker. The resolver applies markers only to applicable amendments. |
| `lib/ask/currentContractCeiling.ts` (`isCurrentRead`) | Requires `sameContractCeilingAuthority`, a successful scoped re-read, and unchanged publication, generation and status for every ceiling document. |
| `lib/server/contractCeilingPresentation.ts` | `samePrecedence` uses the same contract. The unresolved-note guard requires non-null publication and generation ids. |
| `lib/documentPrecedenceAvailability.test.ts` (new) | Resolver controls (section 6). |
| `lib/server/contractCeilingFreshness.test.ts` (new) | Freshness contract controls. |
| `scripts/sql/verify-v1-governing-source-availability.sql` (new) | The RPC over the actual A1/A2 lifecycle: 7 checks. |
| `scripts/sql/verify-v1-governing-availability-upgrade-pre.sql`, `-post.sql` (new) | The 207→208 upgrade control. |
| `docs/audits/v1-governing-source-availability-2026-11-28/` | This report and the generators (TypeScript stored as `.ts.txt`). |

## 5. Minimal implementation rationale

- **One resolver.** `resolveContractCeilingSource` stays the only place that decides. The fix adds one more kind of candidate, using the existing `amends` graph, the existing eligibility filter (`active` authority, directed edge) and the existing rank comparator.
  - A detached, `supplements`, reversed, archived, superseded, reference-only or draft amendment is never in `scope.applicable`, so its marker has no effect, and the base keeps governing.
  - A higher valid replacement still outranks an unreadable lower amendment. An unreadable higher amendment cannot be outranked by a lower value.
- **No recency rule.** Nothing compares dates or upload order beyond the existing comparator. Equal-rank disagreement is still `conflict` in either insertion order.
- **Minimum SQL information.** The RPC only adds "present but not serviceable" and the status. Stale text is never returned: unavailable rows carry no sentence and no page, so stale text cannot qualify or explain anything.
- **The base remains inspectable.** The base fact is unchanged and still verified on its own source. Only the cross-document decision changes, from `selected base` to `unavailable`.
- **One freshness contract.** Ask and the presentation now share `sameContractCeilingAuthority`. A failed required recheck is never "unchanged". A changed qualification set (including a newly unavailable source), changed revision, changed relationship or changed ceiling generation invalidates the answer. A document outside the ceiling ids does not.
- **The strict financial gate is untouched.** `loadValidatorSourceSnapshot` and its all-document completeness rule were not edited.

## 6. Before/after adversarial results

**Phase E controls.**

| # | Control | Evidence | 207 | 208 |
|---|---|---|---|---|
| 1 | Base only | E2E, unit, composition | $833,640, loads | same |
| 2 | Valid governing qualifier | E2E, unit | unresolved note | same |
| 3 | Stale governing qualifier | E2E `stale qualifier`, audit `revoked qualifier`, SQL | **$833,640 current** | Unavailable |
| 4 | Failed governing qualifier | E2E, audit `failed qualifier`, SQL | **$833,640 current** | Unavailable |
| 5 | Revoked governing qualifier | the revocation ledger is what makes a generation `stale` (#3); SQL suite and upgrade control | **$833,640 current** | Unavailable |
| 6 | Valid replacement | E2E, unit | $918,200 | same |
| 7 | Detached amendment (stale) | E2E, unit, composition | $833,640 | same |
| 8 | Supplemental | E2E, unit, composition | $833,640 | same |
| 9 | Archived | E2E, unit, composition | $833,640 | same |
| 10 | Superseded | E2E, unit | $833,640 | same |
| 11 | Reference-only | E2E, unit | $833,640 | same |
| 12 | Failed qualification RPC | Ask probe `initial qualification read fails`; existing resolver path | unavailable | same |
| 13 | Ask success, then final recheck failure | Ask probe, audit probe | **current $833,640, comparable** | unavailable, no comparable |
| 14 | Ask success, then changed qualification | Ask probe | **current $833,640, comparable** | unavailable |
| 15 | Ask success, then unchanged recheck | Ask probe | current $833,640 | same |
| 16 | Equal-ranked conflict | E2E, unit (both orders) | conflict | same |
| 17 | Reversed insertion order | unit: two edge orders × two document orders | conflict / same result | same |
| 18 | Recovery by fresh publication and promotion | SQL suite check 4, upgrade post | n/a | current again |

**Additional controls.**
- Unpublished governing amendment, stale replacement and partial replacement: all three were **$833,640 current** at 207 and are Unavailable at 208.
- A later valid replacement over a stale qualifier: $905,000 at both.
- Ask, ceiling generation changed before the recheck: unavailable.
- Ask, relationship changed before the recheck: unavailable.
- Ask, a non-governing document changes only its own read: still current.

Logs:
- `consumers/summary.txt` (both 15-row tables);
- `consumers/final-run.log` (15/15 on the final replay);
- `before-ask-refresh.log` / `after-ask-refresh.log`;
- `independent/audit-ask-refresh-probe-final.log`.

The audit's unchanged Ask probe now fails its own defect assertion, `failed.comparableCeiling?.amount===833640`. The final recheck answers "The authorized contract ceiling is unavailable." and has no comparable ceiling.

**Independent harness on the final tree.** The audit's `e2e-finance.py` + `e2e-stale.py` were copied with only paths changed (`gen/build-independent-stale.py`); its consumer probe and producer inventory were copied byte-for-byte. Run on the final 208 replay and compared semantically with the audit's 207 recordings (`independent/compare.txt`):
- 14 scenarios;
- **2 changed**, exactly the two confirmed defects (revoked and failed qualifier): Truth, Overview, Portal and Structured Ask went from `$833,640` to Unavailable;
- all 12 controls are identical in every field.

## 7. Consumer authority consistency

On every scenario of the final-replay E2E, all of these read the same resolver output through actual A1/A2 and loopback PostgREST:
- the governed-facts route;
- Project Truth (`currentRow`) and Overview;
- the Validator notice;
- Ask This Project, Structured Project Ask and Document Ask.

For an unavailable governing amendment, every one of them shows Unavailable or "The authorized contract ceiling is unavailable." None renders a note, a comparable ceiling or a confirmed authorization claim. A stale or failed amendment's text is never shown as a qualification.

## 8. Financial outcomes

**Strict loader.** `loadValidatorSourceSnapshot` refuses every scenario that contains a non-complete contract-family document, as it did at 207 (`stale`, `failed`, `uninitialized`, `pending_evidence_review`). It loads base-only ($833,640) and a governing complete replacement ($918,200).

**Financial composition** (`consumers/financial-composition.ts`). This is the actual snapshot derivation, input composition, financial rules, decision routing and exposure, with $950,000 billed:
- **Stale, failed or unpublished governing amendment, or a stale amendment above a replacement:** NTE null, utilization null, no `FINANCIAL_NTE_EXCEEDED`. Only the informational `FINANCIAL_NTE_FACT_MISSING`, which is not decision-eligible.
- **Base only, and detached, supplements or archived stale amendments:** NTE $833,640, utilization 114%, critical decision-eligible `FINANCIAL_NTE_EXCEEDED`.
- **A later replacement over a stale amendment:** $905,000, 105%, exceeded.

This probe also passes against the 207 code. 207 never produced unavailable markers, and its resolver treats any supplied entry as a qualifier, so this is a consistency check, not a reproduction. The 207 reproduction is the E2E, where the RPC supplies no entry.

A processing hold (the strict loader's refusal) is distinguished from an authority-selection defect (the resolver's fallback). Only the latter was changed.

## 9. Historical recovery

The 207→208 upgrade control (`verify-v1-governing-availability-upgrade-pre/post.sql`, checkpoint 26 at cutoff `20261128010000`) seeds three projects at 207:
- a current qualifier;
- a qualifier whose generation is then revoked;
- a qualifier whose generation is then marked failed.

At 207 the pre script confirms the defect: the stale and failed projects return no row. After migration 208:
- **History unchanged:** candidates, facts, verdicts, evidence refs, source paths, generation statuses, and the revocation ledger (count and rows).
- **The current qualifier** stays `current` with its sentence.
- **The stale and failed generations** read `unavailable` with `stale` / `failed` and no sentence.
- **Recovery** happens only through a fresh `publish_verified_blob_extraction_reservation` + `promote_evidence_qualified_normalization`: the new generation is `current`, and no unavailable row remains.

The same post script fails against 207 (`column "availability" does not exist`), so it is not vacuous.

The committed SQL suite additionally verifies:
- an unpublished document reads `uninitialized`;
- a replacement source after failure imports neither stale availability nor stale text;
- another organization reads nothing;
- a non-service role reads nothing.

Relationship detachment follows existing governance, because a detached amendment is not applicable (controls 7 to 11).

## 10. Regression results

All results below are on the final implementation tree. Each was executed in this round unless marked as reused.

| Gate | Result |
|---|---|
| Fresh replay | 208/208 (DB gate, and separately PostgREST) |
| SQL suites | 39/39 (38 inherited + `verify-v1-governing-source-availability.sql` 7/7) |
| Upgrade checkpoints | 26/26 (25 inherited + 207→208) |
| D1 frozen cohort | PASS: 17 documents, 19 copies, 262 exact fields, 29 D1 withheld |
| Neenah signed | `QUALIFY_DONE` |
| Independent inputs | 206 crossdoc-live pass; 206 semantic 16/16; Case A audit 21/21; n06 label-corrected 5/5. Inherited record-only results are line-identical to the 207 round's log: n06 unchanged placeholder label, Codex future-amendment 16/19, fragment-corrected 17/19, novel and adversarial 17/19 (CAD/AUD). |
| Availability E2E (final replay) | 15/15 |
| Audit E2E pair (final replay) | 14 recorded; only revoked/failed changed, toward Unavailable |
| Ask refresh | before REPRODUCED; after PASS (7 cases); audit's unchanged probe no longer reproduces |
| PostgREST | authoritative, hold and shadow: 7/7 stages, 26 passed |
| TypeScript (`tsc --noEmit`) | pass |
| Production build (8 GB heap) | pass, 69/69 static pages |
| Focused application tests | 1,633 passed, 5 skipped (132 files; the set now includes the new availability, freshness, presentation and server precedence tests) |
| Neenah EML | 28 passed |
| Golden export | 12/13 (missing 2026-007 cover); JSON identical to the 207 round |
| Golden pricing and pinned | 1 passed, **1 failed** (row 6.9), 3 skipped; failure text identical to the 207 round |
| Full Vitest | 8,247 passed, **4 failed**, 165 skipped (725 files). These are the same four inherited assertions: import boundaries ×2, Linear delivery boundary, and replay service_role fidelity (offender `gate3-disposable-bootstrap.sql`). Every failure detail is identical to the 207 round, so this change adds no new edge. +9 passes and +2 files are the new tests. |

During development, 12 Ask route tests failed closed because a module mock of `@/lib/server/documentPrecedence` did not export the new comparison. Moving `sameContractCeilingAuthority` into the pure `lib/documentPrecedence.ts` fixed it; no test or mock was edited for this.

## 11. Known limitations

- **Behavior change, intended.** An applicable amendment whose own NTE is only partial (`verified_scoped`) or withheld now holds the ceiling as Unavailable. Previously it fell back to the base.
- **Strict loader granularity, unchanged by instruction.** The strict loader still refuses any project with a non-complete contract-family document, including a detached one, while Truth shows the base for that project. This is existing and fail-closed.
- **Ask cost.** The final recheck now also re-reads the scoped facts, one more RPC per ceiling answer.
- **Historical Ask questions** still fail closed on a failed or changed qualification read anywhere in the project, even when the asked document is unaffected. This is conservative.
- **A3 test scope.** A3 is verified with the application's actual code over mocked transport, and the consumer paths through live PostgREST. A live PostgREST fault injected exactly at the final recheck was not run.
- **Presentation's sibling check** was corrected by the shared contract and its unit test. As in the audit, it was not separately reproduced live.
- **Inherited:** the 4 Vitest assertions, Golden row 6.9 and the 2026-007 cover, unsupported CAD/AUD, and the n06 placeholder label in the old independent fixture.
- **Not in scope:** analogous applicability for dates and rates; human correction of the base ceiling against a governing amendment.
- No production query, census or write was made.

## 12. Exact final commit and tree

A report cannot contain its own tree. The commit, tree, clean-worktree check and the migration SHA-256 are recorded in `C:/Dev/eightforge-availability-evidence/DELIVERED-IDENTITY.txt` after commit.
- New migration `20261128030000_v1_governing_source_availability.sql`, SHA-256 `6e5c1c0131c6a43dbb1eb110ae86acc1002e89549cfe1b1d74f2fd300051d489`.
- Migration count 208.

## 13. Independent Codex acceptance instructions

1. Verify the commit and tree in `DELIVERED-IDENTITY.txt`, the 208-migration count, and both migration SHA-256 values above. Run standalone `npx tsc --noEmit` on the committed tree.
2. On a fresh 208 replay, run the committed suites:
   - `verify-v1-governing-source-availability.sql` (expect `checks=7 pass=7`);
   - `verify-v1-cross-document-ceiling-qualification.sql`;
   - `verify-v1-case-a-future-adjustment.sql`;
   - the 206 audit's `semantic-suite-final.sql` and `crossdoc-live.sql`, unchanged.
3. Run the 207→208 upgrade: apply 207, then `verify-v1-governing-availability-upgrade-pre.sql`, then migration `20261128030000`, then `-post.sql` (expect `GOVERNING_AVAILABILITY_UPGRADE=PASS`). Omit the migration and confirm the post script fails.
4. Re-run your own `finance/e2e-finance.py` then `finance/e2e-stale.py` against this checkout and a 208 replay. Expect revoked and failed qualifiers to show Unavailable in Truth, Overview and all Ask routes, the loader still refusing, and the other 12 scenarios unchanged.
5. Re-run your `precedence/ask-refresh-probe.ts` against this checkout with `vite-node --config vitest.config.ts`. Expect its defect assertion to fail because the answer is unavailable.
6. Run `npx vitest run lib/documentPrecedenceAvailability.test.ts lib/server/contractCeilingFreshness.test.ts lib/documentPrecedence.test.ts lib/ask/conditionalCeilingRoutes.test.ts lib/projectFactsGovernedCeiling.test.ts`.
7. Try new lifecycle graphs: a stale amendment two levels down; a failed amendment beside a valid equal-rank one; republication of only the base; detaching the stale amendment. Check that an unreadable **applicable** amendment never yields a current base ceiling, and a non-applicable one never withholds it.

Generators and harnesses: `docs/audits/v1-governing-source-availability-2026-11-28/generation/` (paths refer to the evidence directory).
