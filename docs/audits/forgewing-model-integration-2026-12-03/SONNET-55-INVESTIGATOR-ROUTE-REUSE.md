# Sonnet 5.5 Extraction Investigator route request reuse

The current `/api/projects/[id]/documents/[documentId]/investigate` request had the same v4 prompt, schema and source context as the preserved Sonnet 5.5 three-case campaign, except that the route omitted the campaign's `thinking: {"type":"between_tools"}`. The local change adds that setting **only** for `claude-sonnet-5-5`. The 4.6 request remains unchanged; all model and capability gates remain closed to unapproved production use.

The historical Sonnet campaign manifest is `C:/Users/ADMS Thompson/.codex/tmp/sonnet-55-qualification-20261203/gate3-investigator.manifest.json`, SHA-256 `5907962aa5a459d70392ce1fc01f7119cb3c0e081e5f8b3deacdd6d05d2750b6`. Its `run-gate3/grading-report.json` was recorded as graded PASS 3/3, SHA-256 `86381568777573f2e3d6bf2369361a2ea447ab83911bee11805b5e870f39094f` in `docs/audits/sonnet-55-compatibility-2026-12-03.md`. The earlier independent source/label cohort is the committed `scripts/evaluation/ai-provider-campaign/frozen/independent-cohort-v4.manifest.json`, SHA-256 `8010838c8ef24b46343f3f7c3021c1e09bb63255f410d38a17dba1ea504413b6`. Both source PDFs and their expected outcomes are preserved; no case was relabeled.

`lib/server/documentInvestigationSonnet55Capture.test.ts` drives the **current route** with the preserved v4 context for inv-02, inv-04 and inv-07, mocks actor, source reader, capability approval, reservation and provider, and hashes the exact JSON request body before the provider stub refuses. All three hashes equal the preserved paid Sonnet manifest:

| Case | Current route request SHA-256 |
| --- | --- |
| `inv-02-incorrect-contractor` | `ff57a7d49d52f94919cb4c39e48f4e9de5cd4bdbbe5516e1f66359bcc543c6d2` |
| `inv-04-missing-evidence-nte` | `f98b959bb123c202951bef093c6d339962a341865a5be04609b74b32d9907d5f` |
| `inv-07-unsupported-citation` | `f12c4c96514342979e1bf708fbb94df99eb21b05a1335c216bb00317bad831f3` |

The route, source reader and verifier were unchanged from the v4 capture commit `aef37a2a087924b48dc8f15f7555702136077a4a` before this model-specific request adjustment; new migrations do not alter those readers. The source reader blob at this candidate is `719b35a90930c74e5fcd1bc253798f793ed7bf27`; verifier blob is `088e263e906f4348018283c6c4e8440bc7b3d931`. The route's new blob and candidate commit are recorded by Git at commit time. The request also uses the existing budgeted call options: 45-second timeout and zero retries.

This is a **reused three-case request and behavior proof**, not full current-route qualification. The test supplies historical captured source context rather than re-reading a newly published document through disposable PostgREST. It does not cover all outcome classes, current source/correction freshness, larger page coverage, or human action preconditions. `extractionInvestigationActivation` is still disabled, and `FORGEWING_QUALIFIED_MODELS` still excludes Sonnet. No paid call, allowlist change or production activation followed this comparison.
