# A1/A2 source-authority release runbook

Scope: migrations `20261109033515` (A1 blob authority), `20261110120000` and `20261110123000` (A2 normalization), `20261110220125` (A2-S1), `20261111032314` (A2-S2). Includes the application that publishes through them: R1 binds normalized facts inside every A1 publication.

**Status: not authorized.** Merging a migration to `main` applies it to production.

## 1. Why this release needs a maintenance window

The guards stay in the same migrations as their tables (no expand/contract split). Both alternatives were tested on a disposable Supabase PostgreSQL 17 + PostgREST stack, on 2026-11-11.

**With the guards enforced** (as designed), the deployed application `5a7fb05` writes directly:
- blob insert/update → refused **42501**. This is visible: processing fails.
- fact supersede/insert → refused **42501**. This is **silent**: the deployed normalizer ignores both errors, so the old facts stay `active`.

**With an expand-only schema** (guards removed), the same `5a7fb05` writes succeed. On a document the new application had already published:
- the A2 read boundary still reports `complete` at the old authority version;
- yet the active fact is the old application's unbound value;
- and A1's authority pointer no longer covers the newest blob.

So an expand window creates exactly the silent authority bypass this program exists to prevent. Making it safe would need new bypass-detection machinery: observer triggers, a bypass ledger, and read-boundary changes. That is a redesign and is not proposed.

**Consequence:** no `5a7fb05` instance may run against these migrations, in either form. The release is a hold → drain → migrate → backfill → deploy → verify → release sequence.

## 2. Prerequisites (all required before merge)

1. **Server-side processing hold.** None exists today. `/api/documents/process` runs synchronously and has no flag. The hold must ship in its **own** earlier release, so that the build running during the window honours it. Coordinating with operators is not a substitute.
2. **Merge in version order.** PR #305 (`1106`, `1107`), RPC fix `1109120000` and FDE `1108*` either merge first in version order, or these migrations are re-stamped after the production head at merge time. Read-only preflight in the SQL editor:
   ```sql
   SELECT max(version) FROM supabase_migrations.schema_migrations;
   ```
   It must be lower than every version being merged.
3. **Production backfill path.** `scripts/backfill-blob-extraction-authority.ts` refuses any non-loopback endpoint. Running it against production needs a separately reviewed variant, or an owner-authorized run with explicit read-only preflight and post-check.
4. **Application build.** The application deployed with these migrations contains R1 (`publishBlobExtraction` binds normalization; no direct fact writer exists). It is the only valid rollback target afterwards (§5).

## 3. Sequence

1. **Preflight (read-only)**
   - Ledger max version as above.
   - Blob anomalies, which must be 0:
     ```sql
     SELECT count(*) FROM document_extractions e JOIN documents d ON d.id = e.document_id
     WHERE e.field_key IS NULL AND e.organization_id IS DISTINCT FROM d.organization_id;
     ```
   - 2026-11-11 read-only census: 29 documents carry 117 blob rows (max 28 per document); 58 active legacy fact rows on 3 documents; no org mismatch, orphans or timestamp ties; no job queued or running since 2026-10-10; one document stale in `processing`.
2. **Hold.** Enable the processing hold. Confirm new process requests are refused.
3. **Drain.** Wait longer than the processing route's maximum duration (300 s default), then confirm both of these are empty:
   ```sql
   SELECT count(*) FROM document_analysis_jobs WHERE status NOT IN ('completed','failed');
   SELECT id FROM documents WHERE processing_status = 'processing';
   ```
   Resolve the document stuck in `processing` explicitly; don't reprocess it during the window.
4. **Merge.** The migrations apply. Each locking migration sets `lock_timeout = '10s'` (R5). A timeout fails the deploy cleanly: re-drain and retry, never force.
5. **Backfill.** Run the authority backfill for every document with blob rows.
   - Backfill records authority only.
   - Legacy fact rows stay `active` and read as `legacy_unverified` until that document's next publication rebinds them.
   - No automatic re-derivation: re-deriving can change fact values (the A1 divergence), and needs a committed baseline and a row-by-row diff first.
6. **Deploy verification.** Every production instance serves the R1 build. This is checked in Vercel, outside SQL.
7. **Verify (read-only)**
   - Every document with blob rows has an authority row.
   - No reservation older than 15 minutes.
   - `read_blob_source_output_generation(org, doc, 'normalization')` returns `legacy_unverified`, `complete`, or `uninitialized` (no blobs).
8. **Release the hold.** Process one disposable document. It should show:
   - authority version advanced;
   - facts with `source_generation_id`;
   - read boundary `complete`.

## 4. In-flight and queued work

- There is no background queue. `document_analysis_jobs` rows are created and processed inside the same request.
- A request that is in flight when the guards commit fails, either at blob insert (visible) or at fact write (silent, on `5a7fb05`). Hence hold plus drain.
- Daily crons (`forgewing-shadow-cleanup` 03:17 UTC, `workflow-assessment-sweep` 04:41 UTC) write neither table. Still, schedule the window away from them.

## 5. Rollback limits

- **Migrations are forward-only.** Never drop a guard by hand. Disabling enforcement would be a new, reviewed migration.
- **Application rollback is allowed only to builds containing R1.** Rolling back to `5a7fb05` or any pre-R1 build:
  - fails blob processing visibly;
  - **silently** freezes facts.
  - If a defect needs rollback, keep the hold on and fix forward.
- A2-S1/A2-S2 rollback is safe: they are inert with no route wiring, and `EIGHTFORGE_A2_S2_SHADOW_PUBLICATION_ENABLED` stays unset.

## 6. Operational notes

**Reservations (R10).**
- A completed publication deletes its reservation.
- A reserve without publish (crash between the two requests) keeps a full payload copy until the next reservation for the **same** document purges expired rows (15 minutes).
- Growth is bounded by abandoned attempts per document.
- A periodic sweeper (`DELETE … WHERE expires_at <= clock_timestamp()` in a privileged function) is a reasonable follow-up. It is not added here: it would introduce a new privileged deletion path.

**Fact history growth.** Every A1 publication rebinds normalization. Each diagnostics update, a 7b sibling rerun included, writes one new generation of identical facts and supersedes the previous one. Superseded rows are retained as history.

**Reprocess scripts (R8).** `scripts/reprocess-*.ts` only read `document_extractions` and write `documents.intelligence_trace`. They do not bypass the guards.
