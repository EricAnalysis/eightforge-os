# Gate 3 D1 — contract-fact semantic authority (2026-11-18)

**Disposition: `GATE_3_D1_REPAIRED_WITH_BLOCKERS`**

## 1. Baseline

`claude/gate3-complete` at `d1a1cbd` (tree `1cb54a1f`). The cohort evidence is unchanged.

## 2. Root causes

The extractor misreads values. The A2 verifier then certified those misreads, because a proof showed
only that the text exists, not what it means (`ADR-CLAIM-PROOF.md` §4).

| Example | Producer (`file:line` at `d1a1cbd`) | Why it verified |
|---|---|---|
| TDOT `effective_date`/`expiration_date` = "12-3-309"; Golden effective and expiration = January 24, 2026; every `contract_date` | `lib/server/documentExtraction.ts:886-888`: `contract_date`, `effective_date` and `expiration_date` are the 1st, 2nd and 3rd `DATE_RE` matches in the text | `verbatim` replay of a bare date: no label, and no calendar check |
| TDOT owner "Billing Address"; Lee owner "Board Approval Date" | `lib/server/documentEvidencePipelineV1.ts:157`: `PARTY_OWNER_RE` treats county, city, town, authority and agency as role words | `party_name` replay plus the proper-form check (`20261117150000`), which title-case labels pass |
| Insurance and bonding excerpts | `documentExtraction.ts:890-891`: the 150 characters after the first keyword | `verbatim` replay |

The verifier was the defect, so the repair is there. The extractor may keep proposing these
candidates; the verifier refuses them.

## 3. Files changed

| File | Change |
|---|---|
| `supabase/migrations/20261117190000_gate3_contract_fact_semantic_authority.sql` | New. Adds `a2_calendar_date_iso` (reusing `a2_any_date_iso` and `a2_is_iso_calendar_date`) and `a2_contract_claim_withholding`. The proof dispatcher is renamed `a2_claim_span_proves_formal`, and a new `a2_claim_span_proves` requires both the formal proof and semantic eligibility. `a2_record_candidates` is re-created from `20261117160000` with one marked change (diff-verified) so the reason is precise. No table or constraint change. It can only withhold a proof, never create one. |
| `scripts/sql/verify-gate3-contract-fact-semantics.sql` | New: 23 controls plus the mixed-generation control. |
| `scripts/sql/verify-gate3-claim-span-proofs.sql` | The CS6, CS8, CS10 and CS11 positive fixtures now quote their role labels, each marked `[20261117190000]`. Their purpose, transform replay, is unchanged. The bare-quote forms they used before are now D1 negatives. |

No TypeScript changed. The database decides every verdict, and no TypeScript verdict mirror exists.

## 4. New evidence requirements

These apply to the contract paths `fields/typed_fields/*` (when `schema_type` = contract) and
`extraction/evidence_v1/structured_fields/*`.

**Dates** (`contract_date`, `executed_date`, `effective_date`, `expiration_date`)
- The capture must be a real calendar date; otherwise `claim_date_invalid` (unsupported).
- The text immediately before the capture must be that field's label; otherwise `claim_role_unproven`
  (pending). The labels are the `evidence_v1` producer's own date labels:

| Field | Labels |
|---|---|
| executed | "executed on/this", "dated this", "this Nth day of …" |
| effective | "effective as of", "effective date" |
| expiration | "expires on", "expiration date", "term ends on" |
| contract | "contract date" |

**Parties** (`owner_name`, `contractor_name`, `vendor_name`, with the `party_name` or `contract_party_name`
transform)
- The role must be bound by one of:
  - an explicit label with a separator: "Owner:" or "Client:" for the owner; "Contractor:", "Vendor:"
    or "Consultant:" for the contractor;
  - for the contractor, a defined term right after the name: `("Contractor")` or
    `(hereinafter [referred to as] [the] "Contractor")`;
  - for the contractor, the party after "and" in a "between" clause whose other party is defined there
    as "County", "City", "State" or "Owner".
- Otherwise `claim_role_unproven`.
- Entity words and party order alone are not roles. Invoice party proofs are untouched.

**Insurance and bonding requirements**
- Always `claim_obligation_unproven` (pending): no deterministic obligation verifier exists.
- The excerpt and its location stay on the candidate.
- They block `complete`, and are never treated as evidence that a requirement is absent.

## 5. Controls

`logs/sql-suites-run3.out`: disposable PG17 with a 1 GB cap, 183-migration replay PASS.

| Suite | Result |
|---|---|
| **Contract-fact semantics** | **CF1: 23 of 23 cases.** Each first asserts the span is formally valid, so a withholding is never a fixture failure, and that the binding trigger's check agrees with the classifier. **CF2:** a labelled date is served `verified_scoped` beside a withheld insurance excerpt. |
| Claim spans | 13 of 13, with the updated fixtures |
| Invoice proofs 3, section signals 7, Word/text 4, P-C reader 14, spreadsheet coverage 7, rate rows 13, native-table rows 7, claim binding 7, P1–P3 13, shadow 15, legacy backfill 20, lifecycle 8, A1 pointer, A2 normalization | all PASS, unchanged |
| A2 retry | **Not run:** it needs the Codex audit's `qa` schema and does not run on this bootstrap. Not counted. |

**Negative controls**
- N1: the TDOT statute citation.
- N2 and N3: the TDOT and Lee owners.
- N4: the Lee bid-protest clause.
- N5 and N5b: positional Golden dates.
- N6: the Goodlettsville insurance excerpt.
- N7: "effective as of" used as an execution date.
- N8: an effective-date label used for an expiration date.
- N9: "February 30, 2026".
- N10: a contractor label used for an owner.
- N11: the Hillsdale reversal, where the party after "and" is not the contractor because the first
  party is the defined "Contractor".
- N12: an entity word used as a label.
- P3: a plausible insurance clause still stays diagnostic.

**Positive controls**
- Dates: "executed on", "this 9th day of", "Expiration Date:", "Effective Date:".
- Parties: "Owner:", "Contractor:", `("Contractor")`, and the real TDOT and Golden "between" clauses.

The `a2_record_candidates` re-creation was diffed against `20261117160000`. The only difference is the
marked branch.

## 6. Real-document results

`logs/real-document-rerun.out` reran the same 17 frozen scripts on 183 migrations: all PASS. The
Goodlettsville, Post Disaster and MVSU rate-row expectations still pass.
`logs/verdict-diff-vs-cohort-run.txt` diffs every field against the cohort run. **Exactly 25 fields
changed, all from served to withheld, and nothing else moved.**

## 7. Previously verified facts, now withheld

| Document | Field | Was | Now | Assessment |
|---|---|---|---|---|
| TDOT | effective_date, expiration_date | 12-3-309 | `claim_date_invalid` | wrong value (statute) |
| TDOT | owner_name | Billing Address | `claim_role_unproven` | wrong value |
| TDOT | contract_date | February 9, 2026 | `claim_role_unproven` | possibly right; positional, role unproven |
| TDOT | insurance, bonding | excerpts | `claim_obligation_unproven` | the insurance excerpt was wrong; bonding was plausible, but no obligation proof exists |
| Lee | owner_name | Board Approval Date | `claim_role_unproven` | wrong value |
| Lee | contract_date, effective_date | July 1, 2022; Sept 19, 2022 | `claim_role_unproven` | positional |
| Lee | insurance, bonding | excerpts | `claim_obligation_unproven` | bonding was wrong (bid protest) |
| Golden and Williamson | contract, effective, expiration dates | Jan 22; Jan 24; Jan 24, 2026 | `claim_role_unproven` | effective and expiration wrong (emergency declaration); contract date unproven |
| Golden and Williamson | insurance | excerpt | `claim_obligation_unproven` | plausible, but no obligation proof |
| Goodlettsville contract | contract_date | February 9, 2026 | `claim_role_unproven` | positional |
| Goodlettsville contract | executed_date | February 9, 2026 | `claim_role_unproven` | the source says "effective as of", which proves an effective date, not an execution date. The value is probably right, but its role is not proven. |
| Goodlettsville contract | insurance, bonding | excerpts | `claim_obligation_unproven` | insurance was wrong |
| Post Disaster (2 uploads) | contract_date | June 18, 2024 | `claim_role_unproven` | positional |

## 8. Newly verified facts

None. The change can only withhold.

## 9. Downstream consumers

- **P-C governed readers** (`read_a2_scoped_document_facts`, `read_a2_scoped_project_facts`): they read
  candidate verdicts, so the withheld fields now show as withheld with their reason. Other verified
  fields keep serving (CF2; vendor names unchanged).
- **TypeScript consumers** of those reads (`governedFacts`, `projectFacts`, Validator hints): they
  receive the withheld rows through the same contract. Their code is unchanged, and they were not
  separately re-run against these documents.
- **Complete-only readers:** stay fenced. No affected generation can complete while a D1 field is
  withheld.
- **Legacy paths are unchanged** and still show the extractor's values:
  - the `typed_fields` blob;
  - `heuristicDecisionEngine` (`lib/server/heuristicDecisionEngine.ts:302-329`), which uses the blob's
    insurance and bonding presence for `contract_gap` decisions.

  This bypass was already known and is not widened. With guarded serving on, the P-C readers do not
  use these values.
- **Forgewing and the UI:** not changed.

## 10. Remaining authority gaps

1. **`termination_clause`** has the same keyword-slice weakness. It still verifies (Golden, Williamson,
   TDOT, Lee) and was outside the D1 decision. It needs a founder decision.
2. **Extractor quality.** The repair withholds; it does not find the right values. Recovering correct
   dates and parties (for example, labelled effective dates, or the 90-day term in Golden) belongs to
   extractor work and the Forgewing recovery gate.
3. **P-1 conflicts** (Lee `expiration_date`: typed and `evidence_v1` paths) are still withheld under the
   no-precedence rule.
4. **Not run:**
   - A2 retry (environment);
   - the PostgREST suites (they need the PostgREST stack from `codex/unified-db-qualification`, not
     integrated here);
   - the Golden transaction gate (workbook missing).
5. **Pre-existing:** LEG-2, FLAG-OFF and LEG-3; the Golden pricing parity failure (also fails on main).

## 11. Final commit

See the commit that adds this report. Its hash and tree are given in the session report.

## Addendum: `termination_clause` (founder decision 2026-11-18, migration `20261117200000`)

**Root cause.** The typed extractor's `termination_clause` is the 200 characters starting at the first
of four keyword phrases (`lib/server/documentExtraction.ts:189, 619-623`), proved by `proveSlice` at
`:889`. A replay therefore proves a keyword hit plus arbitrary following text:
- Golden and Williamson: a cut that ends mid-word ("…the natur").
- TDOT: a real provision cut mid-sentence.
- Lee: an incidental lowercase mention ("termination for convenience pursuant to Section XII").

**Rule.** `a2_contract_claim_withholding` is re-created from `20261117190000` with one marked addition.
A `termination_clause` proof verifies only when all of the following hold:
1. The claim is exactly the clause, with no text before or after the capture.
2. It starts its own line (or page) with a capitalised termination heading closed by "." or ":". The
   headings are "Termination", "Termination for Convenience/Cause/Default" and "Right to Terminate".
3. After the heading it states an operative termination right ("may/shall/will … terminate").
4. It ends at a sentence boundary ("." or ";").

Otherwise the proof is `claim_clause_unproven` (pending):
- the excerpt and its location stay on the candidate;
- it blocks `complete`;
- it is never evidence that no termination provision exists.

It can only withhold. The wrapper and the classifier already call this function by name. The
extractor is unchanged; its fixed-width slice fails rules 1 and 4 by construction.

**Controls** (`verify-gate3-contract-fact-semantics.sql`). Each case is first asserted formally valid,
and the binding check agrees with the classifier.
- **Negatives:**
  - T1: the Golden 200-character cut.
  - T2: the TDOT provision cut mid-sentence.
  - T3: the Lee incidental mention.
  - T4: a heading mid-line. It is identical to T7 except for the lead-in.
  - T5: trailing unrelated text. It is identical to T7 except for the quote's tail.
  - T6: a heading with no operative right.
- **Positives:**
  - T7: "Termination for Convenience. The County may terminate this Agreement upon thirty (30) days
    written notice to the Contractor."
  - T8: "RIGHT TO TERMINATE: Either party shall have the right to terminate …".

`logs/termination-sql-suites.out`: 184-migration replay PASS. Contract-fact semantics: **31 of 31**
cases plus CF2. Every other Gate 3 suite PASS (claim spans 13, invoice 3, signals 7, Word/text 4,
P-C 14, spreadsheet coverage 7, rate rows 13, native rows 7, claim binding 7, P1–P3 13, A1 pointer,
A2 normalization, shadow 15, legacy 20, lifecycle 8). A2 retry was not run (it needs the `qa` schema).
`tsc` exit 0; no TypeScript changed.

**Real documents.** `logs/termination-real-document-rerun.out` reran the same 17 scripts on 184
migrations: all PASS, and the rate expectations still pass. `logs/termination-verdict-diff-vs-d1-run.txt`
shows **exactly 4 fields changed**: `termination_clause` on Golden, Williamson, TDOT and Lee, each from
`verified_scoped` to `claim_clause_unproven`. Rates, invoices and every other field are unchanged.
Against the original cohort run, 29 fields changed in total (25 from D1 plus these 4).
- Spreadsheet authority is covered by the spreadsheet-coverage and P-C suites (unchanged). The corpus
  has no real spreadsheet, because the Golden workbook is missing.

**Consumers.** The only other reader is `heuristicDecisionEngine.ts:301-315`, which reads the legacy blob
for its `missing_termination_clause` gap check. That legacy path is unchanged and not widened.

**Remaining gap.** No corpus document now verifies a termination clause. Producing bounded clauses (a
section-aware extractor) is extractor work, or Forgewing recovery-gate work; it is not part of this
authority change.

## Addendum 2: D1 closure (independent audit findings, migration `20261117210000`)

**Baseline:** `3a8d557` (tree `7afd6437`), migration head `20261117200000`. Every change can only withhold or
stop serving; none creates a verified fact.

### A2 proof gaps closed

| Gap | Fix | Owning boundary |
|---|---|---|
| **Typed PDF forms.** An exact form observation (source, page, label, value) verified a D1 field with no D1 semantics, both in classification and in the binding trigger. | `a2_record_candidates`, re-created from `20261117190000` with one marked branch: a D1 contract field with a form reference is withheld with the field's reason (`claim_date_invalid`, `claim_role_unproven`, `claim_obligation_unproven` or `claim_clause_unproven`). A new candidate guard, `a2_d1_verified_candidate_guard`, refuses any `verified` D1 contract candidate that is not a claim span passing the current `a2_claim_span_proves`, on every write path. | SQL classifier and trigger |
| **A form masking a supported span.** | `normalizationEvidenceRef` prefers the located claim span for D1 contract typed fields; a form reference remains only when no span exists, and the database then withholds it. Non-D1 fields are unchanged. | `lib/server/sourceBoundNormalizationPublication.ts` |
| **Party transforms.** A verbatim, missing or unexpected transform skipped the role check. | `a2_contract_claim_withholding` change 2: such a contract party proof fails closed (`claim_role_unproven`). The proper-name check is retained; invoice party proofs are untouched (out of scope by path). | SQL |
| **Stale pre-fix verdicts.** A forward migration does not re-classify stored candidates. | An upgrade scan records each complete or partial normalization generation that holds a verified D1 candidate the current rules reject, in `extraction_authority_private.a2_d1_revoked_generations`. `read_a2_current_document_facts`, re-created from `20261116125000` with one marked change, reports such a generation as `stale`, so the complete reader, the P-C scoped document and project readers, and the Validator serve nothing from it. Rows and evidence are kept. Regeneration restores service under the current rules: a retry for a non-complete generation, or a new A1 publication for a complete one (the existing contracts). The guard keeps the ledger from ever needing to grow. | SQL reader |

**Revocation granularity.** Revocation is per generation. A revoked generation also stops serving its
non-D1 facts until it is regenerated; it fails closed rather than serving partially. Other documents
(invoices, rate rows) are unaffected. In production no generation exists under pre-fix rules (Gate 3 is
unreleased), so the scan is expected to find nothing there.

### `termination_clause` fails closed (coverage limit)

The single-span evidence model cannot establish that a span is the applicable provision, with its full
boundary and material conditions, and with no competing provision. So `termination_clause` is always
`claim_clause_unproven`. The excerpt and its location are kept, and withholding is never evidence of
absence.

**Coverage limit:** no termination clause can verify until a section-bound evidence family exists. That
is extractor work and is not built here.

### Downstream authority paths closed

- **Project Truth** (`lib/projectFacts.ts`, `lib/useGovernedProjectAuthority.ts`):
  - Under governed authority, Contract Period and Expiration Status come only from the contract
    document's governed facts or an authorized human correction (existing overlay).
  - The analysis blob, the validation summary and `intelligence_trace.contract_analysis` are not
    consulted.
  - Withheld, missing, ambiguous, duplicate-source or unread facts show as "Unavailable".
  - Legacy mode (no governed authority) is unchanged.
  - The hook now passes the served documents and corrections, and only when the project read succeeded.
- **Validator** (`lib/validator/projectValidator.ts`, `lib/canonical/d1ContractFields.ts`):
  - Under guarded serving, D1 keys from `intelligence_trace.facts` are not injected.
  - The persisted contract analysis's D1 fields (`contract_identity.contractor_name`, `owner_name`,
    `executed_date`, `effective_date`; `term_model.expiration_date`) take the governed value (normalized
    row, or human review/override/assertion). Without one, the field is removed (unknown), never kept
    and never asserted absent.
  - The complete-only admission fence (`readGuardedA2DocumentFacts`) is unchanged.
- **Heuristic decisions** (`lib/server/heuristicDecisionEngine.ts`; entry points
  `app/api/jobs/process/[jobId]/route.ts` and `lib/pipeline/decisionEngine.ts`):
  - Excerpt presence or absence no longer produces `contract_completeness`, `contract_gap`
    (missing_*), `fema_eligibility` or `fema_eligibility_gap` decisions, with guarded serving on or off.
  - Rate, contract-type and invoice decisions are unchanged.
  - **This changes legacy (flag-off) behaviour once merged:** those excerpt-driven decisions are no longer
    emitted for any contract.

### Controls

`scripts/sql/verify-gate3-contract-fact-semantics.sql` and the upgrade pair:

- **CF1:** 41 cases, each first asserted formally valid.
  - Termination T1–T16: the former positives T7 and T8 now withhold, plus an unrelated subject, quoted
    inapplicable language, a cross-reference, a continuing provision, a negated right, an omitted
    condition, next-page continuation, and a conflicting provision.
  - Party P4 and P5: verbatim transforms.
  - The existing date, role, obligation, label and defined-term controls.
- **CF3** (forms):
  - Withheld: an invalid date, a valid date, owner, insurance, bonding and termination.
  - Scoped-reader parity holds.
  - A forged verified D1 form row is refused by the new guard (`55000 A2 verified contract field lacks
    D1 semantic authority`).
  - A labelled span beside a form observation still verifies (no masking).
  - The non-D1 `contract_number` form field still verifies.
- **Upgrade:** `verify-gate3-d1-upgrade-pre.sql` runs at head `20261117200000`; then `20261117210000` is
  applied; then `verify-gate3-d1-upgrade-post.sql` runs.

| Check | Result |
|---|---|
| UP0 | The pre-fix rules served a termination clause (complete), a form owner (complete) and a verbatim owner (partial). |
| UP1 | Exactly those three generations were revoked; their history is unchanged. |
| UP2 | All three are nonserving on every reader, and the independent `nte_amount` stays complete and served. |
| UP3 | A retry of the partial generation gives owner `pending:claim_role_unproven`. |
| UP4 | Retry of a complete generation is refused, as the existing contract requires. Regeneration through a new A1 publication withholds the D1 values and keeps the non-D1 form field. |
| UP5 | The ledger is stable after the upgrade. |

The first attempt failed on a fixture syntax error (log kept). A second attempt showed that the independent
fixture stored a JSON string where CS1 stores a number; it was corrected, and that log was overwritten by
the passing run.

### TypeScript tests

| Test | Covers |
|---|---|
| `sourceBoundNormalizationPublication.test.ts` (+3) | A span is preferred over a form for D1; without a span the form reference is kept; outside a contract nothing changes. |
| `projectFactsGovernedAuthority.test.ts` (+5) | Legacy is unchanged; stale analysis dates become unavailable; a governed pair is shown; a human correction is shown; a duplicate source is unavailable. |
| `d1GovernedContractAnalysis.test.ts` (7) | Legacy is unchanged; admitted values absent from the inventory are removed; a governed value replaces the analysis value; trace and blob never qualify; a human correction wins; no field is added; D1 trace facts are dropped under guarded serving. |
| `heuristicDecisionEngine.d1.test.ts` (2) | Guarded on and off: no completeness, gap or FEMA decision; independent decisions unchanged. |

### Commands and results

Disposable only; logs in `logs/closure-*`.

| Gate | Command | Result |
|---|---|---|
| Focused slice | `npm run test:unit -- <12 files>`: the brief's six, the four new or extended, plus `guardedLegacyFactBoundary`, `guardedContractRateRows`, `projectFacts` and `decisionEngine` | **135 / 135** |
| TypeScript | `npx tsc --noEmit` | exit 0 |
| Fresh replay and SQL | scratch runner (committed bootstrap, PG17, 1 GB cap); 16 suites | replay **185**, head `20261117210000`; **16 / 16 PASS** |
| Upgrade | scratch runner: replay to `20261117200000`, pre script, apply, post script | **UP0–UP5 PASS** |
| PostgREST | `bash scripts/qualify-gate3-contract-rate-rows.sh` (PG17 + PostgREST 14.7; governed project reader and the Validator rate gate through the production reader) | replay 185; authoritative 13, hold 3, shadow 3 run; **PASS**; 0 containers left |
| Retry and correction | `python scripts/verify-gate3-correction-disposable.py` (audit `qa` fixtures; claim binding, A1 pointer, **A2 retry**, A3 parity) | replay 185; **47 PASS, 0 BAD**; the 3 known FINDINGs are unchanged (LEG-2, FLAG-OFF, LEG-3) |
| Real cohort | the 17 frozen scripts, then `python scripts/gate3/check-d1-cohort-verdicts.py <log>` | **PASS:** 17 documents, 19 copies, **262 fields exact**, **29 D1 fields withheld** (28 formerly scoped-verified, 1 duplicate-source); no promotion; invoice, rate and coverage values unchanged; every document partial or unproven. The negative control on the pre-D1 log FAILS as it should. |
| Whitespace | `git diff --check` | clean |
| **Production build** | `npm run build` / `npx next build --webpack` | **NOT VERIFIED.** Turbopack refuses this worktree's junctioned `node_modules` ("points out of the filesystem root"). Webpack fails on the pre-existing `pdfjs-dist/legacy/build/pdf.worker.mjs` ESM import. Neither failure involves this change. A build in a checkout with real `node_modules` is still owed. |

**Missing fixtures:** none of the 17 cohort scripts. Still missing and not counted as evidence:
- the Golden transaction workbook;
- the pre-existing Golden pricing parity failure.

### Remaining release gates

1. Production build in a real-`node_modules` checkout.
2. Independent Codex audit of this closure.
3. The legacy heuristic behaviour change needs product acceptance before merge.
4. No termination clause can verify (coverage limit).
5. The Golden workbook and pricing parity.
6. LEG-2, FLAG-OFF and LEG-3.
7. Gate 2/3 release order (`20261117210000` sorts before the FDE r2 migration `20261118120000`).

Gate 3 stays disabled.
