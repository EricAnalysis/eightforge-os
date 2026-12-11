# Backend qualification for PRs #326 through #329

December 11, 2026

This record preserves the earlier qualification. See the [consolidated backend
release](./consolidated-backend-release-2026-12-11.md) for the later production
decision and independent security disposition.

The four PRs and the combined code tree are available for targeted Codex acceptance. Production still serves the accepted #324 build. Merge and production promotion were outside this assignment.

## Candidate pins

| Candidate | Branch | Base | Exact head |
| --- | --- | --- | --- |
| [#326](https://github.com/EricAnalysis/eightforge-os/pull/326) | `claude/pricing-dimension-integrity` | `main` | `b9902197e61f12f74f73bc6ea850801ff107901c` |
| [#327](https://github.com/EricAnalysis/eightforge-os/pull/327) | `claude/pricing-party-partition` | #326 | `5aa139abf7c5d1705e28889638b10a362e7c73ee` |
| [#328](https://github.com/EricAnalysis/eightforge-os/pull/328) | `claude/amendment-correspondence-authority` | `main` | `ab37b576a3e5d9d38b4b071b96bd66fa2c252e9e` |
| [#329](https://github.com/EricAnalysis/eightforge-os/pull/329) | `claude/email-observation-authority` | #328 | `451fbe79bf83036151b1ba5c76c75e92840a7312` |
| [Combined code candidate](https://github.com/EricAnalysis/eightforge-os/commit/cca9a8cbe5fc0d385b372b196ed99b6459e3ca85) | `codex/backend-release-qualification` | All four heads and current main | `cca9a8cbe5fc0d385b372b196ed99b6459e3ca85` |

Current main was `ebd318be8a121fa31a3bcffa1db1b0628d713d82`. The combined Git tree is `cd875d224e0d33ce51e950bfa60ea1a3792db502`. This handoff is a documentation-only change made after that pin.

## Findings and corrections

- **#326 pricing dimensions.** The shared matcher uses service identity, route, distance, unit, category, and diameter before comparing the billed amount. Incompatible and unreadable stated units hold the match. Decimal mileage and diameter thresholds survive assembly. Fallback amounts with unproven column roles, unreadable dimensions, and incidental amounts stay withheld with source evidence retained. Cross-document verification cannot clear a null governing rate. The parser bounds unit, route, mileage, and size processing and retains short structured size cells through long context.
- **#327 contractor isolation.** The shared Validator input admits the established contract and eligible incorporated schedules after checking applicability and party identity. A same-party sheet on a different instrument is held. A manual link needs a current unique invoice and rate row, comparable pricing, compatible dimensions, and current source revisions. Changed or replaced rows are held. Shadow publication reuses the validated governing subset in legacy mode and the exact qualified registry in canonical mode. An unavailable canonical authority yields an explicit publication gap. The prior failed CI cases were covered again, including human-reviewed rows and category rescue through Validator to Project Truth.
- **#328 contractual instruments.** The shared #324 ceiling resolver still decides identity, authority, and dated applicability. Independent qualification found that a proposed base could occupy the governing precedence slot and that Project Truth could still display a recorded draft as governing. The fixes exclude proposals, drafts, correspondence, authorizations, and dependent instruments from standalone governance and pricing. Document type and file suffix retain their authority meaning. Project Truth now uses shared precedence before displaying governing terms. Unlinked, ambiguous, and non-binding records retain review guidance and cited evidence. Fixtures that intend a binding agreement now identify an executed base.
- **#329 email observation and review.** Reused the existing uncommitted qualification patch from a separate checkout. Bounded HTML conversion, MIME parameters and thread processing, and bounded observation lookup address Security Review findings. The extraction marker is explicitly non-paginated, so the native message preserves evidence without requiring a PDF page coordinate. The typed-normalization boundary routes email to correspondence evidence. A disabled native email read fails closed even with a text MIME type. Review decisions and tasks reach the existing scoped persistence path, with the source sentence, unresolved instrument authority, and operator action. The combined check exposed an attachment-category leak, which the final #329 head corrects.

## Independent acceptance

- #326 passed 81 trajectory probes on the preceding candidate and 38 focused route and cross-document checks after explicit unit handling changed.
- #327 passed 77 focused checks on the preceding candidate. These include the three cases that failed on the initial interrupted run. The final restack carries the isolated #326 unit correction.
- #328 passed 147 authority, Project Truth, cited-instrument, and sealed ForgeWing request checks. The final fixture-only correction passed the 23-case Validator input suite.
- #329 passed 89 targeted authority, extraction, and input-loading checks after dependency alignment. The broader email slice also passed 79 tests with seven private Neenah source tests skipped. Synthetic evidence covered the extraction → normalization → review → persistence mapping path.
- The combined tree passed 189 focused tests across instruments, pricing, Validator, Project Truth, email and sealed ForgeWing output. These extend the earlier 295 passing checks on the pre-fix combined tree. The last failure on that tree was the attached-email pricing boundary, now covered by a regression.
- Live production configuration listed 23 variables, with neither native email switch present. Main and production aliases stayed on the existing release path. The earlier signed-in read baseline confirmed access to the stored Golden contract pricing and resolution queue. A candidate production smoke belongs to the promotion gate.

## CI and release blockers

| Candidate | Full Vitest | Ask diagnostic | Vercel preview |
| --- | --- | --- | --- |
| #326 | [Push passed](https://github.com/EricAnalysis/eightforge-os/actions/runs/48804139759), [PR passed](https://github.com/EricAnalysis/eightforge-os/actions/runs/48804151539) | [Passed](https://github.com/EricAnalysis/eightforge-os/actions/runs/48804151344) | Ready |
| #327 | [Push passed](https://github.com/EricAnalysis/eightforge-os/actions/runs/48804230514), [PR passed](https://github.com/EricAnalysis/eightforge-os/actions/runs/48804239329) | Covered by combined check | Ready |
| #328 | [Push passed](https://github.com/EricAnalysis/eightforge-os/actions/runs/48804534260), [PR passed](https://github.com/EricAnalysis/eightforge-os/actions/runs/48804543867) | [Passed](https://github.com/EricAnalysis/eightforge-os/actions/runs/48804543981) | Final fixture-only commit skipped by Ignored Build Step. [Runtime-identical preview ready](https://vercel.com/ericanalysis-projects/eightforge-os/DZmbod2iHLQ95ZnibQvFyRPoJaZ6). |
| #329 | [Push passed](https://github.com/EricAnalysis/eightforge-os/actions/runs/48804713954), [PR passed](https://github.com/EricAnalysis/eightforge-os/actions/runs/48804725580) | Covered by combined check | Ready |
| Combined | [Passed](https://github.com/EricAnalysis/eightforge-os/actions/runs/48804786940), with 7,955 tests passed and 154 skipped | [Passed](https://github.com/EricAnalysis/eightforge-os/actions/runs/48804784935) | Production-target build pending release authorization |

The Supabase Preview check was skipped for all four PRs. The batch contains no migration.

### Vercel Security Review

The gate remains open. The December 11 follow-up confirmed that **Review Code Changes** is off in team Agent settings. The owner directed that it stay off. Saving the proposed EightForge-only scope would accept Vercel's Beta and AI Product Terms and enable usage billing. No settings were saved and no reviews were submitted. Vercel documents commit diff reviews as an automatic push-triggered check. Its CLI Deep Scan targets a default branch and cannot return the requested results for these five SHAs. [Team Agent settings](https://vercel.com/ericanalysis-projects/~/settings/agent) · [Security Review documentation](https://vercel.com/docs/agent/security-review)

GitHub commit check runs and commit statuses contained no Security Review result for any of the four pinned PR heads or the combined candidate. Vercel's finding tracker still marks #15–#18 and #20 open on their original commits. The fixes below are ancestors of the affected final heads and the combined candidate. Existing focused tests and the combined CI run remain the verification evidence for the code changes. Findings #11–#14 are closed in Vercel.

| Finding | Historical Security Review | Correction already in the final tree |
| --- | --- | --- |
| #20 · PR #326 | [Failed on `4356a27`](https://github.com/EricAnalysis/eightforge-os/runs/149355613255) | [Bounded linear unit-prefix handling](https://github.com/EricAnalysis/eightforge-os/commit/f887573) |
| #15 · PR #328 | [Failed on `52f8fed`](https://github.com/EricAnalysis/eightforge-os/runs/149298813003) | [Bounded cited-instrument matching](https://github.com/EricAnalysis/eightforge-os/commit/4551592) |
| #16–#17 · PR #329 | [Failed on `662ab20`](https://github.com/EricAnalysis/eightforge-os/runs/149330856486) | [Bounded HTML and MIME parameter parsing](https://github.com/EricAnalysis/eightforge-os/commit/425293e) |
| #18 · PR #329 | [Failed on `1e186f2`](https://github.com/EricAnalysis/eightforge-os/runs/149334630555) | [Bounded forwarded-email segment lookup](https://github.com/EricAnalysis/eightforge-os/commit/425293e) |

Keep promotion gated pending a current disposition for all five candidate SHAs. If the owner later authorizes Security Review and its billing, restrict coverage to EightForge and verify the Vercel check's head SHA and reviewed diff before recording each result. Preview status and ordinary CI have their own results in the table above.

The optional Neenah private corpus was unavailable for the seven pinned tests. Keep native email extraction disabled for production, including user-facing enablement, through any release. Native source corpus validation and an authorized rollout decision remain prerequisites for enabling it. Older invoice extractions can lack route evidence, so the current matcher keeps conflicting prices unresolved. Historical production snapshots remain historical until an authorized validation or evidence refresh.

## Promotion and rollback

1. Reconfirm the four heads, check outcomes, base SHA, and combined tree. Accept #326 and #327 as a production unit. #326 alone leaves the earlier party and contract pricing exposure.
2. Merge #326, retarget and merge #327 to main, then merge #328 and retarget #329 from #328 to main. Recheck tree identity after each retarget and final merge. Main changes that affect the accepted tree require a focused qualification update.
3. Keep custom-domain auto-assignment disabled. Stage a single production-target build from the merged tree. Compare the deployed Git SHA and tree with the accepted combined tree and verify protected application reads before controlled promotion. Keep both email extraction switches unset.
4. Run the focused authenticated smoke on stored evidence. Use the contract Pricing Assembly, the saved Validator or resolution record, and the deterministic shared ceiling read. Confirm that pricing observations and approval eligibility have distinct states. Exclude revalidation, reprocessing, write paths, or paid application AI. Audit request and error logs for the window.
5. The last known live build is [deployment dpl_3vnofvKZ4PDCYsVsfRqxu2naGMHz](https://vercel.com/ericanalysis-projects/eightforge-os/3vnofvKZ4PDCYsVsfRqxu2naGMHz). Retain it as the traffic rollback target, reconfirm it just before promotion, and verify production aliases and read-only smoke after any rollback. This batch has no schema or data rollback.
