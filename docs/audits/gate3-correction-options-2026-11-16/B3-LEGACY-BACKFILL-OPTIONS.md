# B3: Verified legacy backfill options

Status: decision memo only. No production backfill or authority promotion is implemented here.

## Confirmed boundary

The current `prepareGate3Backfill` loop and file store classify a supplied document manifest and retain local assessments. They have no source-byte verifier, database checkpoint, or publication API. Failed documents advance the checkpoint. The audit reproduced that a pre-Gate-3 blob cannot be reprocessed through the new service-role A1 path without initial authority, and that merely inserting an authority row can supersede active legacy facts. Direct legacy SQL writers are therefore not an acceptable backfill route.

## Options

1. **Build a reviewed, two-step backfill (recommended).** First inventory legacy documents in stable document-ID order into a durable database work ledger. Verify immutable source identity against actual storage bytes and version, then classify every claim family using the same A2 evidence contract. Persist per-document diagnostics and retryable failure state without changing current authority. In a separately authorized cutover, call the verified A1 publication contract and A2 generation contract under Processing Hold admission, one document at a time; promote only evidence-complete generations. Keep unsupported candidates and legacy rows inspectable. Check source/version again immediately before promotion, and make restart idempotent by request identity. A new reviewed bootstrap contract may be required for documents that have blobs but no A1 publication; it must not revive `backfill_blob_extraction_authority` as a callable bypass.
2. **Leave legacy documents uninitialized under A2.** This is safe only while legacy readers and active facts remain intact. It cannot support broad guarded serving because A2 correctly reports `uninitialized`.

The first option needs an operator decision for evidence-incomplete documents and an independently tested failure/restart path before any production backfill. It must preserve current legacy records and never treat a stored path or asserted digest as proof of source bytes. No complete end-to-end legacy backfill path or production readiness is claimed by this memo.
