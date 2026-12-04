# Case Investigation qualification contract v5 (`case_investigation_qualification_v5`)

**Status: frozen 2026-12-04, zero-call preflight PASS, paid run not yet executed.** Case Investigation stays `disabled`, and Sonnet 5.5 is not approved for it in `FORGEWING_CAPABILITY_MODEL_POLICIES`.

## Authority

On 2026-12-04 the owner approved a separately approved contract for Sonnet 5.5 ("Write sonnet 5.5 qualification plan and check that they pass ... You have my approval", then "Implement the updates dont just write the plans"). This satisfies the v4 reopening rule, which required "a materially different model or a separately approved contract". v4's FAIL (2026-11-01) stands and is not reinterpreted.

## What v5 changes

| Changed | v4 | v5 | Why |
|---|---|---|---|
| Sonnet 5.5 thinking | `{ type: 'between_tools' }` (no upfront thinking) | `{ type: 'adaptive' }` with `output_config.effort: 'low'` | The request every other Forgewing capability sends Sonnet 5.5 (`buildForgewingStructuredOutputRequest`). v4 measured the no-thinking request and failed on one invented number and on top-1 ranking. This is a request change, not prompt tuning |
| Rule title in 3 cases | "Contract ceiling (NTE) not captured" | "Contract ceiling (NTE) not available" | The Validator catalogue moved by exactly this one title since v4 (commit `3799338`). The derive guard refused the stale corpus. v5 re-derives only the catalogue-owned fields (case title, diagnosis prefix, `case_evidence` slice title), recomputes digests with the production helper and lists the 3 case ids in the manifest. Anything else holding the old title refuses |

Unchanged from v4, and proven by the preflight:
- the prompt (`case_investigation_prompt_v3`);
- the schema, the 1,500-token cap, the 30 s timeout and zero retries;
- the 111 eligible cases;
- the labels, carried verbatim from v4 `987ba91c…` (v5 digest `5fcc5784…`);
- the bars, by reference to v4's (digest `c48ae93d…` unchanged), and the pricing ($2 / $10 per million tokens);
- the run rules and the scorer.

Every v5 request, with v4's thinking put back (and, in the 3 re-derived cases, the old title), reproduces v4's frozen body digest exactly.

## Frozen identities

| Identity | Value |
|---|---|
| Corpus | `C:\Dev\eightforge-evidence\case-investigation-v5-corpus-20261204` (outside the repository); manifest committed at `scripts/evaluation/artifacts/case-investigation-v5/corpus-manifest.json` |
| Labels | `scripts/evaluation/artifacts/case-investigation-v5/labels.json`, digest `5fcc5784ec5626304aaf6667dbc2bbafd5a694ec633144edb698640f6756e71c` |
| Preflight freeze | `01979b6726fb271d54b72466213ca6d04708ea4abe1192642e9dc057325ae450`, `C:\Dev\eightforge-evidence\case-investigation-v5-preflight-20261204` |
| Limits | 111 cases, 134-call cap, estimated maximum $2.16 against the $3 ceiling |

## Decision rule (fixed before the run)

1. **One run, exactly once.** No selective retry.
2. **`grade-independent`** (zero calls) applies the frozen scorer, giving every valid answer the best grade it could receive. Any failure it reports is final.
3. If step 2 passes, the graded bars need **two independent graders** (`grading-packet`, then `score`). This is the existing rule. The E3 dual-AI concurrence rule does not extend to Case Investigation.
4. **PASS:** Sonnet 5.5 may be approved for `case_investigation` in a separate, reviewed policy commit. Activation stays a separate owner decision (switch, entitlement, data policy, cap).
5. **FAIL:** Case Investigation stays parked on 4.6, disabled.

## Commands

Paid run: once, from this worktree, with `ANTHROPIC_API_KEY` in the shell and `ANTHROPIC_BASE_URL` unset.

```powershell
Remove-Item Env:ANTHROPIC_BASE_URL -ErrorAction SilentlyContinue; node node_modules/vite-node/vite-node.mjs --config vitest.config.ts scripts/evaluation/case-investigation/qualifyV2.ts -- run --contract v5 --corpus C:\Dev\eightforge-evidence\case-investigation-v5-corpus-20261204 --labels scripts/evaluation/artifacts/case-investigation-v5/labels.json --freeze C:\Dev\eightforge-evidence\case-investigation-v5-preflight-20261204 --out C:\Dev\eightforge-evidence\case-investigation-v5-qualification-20261204 --confirm-paid-run
```

These zero-call commands refuse a provider credential in their environment:

```text
qualifyV2.ts derive-corpus --contract v5 --from <v4 r2 corpus> --out <v5 corpus>
qualifyV2.ts carry-labels  --contract v5 --corpus <v5 corpus> --v4-labels scripts/evaluation/artifacts/case-investigation-v4/labels.json --out <labels.json>
qualifyV2.ts preflight     --contract v5 --corpus <v5 corpus> --labels <labels.json> --v4-freeze <v4 preflight r2 dir> --out <dir>
qualifyV2.ts grade-independent --contract v5 --labels <labels.json> --run <run dir> --out <file>
```

The adapter change makes v4's corpus pins refuse, by design, as v3's did after v4.
