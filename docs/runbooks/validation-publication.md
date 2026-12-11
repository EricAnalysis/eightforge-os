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
