# ForgeWing controlled engineering investigation

Status: implemented locally on 2026-12-04. Code ceiling `disabled`. No qualified model. Not activated anywhere.

ForgeWing is the one operator. This capability adds the last resolution pathway, which investigates EightForge itself. It answers questions such as "why did this qualification fail?", "has this happened before?", "can an operator resolve this, or is it an engineering defect?" and "prepare an improvement proposal". It answers only from authorized, content-addressed engineering evidence.

## Surfaces

| Entry point | Who | What |
|---|---|---|
| `POST /api/internal/forgewing/engineering-investigation` | platform owner only | `mode: evidence_report` retrieves and verifies the evidence with no provider call. `mode: conversation` runs the ForgeWing tool conversation over that evidence. |
| `POST /api/internal/forgewing/engineering-investigation/proposal` | platform owner only | Requires `confirmed: true`. Attaches the evidence and records a triage with reviewer-authored text through the existing improvement services. |
| `POST /api/internal/repository-plan-runs` | platform owner, existing | Engineering Planning. It is never called automatically. The confirmation response names it as the next step, which needs a separate confirmation. |

The capability is `engineering_investigation` in `lib/server/operatorCapabilityRegistry.ts` (authorization `platform_owner`, execution `platform_only`, surface `platform`). The customer selector never offers it. Ordinary customer conversations (`/api/projects/[id]/forgewing`, Ask) get none of the engineering tools; a test asserts that the two tool sets are disjoint.

## Request path (`lib/server/engineeringInvestigationRequest.ts`)

1. **Platform owner.** Checked through `resolveWorkflowPlatformReviewAccess`, which reads the grant ledger. A refused attempt is still journaled as a denied access.
2. **Strict input.** The platform owner builds the evidence set from `qualification_evidence_ref_v1` identities, the bound improvement submission's attached references, or both. The model never adds evidence.
3. **Provider disclosure.** `providerDisclosure.approvedRefDigests` must be a subset of the evidence set. The provider is named per request, and only `anthropic` is accepted.
4. **`evidence_report` stops here.** It retrieves, verifies and journals the evidence, then runs the prior-occurrence search.
5. **`conversation` adds four checks:**
   - the capability's own ceiling (`FORGEWING_ENGINEERING_INVESTIGATION_ENABLED`, closed in code);
   - its own model list (`FORGEWING_ENGINEERING_QUALIFIED_MODELS`, empty);
   - `resolveForgewingWorkflowEligibility` on workflow `engineering_investigation`, which covers master gate, entitlement, data policy and the daily cap (`FORGEWING_ENGINEERING_INVESTIGATION_DAILY_CAP`);
   - the API key.

## Retrieval and integrity (`lib/server/engineeringArtifactResolver.ts`)

Retrieval reads only existing locations. There is no new knowledge store.

- **`acceptance_report`:** the repository slug must match. The path must be under `docs/audits/`, `docs/releases/` or `scripts/evaluation/`. `rev-parse <commit>:<path>` must equal the recorded blob SHA before `cat-file` runs.
- **`qualification_manifest`:** a frozen `*.manifest.json` under `scripts/evaluation/ai-provider-campaign/frozen/` at HEAD, matched by sha256.
- **`run_artifact`:** a regular file at `<root>/<runId>/<fileName>`. Its realpath is confined to the configured root, and files over 1 MiB are refused. The sha256 and byte length must match.
- **`qualification_case`:** derived from the verified manifest. It is journaled as its own access.
- **`verifier_assertion`:** identity only. It counts as corroborated only when verified manifest or report content carries the same manifest sha, case ID and fail-closed reason.

Each byte-backed read goes through `inspectControlledEngineeringEvidence`, which reverifies the reference and checks the byte digest. Before anything is returned, it calls `recordEngineeringEvidenceAccess`, which writes to `engineering_evidence_access_events`. If that audit write fails, nothing is returned and the request answers 503.

Configuration:

- `FORGEWING_ENGINEERING_REPOSITORY_ROOT`: absolute path of a checkout.
- `FORGEWING_ENGINEERING_REPOSITORY`: defaults to `EricAnalysis/eightforge-os`.
- `FORGEWING_ENGINEERING_RUN_ARTIFACT_ROOT`: absolute path of the run root.

With none of these set, every reference resolves as `unavailable` and the investigation must say so.

## Finding and proposal (`lib/server/engineeringInvestigationFinding.ts`)

The conversation must end with `submit_engineering_finding`. The finding names one resolution path:

- `no_action_needed`
- `existing_functionality`
- `additional_source_documents`
- `human_review`
- `engineering_investigation`
- `system_improvement`
- `insufficient_evidence`

The server verifies the finding against what it actually observed and rejects it if any of the following holds:

- a citation outside the investigation, or to evidence that was not verified;
- an `established` root cause with no inspected evidence;
- an improvement on any path other than `system_improvement`;
- `system_improvement` without inspected evidence or with an unresolved root cause;
- prior occurrences the search did not return;
- proposal text copied from an artifact.

A proposal is prepared only for a verified `system_improvement` finding that is bound to a submission whose operator proposal was approved. It is a suggested triage (`route_to_engineering`, scope, plan classification, the reviewed disclosure digest). ForgeWing never writes `reviewedSummary` or `rationale`: the platform owner types them at confirmation (D-1). Every other path returns its own next step instead of escalating.

## Prior occurrences

`find_prior_engineering_occurrences` searches `improvement_engineering_evidence_refs` by reference digest and by fail-closed reason, joined to the latest triage. It returns IDs and enums only.

## Provider loop

`lib/server/ai/forgewingToolConversation.ts` is the one shared tool loop. For each model call it computes the request digest, reserves budget, makes the call, records telemetry and checks the returned model identity. General investigation (`project_ask`) and engineering investigation (`engineering_investigation`) both use it. There is no second provider client.

## Not done here

- There is no platform UI. The API is reachable only by the platform owner.
- No model is qualified. Codex populates `FORGEWING_ENGINEERING_QUALIFIED_MODELS` after qualification.
- In a deployed environment no checkout or run root is configured, so evidence there resolves as `unavailable`.
- The Run 4 scenario rubric is pending independent adjudication, and the paid run is not authorized.
