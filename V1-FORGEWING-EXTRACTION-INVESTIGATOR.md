# V1 ForgeWing Extraction Investigator

## Disposition

Implementation candidate for independent review. `V1_RELEASE_HOLD` remains in force. The new provider request contract is not qualified; the existing `case_investigation` ceiling remains `disabled`. No production access, provider call, correction write, push, merge, deployment, or activation occurred in this work.

## Baseline and isolation

- Integrated candidate commit: `5b95c147c609a5412a2c2456462abbd5082510f6`.
- Baseline tree: `020f26c712e3a4fa238b652c101cdda67dd0c054`.
- Baseline branch: `claude/v1-extraction-human-resolution`.
- Baseline worktree `C:\Dev\eightforge-os-fwx` was dirty with Claude's F-1 provenance repair. Shared root was also dirty. This work used a clean worktree at `C:\Dev\eightforge-os-forgewing-investigator`, branch `codex/forgewing-extraction-investigator`, from the committed baseline. None of Claude's F-1 files were modified.
- Baseline migration inventory: 214 tracked SQL files, ending at `20261129060000_v1_validation_run_member_delete_removed.sql`. No migration was added.
- Tested implementation commit: `e1cd10a2aa842584bbe01d789d5e2364cc99cdfe`.
- Tested implementation tree: `6bf8781bb4b1441d72fdea7824c1f4c28edeee13`.
- This evidence report is committed separately after the implementation; use the branch HEAD and its tree for the exact final report artifact identity.

## Architecture and contract

Project Ask reads assembled project facts and metadata, so it cannot independently find a value Nodes missed. The existing case investigation context contains only observations already associated with a case. This extension reads the selected document's stored `evidence_v1.page_text`, including the existing OCR text layer where available. It does not ingest, OCR, or search other documents.

The authenticated route binds one organization, project, document, and allowlisted scalar field. It verifies project and document membership, reads the canonical current source SHA and artifact ID, requires a captured extraction bound to that artifact, and sends at most 20 physical pages with 1,600 characters per page. The source reader also reads current machine output, source-bound effective or held operator corrections, and field-matched claim-withholding diagnostics where stored. Historical or unlocated page evidence is refused. Incomplete coverage is reported; a bounded not-found result never asserts universal absence.

The typed model contract has five outcomes: `FOUND_CANDIDATE`, `CONFIRMED_EXISTING`, `CONFLICTING_EVIDENCE`, `NOT_FOUND_IN_REVIEWED_EVIDENCE`, and `UNAVAILABLE_OR_INCOMPLETE`. The verifier requires the selected field, correct value type, selected document, supplied physical page, literal supported excerpt and value, and known observation ID when cited. It rejects unsupported or malformed citations and contradictory duplicate or confirmation claims. Results are advisory and are held in client state only.

The route reuses the shared Claude client, model guard, existing case budget ledger, zero-retry 45-second request bounds, and content-free provider telemetry. It first checks its **own** `EXTRACTION_INVESTIGATION_POLICY` qualification ceiling, then the shared `case_investigation` eligibility and budget. Both code ceilings remain disabled. Qualifying Case Investigation alone cannot enable this new request shape. A live operator receives an honest unavailable result and retains manual review and correction controls. Independent activation eventually requires a frozen qualification and a deliberate workflow/ledger decision; changing an environment flag cannot bypass the current ceiling.

## Operator interaction

The existing fact evidence panel shows machine output, human correction, and the separate ForgeWing suggestion. The action appears only for supported scalar fields in a project context. It displays citations and source-page links, coverage, limits, and next action. Only a verified current-source candidate for the selected field can prefill the existing correction editor. The operator must review and save through the existing source-bound correction route. No AI result writes or approves a correction.

## Files changed

- `lib/documentInvestigation.ts` and `lib/documentInvestigation.test.ts`: schema, field allowlist, deterministic citation and value verification.
- `lib/server/documentInvestigationRead.ts` and `lib/server/documentInvestigationRead.test.ts`: authorized current-source page-text reader.
- `app/api/projects/[id]/documents/[documentId]/investigate/route.ts` and `lib/server/documentInvestigationRoute.test.ts`: gated request, budget, provider, and controlled failure handling.
- `components/document-intelligence/FactEvidencePanel.tsx` and `FactEvidencePanel.investigation.test.tsx`: contextual action and advisory review.
- `components/document-intelligence/DocumentIntelligenceWorkspace.tsx` and `DocumentDetailExperience.tsx`: pass the current project scope to the panel.
- `lib/architecture/forgewingGatesBoundaries.test.ts`: explicitly inventory the new gated budget spender.
- `lib/server/forgewingGates.ts` and `forgewingGates.test.ts`: independently disabled extraction-investigation qualification ceiling.
- `lib/architecture/importBoundaries.test.ts`: explicitly name the new non-authoritative ForgeWing model-config consumer.

## Verification and limits

- Focused six-file ForgeWing/UI slice: 42/42 passed. Final dependency-appropriate slice: 173/173 across 14 files, including Project Ask, Value Reader, Case Investigator, document evidence readers, correction UI and the new route. A further real-fixture test passed against page 1 of the committed synthetic master-services-agreement PDF (12/12 verifier tests after addition); unrelated gates were not repeated for this test-only change.
- Architecture guards: 86/86 passed on the final production code with `--testTimeout 90000 --maxWorkers 1`. A prior concurrent run had 86 assertions pass but a Vitest worker communication timeout; only the independent run is a clean gate.
- TypeScript `node_modules/.bin/tsc.cmd --noEmit`: passed. `npm run build` passed with the new API route listed; the existing `pdfjs-dist` externalization warnings remained non-fatal.
- Prior extraction-correction qualification is reused, not repeated. Its committed report records a real F-1 journal-provenance defect, an unverified fully admissible Validator fixture, and pending browser acceptance. Claude is handling F-1 separately.
- No live provider qualification was performed. Browser-rendered interaction, page navigation, and manual correction after prefill belong to the shared later extraction-resolution acceptance campaign.
- This implementation supports a narrow scalar field allowlist and existing page text only. It returns unavailable when physical page provenance or text is absent; it does not add visual OCR or claim whole-document coverage from a bounded excerpt.

## Independent review

Codex and Claude should independently inspect the exact final commit and tree, compare all changed files to the baseline, and exercise authorization, source-generation binding, citation rejection, prompt-injection rejection, and the closed provider gate. Reuse the 42-test focused proof only if the files and dependencies under test are unchanged. Verify the actual browser flow later: selected missing field, source page link, current versus held correction labels, suggestion prefill, explicit save, and AI-unavailable manual fallback. Do not infer production qualification or lift `V1_RELEASE_HOLD` from local tests.
