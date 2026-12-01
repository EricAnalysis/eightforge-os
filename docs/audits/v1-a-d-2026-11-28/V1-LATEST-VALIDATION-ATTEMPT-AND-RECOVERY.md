# V1 latest validation attempt and recovery

Date: 2026-12-01. Author: Claude (Opus 5.5). Status: **LATEST_ATTEMPT_VISIBLE_WITH_OPEN_GAPS**.
`V1_RELEASE_HOLD` stands. There was no production access, push, merge or deployment. Every database used was disposable.

This report answers the founder product decision of 2026-12-01 ("Latest Validation Attempt, Failure Visibility, and Recovery"). That decision supersedes the findings-restoration proposal in `V1-VALIDATION-PUBLICATION-HARDENING.md` §12, which was not built.

## 1. Commit / tree

| | Commit | Tree |
|---|---|---|
| Baseline (inspected) | `71667c3d9ae2882e8747ac2ce5aab86d75d105a9` | `462e793fbb7653e3c39ca4d11edf3588bf6f0c53` (214 migrations) |
| Fix (5 files: helper + tests, persistence + tests, Validator tab) | `702a96b0f394bee742ab41fa6ff499eb478492b9` | `488b350e99035e4449aee63ea4695fe86fbeab66` |

Branch `claude/v1-validation-publication-hardening`, worktree `C:\Dev\eightforge-os-vph`. Both commits are local and unpushed. The fix changes no SQL, migration, policy, grant or eligibility code.

## 2. Current behaviour before the fix (at `71667c3`)

**Where the Validator gets its view.** The tab reads three things:
- the project's published state (`projects.validation_status` / `validation_summary_json`), which only a trusted completion at the current inputs revision can write (212);
- every open finding in `project_validation_findings`;
- the newest run row, of any status.

**How it used the newest run.** It used the newest run only:
- to show "Validation in progress" and disable Revalidate while that run is `pending`/`running`;
- as a fallback for the last-run time, trigger and rules-applied count.

**What the operator saw after a completed Run 1 and a failed or refused Run 2:**
- The gate, counts and summary of Run 1, with no sign that a newer attempt existed. The fallback could even show the failed run's time and rules count as "last run".
- Findings that Run 2 wrote before it stopped, unlabelled. `persistValidationRun` writes and resolves findings before the completion RPC, and the failure path does not undo those writes (`dl-refused-run-findings-probe.log`).
- No failure reason in the tab. For a manual Revalidate the API response carried the error, shown once as raw text, or the existing "Validation paused by unavailable document evidence" panel for an authority refusal.
- For a background or automatic trigger, no reason anywhere but server logs. An ordinary failed run recorded only `status = 'failed'`. Admitted (precedence) runs record a coarse `terminal_reason` (`worker_failed`, `lease_expired`, `reservation_expired`).

**Stalled runs.** If the worker died mid-run (for example a function timeout), an ordinary run stayed `running` forever, because only admitted runs have a lease. The tab then showed "Validation in progress", polled every 5 s and kept Revalidate disabled indefinitely. The server itself treats such a run as not in flight after 30 s, so the operator was blocked only by the UI.

## 3. Failure and refusal pathways

| Pathway | When | Run row | Reason recorded (before → after fix) | Retry |
|---|---|---|---|---|
| Inputs changed after they were read | An input write commits while the run is computing (R-3, 55000 refusal) | `failed` | none → `status_changed` event, `inputs_changed` | Ordinary runs rerun automatically on fresh inputs, up to 3 attempts (`triggerProjectValidation`, `MAX_VALIDATION_LOAD_ATTEMPTS`). Admitted runs are not retried. |
| Inputs unfenced | No readable revision for the inputs | none (refused before a run row is written) | n/a | Revalidate |
| Ownership lost (admitted) | Another worker or admission retired the lease | retired by the database (`lease_expired`) | `terminal_reason` (unchanged) | Revalidate or the next admission |
| Processing or database error after the run row exists | Persistence, finding or evidence writes, RPC errors | `failed` | none → `status_changed`, `processing_error` + message (≤300 chars) | Revalidate |
| Worker killed (timeout, crash) | No catch runs | stays `running` (ordinary) / lease expires (admitted) | none → shown as **stalled** after 15 min | Revalidate (now enabled) |
| Authority unavailable for a document | Guarded source load refuses (`A2AuthorityUnavailable`) | none | Manual: existing paused-validation panel naming the document and correctable fields. Background: logs only (open, §6). | Correct the document, then revalidate |
| Engine or source-load error before the run row | Exceptions in `runProjectValidation` / trigger metrics | none | Manual: raw error text. Background: logs only (open, §6). | Revalidate |

**Is a failure itself a defect?** No. The inputs-changed refusal is R-3 working as designed, and the authority refusal is the deterministic hold for unavailable evidence. A specific production failure sequence could not be inspected: that needs production access, which this assignment excludes.

## 4. Existing recovery controls (unchanged)

- Manual Revalidate (`POST /api/projects/[id]/revalidate`) always runs with `force: true`.
- Automatic triggers skip only when the inputs hash equals the last *completed* run's hash, so a failed attempt never suppresses a rerun on changed inputs.
- Server in-flight debounce is 30 s on `pending`/`running` runs.
- A later completed run replaces the published state (control H30/H31). It also reconciles findings:
  - it carries forward findings it still sees;
  - it resolves those it no longer sees as "not observed".

  So findings a stopped attempt wrote are corrected by the next completion, and **no manual data repair is needed**.
- Failed runs stay as history and are locked against rewrite once complete (213); members cannot delete runs (214).

## 5. Fix (`702a96b`, minimal)

**`lib/validator/latestValidationAttempt.ts` (new, pure).** Classifies the newest run as `complete`, `in_progress`, `stalled` (pending or running for longer than 15 min, beyond any function duration), `failed` or `refused`. It maps the recorded reason code to fixed operator text and guidance. It reads no canonical facts and decides no eligibility, and it has no Forgewing or LLM involvement.

**`persistValidationRun` records why a run stopped.** When it fails a run, it records the reason as the existing `status_changed` activity event on that run, with `new_value = {status: 'failed', reason_code, reason}`. Because it reuses an existing event type, no schema change was needed.
- **Ordinary runs:** recorded only when this call moved the run to `failed`. `markValidationRunFailed` now returns whether it did, so a run the database already completed gets no event.
- **Admitted runs:** only a database refusal (`ValidationInputsChangedError`) is recorded, since the owner fails the run elsewhere.
- Recording never throws.

**`ValidatorTab` changes:**
- Reads `terminal_reason` and, for a failed newest run, that run's reason event (filtered by run id, RLS org-scoped).
- When the latest attempt failed, was refused or stalled, shows a **Latest Validation Attempt** panel above the gate with:
  - the headline, time, reason and supported action;
  - a statement that the gate below is the last *completed* validation;
  - a statement that a failed or refused attempt makes nothing eligible for approval;
  - a count of open findings last written by that attempt, labelled diagnostic.
- The selected finding's evidence drawer carries the same diagnostic label when that finding was last written by the stopped attempt.
- Last-run time, trigger and rules count fall back only to a *completed* newest run.
- A stalled run no longer holds Revalidate or keeps the tab polling.

**Deliberately not done:**
- no restoration of older findings;
- no new run states or state machine;
- no publication change;
- no new audit system;
- no Forgewing involvement.

The latest attempt and the latest published validation stay distinct, and only the published one feeds the gate and approval eligibility.

## 6. Acceptance scenarios

| Scenario | Database (disposable, migration 214) | Validator (after fix) |
|---|---|---|
| A: Run 1 complete, correct, Run 2 complete | H30/H31: a later revalidation replaces the published state | `complete`: no panel; the gate is Run 2's published result |
| B: Run 2 refused (inputs changed) | H28: completion at a stale revision is refused and publishes nothing; H29: the run is failed | **Refused** panel with the cause and guidance; Run 1 is labelled as the last completed validation, not the latest attempt; Run 2's written findings are counted and labelled diagnostic. Ordinary runs usually self-recover via the automatic rerun. |
| C: Run 2 failed (processing or database error) | H29 | **Failed** panel with the actual error message and retry guidance |
| D: Run 3 completes after Run 2 stopped | H30/H31; findings reconciled by Run 3 | `complete`: panel gone; Run 3 is current |
| E: Run 1 approved, Run 2 refused or failed after input change | H28 (nothing published), H35–H38 (fenced task: current succeeds, stale refused and writes nothing), result lock L01–L23 (213), eligibility requires run revision = project revision (`approvalEligibility` tests) | No eligibility code changed; the panel states that the attempt makes nothing eligible |
| Cross-project | H40–H46: tenant isolation | The reason query is bound to the newest run's id and is RLS-scoped |

## 7. Regression evidence (`C:\Dev\eightforge-opres-evidence\vph\`)

| Gate | Result |
|---|---|
| New helper tests `latestValidationAttempt.test.ts` (A–D, stalled, none, reason classification) | 8/8 |
| New persistence tests: refused run records `inputs_changed`; processing error records its message; completed run records nothing | 3/3 after. **Failing-before:** on the `71667c3` persistence code the two recording tests fail and the control passes (`la-persist-before.log`) |
| `persistValidationRun.test.ts` (55) + validator components | 89/89 |
| vitest `lib/validator`, `lib/architecture`, `components`, approval eligibility/freshness, project overview/documents boundaries (133 files) | 1,348 passed, 5 failed. All 5 were 5 s timeouts under load in 2 files; rerun alone, both files pass, 36/36 (`la-vitest-202612011028.log`, `la-vitest-rerun-202612011028.log`) |
| `npx tsc --noEmit` | exit 0 (`la-tsc-*.log`) |
| eslint on the 5 changed files | exit 0 (`la-eslint-*.log`) |
| Clean production build at `702a96b` (`C:\Dev\eightforge-os-vph-build`) | exit 0, 69/69 pages; the same 2 "package seems invalid" warnings as earlier builds (`la-build-702a96b.log`) |
| Database gates | The fix changes no SQL. The 214 results stand: dl 14/14, result lock 24/24, publication 48/48, Step-0 exit 0, PostgREST PASS (`dl-*.log`) |

**Not verified:** the rendered panel in a browser. Rendering the Validator needs the app running against a Supabase database with a signed-in member, and the only configured database is production, which is excluded. This remains a manual verification gate. The panel's copy and its conditions are covered by the helper tests; the JSX wiring is covered only by tsc, eslint and the build.

## 8. Remaining gaps and V1 release impact

1. **Attempts that stop before a run row exists leave no record when triggered in the background**: authority refusal, engine error, source-load error. Manual Revalidate shows them. Background triggers, such as a document change, log only, so the Validator keeps showing the last completed validation with no newer attempt. The smallest fix would be a deterministic project-level record through an existing event type. Owner decision; not built.
2. **Per-finding labels in the findings list.** The diagnostic label is in the panel (count) and in the evidence drawer, not on each row of `ValidatorFindingsPanel`. That would need `IssueObject` to carry the finding's run id.
3. **Audit rendering.** The new run event appears in Audit as the generic "Status changed: moved from Running to Failed"; the reason code is stored but not rendered there.
4. **Stalled ordinary runs stay `running` in the database.** They are now harmless to operators: shown as stalled, with Revalidate enabled, and the server ignores them after 30 s. Closing them would need a sweeper or lease, which is out of scope.

None of these weakens approval or execution safety. Release impact:
- Gap 1 is the only one that can leave an operator without an explanation, for background-triggered pre-run failures.
- Gaps 2–4 are presentation.

`V1_RELEASE_HOLD` stands for the remaining release prerequisites: R-3 production census and post-deploy revalidation, merge order 209–211 before 212–214, and browser verification of this panel.
