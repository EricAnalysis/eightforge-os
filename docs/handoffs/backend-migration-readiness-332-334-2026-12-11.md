# Migration readiness for PRs #332 and #334

December 11, 2026

> **Superseded by the release.** The owner authorized both migrations, and
> they were applied and promoted the same day. See the
> [release record](./atomic-persistence-migrations-release-2026-12-11.md).
> The text below is the pre-authorization readiness state.

Both migrations require explicit owner authorization before merge or application. Neither migration is present in the non-migration release. The recovery endpoint has no schedule.

| PR | Exact migration | Qualified SQL commit | Readiness |
| --- | --- | --- | --- |
| [#332](https://github.com/EricAnalysis/eightforge-os/pull/332) | `20261205010000_atomic_document_fact_anchor.sql` | `b7db77d1e893c61bd102cab7ee1427790ef227a7` | Database and application evidence available. Approval and controlled rollout pending. |
| [#334](https://github.com/EricAnalysis/eightforge-os/pull/334) | `20261210010000_validation_run_atomic_publication.sql` | `faefed542e7a7d0909234259dda57c62cb4e195f` | Database evidence available. Application correction at local `bd9bbf0b61a8d1093315defccf044a2ebd044bc8` passed 112 focused tests and TypeScript on the integrated non-migration tree. Reconcile the draft branch and obtain final merge CI when authorized. |

## Production catalog

Read-only queries through the authenticated Supabase SQL Editor targeted `eightforge-os` main production. PostgreSQL reported 17.6. The most recent recorded migration, `20261105120200`, matches the latest migration in the released Git tree. Neither candidate version was in the ledger. The fact-anchor RPC, publication ledger, publication change history, claim RPC, publisher RPC and publication authority triggers were absent.

The `activity_events_event_type_check` matched the previous constraint in `20260811170000_reconcile_production_schema.sql`. It excludes the two event types #334 adds. The activity table contained 2,515 rows at the time of the read. The fact-anchor table exists with RLS enabled. The production service role has both insert and update privileges, and the authenticated role currently has table write privileges subject to RLS. [Production SQL Editor](https://supabase.com/dashboard/project/jpzeckefppmiujwajgvk/sql/new)

## #332 atomic fact anchors

The fact and rate-schedule anchor routes obtain actor context on the server and call `recordDocumentFactAnchor`. The migration restricts execution to `service_role`, verifies document and override organization and document scope, locks the document row, and commits demotion, insertion and activity together. The rate-schedule route changes only the relevant anchor types. The existing routes also use the service role, so the grant change preserves their access during a database-first rollout. Reads use the existing tables and row shape.

Claude's PostgreSQL 17 disposable replay and the exact PostgreSQL 16 CI run prove FA1–FA6. These cover first anchor, replacement and journal, failure after demotion, tenant and override isolation, anchor-type scoping, and RPC grants. The final route tests also cover missing-RPC refusal. [PostgreSQL 16 proof](https://github.com/EricAnalysis/eightforge-os/actions/runs/48609592893/job/149377957484)

If authorized, apply and verify the exact migration before promoting its caller. Verify the ledger immediately after merging because the Supabase integration can apply migrations. Old application rollback can leave the additive RPC and tighter browser grants in place. If a schema rollback is approved too, retire the RPC only after callers are reverted and restore the prior grants only as explicitly intended. Preserve all anchor, override and activity records.

## #334 atomic Validator publication

The production Validator trigger acquires its input-read timestamp before assembling source data. The server publication RPC locks the project and run, verifies the organization and triggering actor, rejects partial or stale publication reads, and commits findings, evidence, history, activity, run completion and project summary together. The RLS-backed authority triggers deny direct browser-role mutations while allowing old service-role application writes and existing human resolution paths. The recovery route uses the existing server secret, a bounded batch and per-project claim. It replays downstream synchronization from the committed result and stops at the next step after supersession.

The integrated application correction wires skipped rule IDs into the publisher, includes held findings in the project state and approval inputs, and protects decisions linked to held findings during suppressed-decision closure. Targeted recovery dry runs now report a live claim as busy. The correction preserves the exact migration, rollback SQL, and SQL proof assets from `faefed5`.

| Cases | Evidence from the final SQL candidate |
| --- | --- |
| PB1–PB4 | Cross-organization refusal, mid-publication rollback, stale and partial read refusal with human resolution preserved, atomic projection with held findings preserved. |
| PB5–PB9 | Exact replay and conflicting replay refusal, older-run supersession, claimed downstream status, running-state requirement, RPC ACL. |
| PB10–PB13 | Durable actor-attributed activity, evidence replacement history, project claim exclusivity and expiry, browser write denial with previous service-role writers and project operations intact. |
| PR1–PR5 | Old application writes after migration, ledger and evidence retention, function and trigger removal, restored RLS authority, old application writes after rollback. |
| C1–C4 | Concurrent same-run replay, superseded attempt refusal, stale read and retry, one downstream claim per project. |

The exact PostgreSQL 16 CI run recorded every case and all four two-session outcomes. Claude's disposable PostgreSQL 17 qualification supported the same SQL paths. No migration harness ran against hosted production. [PostgreSQL 16 proof](https://github.com/EricAnalysis/eightforge-os/actions/runs/48639950288/job/149486460824) · [Operational runbook at the reviewed PR tip](https://github.com/EricAnalysis/eightforge-os/blob/faefed542e7a7d0909234259dda57c62cb4e195f/docs/runbooks/validation-publication.md)

## Authorization and rollback

If both migrations are approved, apply them in timestamp order, `20261205010000` then `20261210010000`. Recheck the catalog and migration ledger before each merge and immediately afterward. Stage the corresponding application only after the required schema is present. A future manual validation or anchor-write smoke changes production data and needs separately scoped authorization. The recovery sweep, including its schedule, remains disabled pending authorization.

For #334, carry forward the known authority limits. Input timestamps order attempts without proving that every source revision stayed current. A crashed worker has no run lease or automatic reaper. Trusted service-role writers remain outside the publication RPC fence. Approval snapshots and actions occur after publication and lack a publication fence. This migration qualifies the main-compatible transaction and retry boundary. A V1 authority cutover still requires those separate dependencies.

For a #334 rollback, first drain or explicitly account for pending downstream work, then restore the previous application. The compensating rollback removes the publisher and triggers and clears process claims while retaining the publication ledger, finding change history, replaced evidence, activity rows, and widened event constraint. A later re-enable needs a forward migration that reuses the retained tables. Keep the last known good application deployment available independently of any database decision.
