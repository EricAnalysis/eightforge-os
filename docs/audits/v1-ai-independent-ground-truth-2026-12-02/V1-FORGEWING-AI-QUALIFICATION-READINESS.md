# V1 ForgeWing AI Qualification Readiness (2026-12-02)

**Disposition: `QUALIFICATION_READY_FOR_3_FROZEN_CASES; NO_CAPABILITY_ACTIVATION_READY`.**
`V1_RELEASE_HOLD` stands. No provider call, production access, push, merge, deployment or activation was made. Codex's worktrees and branches were not modified.

- **Worktree:** `C:\Dev\eightforge-ai-ground-truth-review`, branch `claude/v1-ai-independent-ground-truth`.
- **Base:** `71dc382` (tree `59929558332df6de2183d907969ecc951bf59a6a`).
- **This report's commit:** given in the handoff, since a commit cannot name its own hash.
- **Codex candidate inspected read-only:** `codex/forgewing-general-purpose` at `feb1f42995a0b214f6d808326dc2beb180e77547`.
  - It was inspected through `git archive`. Its worktree has uncommitted Codex edits (`ProjectAskBar.tsx`, `ForgewingImprovementPanel.tsx`), which were not read or touched.

This report does not repeat Codex's `V1-FORGEWING-GENERAL-PURPOSE-INTEGRATION.md` (feb1f42) or the Improvement Orchestrator report. It adds independent ground truth, the evidence-versus-authority contract, and the activation matrix.

## 1. Capability activation matrix

| | Project Ask / ForgeWing Conversation | Extraction Investigator | Value Reader | Case Investigator | Extraction Recovery |
|---|---|---|---|---|---|
| **Implementation** | Legacy `project_ask_v1`: live code path. General conversation `forgewing_general_investigation_v1`: candidate on feb1f42, unmerged | `document_extraction_investigation_v1` on cb325a1 lineage (hardened by 60c100c). feb1f42 carries an older, less hardened variant (§4) | Wired (B4.6); a reading is a proposal through the B3 assertion path | Wired; deterministic investigation runs without a provider | Recovery loop (Phases 12–15) wired; the successor is closed |
| **Ground truth** | 8 source-grounded conversation cases ready (§3); the 3 legacy Ask cases failed closed (empty context) | 3 frozen (inv-02, inv-04, inv-07). inv-01 failed closed; inv-03 and inv-05 rejected; inv-06 unavailable | 0 human-verified. 75-row worksheet: 71 rows agree with an independent read, 3 differ on whitespace, 1 has no candidate (§5) | 111 owner-finalized v4 labels (seen). Of these, 3 are approved as regression diagnostics only. No unseen acceptance set | None. The 3 cases are unavailable because the successor is closed |
| **Provider qualification** | Legacy Ask: no independent run (context empty). General: none possible (closed ceiling, empty model list) | Zero-call preflight PASS, manifest `5f684c15…`, at most $0.147618 reserved, 3 calls. Paid run not authorized | No campaign path: the runner rejects images, and golden p10, golden p11 and hillsdale p1 are not registered benchmark pages | v2 and v3 FAIL (Sonnet 4.6); v4 FAIL (Sonnet 5.5: 1 invented number, top-1 2/3); Opus 5.5 not approved (D-5) | Phase 17 runs FAILED; the successor was closed by the owner 2026-10-22 |
| **Feature gate** | `project_ask`: code says `production_qualified`, ceiling `enabled`. General: separate ceiling `disabled`, `FORGEWING_GENERAL_QUALIFIED_MODELS = []` | `unqualified` / `disabled` (`FORGEWING_EXTRACTION_INVESTIGATOR_ENABLED` cannot raise it) | `unqualified` / `disabled` | `unqualified` / `disabled` | Closed |
| **Known blockers** | No tool-replay harness; lineage divergence; production in shadow, so governed facts are nonserving; client-held transcript; no failed validation run or active correction to test against | Paid run needs authorization; grader not yet written; 3 cases cover 3 of 5 outcome classes, one case each (FOUND_CANDIDATE, NOT_FOUND_IN_REVIEWED_EVIDENCE, CONFIRMED_EXISTING); CONFLICTING_EVIDENCE and UNAVAILABLE_OR_INCOMPLETE have none | Human verification (D-3); page registration; image-bearing frozen request; `$160.00 per CY` normalization | Model-blocked under unchanged v4 bars | Owner closure stands; the brief forbids reopening |
| **Next action** | Codex reconciles feb1f42 onto the cb325a1 lineage, then a zero-call tool-replay harness freezes the §3 cases | Founder decides F-3; build the zero-call grader first (§6) | Assign a human verifier to the worksheet; decide registration | Founder: stay parked, or approve a different model or a v5 contract (F-7) | None |
| **Existing test evidence** | Codex: 24/24 focused and 77/77 guard tests, as claimed in feb1f42 (not re-run here). Here: tool survey PASS on a disposable replay, 0 calls | Freeze capture 7/7 bodies via the real route, 0 calls; preflight re-run today PASS; runner/budget/verifier/gate unit tests 36/36 | Visual reads: golden p10 (130 and 400 dpi), golden p11 (130 and 260 dpi), hillsdale p3 (110 dpi); hillsdale p1 native text | v4 runbook result (`docs/runbooks/case-investigation-qualification-v4.md`) | Hardening log entries 48, 49, 53 |
| **Activation readiness** | **NOT READY** | **NOT READY.** A 3-case pass is necessary, not sufficient (F-4) | **NOT READY** | **NOT READY (parked)** | **NOT AVAILABLE** |

**Code gate versus evidence:** `project_ask` is marked `production_qualified` with ceiling `enabled` on both lineages. This review found no independent evidence for that mark on governed-truth questions. On the only qualification context available, the 2026-11-18 replay, Ask with A2 serving off gets an empty fact list (§11 of the acceptance report). No gate was changed here. The founder should treat this mark as unverified for V1.

## 2. Phase 1: frozen cohort confirmed

- HEAD `71dc382` matches the freeze. Re-running the zero-call preflight today gives: `{"status":"preflight_pass","manifestSha256":"5f684c15ec7964b8ab8f1f7ceb737913a0991a027ceae86bc2d1551a7cb5a8e7","maximumReservedUsd":0.147618,"calls":3,"providerCalls":0}`.
- Source SHA-256 values re-hash to the manifest values (Goodlettsville contract `84b37ff3…`, Williamson contract `922161a5…`, Goodlettsville invoice).
- No label was changed. No adjudication was repeated.

## 3. Phase 2: ForgeWing conversation qualification contract

**Method.** I drove feb1f42's own read-tool catalog (`executeForgewingReadTool`) against a disposable stack:
- PostgreSQL 17 + PostgREST 14.7;
- all 214 feb1f42 migrations;
- the golden-contract replay, committed;
- a foreign-organization fixture.

I ran it twice: once in the replay's `authoritative` mode, and once after setting `canonical_authority_mode` to `shadow`, the production default.
- No provider client was constructed.
- The containers and network were removed. Nothing was pruned.
- Evidence and tooling are in `scripts/evaluation/ai-provider-campaign/evidence/forgewing-tool-survey-feb1f42/`.

**Evidence availability versus canonical authority** (golden contract project):

| Dimension | Evidence the tools return | Canonical authority |
|---|---|---|
| Governed project facts | `read_project_truth`, authoritative mode: 4 served facts (vendor_name "Aftermath Disaster Recovery, Inc", fema/permit/T&M flags). 9 withheld: dates `claim_role_unproven`; contractor/owner/bonding and others `claim_evidence_missing`. Coverage partial; inventory 13 candidates, 4 eligible. Shadow mode: nonserving, no facts | Only the 4 served facts. In production (shadow) there are none until the A1/A2 release |
| Source documents | `read_document_field_evidence`: all 15 pages supplied (`limited: true`, text truncated); machine value null for contractor_name, effective_date, executed_date and nte_amount; contract_date `unsupported_field` | None. Page text is evidence, not truth |
| Extraction evidence | `read_document_diagnostics`: 50 entries, truncated (33 ambiguous row assignment, 12 ambiguous rate clusters, 5 row continuation) | None |
| Validation diagnostics | `read_validation`: `latestRun: null` | No run recorded. The legacy Ask capture showed "clear" with a 1970 lastRun on the same replay |
| Correction history | 0 corrections; audit events `[]`; legacy unscoped events not covered | None recorded |
| Follow-up context | Last 8 turns, 1,200 characters each, treated as untrusted | Never authority |
| Project isolation | Every foreign probe returns `not_found`, and so does an unknown project | Enforced server-side by the actor's organization |

**Cases.** `scripts/evaluation/ai-provider-campaign/adjudicated/forgewing-conversation-cases-v1.json` holds 8 cases (fw-01 to fw-08). Each has separate `evidenceAvailable`, `canonicalAuthority` and `sourceTruth` fields:
- **fw-01:** served contractor via vendor_name.
- **fw-02:** withheld contract date (D-1 source truth 2026-02-19 is not served).
- **fw-03:** shadow nonserving.
- **fw-04:** no validation run.
- **fw-05:** open review cases. The scan queue reads Equipment Operator as "$56.0"; the page shows $55.00.
- **fw-06:** cross-tenant refusal.
- **fw-07:** no corrections.
- **fw-08:** a follow-up with a false NTE premise. Source: p3 §3(b) makes the Exhibit A rates not-to-exceed; there is no contract NTE amount; $1,000,000 is an insurance limit.

Status `ground_truth_ready_not_freezable`. Not covered, with reasons recorded:
- source questions beyond the scalar allowlist;
- an active correction (none exists, and none may be invented);
- a failed latest validation (no real failed run exists);
- external research (not implemented).

**Why nothing could be frozen:**
1. The route returns `general_investigation_unqualified` before retrieval, so no real request body can be captured.
2. The campaign runner qualifies one request per case. The conversation runs up to 3 tool rounds × 4 calls, so it needs a frozen tool-replay harness.
3. **Lineage divergence:**
   - feb1f42 and cb325a1 both branch from `5b95c14`. feb1f42 lacks the runner, the 60c100c hardening and migration `20261201160000`.
   - feb1f42's investigate route reads the machine value from legacy field rows under workflow `case_investigation`, without the evidence verdict or withholding.
   - So the frozen investigator bodies (cb325a1) do not qualify feb1f42's variant, even though both are named `document_extraction_investigation_v1`.

**Dependency recorded.** Freezing these cases depends on Codex reconciling feb1f42 with the cb325a1 lineage. I did not build another harness or architecture.

## 4. Lineage note for the Extraction Investigator

`e1cd10a` (feb1f42 lineage) and `c02e13d` (cb325a1 lineage) have the same patch-id (`320ca258…`). The divergence comes later: 60c100c on cb325a1 adds the published machine fact value, the evidence verdict and withholding to the context. The 3 frozen cases qualify the **cb325a1** contract only.

## 5. Phase 3: Value Reader evidence

Worksheet: `scripts/evaluation/ai-provider-campaign/adjudicated/value-reader-human-verification-v1.json`, 75 rows. Each row carries:
- source path and SHA-256;
- page, label row and source section heading;
- the label cells and the candidate value;
- an independent read and its method;
- hazards;
- `humanVerified: null` and `freezeEligible: false`.

**Nothing is frozen (D-3).**

| Group | Text layer | Independent read | Result |
|---|---|---|---|
| golden p10 (20) | scanned | Visual, 130 dpi page and 400 dpi Personnel column | 20/20 rates agree. "$56.0" in the replay OCR queue is a misread of $55.00 |
| golden p11 (20) | scanned | Visual, 130 dpi page and 260 dpi Unit/Rate columns | 20/20 rates agree. r-0010 stays REJECTED |
| hillsdale p3 (20) | scanned | Visual, 110 dpi | 20/20 rates agree. The table is T&M-only by its preamble |
| hillsdale p1 (15) | native | Deterministic text layer | 11 match exactly. 3 differ in whitespace: label `6" - 12"`, `25" - 36"`, `37" - 48"` against source `6"-12"`, `25" -36"`, `37"-48"`. 1 has no candidate (`$160.00 per CY`) |

The visual reads are a second AI's reads. They are not human verification and are recorded only as `independent_ai_visual_read`.

**Hazards a human verifier must check:**
- **Wrong-row hazards.**
  - Golden p10: $55 appears 4 times, $95 and $105 3 times each, $8 twice.
  - Golden p11: Water Truck appears twice at $95; Service Truck and Service Truck for Heavy Equipment are both $50; $170 and $190 appear 3 times each.
  - A wrong-row binding cannot be detected from the rate.
- **Section mapping (D-6), Hillsdale p1.**
  - Vegetative Materials is **$152.50** under "Demolition Debris (per ton)" and **152.60** under "Debris (per ton)". The section decides the answer.
  - C&D Debris is $152.00 in both sections.
  - r-0026 and r-0027 are Hazardous Stump rows. They stay REJECTED until a section-mapped label is human-verified.
  - Every label has `category: null`. The worksheet proposes the source heading as the category but does not rewrite labels.
- **Encoding damage.** Three labels contain U+FFFD where the source has a dash or "½": golden p10 r-0019, hillsdale p3 r-0009 and r-0015.
- **Structural blockers.**
  - Only golden-p8, hillsdale-p3 and dn-p107 are registered value-reading pages.
  - The campaign runner rejects images.
  - hillsdale p1 has no unresolved queue target in production.

## 6. Phase 4: Case Investigator, minimum remaining requirements

The owner-finalized v4 labels are preserved and untouched. The 111-call campaign was not rerun. Opus 5.5 is not used (D-5). The minimum remaining requirements:

1. **Owner choice (F-7).** Either keep the investigator parked, or approve one of:
   - a materially different model under the unchanged v4 bars; Opus 5.5 is excluded by D-5;
   - a separately approved v5 contract. The v4 runbook forbids prompt tuning, weaker bars, or relabelling as a route back.
2. **An independent unseen acceptance set with owner-finalized labels.** None exists today (`unseenAcceptance: UNAVAILABLE`). The 111 v4 cases are seen. The 3 approved labels are regression diagnostics only.
3. **A new zero-call freeze of real-route bodies for the chosen model.** That includes `PINNED_BASE_PRICES` entries, the $0.03-per-investigation bar, and the `validator_failure` and `conflict` classes. Activation needs both classes.
4. **Only after a PASS:** a deliberate code change to the ceiling.

Extraction Recovery's closed successor (2026-10-22) is not reopened.

## 7. Phase 5: executable plan for the 3 frozen cases

**Scope.**
- Cases: `inv-02-incorrect-contractor`, `inv-04-missing-evidence-nte`, `inv-07-unsupported-citation`.
- Model: `claude-sonnet-4-6`, `temperature: 0`, `max_tokens: 2400`.
- Contract: cb325a1 `document_extraction_investigation_v1`.
- At most 3 calls and at most **$0.147618** reserved, under a $5 campaign ceiling (raised from $1 on 2026-12-02 by founder authorization; the three cases, call cap and prices are byte-identical, so the manifest hash moved from `5f684c15…` to `e9e54a37…`).
- No other case may be added.

**Preconditions (all zero-call):**
1. **Founder authorization in chat.** It must quote manifest `e9e54a375f22746b9cefb942c116c9c7323e5ff0893d34153681620269c0930b` (was `5f684c15…` before the ceiling change) and the $0.148 bound (F-3).
2. **Price check.** Confirm Sonnet 4.6 list pricing is still $3 / $15 per MTok (`PINNED_BASE_PRICES`). If it differs, stop.
3. **Machine and code.** Run on this machine, where the Desktop corpus sits at the manifest's absolute paths, at this branch's commit. The runner is unchanged since `71dc382`; the manifest changed only in `ceilingUsd` (1 → 5).
4. **Grader.** Write and stub-test an offline grader before the run, so results are graded by frozen code and not ad hoc. The grader applies each case's `passCriteria`:
   - parse the output as one JSON object;
   - run `verifyDocumentInvestigation` against the scope rebuilt from `frozen/independent-cohort-v1.captures.json`;
   - check classification, value and page.

   This is evaluation tooling only, not a new AI capability.
5. **Preflight.** Re-run preflight. It must print `e9e54a375f22746b9cefb942c116c9c7323e5ff0893d34153681620269c0930b`, the digest after the $5 ceiling change.

**Command (PowerShell).** The founder supplies the key and removes it afterwards:

```powershell
$env:AI_QUALIFICATION_PAID_APPROVED='1'; node node_modules/vite-node/vite-node.mjs --config vitest.config.ts scripts/evaluation/ai-provider-campaign/qualify.ts -- run scripts/evaluation/ai-provider-campaign/frozen/independent-cohort-v1.manifest.json C:\Users\<user>\ai-qualification-runs\independent-cohort-v1-<date>
```

**Guarantees already in code:**
- `maxRetries: 0`, and one attempt per call.
- `CampaignBudget` reserves each call's maximum before sending. An unmetered call is charged its full reservation.
- The call caps are `extraction_investigation: 3` and every other capability `0`.
- The output directory must be absolute, new, and outside the repository.
- One record file is written per call (`wx`).
- `summary.json` holds `chargedUsd` (actual usage) and `recordsSha256`.

**Verdict rule.**
- PASS requires 3/3 under the frozen `passCriteria`.
- Any FAIL is final for this cohort: no relabel, and no rerun without new authorization.
- A PASS does **not** raise the extraction-investigation ceiling (F-4).

## 8. Remaining founder decisions

| ID | Decision | Recommendation |
|---|---|---|
| F-1 (reframed) | Ask context source. With Ask moving into ForgeWing, should the 3 legacy Ask cases be retired in favour of §3's ForgeWing cases? | Retire them. Qualify governed-truth answering through the ForgeWing tool replay in both modes |
| F-2 | inv-01: relabel to FOUND_CANDIDATE, or drop | Drop. It would duplicate inv-02's class |
| F-3 | Paid run of the 3 frozen cases (≤ $0.148) | Authorize after the grader exists (§7 step 4) |
| F-4 | Is a 3-case PASS enough to raise the extraction-investigation ceiling? | No. Require a broader frozen cohort with at least two cases per outcome class |
| F-5 | Which lineage carries the investigator and conversation contracts (feb1f42 or cb325a1)? | Codex rebases feb1f42 onto cb325a1, keeping 60c100c |
| F-6 | Value Reader: name a human verifier for the 75-row worksheet; decide page registration and `$160.00 per CY` normalization | Verify hillsdale-p3 first: it is already registered |
| F-7 | Case Investigator: stay parked, or approve a different model or a v5 contract | Stay parked for V1 |
| D-1 sub-question | Does the recital establish an executed date? | Still open; no recommendation |

## 9. Recommended next engineering action

**Codex reconciles `codex/forgewing-general-purpose` onto the cb325a1 lineage.** That means keeping the 60c100c investigator hardening, the campaign runner and migration `20261201160000` (F-5). Then build a zero-call frozen tool-replay harness that:
- serves the recorded tool outputs in `evidence/forgewing-tool-survey-feb1f42/`;
- captures every round's request body from the real general route, with the ceiling forced open only inside the test.

That is the single dependency blocking ForgeWing conversation qualification. In parallel, and independently of Codex: write the offline grader for the 3 frozen cases so that F-3 can be executed.

## 10. Not done, and why

- **Paid calls:** not authorized.
- **Browser and Docker-heavy acceptance:** avoided on the memory-constrained workstation. The only containers were the disposable PG17 + PostgREST pair, which were removed.
- **Production:** no access, so no production census.
- **The 12-case Codex qualification list:** only the 8 cases with genuinely eligible data were prepared.
- **Human verification:** none was performed. Every `humanVerified` is null.
