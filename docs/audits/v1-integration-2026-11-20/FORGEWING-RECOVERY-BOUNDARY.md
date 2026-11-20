# Forgewing V1 recovery boundary — offline evaluation (2026-11-20)

**Disposition:** `EVALUATED_OFFLINE_LIVE_RECOVERY_BLOCKED`. No provider call was made, and no Forgewing switch, entitlement, data policy or budget was changed. No recovered value was written anywhere.

## Why recovery was not executed live

A Forgewing recovery run is a provider call. Under `docs/runbooks/forgewing-production-env.md` it needs all of the following:

- the master switch;
- the workflow switch;
- a code-level qualification ceiling;
- a qualified model;
- an organization entitlement row;
- an approved `text_excerpts` data-policy row;
- a non-zero durable daily cap;
- `ANTHROPIC_API_KEY`.

Running it on Neenah would send real project documents to a provider and would activate a path that is not qualified for this use. Both are stop conditions in the V1 brief. The safe evaluation below uses only deterministic, local evidence.

## Existing capabilities (code at this candidate)

| Capability | Where | State |
|---|---|---|
| Recovery V2 (proposal → persistence → review → confirmation) | `lib/server/forgewingRecovery*`, `lib/server/effectiveRecoveryConfirmations.ts`, migrations Phase 12–15 | Built. Gated off by default. Phase 12 re-entry rule: a confirmation narrows an abstention and never overwrites. |
| Value reading v1–v3 | `lib/forgewing/runtime/valueReadingClient*.ts` | Built, gated. |
| Relationship proposals plus human review | `lib/server/relationshipProposals.ts`, `forgewing_relationship_proposals`, `record_forgewing_relationship_proposal_review` | Built. Proposals come from validator findings (`SOURCES_REFERENCED_AMENDMENT_MISSING`). |
| Region-bound human fact assertions | `scripts/sql/verify-region-bound-human-fact-assertions.sql` | Built. This is the operator path for a value that has no located machine proof. |
| Case Investigation | `lib/forgewing/runtime/caseInvestigationClient.ts` | Parked (v4 failed qualification on 2026-11-01). |
| Phase 17 continuation | `scripts/evaluation/phase17/*` | Qualification-blocked (successor closed, #276). |

## Missing capabilities for a V1 recovery evaluation

1. **No provider-free recovery diagnostic exists.** Forgewing recovery is defined only as a model call. There is no deterministic "why is this field missing" classifier that runs without a provider. The table below was produced by hand from local evidence.
2. **Cross-source corroboration is not a recovery input.** The workbook's transaction rates corroborate the contract's OCR-degraded rates exactly, but no path offers that corroboration to an operator as a recovery candidate.
3. **No email-to-proposal path.** The `email_observations_v1` amendment observation is not turned into a relationship proposal. A new proposal kind is out of the EML V1 boundary (Phase A audit §10).

## Neenah (WI26001): unresolved items, classified

| Item | Observed outcome | Class | Evidence |
|---|---|---|---|
| Contract rate schedule (Exhibit A, page 18) | `rate_table` empty; 0 rate-row candidates | **Extraction failure** (OCR-degraded scan) | The page is OCR text: "1A] 0.0-10.0 Miles One Way CY 57.95", "S885", "51095". `$` is read as `5`/`S`. |
| Contract NTE | $150,000 verified (`verified_scoped`) | Verified | A located `decimal` proof that replays under the hardened SQL. |
| Contract dates (effective, expiration) | `claim_role_unproven` | **Correctly withheld** | D1: positional dates prove no role. |
| `contract_date` | `claim_date_invalid` | **Correctly withheld** | D1 calendar check. |
| Owner and contractor names | `claim_role_unproven` | **Correctly withheld** | D1 role binding. |
| `vendor_name` | `claim_span_invalid` | **Evidence verification failure** | The OCR span does not replay. |
| Insurance requirements | `claim_obligation_unproven` | **Correctly withheld** | No obligation verifier exists. |
| `termination_clause` | `claim_evidence_missing` | **Unclassified** (needs a human read) | No candidate span was produced, so extraction failure and true absence cannot be told apart offline. |
| Governing ceiling after the email | Email observation only, not governing | **Missing source document** | The forwarder says "something more formal" will follow. No executed amendment or change order has been uploaded. |
| Invoice amount due (10/10) | `amount_due_not_explicit` | **Correctly withheld** | The amount due is a copied total (founder rule 2026-11-17). |
| Invoice period, vendor and status (most) | `claim_label_not_found` | **Extraction / label-binding failure** | The invoice cover layout has no label-bound span. |
| Invoice `client_name` (10/10) | `claim_value_differs_from_label` | **Semantic interpretation failure** | The extracted value disagrees with its label. |
| `line_item_count` (10/10) | `claim_derived_value_unsupported` | **Correctly withheld** | A derived count has no transform. |

### Recovered-candidate evidence (deterministic, not promoted)

The workbook's `Extended Cost / Transaction Quantity` per rate code reproduces exact unit rates:

| Rate code | Description (workbook) | Rate | Contract OCR text |
|---|---|---:|---|
| 1A | CLIN 01A load/haul vegetative, ROW to DMS, 0–10 mi | 528,706.80 / 66,504 = **7.95** | "CY 57.95" |
| 2A | CLIN 05 operate TDMS | 215,210.45 / 148,421 = **1.45** | — |
| 2B | CLIN 06 reduce by grind/chip | 593,684.00 / 148,421 = **4.00** | — |
| 3C | CLIN 10C haul reduced mulch, TDMS to FDS, 20.01–30 mi | 324,304.00 / 40,538 = **8.00** | — |
| 3T | Tip fee, FDS mulch | 141,883.00 / 40,538 = **3.50** | — |
| 124A | CLIN 24 inspection tower | 1,500.00 / 1 = **1,500** | — |

A recovery candidate such as "1A = $7.95" is well supported: the workbook rate is exact, and the OCR `57.95` is a `$`→`5` confusion. It still **cannot be promoted by machine**:

- A2 verifies only a located span that replays, and "57.95" is not 7.95.
- The billed rate is evidence of what was invoiced, not of what the contract allows.

The only route is the existing operator path: a region-bound human fact assertion on page 18 with its own audit record.

## Rates against the V1 brief

| Measure | Value |
|---|---|
| Recovered candidates promoted to canonical | **0** |
| False promotions | **0** (no write path was exercised) |
| False-positive rate of a live recovery | **Not measurable here.** No model run; Phase 17's last qualification failed. |
| Operator review required | For every recovered value and for every email-evidenced term |

## V1 limitations

- Recovery stays a model-gated capability, with no provider-free diagnostic.
- Scanned-exhibit rates (Neenah) need OCR improvement or operator assertion.
- Email observations are reviewable but not yet linked to the proposal queue.
