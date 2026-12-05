# Source-backed project truth: corrective implementation (2026-12-04)

Branch `claude/project-truth-corrective` (worktree `C:\Dev\eightforge-os-project-truth`), on top of
`1ec9c43` (operator browser acceptance merge). Local only: nothing pushed, merged, deployed or applied to
hosted data.

## Review packet (unchanged, pinned)

`C:/Users/ADMS Thompson/.codex/visualizations/2026/12/05/01a243fd-4a22-7bf1-8037-820789283d16/eightforge-project-truth-review/`

| File | SHA-256 |
|---|---|
| 01-project-truth-review.md | 0f4d98964b68ab2ae95df6bfa4b91f0e99e638f26925c15184c91daf17cadd89 |
| 02-williamson-mdot-source.md | c08133560e7df44c5098500229ac37f41015c5628ad6b52b2727903e44c72cb4 |
| 03-exact-workbook-cover-tie-outs.csv | 4f2c7fcb35965543458c4ae87e610f55f0662efc8dfb269aefa7b5338ca1a5d5 |
| 03-golden-tdot-goodlettsville-source.md | ab61f81c03c17c9f32175eb11881b34437cf292bff34d507b81ca851967b6abb |
| 04-operator-and-engineering.md | 03f023b8deb6264da94e42b21657f8de4faf7f1fa766285e229a6568887fe1b3 |
| 05-other-project-source.md | bb98ace4a4570bd148e4e127ff3345d10ada206b44d6e368873092f2391f7170 |
| 06-hosted-evidence.json | afff497072e16c2a254dfd9e4e9a39072f3db07c193acb191047565c3c1d5ca0 |
| 07-ground-truth-review-records.json | cf0d0a753a54f25322839b3ac0fad5795b662dfdf92cf036a092ac27634b59a8 |
| evidence/verify-legacy-override-route.cjs | 9b7473e9758f5e2e9796ba8a37eb1374ef2baed47336a24da1836d1143c21506 |

## Commits

| Commit | Scope |
|---|---|
| 479f7a6 | Contract dates by role, plausible parties, bounded provisions, wage-free rates (ENG-1/2/3/7) |
| 06815e2 | Invoice vendor identity, U/M units, separate routes, no unit-token line codes (ENG-2/7) |
| 6d6f83f | Incidental invoice wording versus structural invoice signals (ENG-4) |
| cf3e448 | Atomic journaled fact anchors (migration 20261205010000); retained review revalidation (ENG-5, items 5–7) |
| 21c0f80 | Conflicting contract identifiers become an authorized human decision (item 8) |

## Findings addressed (generalized; no project-specific rule)

| Finding class (packet) | Implementation |
|---|---|
| Date roles: MDOT letting vs contract time, TDOT "12-3-309", Bentonville EO date, MVSU "Modified" footer, DN letting vs execution, Neenah approvals | `lib/extraction/contractDateRoles.ts`. A date takes the role of its label (letting, award, executed, effective, NTP, contract-time start, scheduled completion, expiration, amendment). Reference sentences and non-dates are dropped. Completion keeps its extension qualifier; approval-conditioned effectiveness is not a plain effective date. Typed `contract_date`/`effective_date`/`expiration_date` take only their own role, else null. All roles plus duration/renewal statements are kept as `date_roles` / `term_observations`. |
| Parties: TDOT "to add lines…", Houston County owner, Neenah "through Neenah", MVSU address, Goodlettsville "the schedule…" | `isPlausiblePartyName` selection gate (transforms unchanged). Party keywords match any case; captures need a real capital; bare labels need ':'/'='. Evidence V1 contractor/owner chains and the typed vendor take the first plausible attempt, and the claim proof replays that same attempt. |
| Clause excerpts clipped | `lib/extraction/contractProvisions.ts`: sentence start to the next heading, capped at a sentence end. |
| DN wage minimums as rates | Rate rows in labor-wage context are skipped. |
| Goodlettsville invoice vendor fragments | Shared delimiter-required vendor label (extractor and proof), plausibility on every candidate, a letterhead legal-entity line as the lowest-ranked candidate. Its claim stays withheld until an operator confirms it. |
| GOD-T01 unit "From DMS to FDS", line code/billing key "CY" | Whole-label unit column (Unit, U/M, UOM, Unit of Measure). Route text goes to the optional `route`. Bare units of measure are never line codes or billing keys (rejection reason `unit_of_measure`). |
| ENG-4 incidental invoice mention | Invoice routing needs a structural signal when contractual cues are present; prior routing is otherwise unchanged. |
| ENG-5 correction atomicity and audit | Override and review routes were already atomic on this stack (20261117260000/280000). The remaining non-atomic writer, fact and rate-schedule anchors, now goes through `record_document_fact_anchor`. That transaction checks scope, demotes the prior primary anchor, inserts the new anchor and writes the activity row together. A failure keeps the prior primary. |
| Item 7 revalidation | Fact review revalidation is retained and logged, like corrections and rate links. Stale findings stay "resolved, not observed" with no person recorded (existing). |
| Item 8 TDOT Edison 85444/85445 | `typed_fields.identifier_conflicts` plus one critical decision in the existing operator decision generator. The decision explains the issue, quotes each occurrence, recommends issuer documentation and requires an authorized decision with evidence. Nothing is auto-selected. |

## A2 integrity

The SQL D1 verifier and all claim transforms are untouched. New observations are object arrays, which `flattenTypedFields` skips, so the A2 candidate inventory is unchanged. Values that are now correct but lack a label the verifier accepts stay withheld (fail closed) for operator confirmation through the existing Document Fact Review. No generation was marked complete.

## Verification

- `npx tsc --noEmit`: pass.
- Targeted vitest across lib/extraction, invoices, server, validator, contracts, ai, documents, canonical and evaluation: 6118 pass, 1 fail. The failure, `benchmarkDelegatedApprovalCli`, timed out at 60 s under load and passes alone (9/9).
- Golden, Goodlettsville and reconciliation suites: 1138 pass.
- Local disposable stack (loopback 54712): migration applied; `scripts/sql/verify-atomic-document-fact-anchor.sql` FA1–FA6 PASS (rolled back).
- Component and decision suites (components/resolution, components/projects, lib/decisions, view model): 140 pass.
- Build: NOT VERIFIED. `npm run build` (Turbopack) refuses the worktree's junctioned `node_modules` ("Symlink node_modules is invalid, it points out of the filesystem root"). `next build --webpack` fails on the pre-existing `pdfjs-dist` worker ESM import (components/recovery/SourceEvidencePage.tsx), unrelated to this change. A build needs a real `npm ci` checkout.

## Open items (genuine)

1. **Resolved after this report (validator decision lifecycle correction).** Validation runs no longer dismiss decisions. They record a system `suppressed` disposition with no human actor; decisions a person engaged with, or with an open finding, stay open and annotated (lib/server/decisionSystemDisposition.ts, migration 20261205020000).
2. **GD-04 Goodlettsville correspondence.** The review classes this as a human business decision: keep correspondence supporting and obtain authority and tipping evidence. No engineering defect was confirmed; operator role correction is the path.
3. **Owner fallback.** When only a role-defined owner ("State of Tennessee … (the "State")") exists with clause words in the capture, `owner_name` stays null for operator supply rather than guessing.
4. **No hosted correction applied.** The packet's per-project proposals (vendor headers, GOD-T01, #89633 effectivity) remain for operators through the corrected workflows.
5. **Browser and manual.** The new decision item and anchor flows were not exercised in a browser.

## Decision lifecycle integrity (after this report)

- A person's closure is recognised from attributed status events, decision feedback or `resolved_at`
  (`loadHumanStatuses` / `isHumanClosed`, lib/server/decisionSystemDisposition.ts) and is never rewritten.
- Unchanged circumstances: nothing is written and no duplicate is raised. Materially changed: a new decision
  carries `recurrence_of` and `prior_human_disposition`; the original is left intact.
- Material change, validator approvals: an open finding the decision would own, a higher approval status, a new
  reason code, a changed billed amount or a larger exposure amount. Generated decisions: the evidence-bearing
  fields in lib/decisions/decisionCircumstances.ts.
- Reprocessing deletes nothing. Stale decisions become `suppressed` (or stay open, annotated, when a person or
  an open finding is attached); stale tasks become `cancelled`. Project and document deletion are unchanged.
