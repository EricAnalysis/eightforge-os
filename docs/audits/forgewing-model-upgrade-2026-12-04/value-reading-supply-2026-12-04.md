# Value Reading on Sonnet 5.5: supply measurement (2026-12-04)

**Result: BLOCKED_ON_SUPPLY_AND_CONTRACT. No paid call was made.** No Sonnet 5.5 run under any contract could activate a value-reading task with the current registry and labels. So none was prepared.

Value Reading is not a capability that runs on Sonnet 4.6 and waits to move. Priced value reading is `disabled` on every model. In `FORGEWING_CAPABILITY_MODEL_POLICIES` it is `HELD_ON_46` only as the default it would get if it were ever enabled. The production client (`lib/forgewing/runtime/valueReadingClient.ts`) still sends `temperature: 0`, which Sonnet 5.5 rejects.

## What already exists on Sonnet 5.5 (engineering log entry 43)

- The B4.6.1 v4 transport contract qualified `confirm_scanned_amount:dense_scanned_ocr_priced_schedule`: 20/20, p50 2,342 ms, p95 4,190 ms.
- That run used the evaluation client `valueReadingClientV3.ts` (`thinking: between_tools`, 500 tokens), not the production client.
- The frozen decision lists `activatable: []`. A task activates only when every one of its evidence classes qualifies.

## Measurement today (zero calls)

- Captures: fresh pinned Docker captures of the three pinned corpus PDFs, with hashes equal to `scripts/evaluation/docker/pinned-corpus.pins.json`.
- The v4 runner now refuses with `qualification v4 contract mismatch: sourceSha256`. The only drifted pinned source is `lib/server/valueReadingEngine.ts`, changed by `f17c16d` (correction assistance) and `7468d4b` (current-source identity). Any further run therefore needs a new contract, whatever the model.
- To measure supply anyway, an uncommitted scratch copy of the runner ran its prepare step with only that assertion removed. Result: 163 cases, 82/82 bound crops rendered deterministically, binding digest `e14321eab265a46e`.

| Class | Cases | Bound | Status |
|---|---:|---:|---|
| `confirm_scanned_amount:dense_scanned_ocr_priced_schedule` | 20 | 20 | qualifiable (qualified 20/20 on 5.5 under v4) |
| `confirm_scanned_amount:ocr_price_sheet` | 67 | 49 | needs labels: 18 cases on Golden p10 |
| `read_withheld_line:dense_scanned_ocr_priced_schedule` | 2 | 1 | insufficient targets (needs 20) |
| `read_withheld_line:ocr_price_sheet` | 25 | 12 | needs labels: Golden p9 / p10, Hillsdale p2 |
| `read_withheld_line:unclassified` | 5 | 0 | insufficient targets |
| `read_unresolved_line:native_price_sheet` | 15 | 0 | insufficient targets (Hillsdale p1) |
| `read_unresolved_line:ocr_price_sheet` | 12 | 0 | insufficient targets (Golden p10 / p11) |
| `choose_category:*` | 15 | 0 | `human_only` by design |

## Why Golden p10/p11 and Hillsdale p1 read as "unlabelled"

Their labels are committed (`lib/evaluation/benchmark/labels/`). They were finalized for B4.6.1 through the E3 delegated path (`docs/audits/b461-golden-p10-p11-source-labels-2026-10-10.md`), with the same authority as the DN p107 labels B4.6.1 already scores against. They are not in `VALUE_READING_BENCHMARK_PAGES` (`lib/evaluation/benchmark/valueReadingBenchmark.ts`), which names the labelled column for each field. The runner reads only registered pages, so no qualification has ever read them.

## What a Sonnet 5.5 move would take (not started; owner decision)

1. Register Golden p10, Golden p11 and Hillsdale p1 (column mappings only, no new truth). Even then, only `confirm_scanned_amount` can reach 20 targets in every class. `read_withheld_line` and `read_unresolved_line` stay supply-blocked.
2. Decide the production request for Sonnet 5.5. The class that qualified used the evaluation-only `between_tools` / 500-token request. Production must send what was measured. That means adopting that request in `valueReadingClient.ts`, or qualifying a different one. Adaptive thinking is unmeasured against the 3,000 ms p50 latency bar.
3. Freeze a new B4.6.x contract on the current sources, then run one paid run per class under the existing bars. Activation remains a separate owner decision.
