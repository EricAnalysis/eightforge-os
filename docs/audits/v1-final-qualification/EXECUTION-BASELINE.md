# V1 final qualification: execution baseline (2026-11-21)

## Repository identity

| | Value |
|---|---|
| Repository | `EricAnalysis/eightforge-os` (local, primary checkout `C:\Dev\eightforge-os`) |
| Verified V1 candidate | `claude/eightforge-v1-integration` at `1afec478faf5480fdac8821e381a43a15d3c225f`, tree `f3a1c1550447ac960609efce6acb45045c2de1d5` (matches the report) |
| Last qualified implementation commit | `9e5943c`, tree `1fd490b` (adopted NTE rule); `1afec47` adds docs only |
| Execution branch | `claude/eightforge-v1-qualification`, created at `1afec47` in worktree `C:\Dev\eightforge-os-v1` (clean; `node_modules` is a junction to `eightforge-os-gate3b`) |
| Build worktree | `C:\Dev\eightforge-os-v1-build`, detached at the same commit, with a **real** `node_modules` from `npm ci --offline` (lockfile; 468 packages; no junction) |
| Migrations | 187; head `20261117230000_gate3_nte_semantic_role.sql` (after `20261117210000` D1 closure and `20261117220000` monetary) |

## Branch incorporation (ancestry, `git cherry`, diff)

| Branch | Tip | In V1? |
|---|---|---|
| `claude/gate3-complete` | `4855e85` | yes (ancestor) |
| `claude/authority-integrity-b1b2` | `4171afc` | yes: its 3 commits are patch-identical to V1's cherry-picks (`git cherry` shows `-` for all) |
| `claude/v1-nte-semantic-role-draft` | `9e5943c` | yes (ancestor) |
| `claude/fde-plan-approval-hardening-r2` | `1dc2c74` | **no**. It holds 2 commits, including migration `20261118120000_fde_plan_approval_hardening.sql` (need coverage enforced in the database). It sorts after V1's head. Its release sequence waits on the RPC PR (memory: #310 r2). Not merged by this session. |
| `codex/unified-db-qualification` | `1d856df` | **no**. It holds 1 commit: a Compose-based PostgreSQL/PostgREST qualification harness (test tooling). Not merged. |

No other local branch carries a migration after `20261117230000`.

## Concurrency and environment

- About 120 worktrees exist (other agents and sessions). This session writes only to `eightforge-os-v1` (its own branches) and `eightforge-os-v1-build`.
- Codex app-server processes are present but idle, and no build or test processes are running in other worktrees.
- **The Docker daemon was not running at session start.** `docker ps` could not reach `dockerDesktopLinuxEngine`. The persistent `ef-fde-pilot-isolated` and `supabase_db_drift` containers are therefore not running; their state is unknown and left as is.
- **Host memory:** 11.7 GB total; about 0.6–1.6 GB free during this session. Heavy work runs one job at a time.
- Node `v24.13.1`, npm `11.8.0`, Next `16.1.6` (Turbopack is the `next build` default), pdfjs-dist `5.5.207`.

## Feature flags (code defaults; none set by this session)

| Flag | Default |
|---|---|
| `EIGHTFORGE_EMAIL_EXTRACTION_ENABLED`, `NEXT_PUBLIC_EIGHTFORGE_EMAIL_EXTRACTION_ENABLED` | off |
| `EIGHTFORGE_WORD_EXTRACTION_ENABLED` | off |
| `FORGEWING_SHADOW_ENABLED` and all Forgewing workflow switches and caps | off / 0 |
| Canonical authority mode (database) | shadow unless set in a disposable test |

## Test infrastructure

| Tool | Use |
|---|---|
| vitest 3.2.4 | 705 test files |
| `scripts/verify-v1-sql-disposable.py` | Disposable PG17 replay, suites and upgrade controls |
| `scripts/verify-gate3-correction-disposable.py` | Audit fixtures, A2 retry |
| `scripts/qualify-gate3-contract-rate-rows.sh` | PostgREST: authoritative, hold and shadow modes |
| `scripts/gate3/generate-document-qualification-sql.ts` | Real document → A1/A2 |
| `scripts/gate3/check-d1-cohort-verdicts.py` | Real-cohort assertion |

## Source corpus (local, not committed)

| Corpus | Location | Identity |
|---|---|---|
| Golden / Williamson County, TN | `Desktop/EightForgeTrainingDocsV1/Golden Project-Williamson/` | contract `922161a5…`; invoices 2026-002 `af399fea…` and 2026-003 `a530233b…` (the manifest's pinned hashes); workbook `ticket_query_20261118_191925.xlsx` `958cbb2b…` (the owner-supplied complete export; not the manifest's authoritative `86cb49a0…`, which is absent); invoice 2026-007 PDF **absent** |
| Goodlettsville | same root | as in the cohort scripts |
| Neenah, WI (WI26001) | same root, `Neenah/` | contract `81f32c35…`, 10 invoices, workbook `9e0d0da5…`, email `05907e6a…` (all hashes in `docs/audits/v1-integration-2026-11-20/logs/neenah-source-hashes.txt`) |
| TDOT, MDOT, MVSU | `Desktop/EightForgeDocTrainning/Training Projects/` | as in the F-3 measurement |
| Synthetic FDE package | `docs/testing/synthetic-fde-pilot/` | `SHA256SUMS`; `README.md` is stale since `5d39054` |

## Known constraints at start

- The Docker daemon is down: disposable PostgreSQL qualification needs it started.
- A billed model call is needed for the Workflow Assessment (FDE pilot) and for any Forgewing recovery run.
- The Golden full-chain harness is pinned to the absent authoritative workbook hash.
