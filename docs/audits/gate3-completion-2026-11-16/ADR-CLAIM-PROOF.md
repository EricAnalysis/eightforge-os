# ADR: one claim-proof contract for A2 evidence families (2026-11-16)

**Status:** accepted for implementation (engineering), with policy questions P-A..P-F open in `COVERAGE-MATRIX.md`.

## Context

- A2 completeness requires every candidate to verify. The one family it verifies today (`form_field`) proves only that a matching label and value exist somewhere in the same payload, not that the extractor read this value there.
- Every other family discards where its value came from.
- The strongly source-bound primitives that already exist are the `pdf_layout_token` observations (content-hashed) and the verified-field graph. Neither covers typed fields, `evidence_v1`, mentions or nonpaginated text.

## Decision

1. **Claims carry a located-span proof recorded at extraction time.** The proof lives inside the A1-published payload, next to the text it points into, at `extraction.evidence_v1.claim_spans[]`:

   ```
   claim_spans: [{
     id, source_path, rule, transform,
     layer, page, start, end, quote,
     capture_start, capture_end
   }]
   ```

   - The proof carries no artifact id of its own. The payload is bound to the verified artifact by its A1 publication (`source_artifact_id`, `source_sha256`, storage version), so a second, caller-written binding would add nothing the database could check.
   - `id` is `sha256(source_path, rule, transform, layer, page, offsets, quote, capture)` truncated to 32 hex characters.
   - `source_path` is the exact A2 candidate path.
   - `rule` is the versioned extractor rule that selected the text, for example `evidence_v1.nte_amount@1`.
   - `span.layer` is `evidence_v1.page_text`.
   - `span.page` is a `page_number` whose entry is **not** `synthetic_unlocated`.
   - `span.start` and `span.end` are character offsets into that page entry's `text`.
   - `span.quote` is the exact substring at those offsets.
   - `capture_start` and `capture_end` give the sub-range the value was read from (offsets within `quote`).

2. **The database verifies with no trust in the caller.** A candidate is `verified` only when its `evidence_ref` names exactly one claim whose:
   - `source_path` equals the candidate path;
   - span is a located page, within bounds, and its `quote` equals the substring of the stored `page_text` at those offsets;
   - transform, replayed in SQL on the captured text, yields exactly the candidate's typed value, and that value equals the one stored at the candidate's path.

   A reference that does not name a claim span keeps the P-2 withholding (`evidence_family_unsupported`); a claim span that fails verification is withheld as `claim_span_invalid`.

   The candidate classifier and the claim-binding trigger apply the same check. TypeScript emits the reference with the same rule.

3. **The transform set is closed and replayable in both languages**, version 1:

   | Transform | Captured text | Typed value |
   |---|---|---|
   | `verbatim` | whitespace collapsed and trimmed | equals the text value |
   | `decimal` | digits with optional `$`, commas and one decimal point | `numeric` equal to the value |

   Anything not reproducible by a listed transform stays unverified with a specific withholding reason. No transform is "trusted".

4. **What the proof establishes.**
   - It proves provenance: the value is exactly what is written at a located place in the extracted page text of the verified source.
   - It does not prove semantics. Why that text is, say, the contractor is the named, versioned extractor rule, and the rule id is recorded so a change is visible.
   - This is stronger than today's `form_field` equality (coincidental, unlocated value), and it is the same trust boundary A1 already uses ("the application remains the sole evaluator; the database verifies identity").
5. **Families that need policy stay withheld.** Absence (P-A), derived or no-consumer candidates (P-D), tables and rates (P-E) and transaction spreadsheets (P-F) are not given a proof by this ADR. They stay withheld with specific reasons until decided. Human authority stays a separate read-time layer (P-B).
6. **The `form_field` path stays accepted for compatibility**, but new producers use located spans. Retiring `form_field` as a proof is recommended once the typed-field producers emit spans.

## Consequences

- **Producers** must record match offsets. The first producer is `evidence_v1` structured fields whose regex runs over the whole document. Fields read from transformed text variants (party-name search text) stay unproved until their parsers keep offsets.
- **Golden values** must be byte-identical. Proofs are additive payload, never a change to extracted values.
- **Inventory parity** (A3) is unaffected, because the candidate set does not change; only `evidence_ref` and verdicts change.
