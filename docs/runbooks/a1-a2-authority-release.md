# A1/A2 source-authority release runbook

> Gate 3 integration note (2026-11-15): the prerequisites and sequence below
> describe the earlier Gate 3 branch before Gate 1 merged. Gate 1 merge
> `56a3906` supplies a server-side Processing Hold, admission ledger, and
> `document_extractions` write fence through migrations `20261105120000`,
> `20261105120100`, and `20261105120200`. Do not use the older statement in
> §2 that no hold exists. Deployment status must be checked against the live
> migration ledger; a Git merge alone does not prove deployment. The Gate 3
> release remains blocked until Gate 2's final migration head and application
> revisions are known and the exact combined chain is replayed in a disposable
> database. Never activate consumers during shadow comparison.

**Restamping (done on `claude/gate3-gate2-integration`, 2026-11-16):** Gate 2's
final migration head is `20261109120000` (RPC refusals, release candidate
`35e3454`). The only unapplied Gate 3 file that sorted below it, A1
(`20261109033515`), is restamped to `20261109130000` with its SQL content
unchanged; every later Gate 3 file (`20261110120000` onward) already sorts
above the head. No function is defined by both the RPC migration and any Gate 3
migration, so the order change does not alter any final definition. Filename
references were updated in the same commit. Do not restamp a version already
applied in production: check the live migration ledger first, and if Gate 2's
recorded production head differs from `20261109120000`, restamp again. Replay
the exact combined Gate 1 → Gate 2 → Gate 3 chain before release approval.

## Gate 3 cutover controls

1. Obtain a platform-owner release decision. Confirm Gate 1 is deployed and
   the hosted admission header passthrough is qualified. Confirm the final
   Gate 2 migration head, restamp only unapplied Gate 3 migrations above that
   head if required, and replay that exact chain in a disposable database.
2. Hold document processing, then use the authoritative Gate 1 drain state.
   Queued jobs and document status counts are diagnostics; they are not proof
   of drain. Revoke remaining admissions only under the reviewed Gate 1
   procedure. Keep the hold active on a failed migration or application check.
3. Confirm every A1/A2 PostgREST publication writer carries a valid admission
   and that closed, expired, revoked, and superseded admissions refuse writes.
   Retire old application writers before applying guarded migrations. Direct
   SQL backfill is a separate privileged release action, outside this fence.
4. Apply the approved migrations and matching application build. Prepare
   backfill assessments first: independently verify source bytes and each
   applicable claim, persist per-document classifications and checkpoints,
   reconcile failures, then seek a separate authority-publication decision.
   Do not infer source identity from a path or recorded digest alone.
5. Freeze the Golden Project, Goodlettsville, MDOT, STL, and MVSU Validator
   inputs, operator decisions, and A2 generation IDs. Compare normalized
   inputs, material findings, quantities, and rates with source evidence for
   each delta. Run the read-only comparison twice with identical inputs and
   require identical output. Differences remain review items until adjudicated.
6. Confirm every guarded consumer reports an explicit nonserving state for
   pending, partial, failed, or stale generations. Require a platform-owner
   decision before enabling consumer serving or releasing the hold.

The read-only preparation and comparison seams are
`lib/server/gate3BackfillPreparation.ts` and
`lib/validator/a1a2ShadowComparison.ts`. A local single-process checkpoint
journal is available in `lib/server/gate3BackfillFileStore.ts`. It requires a
caller-supplied independent evidence verifier and has no publication method;
it is not a production database checkpoint. A production adapter and a
separately reviewed publication step remain release dependencies.

For offline Validator comparison, capture each cohort member twice using the
same source input digest, operator decision IDs, and generation IDs. Supply a
JSON manifest with entries shaped as:

```json
[{"label":"Golden Project","legacy":"golden-legacy-1.json","a2":"golden-a2-1.json","repeatLegacy":"golden-legacy-2.json","repeatA2":"golden-a2-2.json"}]
```

Each frozen snapshot has `projectId`, `inputDigest`, `generationIds`,
`operatorDecisionIds`, and arrays named `normalizedInputs`,
`materialFindings`, `quantities`, and `rates`. Each array row has a stable
`key`, typed `value`, and `sourceEvidence` reference list. Run
`npx tsx scripts/gate3-compare-validator-shadow.ts <manifest.json>`.
The CLI reads only the supplied local files, compares both independent runs,
and prints deterministic differences; it makes no production calls or writes.
Unexplained or review-classified differences are not automatic approvals.
Frozen cohort captures and independent parity qualification remain pending.

Scope: migrations `20261109130000` (A1 blob authority), `20261110120000` and `20261110123000` (A2 normalization), `20261110220125` (A2-S1), `20261111032314` (A2-S2), `20261115153229` (verified A1 publication), and `20261115163300` (evidence-qualified A2 generations and guarded read). The last two migrations close the earlier authority gaps and must be applied in that order after the final Gate 2 head. This runbook is preparation only.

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

1. **Server-side processing hold.** Gate 1 provides the hold and write fence. Verify their migrations and compatible application are deployed, then qualify hosted admission-header passthrough before relying on a drain. Coordinating with operators is not a substitute.
2. **Merge in version order.** PR #305 (`1106`, `1107`), RPC fix `1109120000` and FDE `1108*` either merge first in version order, or these migrations are re-stamped after the production head at merge time. Read-only preflight in the SQL editor:
   ```sql
   SELECT max(version) FROM supabase_migrations.schema_migrations;
   ```
   It must be lower than every version being merged.
3. **Production backfill path.** The older pointer-only `scripts/backfill-blob-extraction-authority.ts` cannot establish Gate 3 source or claim authority and must not be used for Gate 3 promotion. The preparation journal above is local and read-only. A production adapter with independent source-byte and claim verification, durable database checkpoints, and a separately authorized publication step remains required.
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
3. **Drain.** Require Gate 1's authoritative `drain_state = drained`. The following older checks are diagnostics only:
   ```sql
   SELECT count(*) FROM document_analysis_jobs WHERE status NOT IN ('completed','failed');
   SELECT id FROM documents WHERE processing_status = 'processing';
   ```
   Resolve any document stuck in `processing` explicitly; don't reprocess it during the window. Do not substitute elapsed time for a drained admission state.
4. **Merge.** The migrations apply. Each locking migration sets `lock_timeout = '10s'` (R5). A timeout fails the deploy cleanly: re-drain and retry, never force.
5. **Backfill decision.** Prepare and review per-document source/claim evidence classifications. Do not use the old pointer-only backfill against Gate 3. A separate approved publication implementation and decision are required; legacy-unverified rows remain nonserving under the guarded contract. Do not re-derive facts or promote a path/hash assumption.
6. **Deploy verification.** Every production instance must run the exact reviewed Gate 3 build before any protected writer resumes. Verify this outside SQL. Keep `EIGHTFORGE_A2_GUARDED_SERVING_ENABLED` unset during shadow comparison.
7. **Verify (read-only)**
   - Every authoritative A1 pointer has an immutable, source-bound current publication; classify every legacy blob without one.
   - No reservation older than 15 minutes.
   - `read_a2_current_document_facts` reports explicit complete, pending, partial, failed, stale, or uninitialized status; no stale fact is returned as current.
8. **Release decision.** Only after independent source, migration, PostgREST, Validator, and consumer checks, obtain platform-owner approval to release the hold. Process one disposable document. It should show:
   - authority version advanced;
   - an immutable publication and evidence verdicts;
   - complete serving only when every candidate is verified.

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
