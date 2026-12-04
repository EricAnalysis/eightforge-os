# Sonnet 5.5 operational-default handoff — 2026-12-04

**State:** implementation candidate, not qualified or activation-ready. Reviewed integration HEAD before this document: `d11b4fbacc552358618b27ab2beda9beb751ca34`, tree `b634749653038159c53f3107cf4730c914f138ea`. The final document-only commit and tree are recorded by Git. `V1_RELEASE_HOLD` remains. No production approval or deployment has occurred.

## What exists

- Sonnet 5.5 is the local qualification-preview selection, and Opus 5.5 is an explicit advanced candidate. Production hides the selector and retains Sonnet 4.6.
- `forgewing-structured-claude-55-v1` builds Claude 5 compatible bounded structured requests and enforces the exact returned model, complete output, usage and downstream human review. It is nonproduction only. The changed Phase 17 client has a distinct `phase17-continuation-returned-model-v1` unqualified identity; original accepted pins and evidence remain unchanged.
- An operator-facing read-only panel now reports governed A2 document coverage, withheld fields, reason codes, missing required source families and an existing document-review link. It does not alter canonical facts or completion.
- Existing Sonnet 5.5 transport and three-case Extraction Investigator results are preserved as targeted historical evidence. They do not approve Project Ask, Guidance, conversation, planning or every structured task. Case Investigation v4 on Sonnet 5.5 is a separate final FAIL and remains parked.

## Qualification ledger and blockers

| Item | Current state | Required next evidence |
| --- | --- | --- |
| Project Ask | Williamson A2 4/13 partial; Ask has zero machine facts/citations | Legitimate complete current source-bound generation, actual route context/request bytes, fact/citation IDs, independent expected results, frozen manifest and zero-call preflight. |
| Operator Guidance | 4.6 v2 failed 14/24; its synthetic seen cases are not a 5.5 held-out set | Distinct contract, independently reviewed held-out source-backed cases, integrated request capture and scorer freeze. |
| ForgeWing conversation | Eight source/tool-grounded cases from older implementation | Recapture current bounded multi-round tool replay and exact request bodies; reconcile disabled general ceiling and empty allowlist through qualification, then approval. |
| Improvement and engineering planning | Human approval architecture exists; no current Sonnet integrated campaign | Independent rubric/source and authorized tool/repository scope, frozen replay and zero-call preflight. Platform engineering-evidence access requires a trust-boundary decision before self-improvement paid execution. |
| Structured Recovery | Claude 5 mocked task execution passed | A source-backed capability-specific campaign if this disabled/controlled specialty is selected for activation. It is not a default-path prerequisite. |
| Case Investigation | Sonnet 5.5 v4 failed frozen bars | Keep disabled; a materially different model or separately approved contract is required to reopen. |

Authorized additional Sonnet 5.5 qualification: **30 attempts maximum, $2.00 maximum, zero retries**. Consumed by this workstream: **0 paid attempts, $0.00 actual cost**. Remaining: **30 attempts, $2.00**. No eligible new frozen campaign passed all paid preconditions, so no attempt was made. Opus paid attempts remain unauthorized. No synthetic mock reservation is counted as paid use. See `SONNET-55-QUALIFICATION-PACKET-INVENTORY.md` for evidence and the existing zero-call preflight command.

## Exact cutover proposal, contingent on qualification

1. For each capability that passes its own frozen contract, review and approve adding `claude-sonnet-5-5` to that capability's existing qualified-model list. Project Ask uses `PROJECT_ASK_QUALIFIED_MODELS` in `lib/server/ai/askModel.ts`; structured tasks use `FORGEWING_QUALIFIED_MODELS` in `lib/forgewing/runtime/modelConfig.ts`; general conversation has its own ceiling and list in `lib/server/ai/forgewingGeneralPolicy.ts`. Keep all other lists unchanged.
2. For approved structured capabilities, replace the nonproduction-only Claude 5 candidate guard with an approved production execution selection tied to the frozen request identity. This needs fresh focused and integrated qualification if the request or output contract changes. Preserve the historical Phase 17 path and pins.
3. Set `FORGEWING_PROJECT_ASK_MODEL=claude-sonnet-5-5` for approved Ask only; set `FORGEWING_MODEL=claude-sonnet-5-5` only for separately approved structured paths. Do not use global `ANTHROPIC_MODEL` as a shortcut across capabilities. Keep `FORGEWING_SUSPENDED_MODELS` available as an exact emergency deny list. Leave Opus optional only on capabilities separately qualified for it; do not configure fallback.
4. Verify production-style requests reject unapproved or suspended models, and authorized requests record requested/returned model, usage, outcome and provider policy. Run focused and dependent regression, disposable migration acceptance, mocked browser acceptance, and the required release gates on the exact activation commit and tree. A full Golden real-corpus gate still needs `ticket_query_20260404_191302.xlsx`.
5. Request one explicit human production activation decision for the reviewed commit and capability list. Only after that decision, separately authorize merge/push/deploy and production environment configuration. Deploy migrations first if the approved candidate introduces any; this candidate introduced none. Verify post-deploy routing, budget/audit, tenant scope and suspension. Roll back by restoring each previous approved capability model pin and configuration (Sonnet 4.6 where still approved), or suspend 5.5; retain historical evidence and audit records. Do not retire 4.6 until its individual replacement path is approved and verified.

No production variables, model allowlists, migrations, or customer records were changed in this candidate. Prior browser acceptance proved both local 5.5 choices reach an explicit capability approval block with zero provider reservation. The new A2 panel has rendering tests and a production build, but no fresh real-browser acceptance. The full Golden gate remains unavailable, not passed.
