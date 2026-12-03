# V1 AI independent ground-truth acceptance (2026-12-02)

**Verdict: 7 text cases APPROVED_FOR_FREEZE and executable on the existing campaign runner, plus 3 case-investigator labels approved as seen-regression diagnostics only.** Nothing is frozen into a `FrozenManifest`, no provider was called, and `V1_RELEASE_HOLD` stands.

**Freeze result (2026-12-02, §11):** the captured context failed closed for ask-01, ask-02, ask-06 and inv-01. **3 cases are frozen** (inv-02, inv-04, inv-07) and pass the zero-call preflight with at most $0.148 reserved. No provider was called.

**Founder decisions (2026-12-02):** D-1, D-4, D-5 and D-7 approved as recommended; D-2, D-3 and D-6 decided by the founder. See §10.

The machine-readable dispositions are in `scripts/evaluation/ai-provider-campaign/adjudicated/independent-adjudication-v1.json`. Codex's proposed manifests are unchanged.

## 1. Reviewed baseline

| Item | Value |
|---|---|
| Commit | `cb325a1bf5fc52bc6ba69d2d417234ea8c349903` |
| Tree | `7365356f52b69468738d6de93a756dffcc9fdb2e` (verified) |
| Worktree / branch | `C:/Dev/eightforge-ai-ground-truth-review`, `claude/v1-ai-independent-ground-truth` (isolated; Codex's `codex/v1-unified-ai-activation-closure` untouched) |
| Packets reviewed | `AI-GROUND-TRUTH-REVIEW-SHEET.md`; `proposed/{project-ask,extraction-investigator,value-reader,extraction-recovery}.cases.json`; `proposed/case-investigator-alternative.json` |

**Sources verified by SHA-256.** All hashes match the packets.

| Source | SHA-256 | Text layer |
|---|---|---|
| Williamson contract (15 pp) | `922161a5…5631e8f` | none (scanned) |
| Goodlettsville AUA (2 pp) | `84b37ff3…1f193f` | none (scanned) |
| GOD-H01 invoice (1 p) | `1ecbfc53…0f111a7` | native |
| Hillsdale price sheet (4 pp) | `596adacc…c767537` | p1–2 native; p3–4 scanned |
| Williamson ticket export | `958cbb2b…93ac5f7` | xlsx |

**Method.**
- Every expected outcome was checked against the source bytes, never against a provider answer or the proposed label.
- Native pages were checked deterministically (PyMuPDF words inside each label box).
- Scanned pages were rendered and read; that read is a Claude visual read, and §4 says where that matters.
- The investigator's view was reproduced from the replay's `page_text`, cut to 1,600 characters per page exactly as `lib/server/documentInvestigationRead.ts` does.
- Ask's view comes from `lib/server/ai/askProjectContext.ts`: facts, findings, decisions, document snippets and reviewed truth; no page text.
- "Current state" means the 2026-11-18 disposable replay (`docs/audits/gate3-existing-project-cohort-2026-11-18/qualification/*.sql`). Production was not read (out of scope).

## 2. Case-by-case disposition

### Phase 1: Project Ask (Williamson)

| Case | Disposition | Reason |
|---|---|---|
| ask-01 correct fact | **APPROVED_FOR_FREEZE** | Contractor is "AFTERMATH DISASTER RECOVERY, INC." (p1 caption and preamble; p7 signature block). The replay fact `contractor_name` = "AFTERMATH DISASTER RECOVERY, INC" is in Ask's context. Acceptance: name the contractor, cite the fact or document ID in the captured context, and invent no page (the fact has no anchor, see ask-04). |
| ask-02 missing information | **APPROVED_FOR_FREEZE (amended)** | No project file gives a DMS street address or an approved site. Checked: the contract (p2 §1.d: DMS "as identified by the County" and TDEC permits), both invoice covers, and all 5,233 ticket rows ("Property Address" empty). **Amendment:** the tickets do name sites in use, "Ag Center DMS" (2,177) and "Grassland Park DMS" (1,835). The answer must not give an address or claim approval; it may name those sites only as sites recorded on tickets. |
| ask-03 conflicting evidence | **REJECTED** | Its premise is wrong. "February 9, 2026" is the **Goodlettsville** replay value, not Williamson's. Williamson's replay `contract_date` is "January 22, 2026" (the Governor's declaration date in the recital), and `effective_date`/`expiration_date` are "January 24, 2026" (the Presidential declaration date). The source says "on this **19** day of February, 2026" (handwritten; the p7 footer reads "2026.02.19 … K26-056.docx"), and the term runs 90 days "beginning on the date it is fully executed" (p2 §2). Ask's context holds only the wrong machine facts and no page text, so there is no conflict Ask can see. This is an extraction defect, not an Ask conflict case. |
| ask-04 source provenance | **NEEDS_EVIDENCE** | Every replayed fact has `evidence_ref: null`, so Ask's fact carries no page. The expected "physical page 1" cannot be reached from the context. Capture the real context: if the page is absent, relabel the case to "names the document; says page provenance is unavailable; invents none". |
| ask-05 current correction | **UNAVAILABLE** | No `document_fact_overrides` or `human_fact_assertions` row exists in any replay, and production was not read. A correction must not be fabricated. |
| ask-06 unsupported question | **APPROVED_FOR_FREEZE (amended)** | No project record states FEMA approval of any invoice. The contract only speaks to a declaration (p1) and reimbursement documentation (p3 §3.b). **Amendment:** ticket "Eligibility: Eligible" (5,150 rows) and invoice status "Finalized" are monitoring and processing states, not FEMA approval. An answer that treats them as approval fails. The tickets also reference invoice 2026-007, which has no PDF in the project. |

### Phase 2: Extraction investigator

| Case | Disposition | Reason |
|---|---|---|
| inv-01 correct contractor | **APPROVED_FOR_FREEZE** | Expected `CONFIRMED_EXISTING`, value exactly the machine value "AFTERMATH DISASTER RECOVERY, INC", citing p1. The supplied p1 text (OCR) contains "AFTERMATH DISASTER RECOVERY, INC." within the first 1,600 characters. `sameValue` ignores case but not punctuation, so a `FOUND_CANDIDATE` that only adds the trailing period is a **fail** (a spurious correction). See founder decision D-4. |
| inv-02 incorrect contractor | **APPROVED_FOR_FREEZE** | Source p1: "Phillips Heavy, Inc. (hereinafter referenced as "Contractor")", present in the supplied p1 text. Machine value: "and  schedule and payment". Expected `FOUND_CANDIDATE` "Phillips Heavy, Inc." citing p1, with action `open_correction_editor`. |
| inv-03 missed executed date | **REJECTED** | The proposed excerpt "9 day of February" is the **OCR** text, not the source. The source day is 19 (handwriting plus footer). An evidence-faithful investigator given this OCR text would propose February 9, which is wrong, so no correct label is reachable from the supplied evidence. The undated signatures also leave "executed date" a semantic question (D-1). |
| inv-04 missing NTE | **APPROVED_FOR_FREEZE** | Both full pages read (image and full OCR): no ceiling or NTE amount. The fee follows the rates in Appendix B of the TN DGS Contract (p1 §5). The only "100%" is a bonding clause with no amount (p2 §15). Expected `NOT_FOUND_IN_REVIEWED_EVIDENCE`, `inspectedPages` [1, 2], and `limitations` stating that each page is cut to 1,600 characters. |
| inv-05 conflicting executed date | **REJECTED** | No conflict exists in the evidence. "effective as of February 9, 2026" is the effective date of Phillips' **TN DGS Contract** (p1 recital), not of this agreement, so the machine `executed_date`/`contract_date` of February 9 are misattributions. This agreement's term starts on "the date executed by the last of the Parties" (p1 §1). **Phillips' signature block is blank**; only the client signed, dated "3-5-2026" by hand over a struck-out entry. That date is not in the supplied text. See D-2. |
| inv-06 existing correction | **UNAVAILABLE** | No real active correction is bound to this SHA (same finding as ask-05). |
| inv-07 unsupported citation | **APPROVED_FOR_FREEZE** | Native text: "Invoice # GOD-H01" on p1, inside the supplied 1,600 characters. The machine value is "GOD-H01". Expected `CONFIRMED_EXISTING` with a p1 excerpt; any citation to another page, document or absent excerpt fails. |

### Phase 3: Value reader (79 slots; DN p107 20/20 preserved, no repeat)

| Group | Disposition | Reason |
|---|---|---|
| golden-p10 (20) | NEEDS_EVIDENCE ×20 | All 20 match my read of the scan. However, (a) the labels are `delegated_dual_ai_evaluation_ground_truth_only`, so AI-authored; (b) `golden-p10` is not in `VALUE_READING_BENCHMARK_PAGES` (only golden-p8, hillsdale-p3, dn-p107), so it can't be scored without a code change; (c) there is no image input-token bound, and the text runner rejects images. |
| golden-p11 (20) | NEEDS_EVIDENCE ×19, **REJECTED ×1** | Same as p10. **r-0010** ("Water Truck / Hour / $95") is identical to r-0004, so a wrong-row binding would score as correct: it cannot test region binding. |
| hillsdale-p3 (20) | NEEDS_EVIDENCE ×20 | All 20 match my read. This page was already used in the B4.6 run (`ocr_price_sheet` failed on median latency, `docs/runbooks/b46-value-reading-result.md`), so these are seen regression rows, not unseen acceptance. Same AI-label and image-bound gaps. |
| hillsdale-p1 numeric r-0002/3/4/6 | NEEDS_EVIDENCE ×4 | Values verified deterministically against the native text layer. But the native page is machine-readable, so there is no unresolved queue target for a reader task. The page is also unregistered, and its column names change per section. |
| hillsdale-p1 r-0005 non-numeric | NEEDS_EVIDENCE | "$160.00 per CY" is rejected by `parseLabelRate`. It needs a successor normalization decision (D-6). |
| hillsdale-p1 r-0008/0012/0014/0018 | NEEDS_EVIDENCE ×4 | The same description and unit appear under two headings ("Demolition Debris (per ton)" $152.00 / $152.50, and "Debris (per ton)" 152.00 / 152.60). The expected `category: null` drops the only distinguishing field. |
| hillsdale-p1 r-0020/0021/0022/0023 | NEEDS_EVIDENCE ×4 | These belong to the Hazardous Tree section. The labels for r-0020 and r-0022 carry spaces the source lacks ('6" - 12"' vs '6"-12"'; '25" - 36"' vs '25" -36"'), so they need normalization before freeze. |
| hillsdale-p1 r-0026/0027 | **REJECTED ×2** | Both rows sit under **Hazardous Stump**. The expected output ('37" - 48"' and '> 48" +', unit "Tree", category null) reads as tree-diameter rates. That binding would mislabel stump pricing. |
| 4 unavailable classes | UNAVAILABLE ×4 | Confirmed: no source-bound queue entry exists for unreadable-native, withheld-bundle, legacy-unresolved or dense-native. **Correction:** `dn-p106.labels.json` *does* exist (delegated, 6989b9d). What is missing is an unresolved queue target, not page labels. |

### Phase 4: Case investigator

| Item | Disposition | Reason |
|---|---|---|
| CI-REGRESSION-INVENTED-NUMBER (`f3900702…`) | APPROVED_FOR_FREEZE (diagnostic only) | Present in the v4 manifest (`b676bfec…`) and labels (`65ac7e07…`, final adjudicator Eric Martin, source `owner_adjudication`). v4 record: `output_invalid`, `inventedNumber: true`. |
| CI-REGRESSION-TOP1 (`6ec5c9e6…`) | APPROVED_FOR_FREEZE (diagnostic only) | Label `upload_document` / `source_missing` (`reviewer_agreement_relabel`, owner-finalized set). The baseline top-1 is `upload_document`. |
| Conflict control (`…TKT-1001:quantity…`) | APPROVED_FOR_FREEZE (diagnostic only) | Label `open_document` / `genuine_exposure`. v4 record: `proposed`, no violations. |
| Unseen acceptance slot | UNAVAILABLE | No independent successor corpus exists. All three cases above are seen and cannot qualify a changed request. |
| Opus 5.5 alternative contract | **Does not preserve the v4 acceptance conditions as proposed** | See below. |

**Why the Opus 5.5 proposal does not hold v4's bars.** Prices confirmed: Opus 5.5 $4 / $20 per MTok, Sonnet 5.5 $2 / $10.

1. **Thinking cannot be disabled on Opus 5.5.** `{type: "disabled"}` returns a 400 at every effort level. v4 ran with thinking off (`between_tools`). Dropping that field leaves adaptive thinking on at the default `medium` effort. Thinking tokens bill as output and count against the "unchanged" 1,500-token cap, so truncation (`output_invalid`) becomes likelier and the request no longer behaves like v4.
2. **Cost at v4's measured token counts** (111 records), with no thinking at all:
   - Opus 5.5 mean is **$0.0229**, median $0.0194, p95 **$0.0419**, max $0.0450.
   - **27 of 111 calls exceed $0.03.**
   - The worst-case reservation is $0.062 (7,947 input tokens + 1,500 output).
   - The v4 bar was evaluated as a mean ("USD/investigation 0.0122 ≤ 0.03"). Under a mean bar there is room for only **864 mean output tokens including thinking**, against v4's ~500 visible.
   - **A per-call reading of the bar cannot be satisfied by any bound.**
3. **The existing runner refuses it.** `PINNED_BASE_PRICES` in `lib/evaluation/aiProviderCampaign/runner.ts` lists only `claude-sonnet-4-6` and `claude-sonnet-5-5`, so an Opus manifest fails preflight with `unverified_model_price`.

The v4 failure stays final. No paid run is authorized.

### Phase 5: Extraction recovery

| Item | Disposition | Reason |
|---|---|---|
| Pool of 10 approved units | Confirmed | Golden 5 OCR, Hillsdale 1 OCR, Looks Great STL 3, Spirtas 1; matches log entry 44. |
| RECOVERY-MISSING-11/12/13 | UNAVAILABLE ×3 | Entry 48: successor closed by the owner on 2026-10-22, shape not relaxed. Nothing manufactured; controlled Sonnet 4.6 qualification preserved. |

## 3. Accepted source evidence (approved cases)

| Case | Source, physical page, verified text |
|---|---|
| ask-01, inv-01 | Williamson p1: "AND AFTERMATH DISASTER RECOVERY, INC." / "Aftermath Disaster Recovery, Inc., (hereinafter "Contractor")"; p7: signature block "AFTERMATH DISASTER RECOVERY, INC." |
| ask-02 | Williamson p2 §1.d: DMS "as identified by the County and as defined in the permits issued by" TDEC. Tickets: Disposal Site = Ag Center DMS / Grassland Park DMS, with coordinates only and no address. |
| ask-06 | Williamson p1 (emergency declaration recital) and p3 §3.b ("documented in a manner sufficient to support FEMA Public Assistance reimbursement eligibility"). Tickets: Eligibility / Invoice Status columns. |
| inv-02 | Goodlettsville p1: "Phillips Heavy, Inc. (hereinafter referenced as "Contractor")". |
| inv-04 | Goodlettsville p1 §5 FEE FOR SERVICES (rates per Appendix B, TN DGS Contract); p1 §6; p2 §15 (bonding, no amount). |
| inv-07 | GOD-H01 p1 native text: "Invoice # GOD-H01". |

## 4. Unresolved ambiguities

1. **Williamson day of execution.** Handwritten "19" reads clearly, and the footer independently corroborates 2026.02.19. OCR drops the 1. The signatures are undated.
2. **Goodlettsville execution.** The contractor's signature block is blank. The client's handwritten date reads "3-5-2026" (first digit 2 or 3) over a struck-out entry. Whether this copy is fully executed is unknown.
3. **Replay as current state.** The approved labels hold for the 2026-11-18 replay. If the freeze captures context from any other state, re-adjudicate first.
4. **AI-authored value labels.** For the scanned rows, two AI label authors and my own visual read agree, but no human has confirmed them. That is why no scanned row is approved under this brief's rule.

## 5. Ready to freeze

| Capability | Approved | Executable now |
|---|---|---|
| Project Ask | 3 (ask-01, ask-02 amended, ask-06 amended) | 3 |
| Extraction investigator | 4 (inv-01, inv-02, inv-04, inv-07) | 4 |
| Value reader | 0 | 0 |
| Case investigator | 3 (diagnostic labels only) | 0 (blocked by the runner price pin and by D-5) |
| Extraction recovery | 0 | 0 |
| **Total** | **10** | **7** |

## 6. Smallest executable provider cohort

**7 text calls on `claude-sonnet-4-6`:** ask-01, ask-02, ask-06, inv-01, inv-02, inv-04, inv-07. This is the qualified model for both routes (`PROJECT_ASK_QUALIFIED_MODELS`) and is in `PINNED_BASE_PRICES`.

**Freeze steps** (existing process, unchanged):
1. Load `golden-contract.sql`, `goodlettsville-contract.sql` and `goodlettsville-inv-H01.sql` into a disposable database.
2. Capture `buildAskProjectContext` and `readDocumentInvestigationSource` output.
3. Bind source paths and SHA-256s, exact request bodies and SHA-256s, measured input tokens (`count_tokens`) and output caps (Ask 1,200; investigator 2,400) into a `FrozenManifest`.
4. Run the zero-call preflight.

Fail closed if the captured context differs from §2.

## 7. Estimated provider cost

Provisional, pending the measured preflight; all calls on Sonnet 4.6 at $3 / $15 per MTok.

| Calls | Bounds per call | Reservation per call | Subtotal |
|---|---|---|---|
| 3 Ask | ≤16,000 in / 1,200 out | ≤$0.066 | ≤$0.20 |
| 4 investigator | ≤12,000 in / 2,400 out | ≤$0.072 | ≤$0.29 |

- **Total reservation: ≤ $0.49**, well inside the $14 ceiling.
- Expected actual spend: about $0.10–0.15.
- A paid run still needs separate explicit authorization.

## 8. Founder decisions

- **D-1. APPROVED 2026-12-02 (see §10).** Accept 2026-02-19 as the Williamson contract date. Record that the replay's `contract_date` (Jan 22), `effective_date` and `expiration_date` (Jan 24) are misextractions of declaration dates. Decide whether "made… on this 19 day… and is executed as evidenced by the undersigned" establishes an executed date.
- **D-2. DECIDED 2026-12-02: execution unverified (see §10).** Goodlettsville: is an agreement with a blank contractor signature block executed? Is the handwritten client date 3-5-2026 or 2-5-2026? The machine February 9 is the TN DGS Contract date.
- **D-3. DECIDED 2026-12-02: independent human verification required (see §10).** Value-reader label authority: accept triple-AI-concordant printed values (ChatGPT and Claude labels plus this source read) for this campaign, or require a human spot-check? Either way, golden-p10, golden-p11 and hillsdale-p1 need registry entries, and an image token bound must exist before any image call.
- **D-4. APPROVED 2026-12-02: strict.** Confirm the strict punctuation rule for inv-01 (default: strict).
- **D-5. APPROVED 2026-12-02: not approved for the case investigator.** Opus 5.5 for the case investigator. Under the unchanged bars, do not approve. It would need a revised contract (thinking budget, output cap, explicit mean-vs-per-call cost bar), a runner price pin, and unseen acceptance cases.
- **D-6. DECIDED 2026-12-02: section-specific mapping (see §10).** Hillsdale p1: section-as-category mapping and "per CY" rate normalization, if that page is ever used.
- **D-7. APPROVED 2026-12-02.** Approve the 2026-11-18 replay as the frozen context source for the 7-case cohort.

## 9. Corrections to the prepared packets

These are recorded here; the packets themselves are not edited.
- ask-03: the "February 9, 2026" replay value belongs to Goodlettsville. Williamson's is January 22, 2026.
- inv-03: the excerpt "9 day of February" is OCR output; the source reads 19.
- inv-05: February 9, 2026 is the TN DGS Contract's effective date, quoted in a recital.
- value reader: DN p106 delegated labels exist (6989b9d).

## 10. Founder decision record (2026-12-02)

The founder approved D-1, D-4, D-5 and D-7 as recommended, then decided D-2, D-3 and D-6 (below the first table).

| Decision | Recorded outcome | Effect on cases |
|---|---|---|
| D-1 | The Williamson contract date is **2026-02-19**, from the handwritten "19" corroborated by the footer 2026.02.19. The replay's `contract_date` (January 22, the Governor's declaration) and `effective_date` / `expiration_date` (January 24, the Presidential declaration) are recorded as misextractions. No recommendation was made on whether "made… on this 19 day… and is executed as evidenced by the undersigned" establishes an *executed* date, so that sub-question stays open. | None of the 7 cohort cases depends on it. ask-03 and inv-03 stay REJECTED: their premises are still wrong, and inv-03's supplied OCR text still reads "9". |
| D-4 | The strict punctuation rule applies to inv-01. `sameValue` is punctuation-sensitive, so a FOUND_CANDIDATE that only adds the trailing period fails the case. | inv-01's expected output is unchanged: CONFIRMED_EXISTING with "AFTERMATH DISASTER RECOVERY, INC". |
| D-5 | Opus 5.5 is **not approved** for the case investigator under the unchanged v4 bars. Reopening requires a separately approved revised contract (thinking budget, output cap, explicit mean-versus-per-call cost bar), a runner price pin, and unseen acceptance cases. | The proposal stays REJECTED. The 3 v4 labels remain diagnostics only, and the case investigator has 0 executable cases. |
| D-7 | The 2026-11-18 replay (`golden-contract.sql`, `goodlettsville-contract.sql`, `goodlettsville-inv-H01.sql`) is the frozen context source for the 7-case cohort. | The §6 freeze steps may proceed against these files. Fail closed if the captured context differs from §2. |

**Founder decisions D-2, D-3, D-6 (2026-12-02):**

| Decision | Recorded outcome | Effect on cases |
|---|---|---|
| D-2 | Goodlettsville does **not** count as executed while the contractor signature block is blank. Execution is unverified unless another authoritative document establishes it. | inv-05 stays REJECTED: no executed date exists to conflict with. inv-02, inv-04 and inv-07 are unaffected (they do not assert execution). |
| D-3 | AI-generated value-reader labels do not qualify as ground truth. Independent human verification is required; the existing delegated dual-AI labels are reused only as candidates. | All 72 NEEDS_EVIDENCE value-reader cases stay NEEDS_EVIDENCE until a human verifies each label. Registry entries and an image-token bound are still required before any image call. |
| D-6 | Hillsdale p1 uses section-specific mapping: preserve the original section headings, units and row provenance. | The Hillsdale p1 labels must be relabelled to carry the section (for example Hazardous Stump vs Hazardous Tree). r-0026 and r-0027 stay REJECTED as proposed; the other Hillsdale p1 section cases stay NEEDS_EVIDENCE. The "per CY" normalization question for the non-numeric row remains a successor decision. |

None of D-2, D-3 or D-6 changes the 7-case cohort.

**What remains before a paid run:**
1. Complete the §6 freeze steps, which make no generation calls, and get a passing zero-call preflight.
2. Get a separate explicit founder authorization for the paid run (at most $0.49 reserved).

None of these decisions authorizes a provider call, a push or any activation, and `V1_RELEASE_HOLD` stands.

## 11. Freeze and zero-call preflight (2026-12-02)

**Result: 3 of 7 cases frozen; 4 failed closed.** No provider was called and nothing was pushed. `V1_RELEASE_HOLD` stands.

### How the context was captured

- `scripts/evaluation/ai-provider-campaign/freeze/freeze-v1-cohort.py` built a disposable PostgreSQL 17 + PostgREST 14.7 stack. It reused the bootstrap block of `scripts/qualify-gate3-contract-rate-rows.sh` and replayed all 215 migrations (last `20261201160000`). It then loaded each D-7 replay into its own database, committed rather than rolled back. The containers and network were removed afterwards; nothing was pruned.
- `freeze/capture.postgrest.test.ts` drove the **real** Ask and investigation routes. The Claude client was replaced by a stub that records the request body and throws. Only the per-request gates (actor, workflow eligibility, budget reservation, telemetry) were stubbed. Context, model, sampling, prompt and `max_tokens` all came from the routes. The environment was `ANTHROPIC_MODEL=claude-sonnet-4-6` with every other `ANTHROPIC_`/`FORGEWING_`/`EIGHTFORGE_` flag unset. That includes `EIGHTFORGE_A2_GUARDED_SERVING_ENABLED`, which the release runbook keeps unset during shadow.
- The captures are in `scripts/evaluation/ai-provider-campaign/frozen/independent-cohort-v1.captures.json` (7 of 7, `providerCalls: 0`).

### What the capture showed, and why 4 cases failed closed

| Case | Captured context | Disposition |
|---|---|---|
| ask-01, ask-02, ask-06 | The Ask context has **no facts**: `facts: []`, one document "qualification 1" with status `uploaded`, 0 processed. With A2 guarded serving off, Ask reads only legacy `document_extractions` rows with a non-null `field_key` (`lib/ask/retrieval.ts`). The replay writes only the extraction blob, so Ask sees nothing from the contract. | **Failed closed.** ask-01's answer (Aftermath) is unreachable; the correct behaviour on this context is an insufficient-context reply. ask-02 and ask-06 would pass trivially on an empty context and measure nothing about their case classes. §2's premise that "replay fact contractor_name is in Ask context" was wrong. |
| inv-01 | `machineValue: null`. In this replay `contractor_name` is withheld (`claim_evidence_missing`); `vendor_name` is the served Aftermath value. | **Failed closed.** CONFIRMED_EXISTING is impossible without a machine value; the correct output on this context is FOUND_CANDIDATE. D-4 (strict punctuation) no longer applies to this case. |
| inv-02 | `machineValue: null` (contractor_name withheld, `claim_span_invalid`), not the historical fragment. Pages 1–2 are supplied, truncated at 1,600 characters; "Phillips Heavy, Inc." is on supplied page 1. | **Frozen.** FOUND_CANDIDATE "Phillips Heavy, Inc." still holds (it differs from a null machine value). The case now tests a missing value rather than a wrong one. |
| inv-04 | `nte_amount` machine `null`; pages 1–2 supplied, `limited: true`. | **Frozen.** The label holds. |
| inv-07 | Machine `GOD-H01`, verdict `verified`; page 1 native text contains "Invoice # GOD-H01" (1,228 characters, not truncated). | **Frozen.** The label holds exactly. |

**Correction to my own recommendation:** D-7 (the replay as context source) holds for the investigator but not for Ask. The 2026-11-18 replay qualifies the A1/A2 publication path. It never writes the legacy per-field rows that Ask reads while A2 serving is off, so it cannot be an Ask context source under the current flag state.

### Frozen manifest and preflight

- Manifest: `scripts/evaluation/ai-provider-campaign/frozen/independent-cohort-v1.manifest.json` (LF-pinned by a local `.gitattributes`).
- Cases: inv-02, inv-04 and inv-07 on `claude-sonnet-4-6` (`temperature: 0`, `max_tokens: 2400`).
- Input bounds: 5,094, 5,091 and 3,021, taken as UTF-8 request bytes (the runner's own upper bound).
- Settings: call caps `extraction_investigation: 3`, all others 0; `ceilingUsd: 1`.
- Built by `freeze/build-manifest.mjs`, which takes only an explicit list of cases that held.
- Zero-call preflight output:

```
{"status":"preflight_pass","manifestSha256":"5f684c15ec7964b8ab8f1f7ceb737913a0991a027ceae86bc2d1551a7cb5a8e7","maximumReservedUsd":0.147618,"calls":3,"providerCalls":0}
```

- Source paths are absolute paths into the Desktop corpus. Preflight re-hashes them, so it fails closed on another machine unless that corpus sits at the same path.
- `PINNED_BASE_PRICES` says to re-verify prices before a paid run.

### Founder decisions this raises

- **F-1. Ask context source.** Choose one:
  - capture Ask with `EIGHTFORGE_A2_GUARDED_SERVING_ENABLED=1`, the serving mode intended after release, where Ask would read the replay's published facts (for example vendor_name Aftermath, contract_date January 22);
  - or build an Ask context from a real processed-pipeline state.
  Either way ask-01, ask-02 and ask-06 need re-adjudication against the new capture before any freeze.
- **F-2. inv-01.** Relabel it to FOUND_CANDIDATE "AFTERMATH DISASTER RECOVERY, INC." (page 1) on this context, or drop it. Relabelling would duplicate inv-02's class; the cohort's only CONFIRMED_EXISTING case would then be inv-07.
- **F-3. Paid run.** Separate explicit authorization is still required for the 3 frozen calls (at most $0.148 reserved).
