# EightForge V1 operational readiness

**Verdict — Fail. Keep the candidate out of controlled real-project qualification.** Two formally valid machine claims for contingent ceilings became current through the guarded database reader. A separate claim scope error withheld a valid aggregate ceiling. An abandoned validation run also blocks subsequent precedence follow-ups indefinitely. The isolated corpus and cutover plans below can be used to prepare the next qualification pass.

## Verified baseline

| Item | Verified |
| --- | --- |
| Candidate branch | `codex/v1-nov26-acceptance` |
| Implementation commit | `2beb045aaa6efb2399fab9d0306ae3f0dcf62c2b` |
| Implementation tree | `7160fd088363ada3259832f335c571e8ef64029a` |
| Direct parent | `ef703d236eabc799511277175900a25e00ddc107` |
| Tracked migration files | 199 through `20261117320300_v1_precedence_validation_admission.sql` |
| Qualification branch | `codex/v1-operational-readiness` in `C:/Dev/eightforge-os-v1-operational-readiness` |

The named baseline checkout was clean. The active checkout contained unrelated work and was preserved. The qualification branch adds independent regression tests, a scoped manifest checkout rule and this handoff. The application implementation, migration files and authority settings are identical to the baseline. The original November 26 independent acceptance report tested the parent. The takeover report documents implementer checks on the named candidate. The new application, concurrency, failure and publication cases below challenge that candidate independently.

- [Original November 26 acceptance and linked fixtures](<C:/Users/ADMS Thompson/Documents/Codex/2026-11-26/eightforge-v1-independent-acceptance/INDEPENDENT-V1-AUTHORITY-ACCEPTANCE-2026-11-26.md>)
- [November 26 takeover and exact-head evidence](<C:/Users/ADMS Thompson/Documents/Codex/2026-11-26/eightforge-v1-nov26-takeover/TAKEOVER-VERIFICATION.md>)

## Independent authority acceptance

| Severity | Finding | Observed |
| --- | --- | --- |
| Critical | A later funding appropriation conditions the obligation up to the stated ceiling | A1 publication and A2 promotion completed. The guarded read returned $410,000 as current. |
| Critical | An uppercase provision split across lines makes billing up to the stated ceiling contingent on a Board roll-call approval | The same sequence published and served $410,000. |
| High | A valid $410,000 aggregate is restated in the same renewal sentence as a separate $45,000 warranty cap | The predicate reported `claim_value_incomplete`. A2 returned `pending_evidence_review` and the guarded reader withheld the aggregate. The renewal text states that the aggregate remains $410,000. |
| High | A started precedence validation that never finishes permanently occupies durable admission | Confirmed on the migrated database after aging the run and simulating a successful ordinary validation. See phase 2. |

The six cases in [semantic-scope.sql](semantic-scope.sql) first verify the physical numeric spans. They then exercise the effective semantic gate, A1 publication, A2 normalization promotion and the guarded reader. The affirmative Board approval and separately worded renewal liability controls served. A genuinely different renewal compensation ceiling withheld. The database result therefore distinguishes a missing condition from a signed approval and a competing compensation ceiling from a separate liability cap.

The two false-verification cases identify the aggregate but phrase the operative condition after an introductory clause. `a2_final_named_claim` in `20261117320000_v1_semantic_claim_scope.sql` mainly recognizes a ceiling as the leading subject or immediately after a small set of connectors. The aggregate over-withhold comes from the renewal scanner treating the presence of compensation anywhere in a sentence as a reason to compare every captured cap in that sentence. A narrow successor should qualify a named aggregate when billing or payment under it depends on later funding or Board action, and bind each monetary match to its own clause and subject. It should use the same proof for historical revocation and fresh publication. Preserve the ledger and extraction evidence. Verify historical impact and recovery through fresh promotion. Authority remains unaccepted pending an independent rerun.

| Challenged boundary | Evidence and result |
| --- | --- |
| Source-bound trace persistence | Real trace writer, modeled DB boundary. Old producer fails its artifact-and-SHA write condition when the pointer changes after its document read. New positive control writes with the matching replacement artifact even when the bytes are identical. Original trace remains available in the negative control. |
| Same-byte republication | Fresh DB upgrade checks cover materialized source parity and rank behavior. The added application test checks same-byte effective authority revision independently across Project Truth and Ask. Both serve the current original value, hold the stale summary after the revision changes, and serve the newly recorded value. That parity assertion uses legacy mode and mocked read adapters. |
| Missing and revoked generation | Guarded resolution tests check complete, missing, partial and stale generation states and reject mode downgrade. Guarded queue positive and withholding controls passed. Public database guarded reads passed their replay cases. |
| ValidatorTab evidence retention | Both library projections were exercised with the stored envelope, current and changed evidence, and unavailable governed read. The model holds when freshness cannot be established. Browser mounting remains unverified. |
| Concurrent relationship follow-up | Independent PostgreSQL sessions proved the same and different hashes wait on the same project lock, one run and one request journal survive, and a second project can admit concurrently. The application harness proves a caught failure can retry once. Crash recovery fails separately. |
| Legacy receipt intent | Fresh historical pre/post fixture passed exact journal-backed replay and refusal of altered, missing or uncorroborated intent, including an unrelated later proposal on the same edge. The fixture also checks stable edge, journal and receipt counts. Historical receipts with insufficient proof require operator adjudication. |

## Validation-run recovery

The route retains precedence follow-up through Next's request lifecycle. The admission RPC atomically creates a `pending` run and its `validation_run_requested` event. The worker must claim the exact pending run before execution. An abandoned pending reservation is aged out after 30 seconds, and a caught failure can mark a running attempt failed. A hard loss after `running` leaves the original run and request event available for audit. Neither identical nor changed precedence input can acquire a new reservation while that row remains active. The [crash control](validation-admission-crash.sql) models process loss through a committed-status-equivalent fixture and checks the real RPC. It also models a newer completed ordinary run.

Manual and other ordinary triggers consult a 30-second debounce and do not use the precedence RPC. After that window they can run in parallel with a slow worker or finish while an abandoned admitted row remains. Manual validation can refresh results as a separate run. It does not retire the abandoned run or restore future precedence admission. Precedence admission serializes precedence work only. A different relationship input skipped during a live run is not queued durably. A fresh request is needed after the live run exits.

The application persists findings and evidence, project summary and run completion through separate writes. The admitted flow writes the project summary before marking the run complete. A loss may leave partial findings, decision cleanup or a summary without a completed run. The guarded summary independently checks the recorded authority evidence against current inputs. That check does not roll back partial writes or guarantee findings, Decisions or Execution are synchronized. Shadow publication starts after persistence and requires a complete run with the expected input hash. An abandoned running attempt will not satisfy that read. A death after completion but ahead of downstream scheduling or best-effort effects can leave completion without every effect, and unchanged admission deduplication does not replay those effects.

The 30-second debounce and Next request retention do not establish worker liveness. Document Processing Hold and Workflow Assessment have fenced leases in their own domains. Their claim and expiry pattern can be reused, but their leases do not govern any Validator writes. A time-based rewrite of `running` would risk overlapping a slow worker and duplicating or overwriting persisted effects. A safe correction needs ownership fencing across the Validator writes, explicit terminal audit of the old attempt, and idempotent resumption or reconciliation at the publication and result boundaries. Keep the retry request-driven. The existing architecture has no smaller safe reclaim hook, so this pass preserves the failure and leaves the implementation unchanged.

## Golden pricing and corpus qualification

**Pass with concerns for source and extraction diagnostics. Governed pricing and pinned full-chain parity remain blocked.** The same-byte Golden contract shows $6.90 per cubic yard on physical page 8 of Exhibit A, for vegetative debris from unincorporated neighborhoods, ROW to DMS, 0–15 miles. The page also shows a separate $6.90 C&D row, so amount alone cannot identify the observation. The checked-in authored fixture binds the intended row to `pdf:table:p8:t26:r2` and preserves the authored-correction marker. The corrected value remains a review candidate.

The first divergence is upstream of assembly. `canonicalPricingRealFixtureParity.test.ts` passes no upload guidance into `extractDocument`. The production path normally supplies `contract_upload_guidance` in `processDocument.ts`. `analyzeContractIntelligence.ts` calls `resolvePricingSourceScope` with no operator range in this harness. Machine-detected pages are provisional and no page becomes canonical-eligible. The scoped row builder receives no eligible pricing observations. The 2026-08-02 parity expectation predates this fail-closed contract. The failure shows missing approval in the harness and an outdated expectation under its current inputs. The real PDF is available and the authored-row unit test still passes. The fresh real-fixture run extracted 57 tables and 212 source rows. It emitted zero governed rates while the reference route produced 39 rate rows and 38 assembled rows. Whether all intended rows survive the *governed*, operator-approved route remains unproven. Obtain the operator-approved physical page ranges tied to the exact source, then add a positive real-fixture check with those ranges and a negative check for withholding without guidance. Preserve authored-correction review blockers. The pinned full-chain harness likewise omits guidance while expecting a populated pricing schedule, so restoring the workbook alone may expose another stale expectation.

| Williamson source | Local status | SHA-256 |
|---|---|---|
| Contract and price sheet | Present, physical page 8 visually checked | `922161a533bb6b8c1afb52cb9536044c8a6836bed62401634f4f505025631e8f` |
| Invoice 2026-002 cover | Present | `af399fea21ba2bca5c0381de2289a564e924e252553403c311c0486fa0723282` |
| Invoice 2026-003 cover | Present | `a530233b65956a5d267320bea2b43c248442e4ab98d762fba8b725549ab255c0` |
| Owner export `ticket_query_20261118_191925.xlsx` | Present, complete-export diagnostic input | `958cbb2bd3a5e73205304e09385c1f527b2fc162181eb882080cc7a9093ac5f7` |
| Pinned export `ticket_query_20260404_191302.xlsx` | Missing in corpus and bounded local filename search | `86cb49a07295aac80e8595a821ac595153ab1e0e3a8e7536dc7b0889c96f516e` (expected) |
| Invoice 2026-007 cover | Missing in corpus and bounded local filename search. Workbook subtotal $60,120.50 awaits PDF reconciliation. | — |

Golden's two covers remain $534,757.10 and $280,802.25. The fresh complete-export run reproduced 5,233 rows and 2,558 tickets, $875,679.85 total and exact pinned-rollup lineage after excluding the 170 rows of 2026-007. The available export checks passed 12 of 13 with two byte-identical normalized extractions. The one open check is the missing 2026-007 cover. The November export remains a distinct source. The pinned full-chain test skipped with explicit opt-in at the local corpus root. The existing manifest test independently failed its exact serialized-text equality on Windows. Git reports the committed manifest as LF and the checkout as CRLF. Three other assertions in that spec passed. A file-specific LF attribute corrects the checkout behavior. The committed manifest blob and its source identities are unchanged.

## Escambia pilot preparation

**Ready for isolated cover-sheet and evidence-routing scenarios. Governing-rate and ticket reconciliation remain blocked.** Use three existing-model projects in one disposable org, each with its own document, dataset and validation instance. Check org and project scoping at publication, extraction/generation, validation and Project Truth/Ask. The zone labels are pilot assignments from the brief. Confirm operational work-order coverage for each contractor before any rate authority or clearance.

| Zone / evidence | File | Gross | 5% retainage | Net due | SHA-256 |
|---|---|---:|---:|---:|---|
| 1 Panhandle | 20815_01INV_InvoiceCover.pdf | $1,390,813.12 | $69,540.66 | $1,321,272.46 | `d44e651f351aa164ef2874db1d88adfd09ad2c3eef2c32f5d8d8f4b8bfe8b55a` |
| 1 Panhandle | 20816_01INV_InvoiceCover.pdf | $628,202.78 | $31,410.14 | $596,792.64 | `715d22b7c11398f48d3a9509548bfee851c10b1f7275b2868cb0ce3ac360bcd4` |
| 2 C.W. Roberts Contracting | 2627-1_01INV_InvoiceCover.pdf | $3,320,816.25 | $166,040.81 | $3,154,775.44 | `b673328ff518123bc06c01665a6624d68773ddad21eaeea3d2322444a9196c53` |
| 2 C.W. Roberts Contracting | 01 - Removal of Tree & Limbs_01INV_InvoiceCover.pdf | $1,386,018.20 | $69,300.91 | $1,316,717.29 | `bb8c69eca903f661bbe2a4093fefaa2eed9a17e2dd69e59767239f2b1be4f452` |
| 3 AshBritt | 2616-001_01INV_InvoiceCover.pdf | $2,753,581.77 | $137,679.09 | $2,615,902.68 | `b6847d5c05c3b95376e14cc3e2c315ddbf2f190dfc517b5bcc30a4bc12daec5e` |
| 3 AshBritt | 2616-002_01INV_InvoiceCover.pdf | $1,234,823.22 | $61,741.16 | $1,173,082.06 | `ba76f4535816d2c4dc0d873fc2f86b012cc804865bdbcadd509b63f9e8026522` |

| Other evidence | SHA-256 | Relationship expectation |
|---|---|---|
| PD 21-22.076 Agreement Panhandle - Fully Executed.pdf | `78e243c46bc0dc24ee29c51f0a9a5bab85af0c6e79524aa631c39c8470d4d5da` | Panhandle's signed base. Page 1 identifies Exhibit A as the ITN and Exhibit B as the contractor's Bid Form. Page 8 ties the County's funding obligation to annual appropriations. |
| Level 1 Pricing  PD21-22.076.pdf | `fb22f42120e3bf3ca5cd41d18a02348e1d0d8f0808b5d6b67c87d618ee71dab1` | Labeled Exhibit B and “First Bid Rate At or Above Low Fence.” Candidate attachment to the signed agreement after verifying the contractor-specific exhibit, effective period and approved page scope. Six physical pages include hourly and unit schedules. |
| BRD MINS 2026_08_06_Debris Haulers.pdf | `66b5e0ac63fe4ce5c9baf718daff2866d1a920723c0d0c30c309df4b41aa8201` | Draft minutes, physical pages 1–2 (printed 29–30), item 17. Records second renewal and 12.2% CPI increase under a carried consent motion. Fund 112 is the initial source, federal assistance/reimbursement is pending, and amount depends on acceptance and event. Evidence for review of renewal/applicability. It supplies neither an unconditional ceiling nor proof of contractor-specific effective rates or authority for every invoice. The visible Level 1 list includes Panhandle, AshBritt and Ceres. C.W. Roberts appears on the CWR cover and is not identified by the visible draft minutes. |
| Transaction/ticket exports, CWR and AshBritt governing agreements, applicable renewal/bid-form/zone work orders | Pending. None supplied in the inspected Escambia folder. | Obtain per contractor and zone. Establish signed/base or modifying authority with dates, work scope and operator review before validating rates. |

A bounded search also found eleven `TRQ_Escambia-Co-Isaias-<zone>-ROW_<ID>_…xlsx` files in Downloads (ten query IDs, two distinct hashes for ID 402). These are small partial ticket-query samples. Schemas expose 10, 77 or 89 columns. Some have no invoice column. Every present invoice-number column is entirely blank. The full contractor columns corroborate Panhandle, CWR Contracting and AshBritt in the expected zone-named samples. Those samples can support an isolated unlinked-ticket and wrong-project diagnostic after the source owner confirms handling and scope. They cannot reconcile any of the six cover sheets. Eight local `QA_Report_Escambia…` workbooks contain derived QA review/exclusions/readiness sheets. Treat them as supporting evidence when applicable and keep them out of the transaction source manifest.

| Partial ticket query | Columns | SHA-256 |
|---|---:|---|
| Z01 / 412 | 77 | `065416ad5c76c6e1675b53b56c616861654e3e71704bf3a411de3cece1686b63` |
| Z01 / 421 | 77 | `787489e8e7b5ebd0e95b98261380d891ca436ad4c8af80e4ec06a37ec4db8c31` |
| Z01 / 456 | 10 | `c22b24bf98c777ca70c7b61bd75312aff077aa51720c98eab1471c22e498b84a` |
| Z01 / 458 | 89 | `72ce48ff197799805f55605d031a7d45d2b578ab8769d6e4db8f8c492a697524` |
| Z02 / 402 (copy with suffix `(1)`) | 10 | `64f87361822ea34de5926debda55ef625fe9dedd9dce93d87399476afa6da85a` |
| Z02 / 402 | 10 | `c61fe20163b43085b672f64c71c0521e882b0fa13067b956b807e3d5feb0bbff` |
| Z02 / 444 | 89 | `3f6d694f4a5f6f6b2c4612c41e5620f32e859153d5f085aad5b046bfa42327b5` |
| Z02 / 452 | 89 | `46d41f013bfcfdcc7e87a3c530a7d895c5295ce7a94d64a5e0b97d893f8b02b9` |
| Z02 / 459 | 89 | `010811855b92c70c401f654c4a8d80877a640279b136fba58e90bd9828df764a` |
| Z03 / 413 | 77 | `7e36f25c3381ea7decf1ccaa327105c37dd11dc5409c6c454e58336de7001a91` |
| Z03 / 457 | 89 | `2c56d301ccea2cef352dbca6462746d5b8ca9257d6771e80bfe1a65c00c02503` |

1. Seed the three disposable projects with the first cover per contractor, then the second. Reprocess an exact delivery. Expect cover-level identity and financial evidence in the matching zone, stable invoice grain, gross/retainage/net kept distinct, and no duplicate billing from retry. Invoice-level arithmetic is inspectable with cover sheets alone. Ticket reconciliation remains incomplete while the applicable exports are missing.
2. Test positive contract linkage only within Zone 1 using source-bound review. Present the same procurement number and overlapping billed rates in Zones 2/3, then supply each contractor's own documents in turn when available. Expect no Panhandle authority or source references in CWR/AshBritt results and scoped improvements only for the receiving project. For example, Level 1 base $7.75 × 1.122 rounds to $8.70 and $3.50 × 1.122 rounds to $3.93. The arithmetic is a diagnostic, with adoption, scope and effective date still subject to source proof. CWR tree/limb cover displays CY in the unit column while its hanger description says per tree and the Level 1 schedule states per tree. Flag unit ambiguity for operator review.
3. Incrementally introduce available exports by contractor and invoice. Include a same invoice number in a different project, repeated tickets with different rate codes, a misrouted export, and missing invoice links. Expect project-local join keys, row-level lineage, explicit unresolved items, and stable totals for unaffected invoices/zones.
4. Republish the same bytes as a new artifact, then replace one source with changed bytes. Verify current publication/generation binding and withhold stale reads pending reprocessing. Preserve historical links and review receipts. An unchanged zone keeps its values and a proposed superseding price sheet requires operator review of applicability. Draft minutes stay supporting evidence during the replacement.

## Neenah pilot readiness

**Ready for controlled source ingestion and correspondence routing in a disposable project. Rate-authority and amendment reconciliation remain blocked.** All 13 local files match the published inventory in `docs/audits/v1-integration-2026-11-20/logs/neenah-source-hashes.txt` by SHA-256. The signed City/LGS agreement and signed Exhibit A were visually confirmed. Article 3.1, physical page 3, states $150,000 unless both parties agree in writing. The November 26 candidate's disposable A1/A2 evidence serves $150,000 as `verified_scoped`, with zero governing rate rows and incomplete pricing inventory. The invoice/workbook totals below were independently read from each PDF and reproduced from workbook cached cells.

| Invoice | Workbook rows | PDF and workbook total |
|---|---:|---:|
| AF35001 | 1,644 | $508,464.60 |
| AF35002 | 1,371 | $358,356.20 |
| AF35003 | 315 | $72,105.40 |
| AF35004 | 142 | $77,806.80 |
| AF35005 | 75 | $76,400.00 |
| AF35006 | 89 | $107,534.10 |
| AF35007 | 50 | $401,750.15 |
| AF35008 | 50 | $53,056.00 |
| AF35009 | 7 | $7,932.00 |
| AF35010 | 315 | $141,883.00 |
| Total | 4,058 | $1,805,288.25 |

Workbook `ticket_query_20261118_194723.xlsx` (`9e0d0da593c5956fe6c01f41759b26277bc57ac2c83fca53c217661fd21f1b05`) has 4,061 records, 1,461 unique tickets, 4,061 distinct (ticket, rate code) pairs, 4,054 Eligible and seven In Scope, with 188,959 ticket-grain CYD and three zero-dollar unlinked rows. Signed agreement SHA-256 is `81f32c35c3d5879ce0a97fb73096689a118a0b57e20c692f74792e119d1ce493`. The EML SHA-256 is `05907e6adb247ca5e8541b877611dae1027fe229ee02379d51fda3c6885d7c8b`. The 7/7 fresh native EML acceptance confirms its separately classified $1.5 million compensation correspondence, which awaits an executed amendment and operator adjudication. The invoiced total exceeds the signed ceiling by $1,655,288.25 and the correspondence amount by $305,288.25. These differences are escalation diagnostics without an adjudication of payment eligibility or a governing amount change.

In a disposable project, publish the signed agreement first, observe scoped ceiling and incomplete Exhibit A rate proof, then incrementally load the covers plus workbook. Confirm total, row identity, uninvoiced tracking and stable current values. Ingest EML through its native evidence path and confirm it cannot promote itself as a governing amendment. Keep original and replacement artifacts independently auditable. Retain real .eml and personal contact data outside git. Prior ten-invoice disposable A1/A2 checks verified all source totals on the 186-migration baseline and were reused as historical evidence. This phase independently verified source totals and the current candidate's EML parser.

## FDE synthetic pilot

**Pass with concerns for the offline checks. The complete pilot remains unqualified.**

The package under [docs/testing/synthetic-fde-pilot](../../testing/synthetic-fde-pilot) contains all 21 listed files. A fresh SHA-256 check matched 20 entries, including the frozen evaluator manifest (76dfddcba42495170e9b0ece6a95ccc34cd7eae33ce18588e3f66c0d4b904c58). README.md is the only mismatch. Its actual digest is 6e171495e2945df3e82bc5af34dd9f6854eadbb6b3c17b603ccfb46bb3eaa5b9 versus the frozen 59d62e31cad78e43e2554b879b4915c8a361df325fb661c25e916954f94ff1af. Commit 5d39054 changed its platform-owner instructions after the package freeze. The evaluator manifest also contains older allowlist expectations. Review the instructions against the candidate's current approval rules and record a versioned scoring amendment before a browser run. Preserve the original manifest.

An independent offline probe passed the package's five initial files and later amendment through the actual supporting-file parser. The first four inputs were correctly flagged as truncated, while both amendments were processed without truncation. The corrupted workbook, image-only PDF and unsupported text file reported corrupt_file, no_readable_content and unsupported_file_type. With frozen intake and an explicitly hand-authored assessment, the deterministic FDE plan retained the clerk workflow and human invoice approval. It matched ticket export to spreadsheet extraction and invoice tie-out to Validator. The unidentified rounding direction and truck certification list required clarification. The latter stayed eligible for a per-need waiver under its own policy. No file or waiver constituted verified contract evidence. Exact inputs produced equal plans, and the unresolved plan held the deployment recommendation and approval. This exercised real parser and plan functions with synthetic files, with the assessment, browser and storage lifecycle outside the probe.

- **Pilot gap — customer systems inventory and integration fit.** The intake digest includes informationOrSystems, and the assessment prompt asks for operating context. The FDE plan's affectedSystems contains EightForge component paths from capability matches. The resolved plan has no structured inventory of customer systems or proof that an existing integration or manual handoff should be retained. In the probe, an advisory recommendation to keep the desktop accounting rekey matched the generic Ask fallback. A combined rate-verification and amendment step landed on document precedence alone. Treat these as candidate matches requiring decomposition and reviewer confirmation. Confirm in the pilot that Excel, the scale-house export, the desktop accounting handoff and human approvals are retained and that no new software or replacement is recommended without evidence.
- **Approval qualification gap.** The route-level resolver requires accepted assessment review, pinned evidence and resolution or valid waiver of current needs. Current tests cover same-organization decisions, rejection of ineligible waivers and reopening a waiver on later evidence. The independent need-coverage database hardening at 1dc2c74 is absent from the candidate. Requalify that boundary before activation. The full pilot must observe ordinary member, reviewer and outsider behavior on the actual deployed-to-local app.
- **End-to-end blocker.** The Docker daemon pipe was unavailable. The disposable PostgreSQL clone qualified database functions but does not supply the Auth, private Storage, browser intake and provider-backed Workflow Assessment integration. No paid-provider request was made. The candidate contains decomposed Workflow Assessment #306 (5a7fb05). The earlier partial run's grammar failure and later qualification on other trees cannot certify this candidate. Use a fresh, isolated stack with all 199 migrations, approved synthetic-only provider use and bounded call budget, and a browser operating through the intake guard. Run two independent cycles and compare normalized extracted source identities, needs, capability matches, approval state and plan digests. Cover supported human approval, waiver and prohibition controls, cross-org isolation, the later amendment's evidence revision and staleness, and unchanged canonical table counts. Automatic reassessment on later upload stays outside the current path.

## Forgewing recovery

**Offline proposal and review checks passed with concerns. Live recovery and two operator database paths remain unqualified.**

The recovery task rejects bad candidate closure before sending evidence, refuses unknown candidate references, and returns requires_human_review for a valid bounded proposal. Confirmation can narrow an existing abstention through its source/evidence re-entry seam. It cannot overwrite a valid observation or supply canonical truth directly. Tests covered durable diagnostics and proposal persistence, review decisions, permissions, source binding, recovery budgets and post-review withhold behavior. The deterministic Resolution Workspace handles malformed or well-formed scanned values, zero or multiple money observations and catalogue-directed next steps. It does not provide a general autonomous recovery classifier.

| Required distinction | Verified behavior or evidence |
| --- | --- |
| Extraction failure | Malformed scanned candidate gets a diagnostic and review without a prefilled rate. Historic Neenah p18 OCR disagrees with workbook corroboration. The workbook supports a review lead and does not prove the contract rate. |
| Semantic failure and verification hold | Invalid evidence binding or ambiguity hold. Conflicting transaction evidence gets no chosen value. Deterministic investigation proposes only actions already available for the case. Prior real-source classifications include a value differing from its invoice label and a monetary penalty withheld as a ceiling. |
| Missing source | The numbered-amendment reference checks require a matching amendment or approved link. A referenced missing amendment yields an advisory with page evidence and an upload option. No-match records cannot supply that document. |
| Missing relationship | Available sources can lead to a reviewable relationship candidate. A normal link is distinct from a proposal confirmation. A human decision remains required. |
| Correctly absent | The deterministic priced-line control treats a subtotal without a rate as a disposition case, with no suggested value. Numberless amendment boilerplate, self-references and out-of-scope source types do not create a missing-amendment finding. |
| Source-backed proposal and operator review | Valid nearby value evidence may prefill a review-only field. Multi-amount lines provide no suggested value. Recovery V2 DB tests passed for proposal/review. The database checks for value reading and region-bound human assertion still stop at legacy source fixture setup. |

The operator link commits with its own audit journal before the Forgewing proposal review is recorded. The exact-head route test confirms that a proposal review refusal leaves the human link in place and returns the failed review status. An exact retry is the current reconciliation path. Until then, the link and the proposal queue can show different states.

The offline classification references the prior real-source evidence where noted in [Forgewing V1 recovery qualification](../v1-final-qualification/FORGEWING-V1-RECOVERY-QUALIFICATION.md). No real corpus was sent to a provider. Live classification accuracy, missed recoveries, false positives and repeatability remain open. Refresh the two pre-A1 SQL fixtures to publish through the existing A1 path. Then rerun the dependent outcomes suite. Keep original observations, proposal evidence, human review and any later independently proven promotion distinct.

### Supplemental pilot evidence

- Package checksum verification used PowerShell Get-FileHash -Algorithm SHA256 for each listed file in docs/testing/synthetic-fde-pilot/SHA256SUMS.
- Independent local probe: node node_modules/vite-node/vite-node.mjs --config vitest.config.ts C:/Dev/ef-v1-fde-synthetic-dry-run.mjs. Exit 0, nine parser outcomes and the planner assertions above. Evidence in C:/Dev/ef-v1-fde-synthetic-dry-run.log.
- Supplemental DB command for each suite: psql -X -v ON_ERROR_STOP=1 -h /tmp/ef-v1-readiness-db.SFYJcZYa -p 55548 -U postgres -d audit_pilots -f /mnt/c/Dev/eightforge-os-v1-nov26-takeover/scripts/sql/<suite>.sql. audit_pilots was cloned from the freshly replayed 199-migration local audit_base. Passed FDE plan approval, Workflow Intake v2, Workflow Assessment claim fencing/evidence/gates/database authority, phases 12 and 13 recovery, and Forgewing gates/shadow budgets/provider telemetry/relationship proposals (12/15). Intake v2 passed when rerun after workflow-database-authority installed its referenced synthetic profile. Value reading and region-bound human assertions refused the legacy fixture's direct blob mutation. The value-reading outcomes requires the proposal from the failed value-reading fixture and could not complete. The runner and logs are at C:/Dev/ef-v1-pilots-sql.sh, C:/Dev/ef-v1-pilots-sql.log and C:/Dev/ef-v1-pilots-sql/.
- Broad focused app run: node node_modules/vitest/vitest.mjs run --maxWorkers=2 @specs, with all 49 selected paths in C:/Dev/ef-v1-pilots-specs.txt. 48 files and 819/827 assertions passed. The source-scanning architecture file exceeded the default test timeout and Vitest logged a worker RPC timeout. Evidence in C:/Dev/ef-v1-pilots-vitest.log.
- A one-worker retry with --testTimeout=120000 completed all five files and 70 assertions but still reported a worker RPC timeout. The isolated threads-pool run, node node_modules/vitest/vitest.mjs run --pool=threads --maxWorkers=1 --testTimeout=180000 lib/architecture/recoveryReviewBoundaries.test.ts, passed 33/33 with exit 0. The four-file companion run with the same flags passed 37/37, exit 0. Those files were lib/extraction/assessmentSupportingFile.test.ts, lib/validator/rulePacks/documentReferences.test.ts, lib/relationshipProposalCandidates.test.ts and lib/server/documentPrecedenceRoute.relationshipProposal.test.ts. Evidence in C:/Dev/ef-v1-recovery-boundaries-solo.log and C:/Dev/ef-v1-pilots-parser-and-relationships.log.

## Release impact and cutover plan

The full 199-migration chain replayed locally. Production delta and blast radius remain unknown. Establish both from an authorized isolated snapshot before any later release decision.

| Candidate lineage | Authority impact to measure on the isolated copy |
| --- | --- |
| `20261117260000`–`20261117280000` | Source-bound corrections and reviews, atomic precedence writes, materialized current-source identity, operator decision receipts, and source-bound manual ranks. An old rank survives backfill only where source history supports the current SHA. A changed current source retires a stale bound rank and writes `document_precedence_changed` in the same transaction. Equal-byte replacement retains a valid rank, including when publication identity changes. Compare old and new winners and retain the old rank and governing source in history. |
| `20261117290000`–`20261117310000` | Additional claim-span rules and generation revocations. `300000` also resynchronizes current-source materialization and retires stale rank effects. `310000` adds the document authority revision, eligible historic trace stamps, full-intent receipt format, and further scope proof. Record ledger additions by migration and whether each generation was a current attempt before the upgrade. A ledger row on a historical attempt is different from loss of currently served verification. |
| `20261117320000` | Reassesses verified normalization claims for conditional funding, Board approvals, monetary role and competing scope. It inserts additional refusals into the existing ledger and preserves older revocations and extraction evidence. Recovery for an earlier false revocation requires fresh publication and promotion under the corrected predicate. |
| `20261117320100` | Core-only legacy relationship replay requires original request journal and corroborated optional intent. Inventory legacy receipts by format and proof availability. Ambiguous receipts require operator adjudication against original evidence. An unrelated review on the same edge is insufficient to prove the original request. |
| `20261117320200` | The opaque revision gains `legacy:` or `a2:` provenance. The old summary, source artifact and trace remain available for audit. A mismatched revision makes persisted document-backed values historical until revalidation. Legacy serving holds A1/A2-backed values, and a historic SHA-only trace needs source-bound reprocessing before legacy use. |
| `20261117320300` | Adds the service-only durable precedence validation admission RPC and the flag on validation runs. The cutover requires the migration before deploying the caller. Measure pending/running runs and associated request events. A stranded admitted running row requires the recovery qualification described in phase 2. |

If the release ledger predates `20261117260000`, include the earlier Gate 3 migrations in the delta review. Earlier semantic migrations `20261117210000` through `20261117250000` can also add revocation rows. No assumption about the actual deployed cutoff is needed for the local qualification.

1. Obtain the actual app revision, migration ledger and a separately authorized snapshot through release operations. Restore it into an isolated environment and verify migration order and tracked hashes for the complete delta. Compare the starting server version, extensions, grants, RLS policies and function signatures against the disposable harness. Retain the snapshot's identifier and previously completed run IDs.
2. Run before/after read-only censuses, grouped by organization and project, for current source and pointer parity, current and retired ranks, source-bound reviews/corrections, receipt formats and request-journal evidence, newly revoked generations, missing scoped generations, source-bound traces, freshness of stored summary evidence sets, and outstanding validation admissions. Classify each candidate generation as currently served, latest but held, or historical using the same scoped reader as the app. Tabulate actual changes to governing families, verified claims, pricing, current calculation availability and dependent operational state. Check retained source, candidate, ledger and journal rows before planning repairs. The November 26 independent `migration-310000-impact-preview.sql` is a starting census for its narrower migration. Extend it for `320000` revocations, provenance prefix changes and admission rows.
3. Rehearse the database-first cutover on the isolated snapshot. Measure lock acquisition, lock duration, backfill scan volume, WAL and total maintenance-window duration. Prove the migration runner's transaction and ledger behavior with a controlled failure. For an actual later release, pause and drain source upload/registration, A1 publication, A2 promotion/retry, human correction/review/rank/relationship writes, and validation/summary writers while compatibility is changing. Use the established document Processing Hold drain/fence where applicable and separately verify that authority and validation entry points that are outside that hold are paused. Include already admitted and deferred work in the drain. Keep the affected writers paused across schema apply and app cutover.
4. Apply the verified delta in order and verify the ledger, PostgREST schema visibility and intended RPC grants. Bring up the matching app while writes remain paused. Recheck current-source and rank-journal parity, guarded facts and rates, Validator/Project Truth/Ask summary agreement, exact and ambiguous receipt handling, and durable validation status. Compare the measured snapshot impact against the approved expectation. A failure keeps writes paused for review and a forward repair or authorized recovery plan. Preserve migration, run and authority history.
5. Reprocess only the documents whose current legacy trace needs a source-bound rewrite. For recoverable verified claims, republish and promote against current source under the corrected semantic rules. Require operators to decide rank, relationship or receipt questions that lack source evidence, and to resolve unsupported contractual conditions. Revalidate affected projects after the necessary source/relationship decisions and generation work. Confirm fresh summaries and downstream Decisions/Execution consistency. Resume existing writers only after verification and explicit release approval. Any feature activation has its own approval and evidence.

No production census, ledger comparison, migration dry-run on a populated release snapshot, production cutover or activation occurred in this task.

## Disposable database verification

The PowerShell working directory for Python entry points was `C:/Dev/eightforge-os-v1-nov26-takeover` on baseline `2beb045aaa6efb2399fab9d0306ae3f0dcf62c2b`. All DBs were new local WSL Ubuntu PostgreSQL 18.6 clusters using private Unix sockets, except the PostgREST leg which used loopback. The runners, lists, stdout/stderr and individual gate logs are under `C:/Dev/eightforge-v1-operational-readiness-db-evidence`. To preserve artifacts, the native runner used separate retained historical DB names and stopped the instance without deleting it. The Python wrapper executed the committed harnesses with their original filenames and removed only the final disposable-directory deletion. The prior reviewed-source upgrade fixture and Neenah SQL payload were used as inputs. No tracked candidate code, fixtures or migrations changed.

| Gate | Exact entry point | Outcome and evidence |
| --- | --- | --- |
| Fresh SQL replay and named authority suites | `wsl -d Ubuntu -- bash /mnt/c/Dev/eightforge-v1-operational-readiness-db-evidence/run-db-native.sh` | **PASS** through `20261117320300`, 199 migrations and 29/29 named suites. `db-gates.log`, `suites.log`, `suite-list.txt`. |
| Historical upgrades | Same native command, cloned pre-state at every cutoff in `upgrade-list.txt`, followed by recorded fixture and remaining migration suffix | **PASS** 18/18. Retains `upgrade-*.log` for each cutoff/fixture. The external `20261117270000` pre-state fixture SHA-256 is `28163637e5bdfb38c023f11e01c11ce1acdf757a1b12c2daed279e605fe2be53`. |
| Frozen D1 cohort | Same native command, executes committed `qualification/*.sql` in isolated clone, then `python3 scripts/gate3/check-d1-cohort-verdicts.py --expected docs/audits/v1-integration-2026-11-20/expected-cohort-verdicts-v1.json <cohort.log path>` with absolute paths in runner | **PASS**, 17 documents, 19 copies, 262 exact fields and 29 expected D1 withholds. `db-gates.log`, `cohort.log`. |
| Neenah governed DB read | Same native command replays same-hash signed-contract producer material in an isolated clone | **PASS**, signed PDF SHA-256 `81f32c35c3d5879ce0a97fb73096689a118a0b57e20c692f74792e119d1ce493`. Guarded NTE $150,000 `verified_scoped`, with incomplete pricing coverage and zero verified rate rows. Reused the same-hash extraction fixture, freshly ran SQL. `neenah.log`. |
| A2 retry and correction | `$env:V1_SQL_BACKEND='wsl'`, then `python -u C:/Dev/eightforge-v1-operational-readiness-db-evidence/preserve-local-db.py scripts/verify-gate3-correction-disposable.py` | **PASS**, process exit 0 and 47 assertion passes. `correction.log`. Three previously observed informational findings repeated around required legacy backfill, partial/failed legacy hold, and invalidation at authority insert. |
| PostgREST | `$env:V1_POSTGREST_TARBALL='C:/Users/ADMS Thompson/AppData/Local/Temp/claude/c8656d79264f4923/3cdf6b10-2b02-4453-8e2d-e8c05d156864/scratchpad/postgrest-v14.7/postgrest-v14.7-linux-static-x86-64.tar.xz'` and `$env:V1_POSTGREST_LOG_DIR='C:/Dev/eightforge-v1-operational-readiness-db-evidence'`, then `python -u C:/Dev/eightforge-v1-operational-readiness-db-evidence/preserve-local-db.py scripts/qualify-gate3-postgrest-wsl.py` | **PASS**, 199 migration replay, all seven stages ran (20 authoritative, three Processing Hold, three shadow passing tests). Harness verified tarball SHA-256 `3fb8d83b10b964d0258cf47d3b1775d8c38e4b8fae791f9efb0e7550973c6960`. `postgrest.log`, `ef_pgrst_cb1b8d35-postgrest-vitest.log`. |
| Independent semantic authority | `wsl -d Ubuntu -- bash /mnt/c/Dev/eightforge-v1-operational-readiness-db-evidence/run-semantic-integration.sh` | **FAIL**, exit 3, three guard outcomes failed and three passed. `semantic-integration.log`. Earlier predicate-only run in `semantic-scope.log`. |
| Independent validation crash | `wsl -d Ubuntu -- bash /mnt/c/Dev/eightforge-v1-operational-readiness-db-evidence/run-crash-final.sh` | **FAIL**, exit 3. Prior request journal and subsequent ordinary completion coexist, but both exact and changed inputs remain in flight. `validation-admission-crash-final.log`. |
| Independent parallel admission | `wsl -d Ubuntu -- bash /mnt/c/Dev/eightforge-v1-operational-readiness-db-evidence/run-parallel-admissions.sh` | **PASS**, exit 0. Two contenders waited on the same project lock, while an independent project could admit. One validation run and one request journal for the original project, both contenders in flight. `parallel-admissions.log` and per-session logs. |

The independent semantic and crash failures are product behavior reproduced by working harnesses. The legacy receipt upgrade ran from both the `20261117290000` and `20261117300000` cutoffs, retained seven old receipts, replayed proven historical and full-format intent, refused changed or unverifiable intent and preserved the edge/journal/receipt counts ahead of the newly written format-2 control.

## Application and build verification

Executed from the isolated qualification worktree with Node 24.13.1. `npm ci --no-audit --no-fund` installed the lockfile dependencies. There were no production credentials or environment files in the worktree. The build used a loopback placeholder URL and a dummy anonymous key, with guarded serving disabled.

```powershell
$env:EIGHTFORGE_A2_GUARDED_SERVING_ENABLED='false'
node node_modules/vitest/vitest.mjs run --maxWorkers=1 --testTimeout=180000 lib/ask/retrieval.test.ts lib/server/intelligencePersistence.sourceBinding.test.ts lib/server/operationalQueue.test.ts lib/validationSummaryEvidence.acceptance.test.ts lib/validator/validatorWorkspaceLoad.test.ts lib/validator/precedenceValidationAdmission.test.ts lib/validator/persistValidationRun.test.ts lib/validator/revalidationRequests.test.ts
node node_modules/vitest/vitest.mjs run --maxWorkers=1 --testTimeout=180000 lib/evaluation/goldenTransactionFixtureManifest.test.ts lib/evaluation/forgewing/phaseCArtifactByteStability.test.ts

$env:NODE_OPTIONS='--max-old-space-size=8192'
$env:NEXT_TELEMETRY_DISABLED='1'
$env:NEXT_PUBLIC_SUPABASE_URL='http://127.0.0.1:1'
$env:NEXT_PUBLIC_SUPABASE_ANON_KEY='disposable-build-placeholder'
npm run build
node node_modules/typescript/bin/tsc --noEmit --incremental false
```

- Fresh focused authority run passed **121/121 in eight files**. The expected synthetic caught dispatch failure logged an error and its retry control passed.
- Golden manifest and authenticated artifact byte stability passed **10/10 in two files** after the checkout correction. `git check-attr text eol -- lib/evaluation/goldenTransactionFixtureManifest.json` showed `text: set` and `eol: lf`. `git ls-files --eol -- lib/evaluation/goldenTransactionFixtureManifest.json` confirmed LF in the index and worktree. The manifest has no tracked diff.
- Production build passed with **69/69 static pages**. Turbopack retained the two existing `pdfjs-dist` ESM worker externalization warnings in document intelligence and recovery.
- Standalone TypeScript check **passed (exit 0)**.
- The exact baseline takeover's 1,643 passing tests in 127 files remain supporting evidence. The full suite was outside this focused run. Four previously reported assertions outside the corrected manifest spec remain unresolved. They cover two import boundaries, Linear replay-harness text and a service-role fixture.

[Authority application log](C:/Dev/eightforge-v1-operational-evidence/authority-app.log) · [Golden manifest log](C:/Dev/eightforge-v1-operational-evidence/golden-manifest.log) · [TypeScript log](C:/Dev/eightforge-v1-operational-evidence/tsc.log) · [Build log](C:/Dev/eightforge-v1-operational-evidence/build.log)

## Golden and Neenah corpus verification

Executed from `C:/Dev/eightforge-os-v1-nov26-takeover` at the baseline commit. The corpus roots are local files.

```powershell
$env:GOLDEN_CORPUS_ROOT='C:/Users/ADMS Thompson/Desktop/EightForgeTrainingDocsV1/Golden Project-Williamson'
$env:RUN_GOLDEN_REAL_FIXTURE_TESTS='1'
$env:NEENAH_CORPUS_ROOT='C:/Users/ADMS Thompson/Desktop/EightForgeTrainingDocsV1/Neenah'
node node_modules/vitest/vitest.mjs run lib/canonical/authority/authorityCutoverAcceptanceGate.test.ts lib/evaluation/canonicalGoldenFullChainRealFixtureParity.test.ts lib/contracts/contractPricingAssembly.authoredCorrection.test.ts lib/contracts/contractRateScheduleRows.authoredAmount.test.ts lib/contracts/contractRateScheduleRows.pricingEligibility.test.ts lib/contracts/pricingSourceScope.test.ts lib/extraction/email/neenahEml.acceptance.test.ts --maxWorkers=2 --testTimeout=180000
node node_modules/vitest/vitest.mjs run lib/evaluation/canonicalPricingRealFixtureParity.test.ts --maxWorkers=1 --testTimeout=1800000

$env:GOLDEN_COMPLETE_EXPORT_ROOT='C:/Users/ADMS Thompson/Desktop/EightForgeTrainingDocsV1'
node node_modules/vite-node/vite-node.mjs --config vitest.config.ts scripts/evaluation/golden/qualify-golden-complete-export.ts C:/Dev/eightforge-nov26-golden-reverification.json
```

- Focused Vitest **107 passed, one skipped**, including 7/7 EML. The missing pinned April workbook accounted for the opted-in full-chain skip.
- Pricing parity exited 1. Golden emitted **zero governed rate rows** from 57 extracted tables and 212 source rows. The reference comparison emitted 39 raw and 38 assembled rate rows. Goodlettsville's zero-row comparison did not exercise populated pricing. TDOT and MDOT skipped under the configured fixture paths.
- Complete export exited 0 under the tool's documented missing-cover exception and met **12/13 checks**. G4 for invoice 2026-007 remains open. Two extractions each returned 5,233 records with matching record hash `0fc6980d15f567d10291066fc06d9fcc15060bbed001134d30d6fe963322015e` and rollup hash `854710575ac3eb4c5414fe50f7e8b034e144ac7d2c7f6d7cf6084217918c9a89`. [Complete-export evidence](C:/Dev/eightforge-nov26-golden-reverification.json)

## Remaining release blockers and next implementation tasks

1. **Correct semantic verification and invalidate affected current generations safely.** Use the committed controls as failing-before evidence. Qualify operative aggregate conditions even when the contract refers to the ceiling within a later clause. Evaluate each competing amount with its own subject and term. Preserve prior generations and revocations. Add historical upgrade cases for the two false positives and regeneration recovery for the false negative. Rerun the six controls, existing semantic suite, historical upgrades and frozen cohort. Have a reviewer independent of the implementation determine authority acceptance. Suggested local commit `fix(authority): qualify aggregate ceiling conditions by clause`.
2. **Recover abandoned precedence validation with fenced writes.** First map all persistence and downstream effects against the existing idempotency keys. Prove a paused old worker cannot commit after ownership moves, only one successor acquires admission, and audit history includes the original run and terminal reason. Cover hard loss before summary write, after summary write and after completion. Exercise ordinary/manual overlap, publication and Validator, Decisions and Execution consistency in the disposable suite. Suggested local commit `fix(validator): fence and recover abandoned precedence runs`.
3. **Complete source qualification.** Obtain the pinned Golden workbook, 2026-007 PDF and original operator-approved page ranges for the pinned contract. Obtain the Escambia contractor-specific governing documents and invoice-to-export crosswalk. Verify Neenah amendment and rate evidence through operator review. Proceed only with the scenarios the available sources support.
4. **Complete disposable FDE and Forgewing runs.** Resolve FDE customer-system inventory and integration coverage against the frozen package and active approval rules. Rehearse the current workflow in an isolated app/Auth/Storage stack with confirmed synthetic-only provider access. Update the old Forgewing test fixtures to use A1 and rerun the three affected SQL checks. Keep operator decisions and review-only proposals intact.
5. **Rehearse release impact on a separately authorized isolated snapshot** after independent authority and recovery acceptance. Measure the actual migration delta, revocations, rank changes and revalidation inventory before any later database-first cutover.

The work is preserved in separate local commits. `79eb6f8f458e58343e36f03bf68985a895905c55` adds the authority controls and `f75470986962791170a7898d70d75ccbfa24b7af` corrects the Golden manifest checkout rule. The handoff is a separate documentation commit on the same branch.

The local work stops at qualification and handoff. No production reads or writes, push, merge, deployment, activation, RBAC work or destructive cleanup occurred.
