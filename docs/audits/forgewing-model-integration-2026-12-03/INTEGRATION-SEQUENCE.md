# ForgeWing orchestrator ↔ model workstream: integration sequence

Date: 2026-12-03. Status: **PLAN ONLY.** Nothing here has been merged, pushed, deployed or activated. Codex's worktree (`C:\Dev\eightforge-os-sonnet-55-qualification`) was not opened or modified. Every finding below comes from read-only git object queries plus one `git merge-tree --write-tree` dry run, which writes tree objects but no ref.

## Branches

| | This branch | Model workstream (Codex) |
|---|---|---|
| Ref | `codex/forgewing-orchestrator-audit` | `codex/sonnet-55-qualification` |
| Tip at analysis | `25698de` (Phase E) | `7aa1940` |
| Merge base | `5b95c14` | `5b95c14` |
| Migrations in tree | 221 (newest `20261203233000`) | 215 (newest `20261201160000`) |
| Model work | none | `c13b2e1` returned-model identity, `3d54418` primary/secondary policy *candidate*, Opus 5.5 preflight and candidate (`ea92a79`..`7aa1940`) |

## Model independence of this branch (re-checked at `25698de`)

- **Selection logic has no model IDs and no fallback.** No file this arc changed (`a05b6eb`..`25698de`) calls a provider: no `messages.create`, `messages.stream` or `new Anthropic`. The registry, selector, coordination helper, evidence refs, improvement lifecycle and Phase E grader contain no model ID, model list or fallback.
- **Model names appear only as text.** The word "model" appears in the following, and none of it is selection logic:
  - test assertions that *no* model ID exists;
  - Phase E's preflight blocker `no_qualified_model_selected_for_scenario`;
  - documentation.
- **Capability availability still comes only from the existing gate functions.** Each workflow's qualified-model list stays behind its own gate. `c13b2e1`'s returned-model check therefore covers every capability this branch can route to, with no adapter change.
- **The `3d54418` policy candidate does not select a model.** `evaluateForgewingModelPolicyCandidate` only validates a candidate. Nothing on this branch consumes it, and nothing should until Codex qualifies a model and the founder approves activation.

## Dry-merge result (`git merge-tree --write-tree HEAD codex/sonnet-55-qualification`)

There are 9 conflicts, and **none is in a file this directive changed**.

**Cause.** `e1cd10a` (this branch) and `c02e13d` (Codex) both add source-scoped extraction investigation. They have the **same patch-id** (`320ca258…`). This branch never touched those files afterwards. Codex continued with v2–v4 contract repairs and `60c100c` hardening. Because the merge base predates both copies, git reports add/add conflicts.

| Path | Resolution |
|---|---|
| `lib/server/forgewingGates.ts` | **Take Codex.** It adds `extraction_investigation` to `FORGEWING_WORKFLOWS`, and `extractionInvestigationActivation` delegates to `forgewingWorkflowActivation`. The signature and return type are unchanged, so the registry's call sites (`operatorCapabilityRegistry.ts` lines 300–301) still compile and still treat anything other than `'enabled'` as unavailable. |
| `lib/server/forgewingGates.test.ts` | Take Codex |
| `lib/documentInvestigation.ts`, `.test.ts` | Take Codex (v4 contract) |
| `lib/server/documentInvestigationRead.ts`, `.test.ts` | Take Codex (`60c100c`) |
| `lib/server/documentInvestigationRoute.test.ts` | Take Codex |
| `app/api/projects/[id]/documents/[documentId]/investigate/route.ts` | Take Codex |
| `lib/architecture/importBoundaries.test.ts` | **Union.** Keep this branch's three General Project Ask consumers (`app/api/projects/[id]/forgewing/route.ts`, `lib/server/ai/forgewingGeneralConversation.ts`, `lib/server/ai/forgewingGeneralTools.ts`, from `63d7000`), plus Codex's content. Do not drop either side; dropping ours would turn the architecture guard red. |

After resolving, run a full regression on the merged tree: tsc, build, the architecture guards serially, and the registry, selector and Phase E suites. If `extraction_investigation` widens `GatedWorkflow`, the registry stays fine, because it builds no exhaustive `Record<GatedWorkflow, …>`; the only one is inside `forgewingGates.ts` itself, which Codex owns.

## Migration ordering (blocking for whichever lands second)

- **Codex's single migration sorts first.** `20261201160000_forgewing_extraction_investigation_workflow.sql` sorts before all seven of this branch's migrations (`20261202183941` … `20261203233000`).
- **Content is safe.** It drops and re-adds two closed CHECK lists:
  - `forgewing_provider_call_reservations_recovery_type_check`
  - `forgewing_provider_call_observations_workflow_check`

  Each new list is a strict superset (it adds `extraction_investigation`) of the latest definitions on this branch, which are `20261015120000` and `20261014170000`. No migration on this branch touches either constraint.
- **Ordering is the hazard.** If this branch reaches production first, Codex's migration becomes an out-of-order migration. Merging to `main` deploys migrations to production (`merge-to-main-deploys-migrations`), and an out-of-order file is either refused or applied out of order depending on the tool.

**Recommended order:**
1. **Codex's model branch lands first, as its own PR.** Its migration only widens CHECKs, and its code keeps every capability disabled behind existing ceilings.
2. **Rebase this branch onto it,** resolving as in the table above, and re-run the full regression plus a disposable PG17 replay of all migrations. The G-4, equal-access and evidence-ref harnesses under `docs/audits/*/run_*.py` re-run unchanged.
3. **Then land this branch** as its own PR, after the V1 hold decision and the founder's merge approval.

If the order has to be reversed, Codex renumbers its migration, forward-only and with identical content, to sort after `20261203233000`. Applied history is never edited.

## G-6 dependency note (migration 219)

`operator_improvement_plan_source_authorized` was created in migration 218 (`20261203210000_operator_improvement_plan_source.sql`, G-6) and **redefined in migration 219** (`20261203220000_operator_improvement_identity_lineage.sql`, G-4).
- Any review of G-6 planning eligibility must read the 219 definition, not 218.
- Migration 220 (equal access) does not touch it.
- Codex's branch has neither migration and no dependency on them.

## What remains Codex's (not touched here)

All of the following stay with the model workstream:
- model approval and qualification;
- provider compatibility;
- returned-model identity (`c13b2e1`);
- primary and secondary selection, and fallback policy (`3d54418`, candidate only);
- Opus 5.5 campaign artifacts;
- whether to activate any capability.

This branch adds no competing registry, fallback or model list.

## Gates still open before any integration

- The dry merge was not materialised and was not typechecked; the resolution table above is a plan. The first gate after rebasing is `tsc` plus the architecture guards.
- V1_RELEASE_HOLD stays in place.
- Push and merge are not authorized.
