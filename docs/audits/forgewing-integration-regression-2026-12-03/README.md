# Phase H regression at `e719c84` (2026-12-03)

The tree is the tip after Phases A–G, including migration 222. Initial failures and reruns are reported separately. No assertion was changed or skipped. The only rerun change was serial execution, with default timeouts.

| Gate | Result |
|---|---|
| `npx tsc --noEmit` (8 GB heap) | **PASS**, exit 0 (`tsc.txt`) |
| `npm run build` (8 GB heap) | **PASS**, exit 0, 70/70 static pages (`build.txt`). The two "error" words in the log are package-resolution warnings. |
| Full suite, initial parallel run | 8,971 tests: 8,755 passed, **37 failed** in 20 files, 179 skipped (`full-suite-initial-parallel.summary.txt`) |
| Serial rerun of those 20 files (`--no-file-parallelism`, default timeouts) | **329/329 pass**, 20/20 files (`full-suite-serial-rerun.summary.txt`) |
| Disposable PG17, G-4 identity and lineage harness, 222 migrations | **35/35** (`g4b-replay-222.log`) |
| Disposable PG17, V1 equal-access harness, 222 migrations | **36/36** (`equal-access-replay-222.log`) |
| Disposable PG17, evidence-ref harness incl. concurrent replay, 222 migrations | **34/34**. Without 222: 33/34, with the defect reproduced. See `../forgewing-evidence-refs-2026-12-03/`. |
| Golden regression gate (`RUN_GOLDEN_REAL_FIXTURE_TESTS=1`, corpus root set) | **BLOCKED**: the parity test was skipped. See below. |

## Initial failures: classification

- Every one of the 37 failures reports vitest's runner-generated `STACK_TRACE_ERROR`; none is an assertion message. This is the signature of the task-timeout failures seen in the §J run at `829061f`.
- The affected files are almost all repository-walking scanners under parallel load:
  - `lib/architecture/*` boundary guards;
  - the guard tests inside `improvementEngineeringEvidence.test.ts`, `pricingInterpretationProposalV2Validation` and `benchmarkDelegatedApprovalCli`;
  - plus heavy fixtures (`projectTruthPublicationDomain` streaming 5,063 transactions, `documentExtraction.transactionData`, and the synthetic-PDF check in `documentInvestigation`).
- Rerun serially with **default** timeouts, all 20 files and 329 tests pass.
- **There is no regression from this directive.**

The full run also rewrote one committed snapshot file, `normalizeTransactionData.test.ts.snap`. It changed line endings only (LF in place of CRLF) and no content. It was restored with `git checkout` and is not part of any commit.

## Focused suites (all included in the full run)

- registry
- selector
- coordination route
- Ask and coordinate equivalence (Phase C)
- equal-access boundaries (Phase D)
- evidence-ref service, route and panel (Phase B)
- Phase E scenario, grader and preflight (31)
- `importBoundaries` and every architecture guard

## Golden

- **Corpus root.** It is `…\Desktop\EightForgeTrainingDocsV1\Golden Project-Williamson`. My memory note recorded an older path, which no longer exists.
- **Hashes.** The contract (`922161a5…`) and both invoice PDFs (`af399fea…`, `a530233b…`) match the committed expected hashes. **The expected hashes were not modified.**
- **Missing workbook.** The authoritative workbook `ticket_query_20260404_191302.xlsx` (`86cb49a0…`) is absent; a Desktop search finds it nowhere. The corpus holds only the complete export `ticket_query_20261118_191925.xlsx` (`958cbb2b…`). Registering that export in place of the pinned workbook is an open owner decision; see `docs/audits/v1-a-d-2026-11-28/V1-REAL-CORPUS-QUALIFICATION.md`.
- **Result.** The parity test was **skipped**: 4 manifest tests passed and 1 was skipped. **Golden is not reported as passed.**

## Not run

- Paid or provider tests: not authorized.
- Hosted, production or Linear checks: not authorized.
