# Gate 3 LEG-2 / LEG-3: Evidence (2026-11-16)

**Disposition: `GATE_3_LEGACY_BACKFILL_WITH_BLOCKERS`**

Verified assessment (LEG-3) and verified bootstrap (LEG-2) are implemented and pass in disposable PostgreSQL. They do not make broad activation possible. On realistic documents, the bootstrap succeeds only for the narrow evidence family that verifies today. Two owner decisions remain open; see [Owner decisions](#owner-decisions).

- **Base:** `f442dc4` (FLAG-OFF shadow isolation), tree `eef2dba`.
- **Branch:** `claude/gate3-legacy-backfill` (worktree `C:\Dev\eightforge-os-gate3-p13`).
- **Authorized** by the owner in chat on 2026-11-16 ("Continue LEG-2/LEG-3"), after the FLAG-OFF assignment, which had excluded backfill.

## What was missing

| Blocker | State before |
|---|---|
| LEG-3 | `prepareGate3Backfill` only classifies a caller-supplied manifest into a local file journal. It has no source-byte verifier, no database ledger and no publication path, and a failed document advances its checkpoint. |
| LEG-2 | A document with blobs but no A1 authority row is refused by `reserve_blob_extraction_publication` ("requires initial backfill"). The old `backfill_blob_extraction_authority` is retired. Under shadow mode every document is in this state, so activation had no initialization path. |

## Design

**LEG-3 assessment: any mode, never moves authority.**
- `record_legacy_backfill_assessment` locks the document within its organization.
- It requires the caller's blob set to equal the database's complete ordered set.
- It requires the preferred blob to be in that set. The runner chooses it with the existing `pickPreferredExtractionBlob`.
- It looks up the verified source binding the shadow writer recorded for that blob (`document_extraction_shadow_writes`, operation `insert`).
- It compares the stored bytes, re-hashed by the runner, with that artifact.
- It records A2 diagnostics for the preferred blob with the shared `a2_check_inventory` and `a2_record_candidates` as owner `normalization_shadow`.
- It writes no blobs, facts, A1 rows or `normalization` generations, in any mode.

**Outcomes:**

| Outcome | Meaning | Terminal for the run |
|---|---|---|
| `evidence_complete` | Bound, bytes unchanged, every candidate verified | yes |
| `evidence_incomplete` | Bound, bytes unchanged, at least one candidate unverified | yes |
| `source_unbound` | Preferred blob has no recorded verified source (every pre-Gate-3 blob) | yes |
| `source_changed` | Stored bytes or version differ from the bound artifact, or the version moved during the download | yes |
| `no_extraction` | No blobs; the normal A1 path already accepts these | yes |
| `already_initialized` | Document already has A1 authority | yes |
| `failed` | Diagnostics or runner failure; recorded, retried up to a cap | no |

**Ledger:** `document_extraction_backfill_assessments`.
- Append-only and immutable.
- Fenced by the Processing Hold, like other processing writes.
- `service_role` can read it but cannot write it directly.
- `list_legacy_backfill_pending` returns the run's remaining documents in stable ID order: those without a terminal outcome, with their failure counts. Durable progress lives in the database, not in a file.

**LEG-2 bootstrap: authoritative mode only, one document per call.** `bootstrap_legacy_extraction_authority` requires all of the following:

1. Mode is `authoritative` (database check).
2. The named assessment is the document's latest and is under one hour old.
3. Its outcome is `evidence_complete`.
4. The blob set and the preferred payload digest are unchanged since the assessment.
5. The preferred blob's shadow binding still names the assessment's artifact.
6. The runner's re-read of the stored bytes, taken immediately before the call (version read before and after the download), equals the artifact.
7. The assessment's diagnostic generation is `complete`.

It then runs the existing verified path in one transaction:

1. Insert the authority row.
2. `reserve_blob_extraction_publication` (an `update` of the unchanged preferred blob).
3. `publish_verified_blob_extraction_reservation`, bound to the verified artifact.
4. `promote_evidence_qualified_normalization` with the assessment's candidates.

Anything other than a `complete` generation raises and rolls everything back. Legacy facts are therefore replaced only by a complete verified set, atomically. A retry with the same request id returns the committed result, and a different request id is refused.

**No parallel truth path:**
- The bootstrap adds no publication or promotion logic of its own. It calls the existing A1 and A2 functions, and every one of their checks still applies: candidate identity, source binding, claim binding, the deferred pointer-consistency check and the processing fence.
- Assessment diagnostics use the same inventory check, classifier and claim-binding trigger as promotion.
- The TypeScript runner reuses `readCompleteBlobCandidateSet` (newly exported), `pickPreferredExtractionBlob`, `buildNormalizationCandidates` and `sha256Hex`.

## Database objects (`20261116126000_gate3_legacy_backfill_bootstrap.sql`)

**Replaced:**

| Object | Change |
|---|---|
| Index `source_output_generation_complete_source_key` | Now excludes `owner = 'normalization_shadow'`. Authoritative uniqueness is unchanged. Shadow diagnostics carry no authority (version 0, no publication), and the same blob is evaluated more than once. The first test run showed every assessment of a shadow-written blob failing with `23505` on this index. No `ON CONFLICT` target uses it. |
| Check `document_extraction_shadow_writes_operation_check` | Adds `assess`. |

**New:**

| Kind | Object |
|---|---|
| Table | `public.document_extraction_backfill_assessments` |
| Triggers | Immutability; processing fence (immediate and deferred) |
| Private helpers | `extraction_authority_private.bound_source_artifact`, `ordered_blob_ids` |
| RPCs (`service_role` only) | `record_legacy_backfill_assessment`, `record_legacy_backfill_failure`, `list_legacy_backfill_pending`, `bootstrap_legacy_extraction_authority` |

## Files changed

| File | Change |
|---|---|
| `supabase/migrations/20261116126000_gate3_legacy_backfill_bootstrap.sql` | New migration. |
| `lib/server/gate3LegacyBackfill.ts` | New runner. `assessLegacyDocuments` and `bootstrapLegacyDocument` work over an injected store; `createSupabaseLegacyBackfillStore` provides one backed by the RPCs. Storage access is injected, following the same contract as the source-identity backfill. |
| `lib/server/gate3LegacyBackfill.test.ts` | Six runner tests. |
| `lib/server/blobExtractionPublication.ts` | Exports `readCompleteBlobCandidateSet`; no behavior change. |
| `scripts/sql/verify-gate3-legacy-backfill.sql` | New disposable checks. |
| `scripts/verify-gate3-legacy-backfill-disposable.py` | New runner: replays every migration into a throwaway PG17 container, then runs the shadow-isolation and LEG checks. |

`lib/server/gate3BackfillPreparation.ts` and its file store are left in place. They have no production callers and are superseded by this runner. Removing them is a separate cleanup.

## Verification

All database runs used disposable `postgres:17-alpine`. Logs are in `logs/`.

**`verify-legacy-backfill.out`: 165-migration replay, then 15/15 shadow-isolation checks and 20/20 LEG checks.**

| Check | Result |
|---|---|
| L1 | Outcomes are correct for a pre-Gate-3 blob (`source_unbound`), bound complete, bound partial, changed bytes and no blob. Diagnostics are retained as `normalization_shadow` with no publication. Every document's active facts and blobs are byte-identical afterwards. 0 authority rows, publications, `normalization` generations or facts from a generation. |
| L2 | A partial candidate set and a preferred blob from another document are both refused. |
| L3 | A recorded failure keeps the document pending with its count. Terminal outcomes leave the list. The cursor is exclusive and pages are bounded. A diagnostics failure is retryable (`failed`), not a verdict. A resumed run finishes. |
| L4 | Bootstrap is refused in shadow mode with the mode error. |
| L5 | Cross-tenant assessment, failure record and bootstrap are refused (`42501`). The pending list stays within one organization. |
| L6 | Processing Hold refuses both assessment and bootstrap (`document_processing_write_fenced`). The held document is unchanged. |
| L7 | Bootstrap is refused, with the document unchanged, for: `source_unbound`, `evidence_incomplete`, `source_changed`, `no_extraction`; a blob added after assessment; a preferred blob edited after assessment; re-hashed bytes that differ; a storage version that differs; a superseded assessment. |
| L8 | Bootstrap gives authority version 1, a pointer that matches the publication, and the publication bound to the verified artifact. Blobs are unchanged, both legacy facts superseded, exactly the A2 fact active with its generation, and the guarded reader returns `complete`. No other document moved. |
| L9 | An exact retry returns the same publication and generation with no new rows. A second request is refused. |
| L10 | Uninitialized legacy documents are still refused by A1. A bootstrapped document joins the normal A1 path (reservation at version 1). |
| L11 | Re-assessing a bootstrapped document gives `already_initialized`. |
| L12 | `service_role` cannot insert into or update the ledger. `anon` and `authenticated` cannot execute the RPCs. |

**`codex-disposable-verifier.out`: Codex's authority verifier, with the new migration, exit 0.**
- 165-migration replay; audit t1–t4, t4d and inv2; claim binding; pointer consistency; A4 retry; A3 parity. All pass and no `BAD` verdicts.
- Its three FINDING probes are unchanged, as expected: they run in authoritative mode by design.
  - **LEG-2:** the probe uses a plain `reserve`, which still refuses. The bootstrap is the new path.
  - **LEG-3:** the probe inserts an authority row directly, which invalidates facts by design. That is now reachable only inside the atomic bootstrap.
  - **FLAG-OFF:** prevented by shadow mode (`f442dc4`).

**TypeScript:**

| Check | Result |
|---|---|
| Runner, adapter and preparation tests | 27/27 |
| `tsc --noEmit` | 0 errors (`--max-old-space-size=8192`; the default heap ran out of memory) |

## Owner decisions

1. **Pre-Gate-3 documents (`source_unbound`).**
   - Their blobs have no recorded verified source, so they can never be bootstrapped as they are.
   - The only path is to reprocess them in shadow mode before activation. The shadow writer then records a bound blob.
   - Reprocessing replaces each document's active facts with the current normalizer's output, as any reprocess does.
   - Whether, when and in what scope to reprocess is the owner's decision. Nothing here triggers it.
2. **Evidence-incomplete documents.**
   - Only typed-field PDF form observations verify. Every candidate on any other path (document type, mention flags, `evidence_v1`) is `unsupported` or `pending`.
   - So almost every real document assesses `evidence_incomplete`, and the bootstrap refuses it by design rather than lose its legacy facts.
   - After activation, A1 refuses to reprocess any such document. It stays legacy-served and frozen.
   - The options are: widen the evidence families; accept partial initialization, a reviewed contract that keeps legacy facts nonserving; or keep them uninitialized. This decision blocks activation.

## Known limitations

1. **Most documents cannot be bootstrapped yet.** The bootstrap only succeeds where the evidence-family gap allows; see owner decision 2.
2. **The one-hour freshness window is a constant.** Any later change to blobs or bytes is caught by the re-checks regardless.
3. **The binding records which artifact a blob was written from.** A later `update_shadow_blob_extraction` edit changes the payload, not the source. The assessment evaluates the current payload, and the bootstrap requires that payload's digest to be unchanged.
4. **Not run:**
   - a PostgREST-backed run of the Supabase store;
   - a real storage download;
   - the corpus end to end;
   - a build.

## Remaining blockers

- **Owner decisions 1 and 2** above.
- **Evidence-family coverage.**
- **Gate 2/Gate 3 migration integration:**
  - stale S3 blob `74335fd` must become `0e7c149`;
  - `20261109033515` must sort after Gate 2's `20261109120000`;
  - 10 verifier and CI scripts were changed by both lines;
  - rebase onto `35e3454`.
- **Final qualification:** build, PostgREST and combined replay.
- **Activation procedure:** an audited mode change with a backfill runbook is not designed.

## Independent review targets

1. Assessment cannot move authority or facts in either mode. Check every write in `record_legacy_backfill_assessment`.
2. Bootstrap cannot leave a partial state. Any non-`complete` promotion raises after the authority insert, and the A1-advance invalidation is rolled back with it.
3. Narrowing the index cannot weaken authoritative uniqueness. The predicate excludes only `normalization_shadow`.
4. `bound_source_artifact` accepts only `insert` ledger rows with an artifact that belongs to the same document and organization.
5. Bootstrap cannot be used as a bypass: it is reachable only in authoritative mode, for an `evidence_complete`, unchanged, freshly re-hashed document, through the existing A1/A2 functions.
6. The runner's `readCurrentSourceIdentity` returns no identity when the storage version changes during the download.
