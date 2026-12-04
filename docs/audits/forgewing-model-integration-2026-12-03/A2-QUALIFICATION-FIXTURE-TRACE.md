# A2 qualification fixture trace — 2026-12-03

Reviewed at `c848c1c3fdc3a4bc71307e256364bdad0b72d6ac`. This is a read-only diagnosis of the existing real-source fixture and four disposable local probes. It makes no canonical publication or model-approval claim.

## Authority path

The Gate 3 generator (`scripts/gate3/generate-document-qualification-sql.ts`) reads real source bytes, invokes `extractDocument` and `runDocumentPipeline`, then calls `buildNormalizationCandidates` on the resulting payload. That builder derives the full normalization candidate inventory and each exact evidence reference (`lib/server/sourceBoundNormalizationPublication.ts`). The generated SQL publishes A1 and calls A2 promotion. The A2 contract checks candidate inventory and evidence and marks a generation `complete` only when the count is nonzero and every candidate verifies (`supabase/migrations/20261115163300_a2_evidence_qualified_generations.sql`). Project Ask's guarded reader returns no machine facts for partial or pending generations (`lib/ask/retrieval.ts`).

## Observed failures

| Source | A2 normalization | Failed proof |
| --- | --- | --- |
| Williamson contract | 4/13 verified; partial | Three date roles unproven; clause and obligation proof incomplete; four party/bonding fields lack claim evidence. D1 review identifies the extracted effective and expiration values as emergency-declaration dates, not contract terms. |
| Lee County Second Amendment | 2/8 verified; partial | Party and date roles unproven; `contractor_name_source` lacks an evidence reference; negative section signals lack complete-source coverage. |
| Neenah AF35008 invoice | 5/15 verified; partial | Six fields lack matching labels; client value differs from its label; line count is derived without proof; amount due is not explicit. |
| GRT CODES | 0 candidates; pending | Classified as operational, producing no typed normalization candidates. A zero-candidate generation is intentionally not complete. |
| Scope of work | 0/6 verified; pending | An incidental `invoice` mention routes the source to the invoice family despite an `other` hint; the resulting invoice fields have no sufficient claim spans. |
| MDOT executed contractor agreement | 2/12 verified; partial | Two party spans invalid, three date roles unproven, three fields missing claim evidence, one obligation unproven and one negative coverage incomplete. The current guarded document reader serves zero complete facts. |
| TDOT MOU #3, Phillips Heavy Inc | 4/8 verified; partial | Owner and contractor source evidence missing, contractor span invalid, and contract date role unproven. The guarded document reader serves zero complete facts. |

The committed Williamson D1 replay records candidate counts and withholding reasons in `docs/audits/gate3-d1-contract-fact-semantics-2026-11-18/logs/closure-real-document-rerun.out` (lines 154–162). Its role adjudication is in the adjacent `REPORT.md` (section 7). The four additional source probes were generated and replayed in a disposable local PostgreSQL 17 environment; their generated SQL remained outside the repository under the Codex temporary directory. They are diagnostic, not accepted qualification fixtures.

## Reconciliation

The repeated incompleteness begins in extraction, document-family classification and claim construction. It is not caused by a failed A1 publication, an A2 status calculation, or Project Ask context construction. SQL D1 intentionally withholds contract roles, clauses and obligations when source evidence does not prove their meaning. Filtering those candidates, changing the completion threshold, or serving partial facts would change the authority contract and cannot establish a valid Ask fixture.

The scope-of-work invoice classification is a confirmed output-quality defect: `lib/ai/instructor/classifyDocumentFamily.ts` checks any `invoice` occurrence in the full haystack before contract terms. A global precedence change or treating every scope-of-work as a contract would introduce a new classification rule; this trace does not select one without a reviewed source-specific semantic rule. The other sources require more accurate source-bound claims or an independently reviewed complete fixture. No canonical facts or citations were fabricated.

## MDOT current-contract probe

The previously reviewed MDOT executed agreement at `C:/Users/ADMS Thompson/Desktop/EightForgeDocTrainning/Training Projects/MDOT/310225302000_Executed_Contractor.pdf` has SHA-256 `ab8cf60665a42368ee29f0119456daaf7b29862e75df5ccbc4b365a7142a34ca` and 12,365,092 bytes, matching `docs/audits/canonical-pricing-real-fixture-parity-2026-08-01.md`. Historical pricing boundary assembly succeeds on that source; it is a different assertion from complete A2 normalization. On this integration tree, `generate-document-qualification-sql.ts` extracted the real bytes, ran `runDocumentPipeline` and produced the full 12-candidate normalization input. `python -I scripts/verify-v1-sql-disposable.py suites <generated MDOT SQL>` replayed 223 migrations in disposable PostgreSQL 17 and passed the generated SQL. A2 reported `evidence_qualified_partial`, two verified, ten withheld; the guarded current document reader served zero rows. The SQL probe stayed in `C:/Users/ADMS Thompson/.codex/tmp/mdot-a2-probe-20261204.sql`, outside the repository. It was not a production mutation or a paid provider run.

The D1 historical replay also records Golden and Williamson at 4/13 partial, the Goodlettsville contract at 0/11 pending, its price sheet at zero normalization candidates, and MVSU Exhibit A at 3/6 partial. These are reused observations from the same unchanged source/verification path, not newly rerun campaigns. No reviewed project in this examined cohort has a current complete normalization generation suitable for Project Ask fact/citation capture.

The smaller reviewed TDOT MOU #3 (`C:/Users/ADMS Thompson/Desktop/EightForgeDocTrainning/Training Projects/TDOT/MOU #3 for Phillips Heavy Inc - Adding Counties - PJ.pdf`, SHA-256 `3c1136e2105739865a588aed60ef68333d482a8a575c8fbb8ea75a102ac34fbf`, 348,708 bytes) was also processed on the current tree. The genuine generator yielded eight normalization candidates. A fresh disposable PostgreSQL 17 replay of 223 migrations and the generated SQL passed, with A2 partial at four verified and four withheld. The probe SQL is outside the repository at `C:/Users/ADMS Thompson/.codex/tmp/tdot-mou3-a2-probe-20261204.sql`. This independently checks a short amendment rather than repeating the same long contract fixture.
