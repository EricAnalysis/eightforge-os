# Gate 3 — Active-project lifecycle (2026-11-17)

Baseline: `dfc4691` (tree `ea172c06`). Local only. Scope: plan item 7, "Active-project lifecycle"
(`docs/audits/gate3-completion-2026-11-16/EVIDENCE.md`). It asks whether canonical authority stays
correct while an active project's documents keep changing. The fresh-cohort tooling for the four-project
qualification is the next step.

## Audit: every event that changes a document's authority

Exactly four call sites, on three paths, advance A1 (a new publication of a document's extraction):

| Writer | Event | A2 normalization | A2 contract rate rows |
|---|---|---|---|
| `processDocument` / jobs route → `publishProcessedBlobExtraction` | upload or reprocess | promoted in the same call | rebound by the analysis that follows |
| `intelligencePersistence` → `publishUpdatedBlobExtraction` | analysis rerun: inspection snapshots, rate-diff writes (invoices only) | re-promoted in the same call | **not** rebound by this write |
| `bindContractRateRows` → `publishUpdatedBlobExtraction` | binds the pricing scope record | re-promoted | promoted on that publication |

**Order within one analysis run** (`generateAndPersistCanonicalIntelligence`):

1. inspection snapshots (A1 advances, normalization re-promoted);
2. contract rate rows bound on the current publication;
3. rate-diff writes, for invoices only, which carry no rate rows.

For a contract, binding is the last A1 write of the run.

**What happens when A1 advances and the rates are not rebound** (another writer, a concurrent run, or a
rerun whose analysis has no pricing scope):

- The rate generation is bound to a superseded publication.
- The reader finds no generation for the current publication and reports `pending`.
- The scoped schedule is `nonserving`; the Validator withholds every rate (`rate_authority_pending`); and
  the rate-schedule state (`65cca18`) is `unknown`.

So rates **fail closed**: they are never served from a superseded publication. A later analysis rebinds
them. The same holds for normalization facts during the short window between an A1 write and its
re-promotion.

**Other lifecycle events:**

- **Move to another project:** A1/A2 authority is per document. The P-C project read follows the
  document's current `project_id`, and A2-S2 spreadsheets have their own move guards.
- **Soft delete (`deleted_at`):** the P-C document and project reads exclude the document. Its authority
  history (publications, generations) is immutable and retained.
- **Human corrections (P-B):** these are `document_fact_overrides` keyed by document and field. They
  survive every A1 advance and are overlaid at read time.
- **Processing Hold:** every A1/A2 write is fenced (Gate 1). Reads continue unchanged.

## Lifecycle qualification (`scripts/sql/verify-gate3-active-project-lifecycle.sql`)

One contract in an active project, with a priced page-3 row and its bound scope record. The fixture is
copied from the rate-row suite. The real migrations run against it:

| Check | Event | Required behaviour |
|---|---|---|
| LC1 | published and rate rows bound | schedule `complete`, 1 governing row, read in its project |
| LC2 | analysis rerun writes diagnostics (A1 advances) | the superseded rate generation is never served: `nonserving`, 0 rows, and the complete-only reader serves nothing |
| LC3 | binding against the superseded publication | refused |
| LC4a | the rebind reuses the first bind's request key | refused as `changed rate-row replay` (23505); nothing bound |
| LC4 | the rerun rebinds on the current publication | `complete` again; both generations kept as history |
| LC5 | the identical diagnostics write is replayed | A1 does not advance |
| LC6 | the document moves to another project | read only in its new project; its authority is unchanged |
| LC7 | soft deletion | excluded from the project and document reads; history retained |

## Results (2026-11-18)

**Tested source:** `dfc4691` (tree `ea172c06`), with this suite added. The commit that adds the suite
changes no migration or application code.

**How it ran:**
- One disposable `postgres:17-alpine` container, capped at `--memory 1g` with `shared_buffers=64MB`.
- The runner is `scripts/verify-gate3-legacy-backfill-disposable.py`, unchanged except for the memory cap
  and a container label.
- Host memory available: 825 MB at the start, 548 MB at the end.
- The whole run took 59 s. No other qualification suite was running.
- Log: `logs/gate3-lifecycle-run3.out`.

**Migration replay:** PASS, 182 migrations (last `20261117180000_gate3_text_word_coverage.sql`).

**Lifecycle:** LC1, LC2, LC3, LC4a, LC4, LC5, LC6 and LC7 all PASS (8 of 8).

**Controls run in the same container after the lifecycle suite:**
- P-C scoped reader: 14 of 14.
  - Covers stale publications, superseded and failed generations, duplicate sources, cross-project and
    cross-tenant refusal, and per-document coverage.
- P-C spreadsheet coverage: 7 of 7.
- Contract rate rows: 13 of 13.
  - Covers non-current publications, partial generations and the Processing Hold fence.
- A1 pointer consistency: 4 assertions.
- A2 normalization promotion: 13 assertions. Each one raises on failure.
- Shadow isolation: 15 of 15.
  - Covers the Processing Hold refusal and cross-tenant refusal.

**Human corrections:** `lib/canonical/governedFacts.test.ts` passed 29 of 29. This covers the override
overlay over withheld and verified machine values.

**Earlier attempts, kept as evidence:**
- **Run 1** (`logs/gate3-sql-suites.run1-fixture-failure.out`): the fixture reused the first bind's
  request key. The database correctly refused that as a changed replay. This was a test defect, not a
  product defect. It is now checked as LC4a.
- **Run 2** (`logs/gate3-sql-suites.out`): the Docker engine went down mid-replay at migration
  `20260724010000` because the host ran out of memory. No checks ran, and none is counted.

**Confirmed product defects:** none.

## Remaining

- **Liveness.** A diagnostics write that is not followed by a rebind leaves rates `nonserving` (fail
  closed) until the next analysis. There is no scheduled rebind.
- **Churn.** Each analysis rerun advances A1 at least twice (inspection, then scope binding), creating new
  normalization and rate generations even when nothing changed. This is plan reader item 6 (the A1
  re-advance on every diagnostics write), which remains open. It is correct but noisy.
- **Fresh-cohort tooling and the four-project qualification** (Golden, Goodlettsville, a completed
  project, an active project) are the next step.
