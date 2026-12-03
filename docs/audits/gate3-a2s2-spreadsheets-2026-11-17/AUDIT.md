# Gate 3 — A2-S2 spreadsheets: audit (2026-11-17)

Baseline: `48e16a1` plus the uncommitted Validator rate-authority correction. Read-only audit; no code
changed for A2-S2. Founder policy P-F: spreadsheets go through A2-S2, with **no cutover**.

## What exists

**Schema and authority.** Migrations `20261110220125` and `20261111032314` (Codex):

- `spreadsheet_source_authority`: the selected source artifact and authority version per spreadsheet
  document.
- `spreadsheet_transaction_generations`, plus staged batches and rows: source-bound generations.
- `spreadsheet_project_contributions`, with decisions: whether a generation contributes to its project
  (`state`, `coverage_state`).
- `read_spreadsheet_generation_publication(org, document)`, service-only. It returns:
  - `publication_state`: `complete` | `legacy_unverified` | `pending` | `failed` | `stale`;
  - `contribution_state` and `coverage_state`;
  - `serving_eligible`: complete, verified, included, coverage reviewed, and the generation still bound
    to the current selected source and authority version.
- Its own comment: "no Project Truth reader calls this until an explicit serving cutover."

**Writer.** `lib/server/spreadsheetGenerationProcessing.ts`, called from `processDocument`:

- Default-off (`EIGHTFORGE_A2_S2_SHADOW_PUBLICATION_ENABLED=1`), beside the legacy `transaction_data_*`
  writer.
- It verifies the processed bytes against the immutable artifact and the selected source.
- It refuses incomplete workbook coverage: the row limit, the sheet limit, or more than 3,000 rows.

**Serving today (legacy, unchanged).** Transaction truth (`projectFacts`, the Validator's
`transactionData`) reads `transaction_data_datasets` / `transaction_data_rows`.

## The Gate 3 gap

Spreadsheet transaction documents are **never published through A1**: `processDocument` skips the
`document_extractions` blob for them. So in the P-C governed project read
(`read_a2_scoped_project_facts`) every spreadsheet document is `uninitialized`, so `nonserving`. Two
consequences:

1. **A project with any spreadsheet can never be complete,** whatever its A2-S2 state.
2. **The governed reader says nothing true about spreadsheets.** It reports "unpublished" for a document
   that may have a verified, contributing A2-S2 generation, or, conversely, only legacy unverified rows.

## Proposed slice (P-F, no cutover)

Make the governed project read take a spreadsheet document's **coverage** from A2-S2. Its
facts/rows serving does not change: transaction rows keep serving from the legacy tables.

**Mapping from the A2-S2 reader's projection.** It consumes A2-S2's own decision and redefines nothing:

| A2-S2 publication | Governed document coverage |
|---|---|
| `serving_eligible` | `complete` |
| `complete` (verified), but not eligible (not included, coverage not reviewed) | `partial` |
| `legacy_unverified`, `pending` | `unproven` |
| `stale`, `failed` | `nonserving` |

- **SQL:** a `spreadsheet` coverage source in the P-C project reader. It is a wrapper that calls
  `read_spreadsheet_generation_publication` inside the same snapshot, for `transaction_data` documents
  only. No changes to A2-S2 tables, eligibility, or writers.
- **TypeScript:** `GovernedDocument.coverageSource: 'a2_normalization' | 'a2_s2_spreadsheet'`. Spreadsheets
  serve no scoped facts from A2 normalization; the transaction rows stay on their existing path.
- **Tests:** an SQL suite (each A2-S2 state → coverage, a stale source, cross-tenant), a PostgREST phase,
  and project completeness with a spreadsheet.

**Out of scope** (Codex's): `parseWorkbook`, A2-S2 publication eligibility, and the
`triggerProjectValidation` freshness hash. Also out of scope: any transaction-row serving cutover.

## Open questions for review

- **Does `partial` fit?** A verified generation the operator has not included or reviewed is mapped to
  `partial`, because the evidence exists but the contribution decision is pending. The alternative is
  `unproven`.
- **Document type.** Spreadsheets are identified by `document_type = 'transaction_data'`, A2-S2's own key.
  P-D treats document type as diagnostic, but here it only *selects* which authority applies, and A2-S2
  already relies on it.

## Implementation (this commit)

**Migration `20261117170000_gate3_pc_spreadsheet_coverage.sql`.** It replaces `read_a2_scoped_project_facts`
with one added column, `coverage_source`.

- **Spreadsheet documents** (`document_type IS NOT DISTINCT FROM 'transaction_data'`) take a single
  coverage row from `read_spreadsheet_generation_publication`, inside the same snapshot. They carry no
  facts, no A1 publication and no duplicate-source attribution.
- **All other documents** are read exactly as before.
- **Shadow mode** is nonserving for spreadsheets too.
- **The open question is settled as `partial`.** A verified generation that is not yet included, or whose
  coverage is not yet reviewed, is `partial`: the evidence exists, and the contribution or coverage
  decision is open.

**Coverage cannot be `complete` today.** No RPC sets `coverage_state = 'reviewed'`; A2-S2 says "coverage
is a separate gate". So `serving_eligible`, and therefore `complete`, is unreachable until that gate
exists. Real spreadsheets show at most `partial`, which keeps every project incomplete. That is correct
under P-C.

**Contract (`lib/canonical/governedFacts.ts`).**

- `GovernedDocument.coverageSource` is `'a2_normalization' | 'a2_s2_spreadsheet'`.
- A spreadsheet row must be a single state row: no fact, no publication, no source sha, no duplicate.
- Its coverage must be one A2-S2 can produce for its publication state. Anything else fails loudly.

**Defect caught during qualification.** The first version selected spreadsheets with
`d.document_type = 'transaction_data'`. That is NULL for an untyped document, so untyped documents
disappeared from both branches. P-C control PC10 caught it, and it is fixed with `IS NOT DISTINCT FROM`.

**Suite weakness fixed.** The first version of the spreadsheet suite compared with `<>`. A NULL result
(the runner's `auth.role()` reads `request.jwt.claim.role`) then passed vacuously. Every comparison now
uses `IS DISTINCT FROM`, and the shadow check also counts the rows it read.

## Evidence

- **SQL** (PG17, 181 migrations): `verify-gate3-pc-spreadsheet-coverage.sql` passes 7 checks:
  - SC1: each A2-S2 state → coverage, with actual values;
  - SC2: no spreadsheet facts;
  - SC3: cross-tenant refused;
  - SC4: an included contribution with unassessed coverage stays `partial`;
  - SC5: serving-eligible is `complete` (the coverage review is simulated, test-only);
  - SC6: a newly selected source makes the generation stale, so nonserving;
  - SC7: shadow is nonserving.

  The other suites on the same replay: P-C 14, shadow isolation 15, legacy backfill 20.
- **Unit tests:** `governedFacts.test.ts` 29, including spreadsheet interpretation and the fail-loudly cases;
  `projectFacts` / governed authority / truth engine: 68 in total.
- **`tsc --noEmit`:** clean.
- **PostgREST 14.7 end to end** (181 migrations, single run): 10 + 2 + 2, and P-C 3 + 1 + 1.
  - Log: `logs/postgrest-e2e.out`.
