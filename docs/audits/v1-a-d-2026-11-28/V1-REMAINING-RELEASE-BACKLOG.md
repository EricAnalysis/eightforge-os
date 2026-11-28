# V1 remaining release backlog (after A–D)

**Date:** 2026-11-28
**Branch:** `claude/v1-operational-continuity` (local, unpushed)

`V1_RELEASE_HOLD` stays in force.

The decision rule is the 2026-11-28 owner rule. An automation limit is not a V1 blocker when a safe, actionable, traceable human path exists. A fail-open behavior never qualifies.

## Release blockers

| # | Item | Class | Why it blocks | What closes it |
|---|---|---|---|---|
| R-1 | **Correction cannot release a held governing contract (D-4)** | Owner decision, then a scoped change | Final harness s1 and s3 on 85c45ec. The governing contract's own generation is `pending_evidence_review`: a conditional NTE (s1) or a missing NTE (s3). The operator records a source-bound ceiling correction. Truth and Ask then serve it, labelled "Operator-corrected". The strict Validator still refuses the run with `A2AuthorityUnavailable` for that contract, so no completed validation and no finance checks are possible. Reprocessing is deterministic and does not change the result, and superseding or removing the governing contract only produces b09 (missing governing). The project therefore has no human path to a validated state. This is fail-closed, never fail-open, but it fails the V1 rule's "guided human path" condition. | The owner decides D-4: may a current source-bound correction that covers every withheld field of a required governing document admit that document to the strict Validator? Today D-2 preserves the hold. If yes, it is a contained change in `deriveValidatorSourceSnapshot`'s required-unavailable check, keyed to the existing withheld list and S1's correction rule. No new authority engine. |
| R-2 | Production census not run | Release prerequisite | Active `contract_ceiling` / `nte_amount` corrections in production must be known before S1's one-correction rule ships. Two current corrections fail closed. | Owner runs `scripts/sql/census-v1-ceiling-corrections.sql` (read only) |
| R-3 | P0-2 check-to-write interval | Residual risk, documented | Eligibility is rechecked before each task write, but there is no atomic fence. An input change committed inside the interval is not excluded. | Accept for V1, or schedule an atomic RPC (a schema change, needs scoping) |
| R-4 | Linked partial amendment holds the run (s5) | Fail-closed limit with a human path | A linked amendment that comes out `evidence_qualified_partial` holds validation and names the document. The operator can supersede it in Document precedence or remove it from the project, and guidance says so (85c45ec). The supersede path is proven by b06. If that amendment really governs, R-1 applies. | Covered by R-1's decision |
| R-5 | D-1 project-level override | Recorded gap (owner decision D-1) | A base correction does not override an applicable governing amendment. This is intended, and the four o1 expectations that assume the opposite fail by design. There is no project-level override. | Post-V1 feature, if wanted |
| R-6 | D-3 override withdrawal | Deferred post-V1 (owner decision) | No withdrawal route. A correction can only be superseded by a new one. | Post-V1 |
| R-7 | Rendered UX not verified | Manual verification gate | CeilingHoldNotice, the ValidatorTab paused banner, the guidance link (`?activeTab=validator#project-validator`, which is read by `readActiveTabFromLocation`) and the correction-history refresh are proven by unit tests and route handlers, not in a browser. | A browser pass on a disposable stack |

## Inherited failures (present before this branch; not waived)

| Test | Failure | Class | Disposition |
|---|---|---|---|
| `lib/architecture/importBoundaries.test.ts` (×2) | Unexpected edges: `projectFacts → canonical/governedFacts`, `governedScopedFactRead → canonical/governedFacts`, `projectValidator → canonical/d1ContractFields`, `triggerProjectValidation → canonical/publication/projectTruthPublicationIdentity`, `invoiceClaimSpans → invoiceParser` | Historical architecture debt | Byte-identical on 9c05297. Needs the boundary allowlist reviewed by its owner; not changed here. |
| `lib/architecture/linearProjectionDeliveryBoundaries.test.ts` | Expects the literal `--file scripts/sql/verify-linear-projection-delivery.sql` in `scripts/verify-step0-migration-replay.sh`. The script runs the fixture through `run_fixture` (line 236), which calls `psql --file` (line 134). | Test-harness defect (assertion drift). The release invariant itself holds: the fixture is in the replay gate. | Fix the assertion to accept the `run_fixture` form in a separate Gate 3 change. Not changed here, so the test is not loosened under this scope. |
| `lib/architecture/replayServiceRoleFidelity.test.ts` | `scripts/sql/gate3-disposable-bootstrap.sql:14`: `CREATE ROLE service_role NOLOGIN BYPASSRLS` with `EXCEPTION WHEN duplicate_object THEN NULL` does not reassert `BYPASSRLS` when the role already exists | Test-harness bootstrap defect against a release-safety invariant | Disposable bootstrap only; it does not ship to production. One-line fix (`ALTER ROLE service_role BYPASSRLS` on the duplicate path) belongs in a Gate 3 harness change. |
| Load-sensitive timeouts (2 files) | Time out under the full suite | Host load | Pass when run alone (§4 of the completion report) |

## Workstream C — Golden and extraction (missing evidence, nothing fabricated)

| Item | State | Needed |
|---|---|---|
| Pinned workbook `ticket_query_20260404_191302.xlsx` (`86cb49a0…`) | Absent. Searched again on 2026-11-28 under the Desktop corpus root. | The file, or an owner decision to register the complete export `ticket_query_20261118_191925.xlsx` (`958cbb2b…`) on the basis of the proved G5 lineage |
| Invoice 2026-007 cover PDF | Absent | The source PDF |
| Golden pricing page range | None. Pricing scope is fail-closed without an operator-confirmed range (`lib/contracts/pricingSourceScope.ts`, since 2026-08-13). | An operator-confirmed range (`contract_upload_guidance`); then the parity test is run with the same guidance |
| Pricing parity "authored-correction row 6.9 must survive assembly" | Fails, identically on `4855e85`. A consequence of the missing range: zero canonical-eligible rate rows. | Closes with the page range. Not a code defect; expected values were not changed. |

## Workstream D — operator UX (code-supported state, audited 2026-11-28)

- **Navigation.** The Validator tab is addressable (`?activeTab=validator#project-validator`), and guidance and resolution cases link to it. The Truth row and Validator workspace show `CeilingHoldNotice`, which links the responsible document.
- **Correct vs override vs resolve.** One write path exists: the document page records a source-bound correction (`facts/override`), shown as "Operator-corrected" in Ask (S3). "Override" appears as a label in `ProjectFactsForge`, `ResolutionWorkspace` and `ValidatorDecisionExecutionPanel`; "Resolve" and "Mark resolved" are finding workflow, not authority. Consolidating the vocabulary is post-V1 and was not started.
- **Retirement controls actually offered.** "Mark Superseded" / "Mark Active" (Document precedence) and "Remove from project" (document page). The product has no "archive document" or "reference-only" control, although the API and harness can set those statuses. Guidance and hold text now name only the offered controls (85c45ec).
- **Unverified.** Rendered layout and copy (R-7).
