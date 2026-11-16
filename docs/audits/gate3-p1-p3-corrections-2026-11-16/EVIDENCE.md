# Gate 3 A2 P-1/P-2/P-3 Corrections: Evidence (2026-11-16)

**Disposition: `GATE_3_P1_P3_IMPLEMENTED_WITH_BLOCKERS`**

P-1, P-2 and P-3 are corrected locally and verified in a disposable database. The release blockers that existed before (FLAG-OFF, LEG-2, LEG-3, the Gate 2 rebase) are unchanged and still open.

- **Base:** `6036baac651fb9d5712481e1285e37649192a550`, tree `d85592e4a8252e6ddcd05d67d797395ff7261c75` (verified).
- **Branch:** `claude/gate3-a2-p1-p3`, in worktree `C:\Dev\eightforge-os-gate3-p13`.
- **Source findings:** `docs/audits/gate3-correction-reaudit-2026-11-16/REPORT-FINAL.md` in the primary checkout.
- **Owner rulings applied:** fix P-1, P-2 and P-3 without source precedence; defer P-4.

## What changed

### P-1: the same key from two source paths

**Before:** the unique index on candidate `field_key` refused the whole promotion with `23505`. The adapter treats `23505` as a replay conflict and skips the failure recorder, so nothing was recorded and the reader said `pending`.

**After:**
- Every source path keeps its own candidate row, including its own evidence reference.
- Each candidate in a duplicate group is withheld (`unsupported`):
  - `duplicate_field_key_unresolved` when the values are identical. The comparison is exact: field type plus the four typed value columns.
  - `duplicate_field_key_conflict` when they differ.
- The generation is recorded and stays nonserving. No family outranks another.
- Uniqueness moved to the authority boundary: the new index `source_output_generation_one_verified_field_key` allows only one **verified** candidate per key. Facts are inserted only from a complete generation, where every candidate is verified, so served facts stay unique per key.
- `23505` from promotion now means only "changed replay" again.

**Limitation (fail-closed, as the brief allows):** merging identical observations into one served candidate that carries both provenance references is not implemented. Two things are missing:
- a candidate shape that holds several source paths (today `source_path` is a single value and is unique per generation);
- an approved rule for which family's `source` and `confidence` the served fact carries. That would be a precedence policy.

It is also unreachable today: only `fields.typed_fields` claims can verify, so the second observation in a duplicate group can never be verified. As a consequence, contracts that carry `expiration_date` in both typed fields and `evidence_v1` still cannot reach `complete`.

### P-2: evidence references limited to the claim they prove

- **Adapter** (`exactFormEvidenceRef`): attaches a form observation only when the candidate's path is exactly `fields.typed_fields.<field_key>`. Other families stay in the inventory with no reference.
- **SQL:** a reference on any other path is withheld as `evidence_family_unsupported`. It no longer reaches the claim-binding trigger and fails the whole generation.

### P-3: dates only when the value is an exact calendar date

- `inferType` now treats a string as a date only if it is exactly `YYYY-MM-DD`, the year is at least 1, and the date round-trips unchanged (the new exported helper `isIsoCalendarDate`). Ranges, timestamps and impossible dates stay text with their exact source wording.
- The previous prefix-plus-`Date.parse` rule changed values silently: `"2024-02-30"` became `2024-03-01`, and `"2024-01-15T10:00:00Z"` was truncated to `2024-01-15`.
- SQL uses the same rule through the new function `extraction_authority_private.a2_is_iso_calendar_date`, which the claim-binding trigger now calls:
  - a date claim needs a real calendar date;
  - a text claim is refused only when the source is a real calendar date or a decimal number (the forgery case).
- `deriveExtractionFactCandidates` has one runtime caller, the A2 adapter, so no other output changes.

### P-4: deferred

Numeric strings whose canonical number differs from their text (`"250.50"`, `" 12 "`, `"0x1F"`) still never verify. They stay `pending_evidence_review`: recorded, nonserving and diagnosable. This is an explicit contract limitation, not a defect fixed here.

### Unchanged

- Replay and retry lineage.
- A1 currency checks.
- Inventory parity (`a2_expected_paths`).
- Processing Hold admission.
- The A1 pointer-consistency and A4 retry migrations.

The two replaced SQL functions were diffed against their originals: the only differences are the P-1, P-2 and P-3 hunks.

## Files changed

| File | Change |
|---|---|
| `supabase/migrations/20261116124000_gate3_a2_p1_p3_eligibility.sql` | New. Date predicate, index swap, trigger type rules, promotion classification. |
| `lib/server/extractionNormalizer.ts` | `isIsoCalendarDate`; exact-date `inferType`. |
| `lib/server/sourceBoundNormalizationPublication.ts` | Evidence references only for the typed-field claim they name. |
| `lib/server/extractionNormalizer.inventory.test.ts` | P-3 classification cases. |
| `lib/server/sourceBoundNormalizationPublication.test.ts` | P-2 adapter case. |
| `scripts/fixtures/a2-inventory-parity.json` | Duplicate-key and date-like-text parity cases. |
| `scripts/sql/verify-gate3-a2-claim-binding.sql` | Duplicate key now expected to be retained and nonserving, not refused. |
| `scripts/sql/verify-gate3-a2-p1-p3.sql` | New. Focused database checks for the required cases. |
| `docs/audits/gate3-p1-p3-corrections-2026-11-16/` | This file and its logs. |

## Focused verification

All database runs used disposable `postgres:17-alpine` containers. Logs are in `logs/`.

| # | Required case | Result | Evidence |
|---|---|---|---|
| — | Replay of 163 migrations | PASS | `codex-disposable-verifier.out` |
| 1 | Identical duplicate observations | PASS: both kept and withheld, reference kept, nothing served | `verify-p1-p3.out` |
| 2 | Conflicting duplicate observations | PASS: `duplicate_field_key_conflict`, nonserving | `verify-p1-p3.out` |
| 3 | Duplicate-key outcome is recorded | PASS: durable generation; reader `pending_evidence_review`, not `pending` | `verify-p1-p3.out`; end to end D1–D4, E2 |
| 4 | Unsupported structured-field evidence | PASS: `evidence_family_unsupported`, no generation failure | `verify-p1-p3.out`; end to end E1, E3 |
| 5 | Legitimate PDF form-field evidence | PASS: complete, one fact | `verify-p1-p3.out`; end to end C1–C5 |
| 6 | Date-range text | PASS: served as exact text; a date claim for it is withheld | `verify-p1-p3.out`; end to end T1 |
| 7 | Legitimate typed date | PASS: complete, `field_value_date`; the same value claimed as text is refused | `verify-p1-p3.out`; end to end C5 |
| 8 | Incomplete generation stays nonserving | PASS: `evidence_qualified_partial`, 0 facts | `verify-p1-p3.out`; end to end C6, C9 |
| 9 | Exact replay and retry | PASS: replay idempotent, changed replay `23505`, linked retry allowed, unlinked attempt `55000` | `verify-p1-p3.out`; A4 checks `verify-retry.out` |
| 10 | Cross-tenant evidence refused | PASS: foreign reference not complete; cross-tenant call `42501` | `verify-p1-p3.out` |
| — | Only one verified candidate per key | PASS: second verified row refused `23505` (owner context, trigger disabled) | `verify-p1-p3.out` |

Other gates:

| Gate | Result |
|---|---|
| Codex's existing disposable verifier on the corrected tree | Replay, audit t1–t4, inv2 and t4d controls, claim binding, pointer consistency, retry and A3 parity all PASS. Its only FINDINGs are the known owner decisions: FLAG-OFF, LEG-2, LEG-3. |
| Shared-fixture parity | 7/7 in SQL (`a3-shared-fixture-sql.out`) and 7/7 in TypeScript. Two cases were added. |
| Re-audit claim-binding attack probes (`audit-r1-verdicts-after-p13.txt`) | All earlier refusals hold. B11 (duplicate key) and B12 (reference on an `evidence_v1` path) now produce recorded nonserving generations instead of refusals: dS is two `duplicate_field_key_unresolved` rows, dT is `evidence_family_unsupported`, and both serve 0 facts. That is the intended P-1/P-2 behavior. The probe file still labels them FINDING because it expects a refusal. |
| Inventory fuzz, 346 payloads | Unchanged: 33 divergences, all on malformed inputs, all refused. |
| End-to-end adapter to RPC, 35 payloads | `parity-e2e.out`. T1, T2, T6 and T7 now complete as exact text. T3–T5 stay pending (P-4). |
| Unit tests | 45 passed, 8 skipped: inventory, adapter, blob publication, guarded reader. The skipped file is `blobExtractionPublication.postgrest.test.ts`. |
| `tsc --noEmit` | 5 errors, none in touched files. All are missing modules in the shared `node_modules` (`word-extractor`, `undici`). |

## Migration checksums

sha256 of committed git blob bytes:

| Migration | sha256 |
|---|---|
| `20261116120000_gate3_a2_claim_binding.sql` | `ec11f5aff133a5d2c17af382dfa1505ec2016a8c8330d6080ffd7217bcd05935` |
| `20261116121000_gate3_a1_pointer_consistency.sql` | `84eee929f457ad82558d29abdea4a9303fb56e7f672fce42e2735e0ca696ee56` |
| `20261116122000_gate3_a2_inventory_parity.sql` | `2b36f5640da45184541dc6d54a309cb0737ec060187d9ba9e269f1cebe4b7c05` |
| `20261116123000_gate3_a2_retry.sql` | `725273af5ce0d2211108e5eef3a31650c65069eb2c34550ad6c0cfa407dd48f3` |
| `20261116124000_gate3_a2_p1_p3_eligibility.sql` | recorded in the hand-off (computed from the committed blob) |

**A4 correction:** the earlier reported `770b1bea…` was the CRLF working copy, not the committed bytes. The committed value is `725273af…48f3` and has not changed. No committed file carried the stale value; it appeared only in Codex's report. Compute checksums with `git cat-file blob <commit>:<path> | sha256sum`, never from a working-tree file.

## Remaining blockers (unchanged, not expanded)

- **FLAG-OFF:** shadow-mode safety; A1 advance still supersedes legacy facts.
- **LEG-2:** evidence families. Only typed-field PDF form observations verify, so P-1 duplicates can never complete.
- **LEG-3:** verified legacy backfill and initialization.
- **Gate 2/Gate 3 integration:** rebase onto `35e3454`, replace the stale S3 blob `74335fd`, restamp `20261109033515`. The new `20261116124000` already sorts after Gate 2's head.
- **Owner decisions still needed:** key ownership across families (the merge shape) and canonical numeric form (P-4).

## Independent review targets

1. **The index swap.** No path can produce two verified candidates for one key, and facts can only come from all-verified generations.
2. **The duplicate signature.** It compares typed values as jsonb. jsonb numbers compare numerically (`250` = `250.0`); confirm that is acceptable as the "established canonical comparison."
3. **`a2_is_iso_calendar_date` vs `isIsoCalendarDate`.** Check edge years (`0000`, `0099`, `9999`) and the server `DateStyle`.
4. **The P-2 change.** B12-style input is now withheld rather than refused. Confirm withholding is an acceptable fail-closed outcome for a reference on a non-typed path.
5. **The `23505` contract.** Confirm no remaining promotion path raises `23505` except a changed replay, since the adapter skips the recorder on it.
