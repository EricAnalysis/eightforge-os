# Canonical authority integration: S0 closure

December 11, 2026

S0 closes the production baseline that the
[A1/A2 canonical authority integration plan](../architecture/a1a2-canonical-authority-integration-plan.md)
builds on, and records the owner decisions D1–D6. It is documentation only. No
code, SQL, configuration or production state changes with it. S1 is reported
separately as a draft migration PR (see [S1 status](#s1-status)).

## Production baseline

| Record | Value |
| --- | --- |
| Main | `07c4d83d69029fb25d4d15a0b25f51f8d7b38186` (#334 merge) |
| Production deployment | `dpl_HCXVgvBX9zeF67U9fXkcFAhECuWF` |
| Production migration ledger head | `20261210010000_validation_run_atomic_publication`, 148 rows |
| #332 migration | `20261205010000_atomic_document_fact_anchor.sql`, SHA-256 `f7fdd2126224b6805d38ba8f970ed2ef1457527529c8eab085d4c63ace0a2f6d`, qualified at `b7db77d`, merged as `aea9ca3` |
| #334 migration | `20261210010000_validation_run_atomic_publication.sql`, SHA-256 `8e92bb16e59530736314e3ec23ef664cb03b9e35b6209e151190d2ae1decd496`, qualified at `faefed5`, merged as `07c4d83` |
| Rollback targets | Traffic: `dpl_ASPrtDb5fTXZBvguxwMnnBvdGyod` (Phase 1), then `dpl_5rjwFQCDVh3j9F21pttcshFdW64i` (#335). Schema: `scripts/sql/rollback-20261210010000-validation-run-atomic-publication.sql`, which needs separate authorization. |

The [release record](./atomic-persistence-migrations-release-2026-12-11.md) holds the
full pins, trees, CI links, catalog verification and rollback procedure. Applied
migrations are never renumbered or modified. Recovered, unapplied migrations get
forward-only versions above `20261210010000`. See the plan's restamp map (§10).

## Owner decisions

The plan's §9 records D1–D6 and how each is applied. In short:

- D1: local-only history is preserved, not published.
- D2: S1–S3 come before A1/A2.
- D3: the anchor writer owns override compatibility.
- D4: every run gets a lease, carried by S1.
- D5: the S4 window and hosted shadow processing are deferred, and the cohort is prepared.
- D6: SQL is withhold-only under TypeScript business rules.

## D1 preservation

- **Tags.** There are 83 annotated tags, `refs/tags/preserve/2026-12-11/<branch>`, in `C:\Dev\eightforge-os`. One exists for every local branch that has no `origin/` counterpart and is not merged into `origin/main`. They include all V1 and Gate 3 lineages, among them `claude/field-relational-intelligence` (`8addf27`) and `claude/gate3-complete` (`4855e85`). Branches and stashes are untouched. They are not pruned or garbage-collected.
- **Encrypted backup.** It lives in `C:\Dev\eightforge-backups\d1-2026-12-11\` on the engineering workstation, outside every repository:
  - `eightforge-local-refs-2026-12-11.bundle.gpg`: a `git bundle` of the 83 tags, AES-256 symmetric (gpg), 47,165,052 bytes, SHA-256 `8D84B36167A3BBE4BD8D3C0D0B6B3BBE27E411603170191E8A7B0C75FED1FE7A`.
  - The plaintext bundle's SHA-256 is `CB1D4F61175C7A44B963D2F232662F4331B3C732BB61D4499651A19BBAF6B559`.
  - `manifest.tsv` lists each ref, its peeled commit and its tag object.
  - The passphrase is stored only in `passphrase.dpapi`, protected by Windows DPAPI for the current user. It is never printed or committed.
- **Recoverability.** It was verified at creation and again at S0 closure:
  - decrypt;
  - plaintext hash matches;
  - `git bundle verify` passes;
  - fetch into an empty bare repository;
  - the restored refs equal the manifest and the live tags, 83 of 83;
  - `git fsck --connectivity-only` exits 0;
  - the temporary copies are deleted.
- **Not done, by decision:** nothing was pushed to the public repository. A second, off-machine copy of the encrypted bundle is an owner decision. The workstation is currently the only location.

## Runbook correction (D2)

The [publication runbook](../runbooks/validation-publication.md) "Deferred
dependencies" section now:

- states that the input-revision fence and run leases do not depend on the A1/A2 tables;
- names S1 as their draft delivery;
- keeps approval fencing (S2) and the remaining server-role fencing listed as open.

The qualified #334 migration bytes and proof assets are unchanged.

## Recovery configuration proposal (no change made)

`CRON_SECRET` stays unconfigured. Three routes read it:

- the Validator recovery route;
- `forgewing-shadow-cleanup` (scheduled daily in `vercel.json`, deletes shadow artifacts);
- `workflow-assessment-sweep` (scheduled daily, runs paid assessments).

Vercel Cron authenticates with that one secret. Configuring it would activate all three.

**Minimal proposal:**

1. **Dedicated secret.** `/api/internal/validation-downstream-recovery` reads a dedicated `VALIDATION_RECOVERY_SECRET` instead of `CRON_SECRET`.
   - The route keeps its fail-closed behavior: when the variable is absent, it answers 503 `recovery_not_configured`.
   - It keeps the constant-time bearer comparison.
   - It keeps the request bounds: `limit` 1–50, UUID `runId`, boolean `dryRun`.
   - It keeps per-project downstream claims, the `dryRun` mode and the ledger-recorded outcomes.
   - The other two routes are untouched, so setting the new variable activates nothing else.
   - The change is about 5 lines in the route plus its existing test file (`validationDownstreamRecoveryRoute.test.ts`).
2. **Manual activation.** Recovery is not added to `vercel.json`. Operators run it by POST, in three steps:
   - first `{"dryRun": true}`;
   - then one `{"runId": …}`;
   - then bounded batches.
3. **Scheduling.** Scheduling stays a later, separate decision. Vercel Cron sends only `CRON_SECRET`, so a schedule would need an external scheduler that holds the dedicated secret. The alternative is to split the existing sweeps off `CRON_SECRET` first.

Implementing this needs its own small PR. Setting the production variable needs owner authorization. Neither is part of S0.

## Outstanding production verification gates

| Gate | State |
| --- | --- |
| First live Validator publication through `publish_validation_run` | **Open.** `project_validation_publications` was empty at release. Check the next naturally triggered or separately authorized run with runbook step 4: expect `published`, `activity_event_count >= 1`, `downstream_status = 'complete'`. Do not trigger one without authorization. |
| Validator recovery activation | **Open.** Blocked on the proposal above. The route answers 503 today. |
| Five historical `running` runs, May 26 to October 10 | **Recorded, untouched.** They cannot publish. S1 neither retires nor rewrites them (see S1 status). Disposing of them needs a separate decision. |
| Authenticated read-only smoke of the #332/#334 release | Recorded in the release record (`04e7bf6`). |
| S1 hosted application | **Not authorized.** S1 stays a draft until independent acceptance and explicit migration authorization. |

## S1 status

- **Branch:** `claude/eightforge-canonical-authority-2d23b6`, a draft migration PR.
- **Qualified commit:** `d7ba466`, on top of `35bc0ce` and `07c4d83`. The final candidate is a merge of the then-current `main` into it, recorded in the PR.
- **Migration:** `supabase/migrations/20261211120000_validation_authority_input_fence.sql`, SHA-256 `023966f186314c708ffa70c2bf179ca02ed7e05a8091521af1fbb317538aede2`. It sorts above the production head `20261210010000` and is forward-only. It is unapplied anywhere hosted.
- **Rollback:** `scripts/sql/rollback-20261211120000-validation-authority-input-fence.sql`, SHA-256 `86779d21c825af4c5860abdbc637bd372f1296d60d189dbfb828878e49db60d2`.
- **Qualification on `d7ba466`:**
  - Linux Node 24.23.0: `tsc` passes; full Vitest has 679 files, 8,057 passed, 154 skipped, 0 failed; `next build` passes.
  - CI-mirror replay on postgres:16 (149 migrations): FA1–6, PB1–13, PR1–5, IF1–15, RB1–4, C1–C8 pass.
  - Supabase postgres 17.12: the same SQL suites pass, and an in-place upgrade from the #334 head leaves the ledger, findings, activity and run rows md5-identical.
- The PR description carries the inventory, limitations and acceptance requirements.
