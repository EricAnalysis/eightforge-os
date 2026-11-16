# Gate 3 FLAG-OFF Shadow Isolation: Evidence (2026-11-16)

**Disposition: `GATE_3_SHADOW_ISOLATION_WITH_BLOCKERS`**

Shadow isolation is corrected locally and verified in disposable databases. With this migration deployed, Gate 3 no longer changes production authority or what existing readers return. LEG-2, LEG-3, evidence-family coverage and the Gate 2 migration integration remain open release blockers.

- **Base:** `7a2b4bbcc14dc13bc1ac276ef72d2d6e034899ef`, tree `4c7bb61a6423cab46212066f2247d9b60f6f9202` (verified).
- **Branch:** `claude/gate3-shadow-isolation` (worktree `C:\Dev\eightforge-os-gate3-p13`).

## The defect

Gate 3 seals every blob and fact write in `document_extractions` behind A1/A2. Before Gate 3, production had three writers:

| Writer | Pre-Gate-3 behavior |
|---|---|
| `processDocument` | Inserts the blob, then `normalizeExtraction` → `upsertManyExtractionFacts`: supersede the document's active facts and insert the new set. Facts come from the full payload, including spreadsheet transaction-data documents that write no blob. |
| `POST /api/jobs/process/[jobId]` | Inserts the blob only. |
| `intelligencePersistence` | Diagnostics update of one blob's data. |

Gate 3 replaced all three with A1 publication. A1 advanced the authority pointer, and its trigger superseded every active fact. A2 inserted facts only for a `complete` generation, which is rare, so documents processed with serving off lost their facts.

## The separation

There is one database-held mode. It is the only switch, and the database enforces it on every write.

| | `shadow` (seeded by the migration) | `authoritative` (never set by this work) |
|---|---|---|
| Blob/fact writes | Sealed shadow writers that reproduce the three production writes exactly | A1 publication and A2 promotion, unchanged |
| A1 reservation, authority row insert or update | Refused `55000` by triggers | Allowed |
| `owner='normalization'` generation (promote, retry, failure record) | Refused `55000` | Allowed |
| Fact carrying `source_generation_id` | Refused | Only from an authoritative A2 generation |
| A2 diagnostics | Recorded as `owner='normalization_shadow'`: no publication, never facts | n/a |
| Guarded reader `read_a2_current_document_facts` | Returns `shadow` (nonserving) | Unchanged |

**Fail-closed rules:**
- A missing or unknown mode satisfies neither path.
- The application reads the mode only to choose a path. Every database write re-checks it, so a stale read can only produce a refusal.
- `service_role` cannot change the mode, and nothing in the application can activate authority.

**How the invariants are met:**

- **No duplicate current-authority mechanism.**
  - In shadow mode, the shadow writers are the only path that can write blobs or facts. In authoritative mode they refuse.
  - A document that already has an A1 authority row is refused by every shadow writer, in either mode.
- **No second normalizer.**
  - Legacy facts and diagnostic candidates both come from `deriveExtractionFactCandidates`.
  - Diagnostics use the same inventory check and candidate classifier as authoritative promotion. Both were moved unchanged into `a2_check_inventory` and `a2_record_candidates`, and promotion now calls them too.
  - The claim-binding trigger binds shadow candidates to the stored shadow payload.
- **Diagnostics never block the production write.** They run in a subtransaction. A failure is recorded as a `failed` shadow generation with its SQLSTATE and message.
- **Processing Hold and tenant isolation still apply.**
  - Every shadow write goes through `document_extractions`, so the existing Processing Hold fence applies.
  - Each writer locks the document within its organization and checks that the source artifact and the blob belong to that document.

## Database objects (`20261116125000_gate3_shadow_isolation.sql`)

**New:**

| Kind | Object |
|---|---|
| Mode table | `extraction_authority_private.canonical_authority_mode`, seeded `shadow` |
| Mode functions | `current_authority_mode()`, `require_authoritative_mode()`, `require_shadow_mode()`, `public.read_canonical_authority_mode()` |
| Mode triggers | `a1_authority_requires_authoritative_mode`, `a1_reservation_requires_authoritative_mode`, `a2_generation_requires_authoritative_mode`, `document_extractions_fact_source_generation_guard` |
| Constraint | `source_output_generation_shadow_has_no_publication` |
| Ledger | `public.document_extraction_shadow_writes`, immutable |
| Shared A2 evaluation | `a2_check_inventory`, `a2_record_candidates` |
| Shadow writers | `shadow_replace_legacy_facts` (private helper); `public.publish_shadow_blob_extraction`, `public.replace_shadow_legacy_facts`, `public.update_shadow_blob_extraction` |

**Replaced:**

| Function | Change |
|---|---|
| `validate_a2_claim_candidate` | Adds a shadow source branch. |
| `promote_evidence_qualified_normalization` | Calls the shared functions, plus an explicit mode requirement. |
| `read_a2_current_document_facts` | Returns `shadow` when not authoritative. |

## Files changed

| File | Change |
|---|---|
| `supabase/migrations/20261116125000_gate3_shadow_isolation.sql` | New migration. |
| `lib/server/blobExtractionPublication.ts` | `readCanonicalAuthorityMode`, `publishProcessedBlobExtraction`, `replaceShadowLegacyFacts`; mode routing in `publishUpdatedBlobExtraction`. |
| `lib/server/sourceBoundNormalizationPublication.ts` | Exposes `buildNormalizationCandidates` and `buildLegacyFactRows` (composition of existing functions). |
| `lib/pipeline/processDocument.ts`, `app/api/jobs/process/[jobId]/route.ts` | Call the mode-aware entry point. Spreadsheet transaction-data documents again normalize facts in shadow mode. |
| `scripts/sql/verify-gate3-shadow-isolation.sql` | New focused checks. |
| `scripts/sql/gate3-disposable-authoritative-mode.sql` | New, disposable databases only. |
| `scripts/sql/verify-gate3-{a2-claim-binding,a1-pointer-consistency,a2-p1-p3}.sql`, `scripts/verify-gate3-correction-disposable.py` | Run the qualified authority tests under the explicit authoritative mode. |
| `lib/server/blobExtractionPublication.test.ts`, `lib/pipeline/processDocument.test.ts`, `lib/extraction/persistence/jobRouteShadowIsolation.test.ts` | Existing tests made explicitly authoritative; new shadow routing tests. |

## Focused verification

All database runs used disposable `postgres:17-alpine`. Logs are in `logs/`.

| # | Required case | Result |
|---|---|---|
| 1 | Existing active facts before shadow processing | PASS: two active facts and a superseded history row per document |
| 2 | Shadow A1/A2 computation | PASS: processed document equals the pre-Gate-3 writer's result (new blob latest, old facts superseded, new set active); diagnostics `evidence_qualified_partial` |
| 3 | Identical active facts afterward | PASS: unprocessed documents byte-identical. The job-route write leaves facts untouched; empty normalizer output changes nothing. |
| 4 | Identical legacy reader results | PASS: active fact rows plus latest blob unchanged for unprocessed documents |
| 5 | No A1 authority-version advancement | PASS: 0 authority rows, 0 publications. A1 reservation refused with the mode error on a blob-free document. |
| 6 | No authoritative A2 promotion | PASS: 0 `normalization` generations, 0 facts with a source generation; promotion refused; guarded reader returns `shadow` |
| 7 | Candidate diagnostics retained | PASS: shadow generation, both candidates, verified form-field verdict, ledger row. A diagnostic failure is recorded as `failed` (55000) and the write still commits. |
| 8 | Processing Hold refusal | PASS: held and unadmitted shadow write and facts-only write refused by the fence; held document unchanged |
| 9 | Cross-tenant refusal | PASS: other organization, foreign source artifact, another document's blob (all 42501) |
| 10 | Shadow retry does not mutate authority | PASS: identical request returns the first write; no new rows, no authority |
| — | Fail closed | PASS: no mode row, so the shadow write is refused; `service_role` cannot change the mode or write the ledger; a document with an authority row is refused in shadow |

`verify-shadow-isolation.out`: 15 PASS lines.

**Authoritative path under its explicit mode:**

| Gate | Result |
|---|---|
| Codex's disposable verifier | 164-migration replay, audit t1–t4 and t4d, claim binding, pointer consistency, retry and A3 parity all PASS |
| P-1..P-3 checks | 13/13 PASS |
| Claim binding | 7/7 PASS |
| A4 retry | 9/9 PASS |
| Shared-fixture parity | 7/7 PASS |

Codex's verifier still reports FLAG-OFF, LEG-2 and LEG-3 as FINDINGs, because its audit probes run in authoritative mode. There, losing legacy facts on A1 advance is the specified cutover behavior. Shadow mode is what prevents it before activation.

**TypeScript:**

| Check | Result |
|---|---|
| Affected unit tests (adapter, normalizer, guarded reader, `processDocument`, job route, invoice persistence) | 73/73 |
| Golden Project canonical gates (`lib/canonical`) and fact-reader tests | 28 files, 478/478 |
| `tsc --noEmit` | 0 errors |

The earlier missing-module errors came from the shared `node_modules`; this run used a complete install.

A refusal check was first found passing for the wrong reason. The A1 reservation was accepted in shadow mode, and the check passed only because a later statement hit a permission error. The reservation trigger was added, and the check now asserts the mode refusal on a document that has no blob.

## Known limitations

1. **The normalizer now differs from pre-Gate-3 in three small ways**, and the shadow facts use the current normalizer:
   - P-3 exact dates;
   - A3 empty-type fallback;
   - mention arrays must be real arrays.

   Edge strings such as timestamps are now stored as text instead of a truncated date.
2. **Facts are written in the same transaction as the blob.** Before Gate 3, a failed fact insert was logged after the blob had committed; now the job fails. The facts-only spreadsheet path keeps the old non-fatal logging.
3. **More than 900 diagnostic candidates fails the job.** A payload with that many candidates hits the adapter bound and the job fails. Legacy facts are bounded at 5,000.
4. **Shadow retry is idempotent per identical request.** A changed payload under the same job id is a new write, as before Gate 3.
5. **Mode reads cost one extra RPC** per blob write and per diagnostics update.
6. **Not run:**
   - the PostgREST-backed suites `blobExtractionPublication.postgrest.test.ts` and `documentProcessingHold.postgres.test.ts`, which need a hosted-style stack and fixtures set to authoritative mode;
   - a build;
   - hosted header behavior;
   - the real corpus end to end.
7. **Activation is not designed here.** Changing the mode is owner SQL only, with no audited activation procedure yet.

## Remaining blockers (unchanged)

- **LEG-2 / LEG-3:** no verified initialization or resumable backfill. Shadow mode keeps legacy documents served by the existing writer; cutover still needs them.
- **Evidence families:** only typed-field PDF form observations verify. Shadow diagnostics will measure the coverage gap without serving it.
- **Gate 2/Gate 3 migration integration:**
  - the stale S3 blob `74335fd` must be replaced by `0e7c149`;
  - `20261109033515` must be restamped;
  - the branch must be rebased onto `35e3454`.

  The new `20261116125000` sorts after Gate 2's head.
- **Final qualification:** build, PostgREST, combined replay.

## Independent review targets

1. Every authority write path is refused in shadow mode by a database trigger, not just by the application:
   - A1 `reserve` and `publish`;
   - A2 `promote`, `retry` and `record_failed`;
   - direct owner-context inserts.
2. The shadow writers reproduce `upsertManyExtractionFacts` exactly:
   - the empty set leaves facts unchanged;
   - only rows with `field_key` set are superseded;
   - column mapping matches `normalizeToRow`.
3. `a2_check_inventory` and `a2_record_candidates` are byte-equivalent to the removed promotion blocks.
4. The claim-binding shadow branch cannot be reached by an `owner='normalization'` generation.
5. The diagnostics subtransaction swallows errors. Confirm nothing authoritative can happen inside it.
6. The guarded reader returns `shadow` whenever the mode is not authoritative. Confirm consumers fail loudly with the serving flag on.
