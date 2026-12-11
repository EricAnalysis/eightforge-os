# Claude continuation: EightForge / Forgewing (2026-10-10)

## Active handoff — production stabilization closed, 2026-12-09

### Stabilization baseline and release policy

The owner closed production stabilization and lifted the general `V1_RELEASE_HOLD`
on December 9, 2026. V1 engineering resumes through independently qualified,
scoped PRs with required CI and controlled promotion. Qualification and release
decisions apply to each batch. Commercial V1 readiness remains a separate
acceptance decision. Carry forward [the Human Resolution Rule](../../PRODUCT_ALIGNMENT.md):
operators resolve operational ambiguity through verified evidence and explicitly
authorized actions in the redesigned workbench. ForgeWing may investigate and
propose within its existing authority. Customer roles and expanded RBAC are
deferred. Preserve session identity, organization scoping and platform-owner
engineering authority.

| Record | Verified baseline |
| --- | --- |
| Main at stabilization closure | `3d0c2b19ababb5d58f62784d70d5ba60843cc45b` |
| Credential release | [#314](https://github.com/EricAnalysis/eightforge-os/pull/314), tested `7f9e885de9ee850f85494790b5b8a3b5af9b812a`, promoted first as `dpl_95n7ZjyQQZErtGnyF1UsWQ1gXXzA` |
| Settings and Portfolio | [#315](https://github.com/EricAnalysis/eightforge-os/pull/315), tested `644230a500b4435a9f187799c80dcc1c86cab205`, promoted second as `dpl_D35TSdv3RAMXA8qXfeiK47HbkB6K` |
| Aliases at stabilization closure | `eightforge.app`, `www.eightforge.app` (redirect), `eightforge-os.vercel.app` all resolved to the Settings and Portfolio release. |
| Rollback | Pre-release `dpl_AkhMxsCai3DHUo2BVRRKc6zN4jpi` was verified READY and previously passed an authenticated read. Keep it and the tested credential-only deployment available. For an incident, use Vercel's supported rollback to the selected known-good deployment, verify aliases and run the affected authenticated checks. Treat any future DB rollback separately. |
| Evidence | [Final full CI](https://github.com/EricAnalysis/eightforge-os/actions/runs/48342887643): type-check and 7,490 enabled tests passed, 147 skipped. [Ask harness](https://github.com/EricAnalysis/eightforge-os/actions/runs/48342888214) passed. Both merged trees matched the tested artifacts. |
| Live acceptance | Authenticated read-only checks passed for Command Center, Portfolio, Projects, Decision Queue, Documents, Intelligence, Workflows & FDE, Engineering Signals, Audit History and Workspace Settings. Settings showed the verified account, persisted organization and 11 scoped profiles without role labels. Portfolio showed recorded snapshot status and unquantified exposure. Session capabilities and Portfolio GETs returned 200, with no errors or credential disclosure in the sampled logs. |
| Isolation | [#313 Docker development isolation](https://github.com/EricAnalysis/eightforge-os/pull/313), [development runbook](../runbooks/docker-development.md) and [credential scope runbook](../runbooks/supabase-server-credentials.md). |

Preserve Vercel Authentication on historical Previews and the active exact-host
deny rule `rule_credential_release_containment_historical_shared_preview_MaDO9p`
for the retained historical share link. The containment review covered all
retained historical deployments. Production custom domain auto-assignment is
disabled. Git can still build Previews despite the saved deployment setting.
Promote the independently tested artifact explicitly. The Supabase integration
is scoped to Production. Future provider sync behavior remains uncertain. After
a sync, inspect saved environment scope, independently verify the selected key,
refresh the binding if needed and pass a protected staged privileged read before
promotion. Branch-specific bindings for unused Previews remain deferred.

Operational backlog: stored test-labeled team records, mixed Documents status
chips (separate #309 work), explicitly unavailable Intelligence feeds and known
shadow projection mismatch warnings. The recorded Production organization name
comes from persisted data. These items did not fail the production smoke gate.
This release used no schema changes. The existing document-processing hold and
database write fence are separate controls and stay in force. Each future
migration, extraction change, canonical publication change, autonomous AI
execution change and unresolved security-sensitive change retains its own
qualification and applicable production gate.

### Consolidated backend release and separate migration readiness

The December 11 [release record](./consolidated-backend-release-2026-12-11.md)
pins the deployed tree for PR #335 and records the authenticated production
smoke, initial database timeouts, and verified rollback. PRs #326 through #331
and #333 are in the release. Paid Vercel Agent reviews and native email
extraction remain disabled.

### Atomic persistence migrations released

The owner authorized #332 and #334, and both shipped on December 11. See the
[release record](./atomic-persistence-migrations-release-2026-12-11.md).

- **Phase 1:** migration `20261205010000` was applied by the Supabase
  integration on merge `aea9ca3`, tree `db78140`. Deployment
  `dpl_ASPrtDb5fTXZBvguxwMnnBvdGyod` is its rollback target.
- **Phase 2:** migration `20261210010000` was applied on merge `07c4d83`, tree
  `e5c9f27`. Production serves `dpl_HCXVgvBX9zeF67U9fXkcFAhECuWF`.
- The ledger head is `20261210010000` with 148 rows.
- The authenticated read-only smoke passed on Golden Project Overview,
  Validator, the resolution queue and invoice 2026-003 Facts. All API requests
  returned 200, and there were no runtime errors.

Open gates:

- the first live publication check, from the next authorized or natural
  validation run;
- an owner decision on configuring the absent production `CRON_SECRET`.

Recovery stays unscheduled. This is not V1 publication authority. Input
freshness, run leases, approval fencing, server-role write fencing and A1/A2
promotion remain separate dependencies. The
[readiness report](./backend-migration-readiness-332-334-2026-12-11.md) keeps
the pre-authorization evidence.

Canonical authority integration continues from this baseline. The
[integration plan](../architecture/a1a2-canonical-authority-integration-plan.md)
records owner decisions D1–D6 and the restamp map. The
[S0 closure record](./canonical-authority-s0-closure-2026-12-11.md) holds the
D1 preservation evidence, the recovery-secret proposal and the open production
gates. S1 (input-revision fence and run leases,
`20261211120000_validation_authority_input_fence.sql`) is a draft migration PR.
It is unapplied and needs independent acceptance and explicit migration
authorization. S2–S6 have not started.

### Contractual ceiling applicability

[PR #324](https://github.com/EricAnalysis/eightforge-os/pull/324) was independently
qualified on December 10, 2026. Candidate `95c6d7af16cab5f01115c76f3b229dbe136f040c`,
GitHub test merge `f1ba5738f58f876a056ec15eea815610aec503d5` and production merge
`9cf61d8daa4c79a02ae1318b215ed6c9b43537a4` share tree
`5416b4e0d88b8a985c3376754af4456e3457a746`. The tree includes PR #323's
cent-exact invoice reconciliation and the concurrently merged #325 Pricing
Assembly presentation change.

- Validator compares the existing billed exposure amounts in cents against the
  ceiling applicable to each invoice date. Same-day invoices share one
  cumulative amount. Pre-effective billing requires operator review. The
  exposure calculation and approval eligibility paths keep their existing
  responsibilities.
- Project Overview, Project Truth, project Ask and ForgeWing use the shared
  applicability determination. The Validator summary stores a source-cited,
  dated JSON projection for historical readers. Document Ask labels its
  amount as a document observation. Unresolved identity, authority or dates
  withhold the affected governing amount.
- A human review confirms or corrects the source reading. Binding authority
  requires supporting clause evidence. An increase or decrease without a
  verified revised total remains unresolved. Link and precedence gaps route
  to Linked Documents. Amount, date and identity gaps route to document Facts.
- The final candidate passed 241 focused tests and local TypeScript. Both Full
  Vitest runs reported 7,769 passed and 147 skipped. The 60-query Ask harness,
  Vercel preview and Security Review passed. Adding source evidence to the
  synthetic cleared fixture preserved the sealed ForgeWing requests.
  [Push CI](https://github.com/EricAnalysis/eightforge-os/actions/runs/48580250048) ·
  [PR CI](https://github.com/EricAnalysis/eightforge-os/actions/runs/48580266115) ·
  [Ask harness](https://github.com/EricAnalysis/eightforge-os/actions/runs/48580266251)

Production serves deployment `dpl_3vnofvKZ4PDCYsVsfRqxu2naGMHz`, built from
the matching merge commit and promoted explicitly. Both `eightforge.app` and
`eightforge-os.vercel.app` resolved to it, and `www.eightforge.app` redirected to
the primary host. The signed-in Golden workspace and deterministic project Ask
both reported that the governing ceiling is unresolved pending a verified
effective date. Overview and recorded Validator showed $815,559.35 billed, with
both invoice rows matching their recorded supported amounts. The authenticated
ceiling and Ask requests returned 200. The signed-out ceiling request returned
401. The deployment smoke window had zero error or fatal entries and no
shadow-diagnostic POSTs. The smoke used stored data and ran without reprocessing,
production data changes, provider calls or migrations.
[Live deployment](https://vercel.com/ericanalysis-projects/eightforge-os/3vnofvKZ4PDCYsVsfRqxu2naGMHz) ·
[Post-merge main CI](https://github.com/EricAnalysis/eightforge-os/actions/runs/48581521244)

The previous live #323 deployment `dpl_96pJi3QQcGdUguFns1CrGaTiUF4P` was Ready
before promotion and remains the traffic rollback target. If rollback is needed,
restore production aliases to that build and repeat the authenticated financial
and contractual reads. A Git revert of `9cf61d8` with mainline parent 1 preserves
the earlier main history. This release needs no database rollback.

Remaining dependencies are the conditional and provisional authority
publication work, cited-instrument proposals, and correspondence authority.
Each must pass its own qualification. A delta-only amendment requires an
evidence-backed revised total before this release can enforce its ceiling.

### Financial reconciliation and Human Operator dependencies

**Released December 10, 2026.** The final candidate
`4f2c50b154739d897c774199b9af924f66bba399` merged as
`396663ead7b40e7b253ff0fe379dc6d180f32e91`. The candidate, GitHub test
merge, and merged commit shared tree
`98179bc0ecf315d88a604713a7af86aa8e8798a2`. The Ready production deployment
`dpl_96pJi3QQcGdUguFns1CrGaTiUF4P` was built from the merged commit and
promoted to `eightforge.app`, `www.eightforge.app` (redirect), and
`eightforge-os.vercel.app`.
[Production deployment](https://vercel.com/ericanalysis-projects/eightforge-os/96pJi3QQcGdUguFns1CrGaTiUF4P)

- 928 focused and affected tests passed, including the in-repo Golden authority,
  source boundary, and transaction grain checks. All four Golden manifest checks
  passed after matching Linux checkout line endings locally. The optional original
  full-source corpus was unavailable in this run. The candidate's broad local
  environmental failures were reused as baseline evidence. Both required CI
  runs passed on the qualified tree, and post-merge main CI passed. The PR run recorded 7,721 passed and 147
  skipped. Vercel preview, security, and agent checks passed.
  [Push CI](https://github.com/EricAnalysis/eightforge-os/actions/runs/48568142110) ·
  [PR CI](https://github.com/EricAnalysis/eightforge-os/actions/runs/48568155868) ·
  [Main CI](https://github.com/EricAnalysis/eightforge-os/actions/runs/48568957963)
- Authenticated production reads opened Golden invoice 2026-003 and its
  page-one billed-amount anchor, loaded the recorded Validator view, and showed
  both Golden invoice exposure rows with $815,559.35 in combined billed and
  supported exposure. The signed-out file API returned 401. The deployment's
  smoke window had zero matching error or fatal runtime entries. These reads
  exercised stored decisions and Validator results. There was no hosted
  reprocessing, production data mutation, paid AI invocation, or migration.
- The prior #321 deployment `dpl_E26w9UK9eJArxNisaB5VKZEQkz84` remained Ready
  and eligible for rollback after promotion. For a #323 incident, roll traffic
  back to that deployment and repeat the authenticated reads. Git rollback
  reverts merge `396663e` with `git revert -m 1 396663e` through the usual
  checks. No database rollback is necessary.
  [Rollback deployment](https://vercel.com/ericanalysis-projects/eightforge-os/E26w9UK9eJArxNisaB5VKZEQkz84)

PR #321 supplied the contract-date evidence baseline for
[PR #323](https://github.com/EricAnalysis/eightforge-os/pull/323). PR #323
retains the evidence gate on the document's billed amount and uses the merged
#321 date-role implementation. The invoice ledger applies exact decimal
extension math and cent rounding, deduplicates physical line identities, and
keeps stated, calculated and eligible dollars distinct. Existing subtotal
copies with a preserved subtotal label are treated as fallbacks. Exposure
keeps stated billed dollars available for risk reporting and uses the shared
line sum when a fallback is needed. Contract and transaction support are
evaluated independently of invoice arithmetic.

**Human financial disposition.** The existing organization-scoped
`POST /api/documents/{id}/facts/override` records an amount, actor and reason.
`POST /api/documents/{id}/facts/anchor` binds a page and quoted monetary value
to that override. The financial readers require the active override's own
citation. Tax and retainage citations need a labelled monetary amount. The
operator records a positive adjustment for a deduction and a negative
adjustment for its reversal. Unsupported components leave unexplained
variances open.

After both records are available, `POST /api/projects/{id}/revalidate` forces
a Validator run that refreshes the finding and exposure projection from the
effective facts. Saving an
override can request validation before the citation exists, so that run may
still show the finding. The persisted document decision consumes the same
cited values on its next authorized document reprocessing. The release
qualification uses local records for this lifecycle.

The upcoming Human Operator slice needs dedicated tax, retainage and signed
adjustment controls, an evidence picker that binds the citation to the saved
override, and clear feedback about pending Validator and document-decision
refreshes. Users currently need direct API access to record these new
financial fields. Carry forward the need for reliable extraction of tax and
retainage as evidence-backed amount roles.

### Completed December 9 invoice routing and extraction releases

Both releases were independently qualified and promoted on December 9, 2026.
Production then served the invoice field integrity release at
`dpl_8MyukY7gV6T7r3dVQyoEqTdKt2nM` (main
`4c50e0f47fd44ba7eba4ccc84c329839038a26ce`). Verified aliases are
`eightforge.app`, `www.eightforge.app` (redirect), and
`eightforge-os.vercel.app`. Custom-domain auto-assignment is disabled.

- **ENG-4 structural invoice routing.** Qualified
  `8877f923a2371bc9a3de1211c057b74639d7a3b2` and merged as
  `6d6355c7cb8295ab927823b3541ec62680ed8643`. The promoted deployment
  `dpl_CmJas8M9Fcm3CvfCj9UrKFQvc6aQ` matched the merged tree. Corroborated
  billing evidence distinguishes invoices and pay applications from contracts
  that mention invoicing. Independent acceptance covered native PDF dispatch,
  a blank fallback PDF, a raster input with simulated local OCR output, and
  G702 Current Payment Due. The Golden transaction quantity grain, fixture
  identity, and canonical authority gate passed in the 104-test run. The
  optional original Golden full-source corpus was outside the run. Authenticated
  production reads covered Documents, a stored contract, a stored invoice, and
  session capabilities. The prior rollback deployment is the Settings and
  Portfolio release `dpl_D35TSdv3RAMXA8qXfeiK47HbkB6K`.
  [PR #317](https://github.com/EricAnalysis/eightforge-os/pull/317) · [Full Vitest](https://github.com/EricAnalysis/eightforge-os/actions/runs/48360232700)
- **Invoice field extraction integrity.** Qualified
  `b1878602d7eece5ae6bf86882e644271f5d0d3be` and merged as
  `4c50e0f47fd44ba7eba4ccc84c329839038a26ce`. The promoted production
  deployment matched the qualified tree. The parser distinguishes vendor and
  billed party, invoice number and date, and the quantity, unit, route, and code
  roles of line items. The independent correction keeps leading unit and route
  cells out of line codes and keeps descriptions out of unit fallbacks. Type-check
  and 182 focused tests passed, including ENG-4 routing and G702 Current Payment
  Due. Both PR Full Vitest runs, Vercel checks, and post-merge main CI passed.
  Original real-corpus parity remains unverified and vendor claim evidence remains
  deferred. Authenticated production smoke opened the stored invoice with one
  billed line and the expected billed amount, and opened and cancelled the
  upload dialog. Signed-out access reached login and the file API returned 401.
  The smoke window had zero error or fatal log entries.
  [PR #318](https://github.com/EricAnalysis/eightforge-os/pull/318) · [Main CI](https://github.com/EricAnalysis/eightforge-os/actions/runs/48375404307)

For a #318 incident, roll traffic back to the verified Ready ENG-4 deployment
`dpl_CmJas8M9Fcm3CvfCj9UrKFQvc6aQ`, verify aliases, and repeat the affected
authenticated reads. To undo #318 in Git, revert merge commit `4c50e0f` with
`git revert -m 1 4c50e0f` through the usual PR checks. Neither release requires
schema or data rollback. Both live smoke runs used stored data and left
processing untouched.

### Backend convergence verdict

**Pass with concerns for scoped integration planning.** Preserve the two local
branch tips as source material. The working directories recorded in Git are
unavailable on this host, but the refs and committed reports are readable.

- `claude/project-truth-corrective` at `7f053b7e9f4756373a8e5554ee98a92a06557461`.
  Evidence: `docs/audits/project-truth-corrective-2026-12-04/README.md` on that
  ref, followed by the decision concurrency, typed identifier, atomic publication
  and Golden-scope commits through its tip. The report records targeted tests and
  disposable anchor replay, with browser and production build gaps on that stack.
- `claude/field-relational-intelligence` at
  `8addf27e11028c143279bcc1906f009e739d681a` descends from that exact project-truth
  tip. Evidence: `docs/audits/fri-acceptance-closure-2026-12-06/CLOSURE-REPORT.md`,
  its `GEMINI-FRONTEND-REQUIREMENTS.md`, and the subsequent commits. The report is
  implementer evidence after a prior 1/16 acceptance result. Later commits change
  the scope of V1-09, V1-12 and V1-13 and need independent verification.
- The branches diverge from current main at `56a3906`. They predate production's
  Flagship UI, credential, Docker and Settings/Portfolio releases. Use the backend
  changes as inputs and adapt their contracts into the current UI. In particular,
  `bb3ddc6` includes Settings and Portfolio hunks that overlap shipped #315.
  Preserve #315's scoped reads and snapshot presentation. Assess uncoded-project
  behavior independently if reproducible. The missing-source guidance hunk
  applies cleanly, but current main lacks its `SOURCES_OPERATOR_CONFIRMED_MISSING`
  producer. Land the `edfe83b` producer, guidance and existing workbench
  integration as one later slice.
- Branch migration inventories diverge substantially from main. Establish
  individual prerequisites against fresh replay of main, then qualify upgrade
  from a disposable baseline, grants, locking and backout. The main repository
  workflow performs disposable migration replay. Fresh replay success does not
  establish hosted migration application. Use the existing
  [migration runbook](../runbooks/production-migration-apply.md) when applicable.

### Implementation and integration batches

| Batch | Implemented on preserved refs and remaining deficiency | Direction and acceptance boundary |
| --- | --- | --- |
| 1. Canonical truth and source authority | `cf3e448` journals fact anchors atomically; `21c0f80` and the identifier portion of `3cc1a27` surface contradictory typed IDs. FRI `7615202`, `7c9c6b0`, `e1ab89d` add namespace, party and SHA gates. Legacy persisted pricing has no exact-source parity proof in the closure report. Golden scope remains an owner decision even with the `8ed4cf6` harness gate. | Separate anchor writer, identifier and source-binding slices. Trace existing authoritative writers and compatibility readers. Keep observations, human assertions and effective selection distinct. Refuse contradicted references and unavailable evidence. Independently verify exact source, provenance, tenant isolation, failure atomicity and retained history. Any schema or publication change gets separate approval. |
| 2. Extraction reliability and evidence integrity | `479f7a6`, `06815e2`, `6d6f83f` implement typed dates/parties, clause boundaries, invoice vendor/unit/route and document routing. `3b1b11b` and `e0fccdd` tighten token and digest-bound region checks; `49c276b` surfaces unread priced pages. PRs #317 and #318 shipped structural routing and the scoped invoice attribution corrections. Remaining gaps include complete party role spans, invoice real-corpus parity, same-sign wrong-role anchors and the stale region fixture. | Reuse preserved fixtures to qualify the remaining extraction cases with exact source spans, immutable artifact identity, rejected evidence and explicit gaps. Align JS and SQL evidence semantics before altering A1/A2 gates. Test page regions with in-bounds, out-of-bounds, unavailable and mismatched digests. |
| 3. Field and relational intelligence | `2b0db6a` shares an exact-cent ledger; `4902fc9` selects dated ceilings; `f9b6cc7` and post-report `747c0b1` carry routes; `fcbd9ad` requires proven rows. Post-report `c7d21d4` and `8addf27` implement cited amendment proposals and correspondence review. V1-14 estimate-versus-ceiling recovery remains open. TDOT route cardinality, original invoice roles, persisted compatible rows and the original V1-12/13 probes remain unverified. | Qualify ledger parity and relationship selection separately. Keep quotes, original row dimensions, date applicability and supporting documents visible. Use the existing reviewed proposal flow for amendments; hold unsupported rates and wrong-party links. Verify exact TDOT p46/MOU #4 variants, the cited instrument and Neenah/PPDR paths. Represent an estimate separately from a binding limit in recovery. |
| 4. Validator and human operator resolution | `edfe83b` plus the guidance hunk of `bb3ddc6` preserve confirmed missing as a source gap. `c5a91aa` through `8de0700` preserve human dispositions, use system suppression and fence concurrent/duplicate successors. `3cc1a27` adds atomic publication; `7d1327d` adds atomic final execution outcomes. Isolated SQL proofs exist. Current-main migration compatibility and redesigned workbench acceptance for G-1 through G-7 remain outstanding. | Integrate each service contract through existing workbench controls and shared status surfaces. Confirm missing without inventing a value; require permission, source evidence, reason and expected version for applicable actions. Keep publication, lifecycle fencing and execution RPCs reviewable separately. Prove stale refusal, one live successor, idempotent replay, audit attribution, transaction rollback and retained human history on disposable DB before browser acceptance. |
| 5. ForgeWing operational reliability | `971afe9`, `36e7185`, `07e31ae` contain model-gate, bounded runtime, typed Investigator value, connection-failure and spend changes. Historical Sonnet/Opus checks recorded gaps. Current v5 request/timeout paths lack live proof. Spend RPC must precede its caller, Workflow Assessment is outside that dollar cap, and nested processing calls share the 300-second host budget. | Port refusal and telemetry fixes independently of changing the model default; preserve frozen evaluation pins and production gates. Test worker, Ask, investigation and document processing under bounded deadline and cost conditions. Qualify spend and migration order separately. Explicitly accept or close budget exclusions before enabling broader runtime use. Paid verification and activation require their own scoped authorization. |
| 6. Integrated V1 acceptance | Production smoke is complete for the stabilization baseline and both invoice releases. Integrated backend acceptance remains pending. FRI closure used focused tests and disposable SQL with reported full-run timeouts. | Reuse unchanged acceptance evidence. Rerun only affected original FRI probes and pinned fixtures on the integrated build, then run one required full regression gate. Demonstrate source intake through evidence, effective truth, validation, an authorized resolution, reconciliation and auditable history in the current UI. Capture refuse/hold cases, recovery and rollback. Record internal acceptance separately from a commercial decision. |

### Next convergence work

Continue Batch 2 from current main with the remaining contract date and party
evidence, digest-bound region checks, and unread priced-page handling. Qualify
each change as a scoped PR. Reuse #317's routing and #318's invoice attribution
proof wherever the tested dependencies still match. Keep original-source parity
and vendor claim evidence open until their own evidence gates pass.

---

## Ask gate and active-fact conflict: completed (2026-10-11)

Production acceptance remains Golden / Hillsdale / DN VERIFIED with the bounded
field/action/history-parity limitation below. No new production analysis,
migration, provider call or qualification run was performed.

PR #206 (Ask repair) merged manually at
`167d485001093aa8a7bf27272e010c3666520482`, then PR #205 (active-fact conflict)
merged manually at `75e7df032db8578b1da777f58b773a7b4cdd569c` after rebasing.
Both merges waited for the Ask gate, both full Vitest lanes and Vercel preview
to pass. No auto-merge was used. The read-only Ask audit proves the
22-to-60 expansion was intentional (`f39ccec`); the workflow count lock was
omitted. Saved unchanged-main versus #205 parity remains reusable. See
`docs/ask/ask-diagnostic-gate-audit.md` for all 18 failures / 28 gap mappings.

The repair fixes typed-selector precedence, premature portfolio absence,
contradictory generic gaps, canonical empty review states and unsupported
contract/rate/ticket/review assertions. It introduces no producer, authority
preference, schema change or production rewrite. Existing human authority is
preserved. The credential-free, pinned 60-query correctness fixture tests 25
sourced answers and 35 explicitly missing-input responses; it does not claim
60 material capabilities or zero live capability gaps. Live integration remains
available separately. Production service-role credentials are not added to CI.

Ask repair proof: 87 Ask tests, TypeScript and the pinned 60-query contract pass;
independent review blockers were corrected before merge. CI Ask run
`38149934962` and full Vitest runs `38149932382` / `38149935085` passed.

Rebased #205 head `43e410cb05deff70488fda9e3983b2a90da22b02` preserves both
conflict patches exactly (`git range-diff` reports equality). Affected local
Ask/conflict/truth-engine/Validator checks pass 591 tests in 63 files; TypeScript
and the three hermetic harness tests pass. CI Ask run `38150685515` and full
Vitest runs `38150683204` / `38150685530` passed. The #206 and #205 CI correctness
artifacts are byte-identical, SHA-256
`59fd4cfe58a07da660c0a93199982f3a7c44547a0e487d83093498a6f0177374`.

Conflicting active machine observations remain inspectable and are withheld
without a date/source/confidence winner. Existing accepted human authority stays
final. No schema change or production rewrite occurred. The separate blob/UI
normalization limitation remains: this fix does not choose the correct date or
retrospectively republish stored canonical analysis.

Browser E's prior read-only production evidence below remains valid for its
unchanged dependencies. Qualification remains disk-blocked; preserve 20/20
correctness and 3,196 ms latency FAIL against the frozen 3,000 ms bar.

Exact next continuation prompt:

> Continue from current main after merged PRs #206 and #205. Ask correctness CI
> is green; the active-fact conflict fix is merged with unchanged human authority.
> Reuse the accepted Golden/Hillsdale/DN post-checks and Browser E evidence.
> Production acceptance proves bounded predictions and stored post-state, not
> exhaustive field/action/history parity. Qualification remains blocked by the
> disk-capacity/capture gate: preserve 20/20 correctness and 3,196 ms latency FAIL
> against 3,000 ms. Do not rerun production analysis, paid DN/p107, change the bar
> or taxonomy, or assume merged code is deployed without deployment evidence.
> Live Ask capability gaps remain separate from the pinned correctness gate;
> resolving missing canonical producers requires its own scoped task. Keep the
> blob/UI normalization limitation separate; never choose a date winner here.

## Active Codex continuation (2026-10-10, accepted production refresh / separate fact conflict)

### Latest recovery state (read before the historical blocked snapshots)

**Current owner acceptance: Golden, Hillsdale and DN production re-analysis
VERIFIED. The sequential production refresh is complete.** Acceptance proves
the bounded production re-analysis predictions and stored post-state, not
exhaustive live-case field, action or history parity. This supersedes the earlier
stop snapshots and preflight instructions below. Successful shadow publication
is not claimed. No further Reprocess or migration retry is authorized.

#### Accepted Hillsdale and DN results

Hillsdale job `62ee75c2-ab01-45b4-aac5-3cdf617fb486` completed attempt 1,
producing extraction `2ad3bb02-66d0-4375-b1d6-280ee563ea07`. Its existing
repository inventories reproduce extraction cases 19-to-66 and live queue
22-to-69: 51 added, four removed and 15 retained identities, with all changes
on pages 2-3. Three non-extraction cases remain on each side. The owner accepted
Hillsdale with the same field-parity limitation as Golden.

DN job `ef1e226a-ad2b-44ea-b08e-11cc1b25edcd` completed attempt 1 in
167.674 seconds (22:05:15.438 to 22:08:03.112 UTC), below the 300-second limit.
Extraction `7fd81454-03b8-4e0a-8d16-d69b78ec1e26` has reconstruction v6,
runtime revision `90e79dc8d397d945f01dc9a323ac9c849f1e5e40` and registered
native/canvas fingerprint `8af96229a864c193df54f9c3eefb489ce8fab0867dfab9ed8c694b53034cfb60`.
The runtime identity digest remains
`cbdbe0a81231cb3b851c85e486ac0e501a73d8ea923a7f93554031640d2e59f8`.
Source hash is unchanged and the document is Decisioned. Stored checks show
one new job and one full extraction, with no duplicate job/extraction.

DN p110 false priced-line cases fell 18-to-0; extraction cases 47-to-29 and
live queue 48-to-30. The exact diff has zero additions, 18 removals (all p110)
and 29 retained identities. Expected p107 cases (20 scanned-rate reviews,
two withheld bundles), p106 cases (six category reviews) and the p124 coverage
gap remain. The one decision case remains. The owner now accepts DN as
VERIFIED with the same bounded proof limitation.

Payload export pins, matched against database SHA-256:

- Hillsdale pre `260cfe57`: 1,485,218 bytes,
  `69bc1aa75f8383d60e1eb4962cdfe5c2e80595f5bc99904324f8c6de32db1126`.
- Hillsdale post `2ad3bb02`: 1,443,556 bytes,
  `eabcbdc470a4e2b0309bde9a7937be8375a39636769de9188075c6b953ac9e46`.
- DN pre `f3f20a7b`: 5,767,047 bytes,
  `611b647e65901a1a67ec78f79d9a9a5be48195855f809c5b3a73dc10517ae0bd`.
- DN post `7fd81454`: 5,652,731 bytes,
  `f0457885186e9bf340644f487b91c290595b7bd9f3746cb7e15f60a75d57b3e5`.

Full decisions, payloads, before/after inventories, identity diffs, snapshots,
completion reports and browser captures remain outside Git under
`C:/Users/ADMS Thompson/.codex/tmp/production-continuation-20261010`.
The older completion reports describe their then-pending acceptance; this
owner decision supersedes those statuses without rewriting historical evidence.
PR #202 merged manually after both full Vitest checks passed; base main is
`9b12cc59b8580846154b877a981d6ac7f582fc09`. Its docs-only production build was
canceled; the serving revision remained `90e79dc` for both accepted refreshes.

#### Separate active-fact defect / current work

Phase A confirmed the defect independently of DN acceptance. Normalization emits
heuristic and evidence-v1 observations separately. Persistence supersedes the
previous document batch, then inserts all new observations; no within-batch
uniqueness exists. Field rows carry no extraction-run foreign key, so the
existing boundary is document plus canonical fact key. Active reads have no
ordering: rules previously overwrote the key (last row wins), while Validator
priority ties and Ask ranking could select the first returned observation.
The override audit snapshot also selected one same-timestamp row arbitrarily.

The scoped implementation on `codex/active-extraction-fact-conflicts` withholds
conflicting scalar active observations, emits a typed `extraction_conflict` read diagnostic, preserves all source observations/evidence, blocks machine
fallbacks and permits only existing non-null accepted human channels to resolve
it. Derived/rule inputs, Validator, Ask, ceiling-type hints and override audit
context are guarded. No date winner, persistence rewrite, migration, source
preference, confidence preference or parallel review channel is introduced.
Focused conflict/Ask tests and dependent regression pass; TypeScript passes. Merge is BLOCKED by the
existing Ask diagnostic lock: its current harness runs 60 queries, returning
42 passing / 18 failing / 28 upstream gaps, whereas CI requires 22 and zero
gaps. The harness process passing is not gate acceptance. Unchanged main
produces the same 60/42/18/28 result; all query answers, evidence counts and
pass flags match. Raw artifact parity is NO because generated timestamps
differ. The safe-fact ranking regression was corrected and tested. Do not
weaken the lock. External evidence: ask-gate-baseline-comparison.json.

Production dependency evidence: zero DN findings, no stored rule condition
references expiration_date, and retained decision
`f96cb3ae-fc14-470b-bbae-f6c2cc7d73f3` references pricing applicability only.
Both conflicting observations remain stored. Full audit evidence is external
`active-fact-conflict-production-audit.json`. The absent public.document_facts
relation is not an alternate production consumer.

Scope limit: document UI independently re-normalizes the preferred extraction
blob, and canonical contract analysis already contains Jan 29, 2022. The
active-row consumer fix does not rewrite that blob or claim to resolve which
date is correct. DN browser showed the contract period Resolved and expiration
Requires Review; retain this as separately exposed blob/UI debt.

Browser E completed read-only on production `90e79dc`: open queues Golden 76,
Hillsdale 69, DN 30; document filters 74/66/29 plus project cases 2/3/1;
category selectors opened/escaped and + markers 4/40/6; Golden p10/Hillsdale p2
source overlays rendered. DN p124 explains OCR without usable evidence and
has no truth-save control; p110 has no priced-line case. No expired job exists,
so the existing 15-minute expiry tests are reused, not claimed as browser proof.
Document-detail preview was unavailable although workspace overlays rendered.
No reviewed truth, outcome, provider call or Reprocess was mutated. Full
browser evidence is external `browser-e-report.json` and browser-e captures.

Qualification remains disk-blocked: preserve DN p107 20/20 correctness and
3,196 ms latency FAIL against 3,000 ms. No retest, paid call, taxonomy/exclusion
change. Existing production/OCR/Docker/runtime proofs remain reusable.

Exact next continuation prompt:

> Continue from current main and this latest snapshot. Golden/Hillsdale/DN are
> owner-accepted VERIFIED with bounded stored-state proof and the field-parity
> limitation. Do not rerun production analysis. Read the separate fact-conflict
> audit and draft PR #205, branch codex/active-extraction-fact-conflicts.
> Reuse the completed baseline comparison. Resolve the existing Ask gate before
> merging this surgical fix (baseline and candidate both 60/42/18/28); do not weaken
> 22/22 + zero-gap requirements or invent source precedence. Preserve observations and existing human review authority. Track
> the independent canonical-blob/UI date path separately; do not choose a date
> or rewrite truth automatically. Browser E is complete with expired-job and
> preview limits recorded; reuse its external evidence. Qualification remains
> disk-blocked, DN 20/20 and 3,196 ms FAIL versus 3,000 ms, no paid calls. Merge
> only green scoped changes and update this handoff with exact PR/check status.

#### Exact inventory comparison and stop classification

Bounded exports of retained `a92feea5` and new `e0feefb8` payloads passed
database SHA-256/byte checks. Existing offline inventory completed with DB and
provider credentials removed: 62 extraction cases before and 70 after.
Stable identity/kind diff has 47 additions and 39 removals, all on pages 8-10.
The proposed residual equality fails (69-62=7, 76-70=6), triggering the owner's
explicit stop condition at that time. No implementation, repair or production
invocation followed during classification. Current acceptance is stated above.

The difference is classified: `resolveProjectIssueObjects` creates synthetic
finding cases for standalone open deterministic decisions, even without
finding IDs. A local run using saved findings/decisions yields four unchanged
persisted-finding case IDs plus three old decision cases versus two new ones.
Thus 62+4+3=69 and 70+4+2=76; +8 extraction cases minus one decision case = +7.
The claim that findings being unchanged makes all non-extraction cases
unchanged was incorrect. Local classification used empty evidence/execution
inputs; inventory uses offline org and no page frames, so neither is claimed
as full live-case field parity. External `golden-gate7-classification.md`,
`golden-case-inventory-diff.json` and `golden-residual-classification.json`
record exact identities and limitations. No new code is required to explain
this count difference. Continue only within the owner's stop/acceptance rules.

Exact residual identities from external `golden-residual-classification.json`:

- Removed `finding:decision:4f06817a-4099-46b0-8d49-62a784b5e48d`
  (contract ceiling not established).
- Removed `finding:decision:6a473f24-f2b8-4fae-ac86-a79567e071e5`
  (missing contractor evidence).
- Removed `finding:decision:92211b18-2720-4c6f-a810-8e37258cdea9`
  (missing rate schedule evidence).
- Added `finding:decision:09e67df4-48e6-468c-b5da-353bc0c85680`
  (contract term requires confirmation).
- Added `finding:decision:9321b1eb-ae90-4b94-9483-26588895d2d3`
  (pricing applicability unresolved).

The one-case decrease is net three removed/two added, not a uniquely paired
single dropped decision. Export hashes and activity event IDs/timestamps are
recorded in `docs/audits/supabase-production-recovery-2026-10-10.md`, gate 7.
Activity evidence reports creations, not deletion identities; saved pre/post
records and the residual file establish the removed identities.

Export pins (JSON wrapper UTF-8 bytes, not PDF hashes):

- Pre `a92feea5`: 3,584,669 bytes, SHA-256
  `c491922bdad2f704fda861976a5ce14ebcce88815d2132f092b6fb76b73b40c8`.
- Post `e0feefb8`: 3,725,687 bytes, SHA-256
  `5be0769bf563edeaf429d64b68a6699d2d2d61222ff0efab18c468ce7bc9b375`.

Activity events `9105089e-4d96-49a3-bea1-4815f03103e7` at 15:59:37.125493 UTC
and `14fcd91a-303d-4656-ab6d-93ab2c6084fc` at 16:34:29.194859 UTC record
`pipeline_processing_canonical_intelligence` creations of three then two
decisions/tasks. Both report zero updated/preserved and request validation
refresh; that request does not establish refresh completion or deletion IDs.
External activity evidence SHA-256:
`b2921edfd26d046acefaf0b6a7dcb0fe131de32a6fa8063ad0c37e90b8d29421`.

Claude's earlier read-only audit left Golden NOT VERIFIED at gate 7 before
the completed classification and owner's acceptance above.
A fresh bounded Codex read after that report succeeded and confirms Golden has
four full payload rows in `document_extractions` (`field_key IS NULL`), 26 active
field rows, three open decisions and **two** open `workflow_tasks` (not one).
The historical "114 snapshots" count likewise refers to full payload rows in
`document_extractions`, not the separate shadow snapshot tables. These are
different persistence stores; the wording must not imply populated shadow tables.
Local evidence records the prior 69-case aggregate and screenshots, but contains
no complete saved 69-case-ID list. The subsequent bounded export/inventory
and saved-decision classification above explain the identity/count delta;
complete historical/live case field parity is still outside that proof.
Do not relax the owner's acceptance gate or launch a new Golden job.

Base main is `1a65cd38a8acdabe717a420fe9df7d47373b7919` after PR #201.
The owner approved one fast database reboot, then one full project restart
after the fast reboot failed to restore reads. Each was submitted once.
The full restart at approximately 17:35 UTC restored SQL access by
17:40:20.484922 UTC and the dashboard showed Healthy.

Recovered read-only Golden evidence confirms one intended new completed job
`87119ccb-acff-4a22-b287-bc5522bab766`, full snapshot
`e0feefb8-4787-469f-9e6f-6b2a03331f65`, 26 unique normalized field facts,
unchanged source identity, retained prior jobs/snapshot metadata and unchanged
prior latest data fingerprint. Human tables remain empty and unchanged;
findings and validation runs are unchanged. The stored runtime revision is
`90e79dc8d397d945f01dc9a323ac9c849f1e5e40`; the repository hash function
reproduces runtime digest `cbdbe0a81231cb3b851c85e486ac0e501a73d8ea923a7f93554031640d2e59f8`.
All 15 physical-page mappings are source-bound. Final trace canonical
persistence is true; its 25-row inspection assembly matches the extraction
diagnostic snapshot. Document remains decisioned.

Three obsolete machine missing-evidence decisions/tasks were replaced by two
current term/applicability reviews; the validator approval decision remains.
Resolution Workspace changed from 69 to 76 cases (74 document/two project;
29 withheld, 28 rates to confirm, 12 unread, six validator, one structure).
Exact before/after case identities are not yet independently reconciled.
The subsequent full-snapshot read failed with `Transport closed`, triggering
the explicit connector-uncertainty stop rule at that time. That historical
block was superseded by recovered reads, classification and acceptance above.
No new Golden run, Hillsdale/DN run, migration retry, further
restart or paid qualification occurred. Shadow publication is still unproven.

Next: recover read-only access and finish preferred-snapshot/case-delta checks.
Do not accept aggregate counts alone. Proceed to Hillsdale's fresh deterministic
preflight only after every Golden gate passes. No automatic repair or rerun.
Evidence: external `production-continuation-20261010/golden-recovery-verification.json`,
`golden-retry-canonical-trace.json`, `golden-retry-assembly.json`,
`golden-retry-final-evidence.json`, successful probe and transport-error records.
See `docs/audits/supabase-production-recovery-2026-10-10.md`.

### Latest state at 17:00 UTC (read before the historical mismatch details)

Current base main is `67b82c5b1dadac86bc2bf0b6788e1728cbf453b7`; PR #200 is merged and both full Vitest checks passed. At 17:00 UTC (1:00 PM Eastern), a new read-only query for the exact Golden retry job again failed with a Supabase connection timeout. No stored post-check gate passed in this recovery attempt, and no production writes, analysis invocations, migration retries or qualification runs occurred. Golden remains NOT FULLY ACCEPTED; Hillsdale and DN remain untouched. The standing pre-merge production migration approval requirement is now documented in `AGENTS.md`.

Verified main and live production alias: `90e79dc8d397d945f01dc9a323ac9c849f1e5e40`. [PR #199](https://github.com/EricAnalysis/eightforge-os/pull/199) merged at 16:24:04 UTC after both full Vitest checks, full migration replay, Supabase Preview and Vercel passed. Production deployment `dpl_9RRv2HmTeYetW7Swh6hMUEV2Ss9C` is Ready and owns eightforge-os.vercel.app.

Owner explicitly approved applying the exact migration and continuing. The immediate pre-write check found the Supabase GitHub integration already applied `20261010170000` on merge. The recorded SQL matches the merged migration; status constraint is validated, snapshot-data guard remains enforced, and existing 114 snapshots remain. No second DDL call was performed. Future migration approvals must precede merge when production approval is required, because this integration applies migrations automatically.

Golden retry completed according to deployed pipeline logs at 16:34:30 UTC, job `87119ccb-acff-4a22-b287-bc5522bab766`, new extraction `e0feefb8-4787-469f-9e6f-6b2a03331f65`. Logs report OCR recovery, all 15 pages parsed/attempted, canonical persistence and execution trace completed, and document returned to decisioned. Two bounded shadow operations timed out (generic_content_scheduling and publication, 10 seconds each). Missing PDF worker and normalized fact status errors are absent from the captured retry log window. Immediate pre-state is `golden-retry-immediate-before.json`; exact logs are `golden-retry-runtime-logs.json` in the external production evidence root below.

**Stored post-state verification remains blocked:** three minimal Supabase connector reads between 16:36 and 16:39 UTC failed with connection timeout. This is not a passing provenance/queue gate. Do not launch another Golden job or continue to Hillsdale/DN until the connector recovers and the new extraction/runtime/source, unchanged human assertions/reviews, queue changes and exactly-one-job/snapshot checks pass. Browser shows Decisioned and Reprocess available; this does not substitute for stored post-state verification. Hillsdale and DN remain untouched.

Qualification disk blocker: unused Docker builder-cache prune reclaimed 2.933 GB internally, preserving nine images, ten containers and three volumes. Physical C: free space remains 972,484,608 bytes. Generated managed dependency/build-directory deletion was rejected before execution by automatic approval review; no alternate deletion mechanism was attempted. No current image build, v6 capture, zero-call prepare or provider run was started. Disk audit `b461-current-readiness-20261010/current-main-disk-block.json` SHA-256 `c57eec65eeb4261efa3696346bcd597e3e6e413fa31dde47f85cda3eaf7cf51e`. Obtain sufficient physical capacity before maintained immutable build/prepare; no hybrid overlay or historical-v5 current claim.

Continuation: restore read access and verify Golden's completed retry against the immediate pre-state first. Read the latest snapshot in this section before older paragraphs, which describe the initial failed run and pre-merge remediation. No job cleanup/rollback or duplicate reprocess. The migration is applied; do not request or perform it again. Owner authorized sequential production re-analysis, not paid DN retesting. Preserve the unchanged 3,000 ms bar and prior 20/20 correctness / 3,196 ms fail. Keep client evidence outside Git. Update this snapshot with each completed job/extraction/queue and production revision before transfer.

### Initial mismatch and remediation history (superseded by latest state above)

Verified main and deployed production revision: `792913240480159e5c76523e4004be1f3ef6f1f8`. PR #198 merged at 15:53:14 UTC with both full Vitest checks green. The earlier login blocker is resolved: Codex used the existing signed-in Chrome session, without creating credentials.

**Production sequence stopped after Golden.** Immediate preflight matched the exact organization, project, stale extraction and pinned source hash, with no active owner and no human assertions. One normal Reprocess click created job `29fe1f23-425e-477a-a95a-b61adee284fc` and extraction `19e5c631-8347-43b7-bfc1-a1e4dab71508`. The job completed at 15:59:37 UTC, attempt 1, but this is **not successful re-analysis**: the new extraction is `pdf_fallback`, has zero rate mentions and null typed fields (previously OCR recovery, 15 rate mentions). Its reconstruction version is v6 but dependency fingerprints are `not_observed`.

The confirmed deployed failure is PDF.js's missing `node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs`. The live log records fake-worker initialization failure. Remediation commits on `codex/production-reanalysis-continuation`: `dd3f4f7` (worker assets and actual selected-core fingerprints), `142f42d` (omit absent optional Step 1 snapshot), `533859e` (fact status compatibility migration). They are not yet verified merged or deployed. Final normal Turbopack build passed; all four route NFT manifests contain every one of the 87 isolated startup-probe assets. Focused tests passed (13 runtime/tracing and 10 Step 1); disposable PostgreSQL compatibility tests passed. Full CI replay remains required.

Old extraction rows and all review/assertion records are retained. Golden's open decisions changed 3 to 4, tasks 2 to 3, project findings remain 4. Decision/task identities changed during normal recomputation; before/after snapshots preserve those details. No direct rollback or cleanup SQL was run. Hillsdale and DN remain untouched. Do not process them until Golden's mismatch is reconciled and the corrected normal path passes all post-checks.

Additional live errors: normalized field upsert violates `document_extractions_status_check` (database permits success/failed/partial, producer writes active); Step 1 shadow publication rejects invalid collections. The optional-snapshot serialization repair needs no database change. The prepared compatibility migration preserves all old statuses and allows active/superseded only for field-level facts. **Production migration apply still needs explicit owner authorization**; no DDL has been applied and no status mapping or row rewrite is proposed. Do not retry Golden before this prerequisite is resolved.

External evidence: `C:/Users/ADMS Thompson/.codex/tmp/production-continuation-20261010` contains all-document pre-state, Golden immediate pre-state, after-state, and exact runtime logs. Client data stays outside Git.

Qualification: Docker and all three byte-pinned PDFs are available on this host; the existing evaluation image still matches the registered crop runtime. Current captures are v5 and do not prove the current v6 implementation. Preparation readiness and commands are in `C:/Users/ADMS Thompson/.codex/tmp/b461-current-readiness-20261010/READINESS.md`. About 0.9 GiB C: space remains after physical managed dependency installation; primary checkout is unchanged. No new corpus capture, provider call, paid qualification or DN retest ran. DN p107 remains inactive at 20/20 correctness, median 3,196 ms against unchanged 3,000 ms bar.

Browser checks: Golden document search shows four findings/three execution actions; Resolution Workspace shows 69 cases (66 document/three project), working document filter, + category markers and selectable category draft. Draft reset and no review saved. Unread p10 line explains ambiguous headers/withheld pricing. The p8 main-pane amount and investigation disagree; recheck after remediation. No current running job exists for a live derived-expiry sample; reuse #198 tests. Browser evidence remains external.

Paste-ready continuation:

> Continue from this active snapshot in the clean managed b461-contract-continuation checkout. Preserve the unrelated dirty primary checkout. Verify branch, HEAD and pending diff. Finish the missing PDF/OCR deployment-resource correction with positive shipped-file checks and isolated worker startup; do not claim source correctness from local package presence. Record separate production persistence defects without changing authority/status semantics by guess. Merge only green scoped PRs. Verify deployed revision and repeat Golden only after remediation and fresh preflight. Stop again on mismatch; Hillsdale and DN stay paused until Golden passes. Keep immutable production evidence outside Git and perform no direct rollback/cleanup. Browser verification remains incomplete. Reuse unchanged proofs; no paid DN run or bar change. Update this active snapshot with exact commits, mutations and remaining blockers before transfer.



## Previous Claude snapshot (superseded by active Codex continuation)

### Main and merged PRs

Implementation main after #197: `16a8c9cbd062d5eb069be67cf713d2dec05f62a0`. #198 was open at the time of writing; refresh its merge state.

| PR | What |
|---|---|
| [#194](https://github.com/EricAnalysis/eightforge-os/pull/194) | Atomic job claim. One conditional `UPDATE … WHERE status='queued'`; the loser returns 409 and an unknown claim returns 503 without writes. Records Hobby + Fluid duration (300 s default and maximum). |
| [#195](https://github.com/EricAnalysis/eightforge-os/pull/195) | Extraction payloads record observed native dependency fingerprints: loaded `.node` addons from the process report, the selected tesseract core files and the language-data hashes, once per process. OCR trust audit gap 2 is closed. |
| [#196](https://github.com/EricAnalysis/eightforge-os/pull/196) | `/api/admin/reset-stuck-documents` scoped to the caller's organization. It was cross-tenant. |
| [#197](https://github.com/EricAnalysis/eightforge-os/pull/197) | Golden p10/p11 labels finalized with genuine dual approvals. |
| [#198](https://github.com/EricAnalysis/eightforge-os/pull/198) | Read-time `document_processing_expired` diagnostic; reset-route fix (`documents` has **no `updated_at`**, so stuck is measured from the latest job start); job reconciliation record; crop runtime registration. |

### Source labels: all final

| Page | Status | Notes |
|---|---|---|
| golden-p8 | final | Earlier. |
| golden-p10 | final | Digest `ef4505942b8c…`. 311 words, 160 cells, 40 rows. |
| golden-p11 | final | Digest `c630b56daa1d…`. 214 words, 112 cells, 28 rows. |
| hillsdale-p1 | final | #192. |
| hillsdale-p3 | final | |
| dn-p106 | final | |
| dn-p107 | final | |
| dn-p110 | no priced labels | It is an insurance certificate. |

- Golden geometry was source-measured (`docs/audits/b461-golden-p10-p11-source-labels-2026-10-10.md`).
- The first Golden candidates were rejected by Claude over a hyphen-versus-en-dash defect. Corrected candidates were approved by both reviewers.
- p11 `grapple` stays without a period; this is the documented ambiguity.

### Production mutations performed (owner-approved 2026-10-10)

1. **Three historical `running` jobs reconciled.** The jobs were `f5c0c348…`, `b2827cd8…` and `9293abe6…`.
   - Each was re-read immediately before the write and updated with one conditional `UPDATE`.
   - Each became `failed` with `expired: exceeded platform maximum duration`.
   - Each update matched exactly one row, and no document was touched. Production now has no `running` or `queued` jobs.
   - See `docs/audits/production-job-reconciliation-2026-10-10.md`.
2. No other production writes. No re-analysis has run.

### Production re-analysis (D): preflight done, execution needs an operator session

The preflight, run 2026-10-10, is all green.
- **Org and project:** all three documents are in org `1111…1111`, and their project organizations match.
- **Stale state:** each is `decisioned` and not deleted. The latest extraction is the expected stale one, two extractions each:

  | Document | Document ID | Latest extraction |
  |---|---|---|
  | Golden | `c8b779f2…` | `a92feea5…` |
  | Hillsdale | `f75b65b5…` | `260cfe57…` |
  | DN | `257883ae…` | `f3f20a7b…` |

- **Source:** `source_sha256` matches the pins: `922161a5…`, `596adacc…` and `69247bff…`.
- **No active owner:** zero active jobs on any document.
- **Pre-state:** zero `human_fact_assertions` on any document.

  | Document | Open decisions | Open tasks | Open project findings |
  |---|---:|---:|---:|
  | Golden | 3 | 2 | 4 |
  | Hillsdale | 2 | 2 | 1 |
  | DN | 1 | 1 | none |

- The snapshot JSON is kept outside Git.

**Blocker:** the normal production path is the authenticated `POST /api/documents/process`, which is what the document page's **Reprocess** button calls. It needs a signed-in operator session, and Claude has no session and must not mint one.

**Runbook:**
1. The owner clicks Reprocess on Golden.
2. Claude verifies:
   - a new `document_analysis_jobs` row reached `completed`;
   - exactly one new extraction;
   - reconstruction v6 in the new payload;
   - `runtime_identity_v1.identity.dependency_fingerprints` observed;
   - assertions unchanged;
   - decision, task and finding deltas.
3. Only then repeat for Hillsdale, then DN. Expect zero priced-row cases on DN p110.
4. Stop on any truth or provenance loss.

### Browser verification (E): blocked by login

The deployed app needs Vercel SSO and an app login. These items are unverified in a browser:
- category select and `+ category`;
- per-document counts and the document filter;
- page-condition explanation;
- `document processing expired`;
- Resolution Workspace cases.

The owner or Codex must do this with a session.

### Qualification

- **DN p107 is inactive.** It was 20/20 correct, but the median total of 3,196 ms is over the frozen 3,000 ms bar. Do not change the bar.
- **Crop runtime is registered** (`docs/audits/b461-crop-runtime-registration-2026-10-10.md`): pinned Linux x64 image, Node v24.21.0, canvas `8af96229…`. No contract or request identity changed, so the DN proofs are reused. No paid DN run follows from registration.
- A paid DN run requires a real latency optimization that produces a new frozen latency-ready request identity.
- **Other classes** (ocr_price_sheet: Golden p8/p10/p11 and Hillsdale p3; native_price_sheet: Hillsdale p1) are now label-complete.
  - Preparing or scoring them needs the full pinned corpus (DN and Hillsdale PDFs are outside Git, not in the Claude container), Docker on the registered runtime, and the provider key.
  - Run `prepare` (zero-call) where the corpus lives first, to confirm a 20-row minimum per class. Run any paid class only under the existing provider clearance.

### Remaining blockers (owner or Codex)

1. An operator session for D's three Reprocess clicks; Claude does the pre and post checks.
2. A session for E.
3. Corpus, Docker and key access for any further qualification prepare or score.

### Paste-ready Claude continuation

> Continue EightForge / Forgewing from current main. Read the top snapshot of
> docs/handoffs/claude-current-handoff.md. Confirm #198 merged (fix and merge
> it if not). Do not repeat the job reconciliation; it is done and audited.
> For production re-analysis, re-run the read-only preflight for the next
> document, then ask the owner to click Reprocess on exactly that document. Run
> the post-checks, and stop on any mismatch before the next document. Order:
> Golden, Hillsdale, DN. Never mint or read credentials. Keep DN p107 inactive:
> no paid run without a new frozen latency-ready request identity, and never
> change the 3,000 ms bar. Reuse OCR parity, Docker/corpus, DN correctness,
> #194 claim and unchanged extraction proofs. Keep client material outside Git.
> Merge green PRs within scope and update this snapshot at the next transfer
> point.

## Previous snapshot after source-label PR #192 (superseded)

Verified implementation main: `5e0f16c6dc93edd3f50f17b920f3a7469f158431`.
Merged [PR #192](https://github.com/EricAnalysis/eightforge-os/pull/192) adds
Hillsdale p1 labels and both genuine approving artifacts. Exact reviewed head:
`51070fdc739daec582f4344f15063be4009978d3`. Both full-vitest CI jobs and Vercel
passed before merge; Supabase Preview was skipped. Review threads were empty.
PR #190 (previous handoff) and #191 (render-host audit) are already merged.
No open implementation PR remains at this snapshot. This documentation-only
publication is on `codex/b461-label-handoff`, based on the implementation main
above; refresh its publication/merge state rather than inferring its later SHA.

Use the managed checkout
`C:/Users/ADMS Thompson/.codex/worktrees/b461-contract-continuation/eightforge-os`.
Primary `C:/Dev/eightforge-os` remains on the unrelated dirty older branch;
preserve it. No client PDF, original proposal, source image, raw review response
or adjudication was added to Git. Only approved benchmark truth, approving JSON
files and the sanitized audit were committed.

### Source labels: current authoritative and pending state

Hillsdale p1 is finalized through the sole existing finalizer, with 166 words,
80 cells, 20 rows and native_text_complete coverage. Candidate SHA-256:
`0f5d060208c6294e1ff3267e8b66657f15cfe109b58947a1c1b0723064dff292`.
Adjudication SHA-256:
`009d409969c294cb08cad550d931cc9bb75ce6eea8b53e8cb958c37058e4890e`.
The six dashed debris rates and the illegible first stump rate, their seven
priced rows and nine rate words are excluded. Coverage does not make OCR text or
token boundaries authoritative. No class qualification is granted by labels.

The owner supplied the independent Claude reviewer_b ZIP on Desktop. All three
full supplied SHA-256 values, reviewer schemas and exact source/frame identities
were verified. The original ChatGPT and Claude proposals remain unchanged in
the external package. Comparison and source-based adjudication ran for all three
pages. An authentic restricted Claude CLI session rejected the initial previews
for incomplete and merged/clipped word geometry while independently confirming
their cell/row truth. Those successful assertions are reusable evidence.

Hillsdale's revised word geometry binds each literal word to actual native PDF
character observations, consumed once, with exact box unions. Enlarged source
and overlay inspection resolve the dash-spacing issue; no cell/word rectangle
was proportionally split. Claude independently approved the new digest in
session `215310e4-fe27-485d-978b-5ea8be1b256a`. Its original approval bytes and
estimated timestamp are retained; Codex did not author/edit Claude's approval.
See `docs/audits/b461-hillsdale-source-labels-2026-10-09.md`.

Golden p10/p11 are NOT finalized. Their initial rejected candidate digests:

- p10: `3fb62964a903cad75d3d675cb1c43b98afe34d8cd66b9695f8c5175d3e6d734f`
- p11: `6341ec7b8d6317cc6bb0b52e43733ee06ae7c38408a0cc38e4bc0c2d4480601a`

They had 48/39 missing word boxes, respectively, and some accepted boxes were
also invalid. Reuse their independently confirmed 160/112 cells and 40/28 rows.
Do not publish incomplete word truth or reinterpret preview-only word omissions
as new qualification exclusions. Golden p10 rate transcriptions agree, so no
degraded-decimal exclusions apply. The zoomed Truck Driver source crop confirms
the agreed transcription; do not replace it with machine OCR's conflicting value.
DN p110 still receives no priced-row labels.

### External package and proofs to reuse

Root: `C:/Users/ADMS Thompson/.codex/tmp/b461-source-labels-20261009`.

- `claude-input-verification.json`: supplied bundle byte hashes/schema/source/frame.
- `adjudication-workspace/manifest.json`: complete seven-page bound workspace,
  reusing existing pinned renders. Client files are external/ignored.
- `adjudication-readiness.json`: current per-page status; Hillsdale finalized,
  Golden previews rejected. Original proposals and comparisons are beside it.
- `independent-review/CLAUDE-INDEPENDENT-FINDINGS.md`: genuine v1 Claude review;
  all three historical previews and decisions remain unchanged in that folder.
- `independent-review-hillsdale-v2`: approved revised candidate, genuine decisions,
  source glyph evidence, zoom/overlay and Claude response/findings.
- `hillsdale-p1.finalized-evidence.json`: approved digest and approval file hashes.
- Golden `*.source-character-geometry.json` / `*.source-character-word-bindings.json`:
  provisional targeted local OCR symbol evidence, NOT solved word truth. Some
  symbols are themselves merged/missing. These drafts have 242/168 bound cell
  words, 60/42 pending cell words and 9/4 outside-cell words; do not confuse their
  counts with the rejected candidates' 48/39 gaps. No new candidate was approved.

Do not rerun the old generic `build-adjudications.ts` over finalized Hillsdale;
it deliberately rejects that operation. Extend only the Golden revision path.
Original render/proposal/source pins and original independent source transcription
remain valid. Source geometry was extended only for missing assertions; no full
corpus or unchanged PDF capture was repeated.

New local checks: benchmarkTrackedTruth 12/12; qualificationBinding and
qualificationExclusions 15/15; diff check passed. CI exact head above passed
type-check/full Vitest in runs 37998210422 and 37998202092. No redundant local
full suite was run. Existing parser/runtime proofs remain valid. New Hillsdale
truth affects later label-dependent binding/scoring assertions: do not claim
historical unlabeled-page scoring is current qualification.

### Qualification and approval boundaries

Frozen contract, bars, taxonomy, exclusions and scoring contract are unchanged.
DN p107 historical result remains 20/20 correct, zero numeric/semantic inventions
and source-binding errors; median total 3196.1921 ms fails the frozen 3000 ms bar,
p95 4776.36 ms, cost $0.072237. No paid DN rerun occurred in this continuation.
No class is qualified and Forgewing narrative/proposal activation remains held.

PR #191's zero-call Linux host audit is in
`docs/audits/b461-render-host-dependence-2026-10-09.md`: 82/82 crops repeatable;
DN render median about 317 ms/p95 352 ms versus historical Windows 723 ms.
This is host/render evidence, not a new paid qualification or production runtime.
Owner must register the crop runtime before any paid DN qualification retest.
Do not silently swap runtime or change the 3000 ms bar to rescue the old result.

Production re-analysis IDs/actions/rollback implications are already prepared in
`docs/audits/production-reanalysis-preparation-2026-10-09.md`. Refresh live state
before proposing execution. Do not execute production re-analysis, stale-job
repair or other production mutation without required explicit approval.

### Exact next commands and continuation prompt

```powershell
Set-Location 'C:\Users\ADMS Thompson\.codex\worktrees\b461-contract-continuation\eightforge-os'
git status --short
git fetch origin main
git log -1 origin/main
$sourceLabelRoot = 'C:\Users\ADMS Thompson\.codex\tmp\b461-source-labels-20261009'
Get-Content "$sourceLabelRoot\adjudication-readiness.json"
Get-Content "$sourceLabelRoot\independent-review\CLAUDE-INDEPENDENT-FINDINGS.md"
```

For a changed Golden adjudication, use the existing CLI wrapper with exact matching
inputs; replace PAGE_KEY with golden-p10 or golden-p11. Do not run this merely
to reproduce the already saved rejected preview:

```powershell
node node_modules/vite-node/vite-node.mjs --config vitest.config.ts "$sourceLabelRoot\run-cli.ts" -- --cli compute-benchmark-candidate --workspace "$sourceLabelRoot\adjudication-workspace" --reviewer-a "$sourceLabelRoot\PAGE_KEY.chatgpt-proposal.json" --reviewer-b "$sourceLabelRoot\PAGE_KEY.claude-reviewer-b.labels.json" --comparison "$sourceLabelRoot\PAGE_KEY.comparison.json" --adjudication "$sourceLabelRoot\PAGE_KEY.adjudication.json" --suggestions "$sourceLabelRoot\PAGE_KEY.suggestions.json" --out "$sourceLabelRoot\PAGE_KEY.candidate-preview.json"
```

The wrapper preserves vite config aliases and activates the existing guarded CLI.
Default vite-node earlier exited silently without invoking the comparison entry;
those empty exits are not passing comparisons. The actual saved comparisons and
candidate/finalizer invocations completed successfully afterward.

Paste-ready Claude continuation:

> Continue EightForge / Forgewing from current main. Read this current handoff
> and the Hillsdale source-label audit. PR #192 finalized Hillsdale p1 with
> genuine dual approvals; preserve its labels and seven monetary exclusions.
> Finish Golden p10/p11 precise word geometry using source evidence only. Reuse
> original independent proposals, approved cell/row findings, source pins and
> existing renders in the external b461-source-labels-20261009 package. Read
> independent-review/CLAUDE-INDEPENDENT-FINDINGS.md and current readiness before
> changing anything. Correct merged/clipped accepted boxes as well as missing
> boxes; provisional OCR character boxes are not automatically valid. Never
> interpolate/divide cell or unsplittable word rectangles. Keep genuinely
> ambiguous items human-required and all client materials outside Git. Golden
> rates agree: do not add conditional decimal exclusions. Recompute only changed
> comparisons/adjudications/candidates; obtain both genuine approvals on each
> exact new digest, then use the existing finalizer. Do not author the other
> model's approval. Run trackedTruth/binding/exclusion focused checks, open a PR
> and merge only when green with no unresolved finding. DN p110 gets no price
> labels. No paid DN retest until the owner registers the PR #191 crop runtime.
> Preserve the frozen bar/taxonomy/scoring/exclusions and production approval
> boundaries. Reuse matching proofs and do not start another broad task when
> usage is low. Update this handoff after completing the next atomic task.

## Archived pre-#191 continuation details

Everything below is the earlier implementation snapshot. Its source/capture and
unchanged code proofs remain reusable within their documented scope; old main,
deployment observations and pending-label claims are historical. The current
state above takes precedence.

## 1. Current main and repository state

Implementation main at this snapshot: `3c0e056b46d21af4797e6e042122bdbd519fa2f6`.
Verified starting main: `35072862b3a7754c821bc97daaad4646e574a60f`, including
merged documentation PR #188. PR #185 merged at `a347d45`; #186 at
`c3786f074c5074f034bc9d3b18971aab3dfd42a9`; #187 at
`9bccfd197051f188732d3cf0103b2b4745e7bfe7`. All had green CI before merge.
Current continuation [PR #189](https://github.com/EricAnalysis/eightforge-os/pull/189)
merged at the implementation main above, after two full-vitest jobs and Vercel
passed at exact head `d49f320847050f408f76ef81a4718e9f0aca06a8` on
`codex/runtime-operator-continuation`. Supabase Preview was skipped. No open
implementation PR remains. This documentation publication is on
`codex/runtime-operator-handoff`, based on that main. Refresh its PR status:
the file cannot record its own later merge SHA. All implementation work is pushed.

Work in `C:/Users/ADMS Thompson/.codex/worktrees/b461-contract-continuation/eightforge-os`.
Its node_modules junction uses the existing primary dependencies; do not reinstall
unnecessarily. This continuation observed about 3.52 GB free, improving from
the prior 58 MB snapshot; no dependency install or disk cleanup was performed.
The primary `C:/Dev/eightforge-os` checkout remains on
`codex/e3-dual-ai-delegated-approval` with unrelated dirty benchmark/Docker work.
Preserve it. Both commits on that older branch were proven patch-equivalent to
main; it was not deleted because it is checked out and dirty.
The completed contract branch is `codex/b461-contract-continuation`.
The DN branch is `codex/b461-backlog-continuation`, head
`51fa5ecbadf35b26605b7d3b071e04c942ec667a`.
No client PDFs, proposals, renders or raw provider responses were committed.

## 2. Completed work

A: PR #185 (renderer/prompt v2 carry-forward) and PR #186 (frozen contract,
exact exclusions, saved DN result) merged after green CI. Contract commit
`e3ee0c6f21d8175b6d034c32b9c95f5249c56dc2`; result commit
`0a21c2918e2d4f24d3bc29ce9c2793fae894fcaa`.
Windows Docker guidance now explicitly requires EIGHTFORGE_EVAL_IMAGE_ID.

C: The currency-only headerless fallback caused an insurance certificate to
open 18 unreadable price cases. A generalized source-geometry guard now requires
an authored ordered insurance header and following section boundary before
excluding fully contained limits-column currency tokens. Missing evidence and
price-header candidates retain prior behavior. Genuine headerless schedules
outside the form remain eligible. No document-specific exception, benchmark
suppression, AI routing, migration or authority expansion. New reconstruction
output is v6; stored v1–v5 remain supported; spacing_only is unchanged.
See `docs/audits/dn-p110-workflow-typing-2026-10-09.md`.

B: Source-only ChatGPT proposals for Golden p10/p11 and Hillsdale p1 were
prepared outside Git. They await authentic independent Claude review and exact
geometry/approval finalization. They are not label truth.

D: A zero-call decoder probe identified missing local wasmUrl as the reason
for JBIG2 fallback warnings. Sample crop bytes agree, but timing advantage
reverses between fresh-process repetitions. No optimization was adopted and no
latency-ready request identity exists yet. See section 4.

E: PR #189 records runtime/deployment observation in extraction payloads,
forwards validated caller authorization to the existing job processor, adds F2
document counts/filtering and explains four existing required-source rule IDs
(a bounded B6 increment). No schema, parser, canonical write authority or
qualification contract changed. Native fingerprints remain not_observed.

F: Read-only production preflight resolved exact IDs/source hashes, v2 persisted
reconstructions and unrelated historical running jobs. Exact proposed actions,
preconditions and rollback implications are in
`docs/audits/production-reanalysis-preparation-2026-10-09.md`. No production
re-analysis, stale-job repair, environment mutation or manual deployment ran.

## 3. Qualification state

Frozen contract: `b461-qualification-contract-v1`, canonical digest
`da770c53f72e70eac66492bf6aaad20702ff1f128ec9ba81f269da59d95f4c09`.
Scorer `b461-qualification-decision-v1`; taxonomy `b461-failure-taxonomy-v1`;
binding `b461-target-binding-v2`. The contract pins 13 LF-normalized source
modules, corpus, classes and request settings. No pin/bar was changed.

Model `claude-sonnet-4-6`; prompt `forgewing-priced-value-reading@v2`, SHA-256
`17ba8da5a1efdb172a6b347ce0bdc43c798e97a08b6098e400144a4d9c1bbcad`;
output `value_reading_output_v2`; renderer `value_reading_region_crop_v2`;
scale 3, padding 6 pt, maximum 2600×1000 px, at most six neighboring lines,
timeout 8000 ms, max output 300 tokens. Request digest is the exact registered
SHA-256 of `[b46,pageKey,rowKey,renderDigestSha256,model,promptTemplateId,promptTemplateVersion,outputSchemaVersion]`.

Corpus directory: `C:/Users/ADMS Thompson/.codex/tmp/golden-row-bands-20261008/corpus`.

| Source | SHA-256 |
| --- | --- |
| golden.pdf | 922161a533bb6b8c1afb52cb9536044c8a6836bed62401634f4f505025631e8f |
| hillsdale.pdf | 596adaccf865625723dc832f5206a8f690eb17d96921ef185df35b113c767537 |
| dn.pdf | 69247bff02744276b75f2cb0d4c00610e8614bd5822d2d10ae2ad35564c3b272 |

Existing v5 captures:
`C:/Users/ADMS Thompson/.codex/tmp/golden-row-bands-followup-20261008/after-final-complete/run`.
Capture source commit `2d77a9e5fd3251f55736f1dffc3e7cf19c9e07e7`;
capture set `4d024fbea02ac9c1f55fd71e48fe8b2c9df41c3c7d047508dcc1205872047c13`;
runtime identity `14e926630c95b6e5b1ef404727d723ce5233e184adfe45e23fd2fe1d84b266ee`.
Historical preparation: 181 cases, two separate exclusions, 82/82 eligible
bound crops repeatable, zero dry calls. Binding digest
`235ef06238007bbf14ac009af78eabf528cb2bd4468c49ff155c3589cc804d40`.
Do not present these v5 captures as a current whole-queue v6 qualification.

DN p107 `confirm_scanned_amount:dense_scanned_ocr_priced_schedule`:
20/20 correct, rate/unit/description 100%, zero numeric/semantic inventions,
wrong bindings, abstentions, provider failures or unadjudicated disagreements.
Median render 723.0634 ms; median provider 2300.8525 ms; total median
3196.1921 ms FAIL against 3000 ms; total p95 4776.36 ms passes 8000 ms.
Spend $0.072237, 17,809 input / 1,254 output tokens. Component medians need
not sum to total median. Independent saved-run decision reproduced failure.

Other classes are not qualified: missing finalized source labels, incomplete
bindings and/or fewer than 20 eligible cases remain blockers. `choose_category`
is human-only. Class status remains NOT_QUALIFIED; no QUALIFIED_SHADOW,
QUALIFIED_OPERATOR_ASSIST or QUALIFIED_AUTOMATIC_INVESTIGATION was granted.
Qualified classes and activatable tasks: none. No qualification grants writes.

Exact immutable exclusions remain in qualificationExclusions.ts:

- Golden p8 r-0006: anchor `p8:priced_line:fae8ff033a5a752cbd3ac9146bfb3d47`,
  page digest `996f76cad493b1d5cbb1cbdc590055efd0934fc146700188b3801853e6e4fca0`.
- Golden p10 original main row 21: anchor
  `p10:priced_line:ffbd3878ead5b4115d903e8cac783e25`, page digest
  `cfd4541c6e9ea4b808d47230cdd4ba12d8ec2ef23edb6c3ba37bc977fd80a84a`.
  Do not identify it by proposal row ordinal.

Both bind the source hash and offline document ID
`b42de2b5-8c99-48c8-838c-fe425d4d32bd`. This is not verified as a production
mutation target. Exclusion registry digest
`057669dee99e21b9560e8c530263bb845f0d1b2f95a4e6719d52266ec7592b7a`.
Excluded cases never enter denominators, safety counts, crops or calls; absent
or changed anchors block execution/decision. DN p110 receives no price labels.

## 4. Evidence and proof

DN change: focused 25 tests passed; final affected regression 26 files / 441
tests passed, exit 0, 43.39 s; TypeScript no-emit exited 0. Independent
document-intelligence and truth-engine judgment found no blocking defect.
The page-specific native replay is repeatable: 18→0 targets, accepted rows 0,
raw layout unchanged, closure not_applicable. Layout SHA-256
`88e61fe050a1eedb3fd443ffa2ae8f52b821d4fded4b2a7be98cdc79f8687f5e`.
Proof `C:/Users/ADMS Thompson/.codex/tmp/dn-p110-typing-proof-20261009.json`;
saved input `dn-p110-layout-20261009.json` alongside it. This proves zero
downstream price cases, not that all 18 original lines individually matched
the conservative insurance boundary. No full-corpus v6 parity claim.

Contract continuation proof: 322 tests across 19 files passed; three real-source
tests skipped; tsc passed. Earlier contention timeouts/RPC errors are recorded
separately in its audit, not a full-suite pass. Existing OCR parity and Phase
A/B evidence was reused only for matching dependencies. No new Docker or
customer full-corpus run in this continuation.

Provider evidence root:
`C:/Users/ADMS Thompson/.codex/tmp/b461-contract-continuation-20261009`.
Runs `2026-10-09T15-31-33-619Z-prepare`,
`2026-10-09T15-38-00-718Z-live`, `2026-10-09T15-41-02-643Z-decide`.
`artifact-hashes.json` pins 12 artifacts. Exact important hashes are in
`docs/audits/b461-dn-p107-result-2026-10-09.md`; live summary
`b9d17e4d166bfe48cd611a0789274b7aa70c4093821a9106a1155f1e5e01293c`,
live readings `9306cd62b49bec8c6f21b2b471522b4929738e77f8ae9d65a5638786dadc078e`,
independent decision `98740d7e9fea586de586977ab35dff8b60c029018e51ba74e4f5c6dd063c6cf0`.
Windows crop runtime Node 24.13.1, pdfjs-dist 5.5.207, canvas 0.1.97;
native binary `2f73f296e1aacec88e4600d97182d8cf13cfbfe8a0e5c27c6e60b7b33918158d`.
This was not a Vercel latency measurement. Only the provider key entered the
isolated child; database/unrelated credentials were removed. No new paid run
was performed after this saved DN failure.

Latency artifacts: `C:/Users/ADMS Thompson/.codex/tmp/b461-latency-audit-20261009`.
Read AUDIT.md and the four isolated-*.json files. Sample r-0007/r-0016/r-0018
uses exact production crop helpers and live hashes: all 12 PNG hashes match.
Frozen/local-WASM mean total: repetition 1 314.52/407.06 ms; repetition 2
616.16/459.58 ms. Direction reverses; do not claim a win. Node wasmUrl needs
a filesystem directory ending `/`, not file://. Raw load/getPage/setup/render/
encode/destroy stages are measured. Module import, PDF input read, network
wait versus output/rationale generation and time-to-first-token are not
separately measured. The saved nonstreaming provider time aggregates those
provider stages. Preliminary mixed-process timings are invalid because of
global decoder cache. No renderer/request change was adopted.

New source-bound lifecycle probe, separately from WASM: read
`docs/audits/b461-crop-lifecycle-2026-10-09.md` and local LIFECYCLE-AUDIT.md.
Fresh/session modes each matched six immutable live PNG hashes. Six-crop wall
time was 5306.63/2293.23 ms; mean crop 882.99/379.89 ms; the first session crop
was slower. This proves sampled local warm reuse, not production qualification.
Request-local caching cannot improve today's single-case production request.
A bounded cross-request cache must verify org/document/artifact/access and
fresh source SHA every request before admission/hit, bind exact page/render
identity, guard in-flight leases and safely evict/destroy entries. Cold/hit/miss
timing must remain visible; no prewarming out of qualification cost. No cache
or diagnostic observer was implemented. No latency-ready identity or paid rerun.

Probe manifest is lifecycle-artifact-hashes.json in the local latency root.
LIFECYCLE-AUDIT.md SHA-256
`8b7a8780913b44a1f9aaf1e65b4d6461e18b05f32f91058cbf2ee198a84bb476`;
fresh JSON `8309f44184c866a295d21a21e0fb0c1df15f9f6a2fbcc3a282883281bec67d47`;
session JSON `c25fe8fc96048a988bd06e33af60ba7ba8f3e6adfc982b5de1f1f71f1b56d75b`.

PR #189 local proof: 23 affected files / 143 tests passed, exit 0; after refining
async current-filter selection, three affected UI/filter files / 18 tests
passed. Final TypeScript no-emit with incremental disabled passed. This is not
a local full-suite claim. Primary-agent Core/UX/document review found no
blocking finding; a final review subagent could not start because of the
session agent-thread limit. No independent approval is claimed for #189.
Initial CI found a stale source assertion requiring unconditional reading-case
selection; the updated assertion requires the intended current-filter guard.
That architecture file plus three UI/filter files then passed 25 tests. Initial
failed CI is preserved in the audit, not represented as a clean full-suite pass.
Final stale-action refresh guard preserves current selection when reload fails;
the four affected files again passed 25 tests. Final-head CI runs 37986419326
and 37986412029 both passed type-check/full Vitest. The first reported 500
passing files / 6,000 passing tests, 15 skipped files / 92 skipped tests,
88.78 s. Vercel and Preview Comments passed. No local full-suite rerun.

## 5. Remaining work and dependencies

Exact next task: authentic independent Claude source review for Golden p10,
Golden p11 and Hillsdale p1. Start from source pages BEFORE reading ChatGPT
proposal contents. Then compare, resolve precise word/cell geometry, obtain
genuine candidate-digest-bound approvals, and finalize through the sole existing
finalizer. A fresh independent reviewer context is required if answers were
already seen. Human-required ambiguities remain unresolved; never fabricate
human or other-model approvals.

Then finish D's missing measurable stages and establish a reviewed latency-ready
request. Any changed prompt/crop/render/context/request digest requires explicit
new version and frozen registration before E's single paid DN retest. Do not
relax the 3000 ms bar or change the model to rescue this result. Independently
score saved execution. F follows finalized labels, valid current captures,
bindings and sufficient eligible class sizes. Refresh the whole v6 queue only
when needed; source parity differences must be reported raw, never normalized.

G/H: exact production preflight and runtime observation now prepared; complete
native runtime fingerprints, effective duration inspection and job claim/lease/
expiry investigation. Stop only before an actual unauthorized
production write/deploy, authority redesign, ambiguous human decision or access
boundary. I: reachable deployed UI headless verification. J: F3 table default
category, F2 document counts/filter, F4 invoice-line category review and G2
page disposition through existing typed paths; F2 implemented in #189.
K: relevant qualified classes
gate Forgewing proposals; deterministic B6/B7 work can proceed independently.
Do not start a parallel improvement authority for B8.

User authorizes branches, commits, pushes, PRs and green CI merges within scope.
Use minimum applicable reviewers and share existing proof. No routine approval
is needed. New provider transmission outside reusable clearance needs approval;
actual production mutation requires an exact concrete action for approval.

## 6. Source label state

Tracked completed files: golden-p8.labels.json, hillsdale-p3.labels.json,
dn-p106.labels.json, dn-p107.labels.json and their genuine two-model approvals
under `lib/evaluation/benchmark/labels`.
No finalized Golden p10/p11 or Hillsdale p1 labels were added.

New non-authoritative proposals live outside Git:
`C:/Users/ADMS Thompson/.codex/tmp/b461-source-labels-20261009`.
Read source-meta.json/artifact-manifest.json for source metadata. Read
CLAUDE-SOURCE-LABEL-CONTINUATION.md only AFTER independent transcription,
because it contains source observations that could influence reviewer answers. Independent reviewers
must not read proposal answers before authoring their own source-only proposal.

| Proposal | Exact file SHA-256 |
| --- | --- |
| golden-p10.chatgpt-proposal.json | 1f70f883c75ac070820aa49b694f2526a44a8b1e58ff90421caf2861514a26c5 |
| golden-p11.chatgpt-proposal.json | 9ce66b4549a294d8bd2a9c6caca60c9c07672bff80c9039c36e5e30f31abc0e1 |
| hillsdale-p1.chatgpt-proposal.json | 5c88c51a518594b20ba2b6ce021b1ca0e01101b4a9b141f9177e53df1b95ad6f |

Schema/frame validation passed. After independent transcription, compare
precise source-bound geometry; missing word boxes must not be invented by
equally splitting cells. Proposal ordinals are not extractor identities.
Genuine source ambiguity requires human authority when objective evidence
cannot establish the required meaning. Proposal findings are intentionally
kept in the restricted post-transcription continuation notes.
Known exclusions remain Golden p8 r-0006 and Golden p10 exact withheld anchor;
DN p110 intentionally has no priced-row labels.

Additional source-native geometry/cell candidates and pending ambiguity notes
are in the same external source package, bound by geometry-artifact-manifest.json.
They are comparison inputs, not finalized reviewer geometry or authority. Read
answer-bearing files only AFTER independent source transcription. Native
geometry SHA-256 `138c092ea7f63a0e3dedb9809ccb3f40a1cdb705633eec9dda7ad270e87b1010`;
cell candidate SHA `5482e5f020161d0ffc4ceb68acf2dc23c055c9089a325ebba44b9447fe5bdc36`;
pending-cell decision SHA
`43a614b061086a1eb88db45aec7a8060211f13bfaac8a8f822b4873e6d08fe5c`.
True ambiguity remains human_required without changing literal proposals.

Reused Golden renders at
`C:/Users/ADMS Thompson/.codex/tmp/pdf-v2-v3-v4-comparison-20261006/Golden-p10.png`
and Golden-p11.png; only missing Hillsdale p1 was rendered anew in proposal root.
The source-meta.json is NOT a complete benchmark workspace manifest. Reuse a
valid complete manifest or prepare the minimum required verified workspace.
If Claude cannot access local files, transfer the source package outside all
repositories; never upload client PDFs/proposals to GitHub.

## 7. Production state

Read-only Supabase/Vercel inspection verified live, decisioned documents in
organization `11111111-1111-1111-1111-111111111111`. Their latest October 5
payloads contain nested reconstruction v2; current source emits v6. Exact
artifact/project IDs/source hashes are in the production preparation audit.

| Source | Production document ID | Latest extraction ID |
| --- | --- | --- |
| Golden | c8b779f2-0084-4f5e-b587-c96fe44c7bd9 | a92feea5-15e3-4bab-840b-804135e6886b |
| Hillsdale | f75b65b5-74f9-4f1e-a8af-4d0f36d81c4e | 260cfe57-7305-4848-b301-f21816a71282 |
| DN | 257883ae-9fbf-4920-8f15-8410c387ffa2 | f3f20a7b-66bf-4884-835c-30e769d9762a |

All three artifact hashes match pinned PDFs. Active human_fact_assertions count
zero per document; do not infer all recovery records absent. No queued jobs;
three historical running jobs are documented separately, including a deleted
document. No historical causation claim or bulk cleanup. Job processing still
lacks atomic claim/lease/heartbeat reconciliation.

Latest READY production deployment inspected:
`dpl_2NNXXDs9hyi7b46AK3GBmf4boh8U`, revision
`9bccfd197051f188732d3cf0103b2b4745e7bfe7`, Node 24.x. Refresh after merges.
Available metadata did not expose effective duration, plan or Fluid Compute
status; no maxDuration was guessed/set. Runtime observation in #189 records
Node/ABI/V8/platform/architecture/validated deployment revision/environment,
but native fingerprints remain not_observed.
The final owner-scoped deployment-detail API also omitted these settings;
the managed checkout has no .vercel project metadata. Effective duration
remains an access/observation gap, not proof of a timeout cause.

Proposed action: authenticated `POST /api/documents/process` with each exact
document ID, serially, after approval and refreshed preflight. It recomputes
canonical facts, decisions/workflow and validation; restoring an old extraction
alone is not rollback. Production provider flags remain unverified;
deterministic org mode alone does not guarantee no provider transmission.
Do not misuse recovery_reprocess to bypass provider work. No production
re-analysis, stale-job mutation, manual deployment or activation occurred.

## 8. Operator / Forgewing state

No qualified classes; all value-reading tasks remain inactive. B1–B5 landed is
the user's reported baseline; this turn did not re-audit every phase. Resolution
Workspace F2 is implemented in #189: full-queue primary-document counts,
document/project filter and current-filter-safe save/refresh selection. F3
requires exact existing table/header identity before draft defaults; page number
alone is insufficient. F4 needs reviewed invoice-category consumption; generic
text-key assertion capability does not establish that contract. G2 needs a page
disposition contract distinct from line disposition. No deployed browser
verification was performed. B6 now explains four emitted SOURCES_NO_* rules;
findings/severity/eligibility are unchanged. B7/B8 not implemented.
Deterministic missing-document/reference
detection may proceed independently within existing authority. Forgewing
narrative/relationship proposals require relevant qualified classes. B8 feeds
existing Orchestrator; EightForge owns evidence/work-item identity and Linear
is projection/tracking only.

## 9. Exact continuation commands

Start with a read-only state check in the managed checkout; do not reset primary:

```powershell
Set-Location 'C:\Users\ADMS Thompson\.codex\worktrees\b461-contract-continuation\eightforge-os'
git status --short
git fetch origin
git log -5 --oneline origin/main
gh pr view 187 --json state,headRefOid,mergeCommit,statusCheckRollup
gh pr view 188 --json state,headRefOid,mergeCommit,statusCheckRollup
gh pr view 189 --json state,headRefOid,mergeCommit,statusCheckRollup
gh pr list --head codex/runtime-operator-handoff --state all --json number,state,headRefName,url
git switch -c codex/b461-claude-source-labels origin/main
```

Use a clean new `codex/` branch from verified origin/main for the next atomic
change. Do not rerun these successful tests unless dependencies change:

```powershell
node node_modules/vitest/vitest.mjs run lib/extraction/pdf lib/extraction/geometry/canonicalGeometryIdentityStability.test.ts lib/resolution/v4SegmentEvidenceAttention.test.ts --maxWorkers 1 --no-file-parallelism --testTimeout 120000 --hookTimeout 120000 --reporter dot
node node_modules/typescript/bin/tsc --noEmit --incremental false
```

Current runtime/operator affected gate (already passed; rerun only for changed
dependencies or assertions):

```powershell
node node_modules/vitest/vitest.mjs run lib/pipeline/processDocument.test.ts lib/pipeline/nodes/extractNode.test.ts lib/resolution components/resolution lib/server/documentAnalysisDispatch.test.ts lib/server/extractionRuntimeIdentity.test.ts lib/server/documentExtraction.transactionData.test.ts lib/server/documentExtraction.pdfFallbackGate.test.ts lib/issueDisplayFormatter.test.ts lib/validator/rulePacks/requiredSources.test.ts lib/evaluation/resolutionEvidenceInventory.test.ts --maxWorkers 1 --no-file-parallelism --testTimeout 120000 --hookTimeout 120000 --reporter dot
node node_modules/vitest/vitest.mjs run lib/architecture/resolutionWorkspaceBoundaries.test.ts components/resolution/ResolutionQueueSummary.test.tsx components/resolution/ResolutionWorkspace.test.tsx lib/resolution/resolutionQueueSummary.test.ts --maxWorkers 1 --no-file-parallelism --testTimeout 120000 --hookTimeout 120000 --reporter dot
```

Label comparison/finalization template (replace values with verified files;
approvals must be authentic and bind the recomputed exact candidate):

```powershell
node node_modules/vite-node/vite-node.mjs --config vitest.config.ts scripts/evaluation/e3/compare-benchmark-reviewers.ts -- --workspace $verifiedWorkspace --reviewer-a $chatgptProposal --reviewer-b $claudeProposal --out $comparisonFile
node node_modules/vite-node/vite-node.mjs --config vitest.config.ts scripts/evaluation/e3/finalize-benchmark-adjudication.ts -- --workspace $verifiedWorkspace --reviewer-a $chatgptProposal --reviewer-b $claudeProposal --comparison $comparisonFile --adjudication $adjudicationFile --approval-a $chatgptApproval --approval-b $claudeApproval --out $finalLabels
node node_modules/vitest/vitest.mjs run lib/evaluation/benchmark/benchmarkTrackedTruth.test.ts lib/evaluation/benchmark/qualificationBinding.test.ts lib/evaluation/benchmark/qualificationExclusions.test.ts --maxWorkers 1 --no-file-parallelism --testTimeout 120000 --hookTimeout 120000
```

Current-capture Docker commands only after adequate disk space and a committed
target revision, when current v6 inventory proof is needed (not executed here):

```powershell
node scripts/evaluation/docker/build-eval-image.mjs HEAD
$env:EIGHTFORGE_EVAL_CORPUS = 'C:\Users\ADMS Thompson\.codex\tmp\golden-row-bands-20261008\corpus'
$env:EIGHTFORGE_EVAL_PINS = (Resolve-Path scripts/evaluation/docker/pinned-corpus.pins.json).Path
$env:EIGHTFORGE_EVAL_OUT = $newEmptyExternalOutputDirectory
$env:EIGHTFORGE_EVAL_IMAGE_ID = $immutableImageIdPrintedByBuild
docker compose -f compose.eval.yaml run --rm eightforge-eval --corpus /corpus --pins /pins/pins.json --out /artifacts/run --repeat
```

For prepare/decide use a child environment with database and unrelated service
credentials removed. Existing v5 inputs below are valid only for reproducing
the historical recorded decision, not for current v6 queue qualification:

```powershell
$captureRun = 'C:\Users\ADMS Thompson\.codex\tmp\golden-row-bands-followup-20261008\after-final-complete\run'
$corpusDir = 'C:\Users\ADMS Thompson\.codex\tmp\golden-row-bands-20261008\corpus'
$artifactRoot = 'C:\Users\ADMS Thompson\.codex\tmp\b461-contract-continuation-20261009'
node node_modules/vite-node/vite-node.mjs --config vitest.config.ts scripts/evaluation/b461/runQualification.ts -- --captures $captureRun --corpus $corpusDir --pins scripts/evaluation/docker/pinned-corpus.pins.json --artifact-root $artifactRoot
node node_modules/vite-node/vite-node.mjs --config vitest.config.ts scripts/evaluation/b461/runQualification.ts -- --captures $captureRun --corpus $corpusDir --pins scripts/evaluation/docker/pinned-corpus.pins.json --artifact-root $artifactRoot --decide --runs "$artifactRoot\2026-10-09T15-38-00-718Z-live"
```

No paid execution command is safe to run now: the latency-ready identity is
not frozen. AFTER approved identity freeze, zero-call crop proof, credential
isolation and current price verification, the single DN class command uses
`--execute-provider --class confirm_scanned_amount:dense_scanned_ocr_priced_schedule
--max-calls 20 --max-spend-usd 1 --input-usd-per-mtok <confirmed>
--output-usd-per-mtok <confirmed>` with matching complete inputs. Check the
reusable document-specific clearance before transmission. Do not expose keys.

## 10. Do not repeat

- Saved DN provider run/independent decision: remain valid for recorded labels,
  captures, renderer/request, runtime and contract. New identity invalidates
  applicability to a new request, not historical evidence. Do not pay to
  rediscover the unchanged failure.
- v5 Docker/OCR/source parity: remains valid for recorded extraction/runtime/
  corpus identity. v6 changes invalidate current whole-inventory equivalence;
  preserve the old result without claiming new parity.
- DN page-native extraction: reuse saved hash-bound layout. Source bytes,
  native extraction dependencies or frame change invalidate it; changing only
  reconstruction requires replay, not PDF re-extraction.
- 441-test affected regression/tsc: reuse for exact DN code and unchanged
  dependencies/test contracts. New code or test changes require the smallest
  affected check. Do not run unrelated suites during iteration.
- 322-test frozen contract proof: reuse while its code, pinned modules, authority
  contracts and tests remain unchanged. Label additions need focused label/binding
  checks; don't repeat unrelated architecture audits merely for another reviewer.
- Existing Golden source renders: source bytes, page number/frame/render identity
  must match. A new proposal does not itself require re-rendering.
- Local WASM byte sample: reuse only for the three sampled regions and recorded
  dependencies. It proves neither broad semantic parity nor faster latency.
- PR #185/#186 CI passed at their exact heads. Do not replay unchanged gates;
  review current PR CI as its own evidence.
- #189 runtime/case display metadata changes raw capture/inventory bytes.
  Historical evidence remains historical; current captures need their own
  identity. Do not strip runtime observations as volatile or normalize PARITY:
  NO away. No new whole-corpus parity or runtime qualification claim.
- Six lifecycle PNG matches apply to sampled regions/dependencies only, not
  production cache safety, bounded memory or latency readiness.

## 11. Paste-ready Claude next prompt

Continue EightForge / Forgewing from the verified state in
docs/handoffs/claude-current-handoff.md. Start by checking origin/main, PR #189,
branch/HEAD/status in the managed worktree; preserve the dirty primary checkout.
Reuse proven checks and do not repeat the paid DN run. The exact next task is
authentic independent source-only reviewer_b proposals for Golden p10/p11 and
Hillsdale p1. Inspect pinned source pages before seeing ChatGPT proposal answers;
use a fresh reviewer context if already exposed. Resolve precise geometry and
true ambiguity through the existing comparison/adjudication/finalizer path;
never author another reviewer's approval or manufacture human decisions. Commit
only finalized labels with genuine candidate-bound approvals, keeping client
material outside Git. DN p110 is insurance and receives no priced-row labels.
Then read the crop lifecycle audit: local warm reuse is promising but needs
bounded production cache admission/lease/eviction and complete cold/hit/miss
timing. No latency-ready identity exists. Explicitly version/freeze any changed request
before the single authorized DN retest; retain 3000 ms bar, exact exclusions and
existing authority. Runtime observation, authenticated dispatch, F2 and partial
B6 are implemented in #189. Read the exact production preparation audit and
refresh preconditions before approval; no production re-analysis or stuck-job
repair has run. Complete duration/native runtime and remaining operator/Core
work through reviewed existing authority. Use smallest deterministic
fixes, minimum reviewers, targeted iteration tests and one required final gate.
You may commit/push/open PRs and merge green changes within scope. Do not expand
canonical/AI/write authority. Report real blockers and update this handoff at
the next natural transfer point.

PR #203 merged manually after both full Vitest checks passed (1m53s and
2m35s), at main 3d9fc1c6d2e00533df687570c245daf0fbbb3de8. The code fix
remains separate and must not merge while its Ask lock fails. No production
field rewrite or re-analysis occurred.

Conflict implementation is committed/pushed through 6b2443b in draft PR #205
(https://github.com/EricAnalysis/eightforge-os/pull/205). The Ask CI job failed because its Supabase credentials are not configured;
the separate known 22-query zero-gap lock also remains unsatisfied. Full unit
CI outcomes must be read before any future merge. Do not place a production
service-role credential in GitHub without separate authorization. No new
production defect repair or arbitrary date publication is claimed.

The initial full unit lane caught imports crossing the sealed canonical tree.
Correction 6b2443b keeps the read diagnostic in the legacy fact layer; it adds
no canonical publication or review authority and does not relax the import
guard. Architecture/conflict/Ask/Validator targeted slice: 110/110 pass;
TypeScript passes. Existing dependent regression: 55/55 pass. Both full unit CI lanes pass on 6b2443b (3m3s and 3m6s). The Ask CI job
still fails for missing credentials; the local 22/zero-gap lock remains unmet.
PR #205 stays draft/unmerged. No gate is weakened.
