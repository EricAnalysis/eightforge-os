# A2-S2 spreadsheet generation publication

The existing `processDocument` transaction-data spreadsheet job remains the processing owner. It downloads workbook bytes, records their immutable extraction source-artifact identity, parses and normalizes those same bytes, and writes the existing legacy transaction tables. A2-S2 can then publish the already normalized records as a separate source-bound generation.

`EIGHTFORGE_A2_S2_SHADOW_PUBLICATION_ENABLED=1` enables this additional publication path. The default is off. This setting must stay off for production serving until the source selection, publication, contribution, and read cutover are separately qualified. No application route selects a spreadsheet source or approves project contribution automatically.

When enabled, publication requires a stable storage object version, a digest of the downloaded bytes matching the persisted artifact, matching immutable storage coordinates, and a selected source authority version. The database rechecks document/project eligibility and selected authority on begin and completion. The shadow path accepts at most 3,000 normalized rows per job, so it adds at most 20 sequential 150-row batch requests. Larger workbooks remain on the legacy path until a separate runtime qualification. Batches use stable JSON digests and are replayed under the processing job ID. A caught staging or finalization error records failed-generation evidence; an interrupted process may leave a nonserving staging generation for exact job replay.

Publication errors are logged separately and do not change legacy document/job statuses or `transaction_data_datasets` and `transaction_data_rows` serving. A completed generation does not establish project contribution, canonical Project Truth, Validator convergence, or billing eligibility. The secondary `/api/jobs/process/[jobId]` endpoint performs blob analysis and does not own transaction-data canonical persistence; it does not publish A2-S2 generations.

For a disposable PostgreSQL 17/PostgREST benchmark, apply `scripts/sql/seed-a2-s2-processing-benchmark.sql` to a fresh migrated test database and run `A2_S2_BENCH_URL=<local PostgREST URL> A2_S2_BENCH_JWT_SECRET=<disposable JWT secret> npx vitest run lib/server/spreadsheetGenerationProcessing.benchmark.test.ts`. The benchmark exercises the actual source resolver, generation publisher, and legacy transaction writer with the same 1,500 synthetic normalized rows. It must never point at production. Its source bytes are a synthetic identity fixture; parser time is excluded.

## Disposable regression proofs

Run these against a disposable Supabase PostgreSQL 17 + PostgREST stack only, never production. The stack has all migrations applied, and `auth.role()`/`auth.uid()` read `request.jwt.claims`, as hosted Supabase does.

**A2-S2 processing integration (18 scenarios).**
- Seed with `scripts/sql/seed-a2-s2-processing-regression.sql`.
- Run `A2_S2_REGRESSION_URL=<url> A2_S2_REGRESSION_JWT_SECRET=<secret> npx vitest run lib/server/spreadsheetGenerationProcessing.postgrest.test.ts`.
- It drives the real resolver and publisher through the production `supabase-js` client.

**A1 publication → A2 normalized-fact binding (R1).**
- Seed with `scripts/sql/seed-a2-fact-binding-regression.sql`.
- Run `A2_FACT_BINDING_URL=<url> A2_FACT_BINDING_JWT_SECRET=<secret> npx vitest run lib/server/blobExtractionPublication.postgrest.test.ts`.

Both suites skip when their environment variables are absent. Release sequencing for A1/A2 is in `docs/runbooks/a1-a2-authority-release.md`.
