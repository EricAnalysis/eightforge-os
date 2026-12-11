# Validator atomic publication: deployment, recovery and rollback

Migration `supabase/migrations/20261210010000_validation_run_atomic_publication.sql`
and the server path that calls it (`lib/validator/persistValidationRun.ts`).

**Status: applied in production on 2026-12-11 under owner authorization.** The
migration was recorded once in the production ledger by the Supabase GitHub
integration on merge `07c4d83`. The application was promoted as
`dpl_HCXVgvBX9zeF67U9fXkcFAhECuWF`. See the
[release record](../handoffs/atomic-persistence-migrations-release-2026-12-11.md).
Scheduling the recovery sweep still needs separate authorization. The
production deployment has no `CRON_SECRET`, so the recovery route answers
`503 recovery_not_configured` until the owner configures one. This publisher is
the main-adapted version. It is **not** V1-qualified: see [Deferred dependencies](#deferred-dependencies).

## What the migration adds

| Object | Purpose |
| --- | --- |
| `project_validation_publications` | One row per decided publication attempt: `published` or `refused_superseded`, the deciding actor, the activity count, and the downstream synchronization status and claim. |
| `project_validation_publication_changes` | One row per finding a publication affected: `created`, `carried` (with the exact evidence rows it replaced) or `resolved`. |
| `publish_validation_run(...)` (13 args) | Publishes one run in one transaction under the project row lock. Covers the findings, evidence, resolutions, project state, run completion, change history and activity events. It refuses stale, partial, superseded and cross-organization attempts. |
| `mark_validation_inputs_read` | Marks the time an attempt began reading its inputs. Used for supersession. |
| `claim_validation_downstream`, `check_validation_downstream_claim`, `record_validation_downstream_outcome` | Allow one downstream synchronization per project at a time. The lease is 15 minutes, which is longer than the 800 s maximum function duration. Every step is checked against the claim, and an outcome is recorded only with the claim token. |
| `enforce_validation_publication_authority` triggers | Refuse browser-role writes to runs, findings and evidence, and to `projects.validation_status` / `validation_summary_json`. |
| `activity_events_event_type_check` (widened) | Adds `validation_finding_resolved` and `validation_finding_changed`, which production's constraint lacks. Until now the best-effort logger silently dropped these events. |

All functions are `SECURITY DEFINER`, `search_path=''`, and executable by
`service_role` only.

## Pre-apply checks (read-only, on the target database)

```sql
-- 1. The event-type constraint is the one the migration expects to widen
--    (production's text as reproduced by 20260811170000). Any other value
--    means the target has drifted: stop.
SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conname = 'activity_events_event_type_check';

-- 2. None of the new objects exist yet.
SELECT to_regclass('public.project_validation_publications'),
       to_regclass('public.project_validation_publication_changes'),
       to_regprocedure('public.claim_validation_downstream(uuid,text,integer)');

-- 3. Size of the table the constraint change scans (it holds an exclusive lock while validating).
SELECT count(*) FROM public.activity_events;
```

The migration sets `lock_timeout = '10s'`. If it cannot take a lock in time
it fails as a whole and changes nothing; retry later.

## Deployment sequence

1. **Disposable qualification.** CI's `migration-fresh-replay.yml` runs
   these checks on a fresh replay:
   - `scripts/sql/verify-validation-run-atomic-publication.sql` (PB1–PB13)
   - `scripts/sql/verify-validation-run-atomic-publication-rollback.sql` (PR1–PR5)
   - `scripts/verify-validation-publication-concurrency.ts` (C1–C4)

   Never run these scripts against a hosted database.
2. **Apply the migration**, with the previous application still serving.
   The previous application keeps working: it writes these tables as
   `service_role`, which the authority boundary allows, and it never reads the
   new objects (proof PR1).
3. **Deploy the application change.** From now on every publication goes
   through `publish_validation_run`.
4. **Verify** with one manual validation run:
   ```sql
   SELECT run_id, outcome, activity_event_count, downstream_status, downstream_error
     FROM public.project_validation_publications ORDER BY decided_at DESC LIMIT 5;
   ```
   Expect `published`, `activity_event_count >= 1`, and `downstream_status = 'complete'`.
5. **Do not schedule the recovery sweep.** It stays operator-invoked until
   scheduling is separately authorized.

If the application is deployed **before** the migration, the required
input-read RPC fails before the normal request creates a run. If the
publication RPC is unavailable after run creation, the run is marked failed.
Both cases leave the published results untouched. Restore the previous
application until the required migration is authorized and verified.

## Compatibility matrix

| Application \ database | Not migrated | Migrated |
| --- | --- | --- |
| Previous | Today's behaviour | Works unchanged (PR1). Its `validation_finding_resolved` / `_changed` events are now accepted. |
| New | Fails closed: no publication, the run is marked failed | Atomic publication |
| Previous, after rollback | — | Works unchanged (PR5) |

## Failure recovery

| Situation | What happens | Operator action |
| --- | --- | --- |
| The migration fails | Single transaction; nothing applied | Fix the cause (usually lock timeout), retry |
| A publication fails mid-way | Nothing is applied: findings, evidence, project state, history and activity all roll back (PB2). The run is marked failed. | None. The next run publishes. |
| The process dies after the publication commits | The publication and its activity are durable. `downstream_status` stays `pending`, and its claim lease expires after at most 15 minutes. | Run recovery (below) after the lease expires |
| A downstream step fails | `downstream_status = 'failed'` with `downstream_error` | Fix the cause, then run recovery |
| A newer publication lands while an older sync is running | The older sync stops at its next step and releases its claim. The newer sync waits for the claim, then runs. | None |
| Recovery reports `busy` | Another synchronization of that project holds the claim | Retry later |
| The process dies before publishing | The run stays `running`, as before this change. It publishes nothing; a newer run supersedes it. | None |

### Listing unfinished synchronizations (read-only)

```sql
SELECT run_id, project_id, decided_at, downstream_status, downstream_attempts,
       downstream_error, downstream_claimed_by, downstream_claimed_until
  FROM public.project_validation_publications
 WHERE outcome = 'published' AND downstream_status IN ('pending', 'failed')
 ORDER BY decided_at;
```

### Running recovery

The route is `POST /api/internal/validation-downstream-recovery` with
`Authorization: Bearer $CRON_SECRET`. The body is optional:
`{ "runId": "<uuid>", "limit": 1..50, "dryRun": true|false }`.

1. Run a dry run first: `{ "dryRun": true }`. It lists the eligible publications:
   - `failed` publications
   - `pending` publications older than 5 minutes with no live claim

   It changes nothing.
2. Target one publication: `{ "runId": "<uuid>" }`. This bypasses the
   5-minute staleness rule, but never a live claim.
3. Or sweep: `{ "limit": 10 }`.

Each entry reports `complete`, `failed`, `superseded`, `pending`, or
`skipped` with a reason (`busy`, `run_not_complete`, `published_state_missing`).
Overlapping sweeps never duplicate decisions, execution items or activity: the
claim admits one synchronization per project (C4, PB12, and the unit test
"overlapping recovery sweeps sync once").

## Rollback

1. **Drain first.** Run recovery until the listing query above returns
   nothing, or accept that the remaining `pending`/`failed` rows stay
   unfinished. After a rollback nothing resumes them.
2. **Revert the application** to the previous build. The new build needs the
   functions that the rollback drops.
3. **Run the rollback** as one transaction:
   ```
   psql --single-transaction -v ON_ERROR_STOP=1 -f scripts/sql/rollback-20261210010000-validation-run-atomic-publication.sql
   ```
4. **Verify** (PR2–PR4 prove each of these):
   - `to_regprocedure('public.publish_validation_run(uuid,uuid,uuid,timestamptz,uuid,text[],text,jsonb,jsonb,jsonb,uuid[],uuid[],jsonb)')` is null.
   - The authority function and all four triggers are gone. The four trigger
     names do not share one suffix, so check by function, not by name pattern:
     ```sql
     SELECT to_regprocedure('public.enforce_validation_publication_authority()') AS fn,  -- expect null
            (SELECT count(*) FROM pg_trigger
              WHERE tgname IN ('projects_validation_publication_authority',
                               'project_validation_runs_publication_authority',
                               'project_validation_findings_publication_authority',
                               'project_validation_evidence_publication_authority')) AS triggers;  -- expect 0
     ```
   - The row counts of both tables and of the publications' activity events are unchanged.

The rollback **removes** the functions and the authority triggers. Member write
permissions revert to exactly what the RLS policies define. Outstanding
claims are cleared.

It **keeps** all of the following, with no row deleted or rewritten:
- every ledger row: outcomes, downstream status, attempts and errors
- every change-history row, including replaced evidence
- every activity event
- the widened event-type constraint

Re-enabling later needs a new forward migration that recreates the functions
and triggers. It must not recreate the tables.

## Database authority boundary

| Writer | Runs / findings / evidence | `projects.validation_status`, `validation_summary_json` | Other project columns, project delete |
| --- | --- | --- | --- |
| `anon`, `authenticated` (members via RLS) | Refused (`42501 validation_publication_authority_required`, PB13) | Refused (PB13) | Unchanged: allowed by RLS, and cascades still work (PB13) |
| `service_role` (all application code) | Allowed | Allowed | Allowed |
| Table owner (`postgres`; migrations, FK cascades) | Allowed | Allowed | Allowed |

The server role is **not** fenced to the publication function. Direct
`service_role` writes remain necessary for:
- the previous application
- run creation (`insertRunRow`) and `markRunFailed`
- human resolution routes
- execution-item linking

Fencing these needs the deferred run-ownership and completion fences.

## Deferred dependencies

These are not provided by this migration and are required before calling the
publisher V1-qualified. None of them depends on the A1/A2 source-promotion
tables (D2): the fence mechanisms run on main's own Validator input inventory.
The first two are implemented, unapplied, by S1:
`20261211120000_validation_authority_input_fence.sql`, a draft PR on
`claude/eightforge-canonical-authority-2d23b6`. See the
[integration plan](../architecture/a1a2-canonical-authority-integration-plan.md)
and the [S0 closure record](../handoffs/canonical-authority-s0-closure-2026-12-11.md).
Until S1 is applied, production behaves as described in this runbook:

- **Input-revision freshness.** Supersession uses the time an attempt began
  reading its inputs, not a proof that the inputs it read are still current.
- **Run leases (run ownership).** Any server process can publish any
  `running` run. Nothing reaps a run whose process died before publishing.
- **Approval authority fencing.** The approval snapshot and approval actions
  run after the commit, best-effort. They are not fenced to the publication
  they follow.
- **Server-role write fencing.** See the authority boundary above.

## S1: authority-input fence and run leases (20261211120000)

**Status: draft, unapplied.** Applying this migration to production needs
independent acceptance and explicit owner authorization of the exact
migration. A merge to `main` may apply it through the Supabase integration.

### What it adds

- **Authority-input revision.** `projects.authority_input_revision` is bumped
  in the writer's own transaction by statement triggers on the 13 Validator
  input tables, and by the project-row trigger on `validation_phase` and
  `organization_id`. The bump applies to every write path: PostgREST, RPCs
  such as `record_document_fact_anchor`, cascades and TRUNCATE.
- **Run binding and lease.** The server creates the run, then
  `mark_validation_inputs_read(org, project, run)` binds it before any input
  is read. The binding records the database clock, the current revision, the
  latest publication, a lease token and a lease of 15 minutes. In the same
  call it retires the project's runs whose lease expired
  (`terminal_reason = lease_expired`, with a `status_changed` activity event).
- **Publication fence.** `publish_validation_run` takes a lease token instead
  of `p_inputs_read_at`. It refuses in these cases, and each refusal fails
  only the run and is recorded in the ledger:
  - `refused_lease_expired` when the lease ended;
  - `refused_inputs_changed` when the revision moved or another publication
    committed after the binding.

  A wrong or missing token, an unbound run and a run that is not running are
  refused (55000) with nothing recorded. Findings, evidence, resolutions,
  project state and activity never change on refusal.
- **Ownership.** The following are database-owned:
  - the binding, lease, revision, run identity and completion;
  - the terminal reasons `lease_expired`, `inputs_changed` and `superseded`.

  The server records only `worker_failed` on its own running run. A completed
  run, and a run with a recorded terminal reason, is final for the server
  role.

### Application behavior

`runValidationFlow` creates and binds a run before reading inputs, then
publishes under that binding.

- **Re-execution:** only on `refused_inputs_changed` where the revision moved.
  - At most **3 executions** per request (`VALIDATION_INPUT_FENCE_MAX_EXECUTIONS`).
  - A re-execution starts only while the time already spent plus the previous
    execution's duration fits **240 s** (`VALIDATION_REQUEST_EXECUTION_BUDGET_MS`).
  - Within each execution, the existing stale-read re-plan makes at most 3
    publish calls (`VALIDATION_PUBLICATION_MAX_ATTEMPTS`). The bound is 3 runs
    and 9 publish calls per request.
- **When the attempts run out:** the request fails with code
  `VALIDATION_INPUTS_CHANGING`. The message names the stop reason and says the
  published result stands; the Validator tab shows it to the operator.
- **Not re-executed:**
  - superseded, lease expired or stale-read exhausted;
  - a publication that intervened without an input change: it published the
    same authority inputs;
  - authorization (42501) and every other error.
- **No duplicate side effects:** a refused run applies nothing. Decisions,
  execution items, approvals and the canonical shadow run only after the one
  successful publication.

### Pre-apply checks (read-only)

```sql
-- Ledger head must be 20261210010000 (S1 sorts after it).
SELECT max(version) FROM supabase_migrations.schema_migrations;
-- In-flight runs. Old-application runs that are still running when the
-- migration applies cannot publish afterwards (validation_inputs_unfenced).
-- Drain recent ones, or accept that they fail closed. Historical orphans are
-- left as they are.
SELECT id, run_at, now() - run_at AS age FROM public.project_validation_runs
 WHERE status = 'running' ORDER BY run_at DESC;
```

### Deployment order and compatibility

| Database | Application | Behavior |
| --- | --- | --- |
| #334 | #334 | Current production. |
| S1 | #334 (old) | Fails closed. A new request's two-argument `mark_validation_inputs_read` call fails before any run is created. A request already in flight fails at its `timestamptz` publish call, and its run is marked failed. Nothing is published, and the previous published result stands. |
| S1 | S1 | Fenced publication. |
| #334, after the S1 rollback | S1 | Fails closed. The binding RPC is missing, so the run fails (`worker_failed`) and nothing is published. |
| #334, after the S1 rollback | #334 | Works. A run bound under S1 and in flight at the rollback still publishes through the restored publisher (RB3). |

Apply the migration, then promote the S1 build. Between the two steps,
validations fail closed. Existing runs are not rewritten:

- Complete runs keep a NULL bound revision ("completed before the fence").
- Running runs without a lease, including historical orphans, are never
  retired by a binding and cannot publish.

The migration's NOTICE reports both counts.

### Post-apply verification (read-only)

```sql
SELECT version FROM supabase_migrations.schema_migrations WHERE version = '20261211120000';
SELECT count(*) FROM pg_trigger WHERE tgname LIKE 'authority_input_fence_%' AND NOT tgisinternal;  -- 53 (13 tables x 4, plus the project row)
SELECT pg_get_function_identity_arguments('public.mark_validation_inputs_read'::regproc);           -- p_organization_id uuid, p_project_id uuid, p_run_id uuid
SELECT has_function_privilege('authenticated', 'public.publish_validation_run(uuid,uuid,uuid,uuid,uuid,text[],text,jsonb,jsonb,jsonb,uuid[],uuid[],jsonb)', 'EXECUTE');  -- false
```

The first S1 publication is checked like the #334 first publication (step 4
above). Expect `inputs_authority_revision` and `decided_authority_revision` on
its ledger row.

### Rollback

1. Roll traffic back to the #334-era build. On the migrated database it fails
   closed, so step 2 follows promptly.
2. Run, as one transaction:

   ```
   psql --single-transaction -v ON_ERROR_STOP=1 -f scripts/sql/rollback-20261211120000-validation-authority-input-fence.sql
   ```

   It drops the fence triggers and functions and restores the 20261210010000
   `mark_validation_inputs_read(uuid, uuid)` and `publish_validation_run`
   bodies byte for byte, with their grants. It keeps:
   - every S1 column;
   - every ledger row, including `refused_inputs_changed` and
     `refused_lease_expired`, under the widened constraint;
   - every change-history row and activity event.

   No row is deleted or rewritten (RB1–RB3). The migration re-applies cleanly
   afterwards (RB4).
3. A git revert of the merge does not roll back the database. Schema rollback
   needs separate authorization.
