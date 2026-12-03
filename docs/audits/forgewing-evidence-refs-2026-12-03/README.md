# Phase B: qualification evidence reference persistence (2026-12-03)

This phase persists the `qualification_evidence_ref_v1` contract from `45c4520` on an improvement submission. It reuses the contract's fields unchanged.

## What was added

- **Migration 221** (`20261203233000_improvement_engineering_evidence_refs.sql`), forward-only:
  - the append-only table `improvement_engineering_evidence_refs`, with UPDATE, DELETE and TRUNCATE refused (55000);
  - an IMMUTABLE identity validator that mirrors the contract's strict schemas per kind, enforced as a CHECK so that even a superuser insert cannot store prose;
  - the sole writer `attach_improvement_engineering_evidence_ref`, which:
    - requires service_role;
    - re-checks `is_platform_owner` against the grant ledger in SQL;
    - derives organization and signal kind from the submission (a composite FK prevents any other organization);
    - is idempotent on (submission, digest), and refuses a same-digest conflict (23505).
- **Grants.** Browsers have no access. service_role can SELECT, but writes only through the RPC.
- **`lib/server/improvementEngineeringEvidence.ts`.**
  - Attach builds the reference with the contract, then calls the RPC.
  - Read re-verifies every stored row with `verifyQualificationEvidenceRef`, so a tampered or out-of-contract row is reported, not trusted.
- **`/api/internal/improvement-signals/evidence-refs`** (GET and POST). Platform owner only; access is checked in the route, the service and SQL.
- **`EngineeringEvidencePanel`** on `/platform/workflows/improvement-signals`. It is labelled "Engineering evidence (not project truth)".

## Boundaries

- A reference grants no artifact access. EightForge stores no artifact bytes, so every read returns an explicit, actionable unavailable state: `artifact_bytes_not_stored`, plus how to verify the artifact offline. No generalized artifact storage was added.
- The reference is never canonical truth. An architecture test proves that only the service names the table or writer, and that only the platform route uses the service.
- It is never customer-attached or model-attached. An organization owner who is not the platform owner is refused at every layer.
- No plan-specification key binds references yet. Pinning a reference set into a plan is a separate decision that has not been made.

## Verification

| Check | Result |
|---|---|
| Disposable PG17, 221 migrations: `evidence-refs-disposable-pg17.log` | 30/30 PASS |
| Unit tests: service, route, panel, contract | all pass |
| `lib/architecture` + platform-owner authority (serial) | 46 files, 529 tests pass |
| `npx tsc --noEmit` | exit 0 |

The first DB run (`evidence-refs-disposable-pg17.run1-defect.log`, 23/30) found a real defect in the draft migration: `chr(0)` raises 54000, which broke validation for every path and file-name identity. The NUL checks were removed, because `jsonb` cannot hold U+0000 anyway. The rerun passed 30/30.
