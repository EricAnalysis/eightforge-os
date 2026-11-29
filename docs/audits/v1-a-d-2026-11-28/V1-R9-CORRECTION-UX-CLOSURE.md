# V1 R-9: Correct vs Override closure

**Date:** 2026-11-28/29
**Disposition:** `V1_R9_CLOSED` (limitations in §8). `V1_RELEASE_HOLD` maintained.
**Starting commit:** `fab1fa4dd5c8703220094853c0400f136b377f7f` (tree `b2df6b2e…`), clean; ancestry verified.
**Implementation commit:** `dbb7394e997085783b57cef8b83cb6b4a673e6fa` (tree `f506aa78…`). The report commit follows it.

**Owner decision.** A confirmed operator correction to a contract fact must produce a real source-bound correction through the existing deterministic pathway, never a review value that only looks effective. Confirm, Needs Review, Correct and authority override stay distinct operations.

## 1. Existing action contracts (traced before the change)

| UI action (before) | Route → persistence | Audit | Effective facts / Truth / Validator / finance |
|---|---|---|---|
| Confirm | `POST facts/review` → `document_fact_reviews` (`confirmed`) | review history | No value change |
| Needs Review | `facts/review` (`needs_followup`) | review history | No value change |
| **Correct** | `facts/review` (`corrected` + `reviewed_value_json`) | review history | The document page showed it as the **human value**. Under guarded serving, Project Truth, the S1 ceiling rule and the Validator ceiling **ignore** it: reviews on NTE keys are skipped, and `governedCeilingTruthValue` reads only source-bound corrections. It never counts for D-4. |
| **Override** | `POST facts/override` → `document_fact_overrides`. `action_type` is `add` or `correct`; `reviewed_source_sha256` is bound; request-id idempotent; supersedes ceiling aliases. | `override_applied` with reason, actor and value | **Applied** by Truth (governed corrections), the S1 rule, the strict Validator (`human_override`), D-4 admission and financial composition |

**Findings.**
- The schema has **one** correction record, whose `action_type` is only `add` or `correct`. There is no "authority override" row.
- Authority (which document governs) is a separate, existing mechanism: Document precedence (`set_authority_status`: superseded, active, archived, and the governing relationships).
- So the "Override" button was the factual-correction pathway, and "Correct" was a non-authoritative review. No new pathway or schema change is needed to honor the decision.

## 2. Minimal change (`dbb7394`)

| Action (after) | Contract | Change |
|---|---|---|
| **Confirm value** (Confirm missing when nothing was extracted) | `facts/review` (`confirmed` / `missing_confirmed`) | Label only |
| **Needs Review** | `facts/review` (`needs_followup`) | None |
| **Correct value** (Add value when nothing was extracted) | The existing `facts/override` mutation (`correct` / `add`): source binding, tenant and project checks, request id, alias supersede, audit | Now opens the correction editor that "Override" opened. The review-correction editor ("Save corrected review") is removed from the UI; the review API is unchanged. |
| Correct from selected text / marked region | Same mutation, then anchor capture | Labels only ("Manual text/region override" before) |
| **Override authority** | No fact write. Explains that authority is set in Document precedence and links there (`?activeTab=documents#project-documents`). | New info panel. The link is threaded from `DocumentDetailExperience` through the workspace. |

**Correction editor** (`components/document-intelligence/FactEvidencePanel.tsx`):
- The value is selected on focus, so clicking into a pre-filled amount and typing replaces it.
- Amounts must be well formed: grouping commas correct and at most two decimals. `$410,000410000`, `4,10,000`, `410000.555` and `41O000` are refused with "Enter one amount, such as 410000 or $410,000.00".
- A normalized preview: "Will record $410,000.00 (extracted: $410,000)."
- A value 10 times or more away from the extracted value requires an explicit confirmation checkbox before Save is enabled.
- Ceiling facts show: "It becomes the project ceiling only while this document governs it: an applicable governing amendment's ceiling still takes precedence. After saving, revalidate and check Contract Ceiling in Project Truth."
- The reason stays optional, matching the existing mutation contract; its placeholder now asks what in the source supports the value.

**Legacy reviews** (`lib/documentIntelligenceViewModel.ts`). A `corrected` review on a contract-ceiling fact, with no active correction, keeps the machine value as the display. Its status reads "Review note (not applied)" and the panel says the review is not applied, with a pointer to Correct value. Invoice and other reviews are unchanged, because the Validator honors those.

## 3. Before and after

| Behavior | Before | After |
|---|---|---|
| Operator presses Correct on a held contract's ceiling | Review saved, page shows "human corrected"; run still held; Truth unchanged | A source-bound correction is saved; revalidation admits the document (D-4); Truth, the Validator and the audit all reflect it |
| Click into a pre-filled $410,000 and type 410000 | `410000410000` saved silently | The field is replaced; a misgrouped value is refused; a ≥10× value needs confirmation |
| Old ceiling review of $900,000 on a verified contract | "Human value $900,000, human corrected" | Extracted $833,640, human value Unavailable, "Review note (not applied)" plus an explanation |
| "Override" | The same correction write under an authority-sounding name | Override authority explains Document precedence and writes nothing |

## 4. Canonical consistency

Correct value now uses the unchanged `facts/override` route, so the route-level and integrated evidence for that route applies directly. New behavior was proven in the browser and in unit tests.

| # | Case | Evidence | Result |
|---|---|---|---|
| 1 | Correct value on a governing contract | Browser, e8: row `nte_amount 410000`, active, bound to the current source. Revalidation completed; Truth $410,000 Resolved; strict Validator NTE 410000 `human_override`; Approved. Also harness e1/e2/e4/b10. | PASS |
| 2 | Correct value on a governing amendment | Harness e7 (amendment correction admitted, `human_override` 833,640) and a3 | PASS (route evidence) |
| 3 | Correct value on a non-governing base contract | Harness o1, first two checks: a base correction does not override an applicable amendment (owner decision D-1). The editor states this precedence. | PASS by design (route evidence) |
| 4 | Override authority with operator context | UI routes to Document precedence (browser: link and text). Precedence actions are proven by harness b05/b06/b12 and c1–c3. | PASS |
| 5 | Stale source | Browser, e8: the earlier correction bound to another source was **not** shown as the human value. Harness e8 holds on it. | PASS |
| 6 | Conflicting active corrections | Harness b11/e3 fail closed. The route supersedes both ceiling keys, so the UI cannot create a conflict. | PASS |
| 7 | Replacement correction | Browser, e8: the new correction superseded the old row (`is_active` false, kept in history). PostgREST correction-route stage 13/13 (earlier gates). | PASS |
| 8 | Malformed monetary input | Unit (7 forms) and browser: `$410,000410000` refused, Save disabled | PASS |
| 9 | Large value difference | Unit and browser: 900 vs $833,640 shows the confirmation, Save disabled until ticked | PASS |
| 10 | Audit and provenance | Browser, e8: `override_applied` with reason, field `nte_amount`, value and actor. The document page shows "Current correction" with the reason; history keeps 2 changes. Harness Scenario B audit. | PASS |

No UI now presents a review as the effective ceiling. A document-level correction is labelled as being on "this document", with the governing caveat. Project Truth remains the place that shows the effective project ceiling.

## 5. Operator provenance

Each correction row carries the actor, reason, optional source wording, `reviewed_source_sha256`, `request_id` and supersede chain, exactly as before. Correct value only changes which button reaches this path. The document's review history is preserved, and legacy reviews remain visible in history.

## 6. Browser verification

Real app (`next dev`) against the disposable local Supabase stack from R-7 (`C:/Dev/eightforge-r7-stack`, restarted with its data; all 208 migrations). The "observed" lines are rendered DOM; values are from the database and the real strict loader.
- **b01 (verified contract, legacy $900,000 review).** Buttons read Confirm value / Needs Review / Correct value / Override authority, with the explanation line. The fact shows extracted $833,640, human value Unavailable, "Review note (not applied)" and the note. Override authority shows the Document precedence explanation and link. In Correct value: pre-fill 833640; typing "900" replaced it; preview "$900.00"; ≥10× confirmation; Save disabled; malformed input refused. Cancelled with nothing saved.
- **e8 (held, unbound correction).** Correct value with reason saved the row in §4 (1, 5, 7, 10). Revalidation completed. The project shows Contract Ceiling $410,000 Resolved, Validated, Approved, and "Validation not current" is absent. Screenshot `evidence/r9-e8-truth-410000.jpg`.

## 7. Regression results (on `dbb7394`)

| Gate | Result |
|---|---|
| `npx tsc --noEmit` (8 GB heap; a dev server's `.next/types` were present) | PASS |
| `npm run build` | PASS, 69/69 (`evidence/build-dbb7394.log`) |
| Focused plus architecture, serial: architecture, document-intelligence, approval, view model, operator admission, project intelligence, ceiling hold, Ask | 76 files, 912 passed, 4 failed: exactly the 4 inherited architecture failures |
| New tests | `FactEvidencePanel.r9.test.tsx` 7/7; view-model R-9 2/2 |

## 8. Remaining limitations

1. **Legacy corrected reviews on non-ceiling contract fields** (dates, contractor) still feed the Validator as `human_review` facts, while governed Truth reads only source-bound corrections. No UI path creates such a review any more, but existing rows are not migrated. This is recorded as backlog R-10: a census, plus a decision whether to convert or ignore them.
2. The fact display still uses the older term "overridden" for the mapping status of a correction. This is cosmetic.
3. The reason stays optional, matching the existing mutation contract.
4. Browser coverage is a dev build, admin role only. The text- and region-capture correction flows were not exercised in the browser.
5. Case 2 (amendment) and case 3 (non-governing base) rely on the integrated harness for the same route rather than a new browser run.

## 9. R-10 census (2026-11-29, follow-up)

- **Script.** `scripts/sql/census-v1-legacy-contract-reviews.sql`, inside `BEGIN READ ONLY … ROLLBACK`; it creates nothing.
  - It mirrors the Validator: current-source reviews first, then the latest per (document, field); a review is counted when it is `corrected` or valued `confirmed`, the field is not a ceiling key, and the document is live.
  - A counted review is shadowed when an active, current-source correction exists on the same field.
  - Sections: (1) all valued reviews; (2) counted vs shadowed by field; (3) the adjudication list of counted, unshadowed reviews; (4) totals.
- **Consumers.** Confirmed by search: the Validator and Ask's generic retrieval read reviews; no governed Truth module does.
- **Local result (R-7 stack, seeded from harness data).** 0 counted reviews. The only valued reviews are the 3 contract-ceiling reviews created during R-7, which are excluded by design. Evidence: `C:/Dev/eightforge-r7-stack/evidence/r10/census-r7-stack.txt`.
- **Positive control** (`evidence/r10/census-positive-control.sql`, one transaction, rolled back; 0 control rows remain afterwards).
  - A corrected `executed_date` on the current source was counted and listed.
  - A review bound to another source was not counted.
  - A review shadowed by an active correction was counted as shadowed.
  - A `needs_followup` review with no value was ignored.
- **Not run.** Production. That is the owner's read-only step, the same as the S1 ceiling-correction census (R-2).
