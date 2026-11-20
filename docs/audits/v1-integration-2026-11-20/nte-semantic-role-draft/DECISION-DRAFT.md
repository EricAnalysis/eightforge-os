# Decision draft: NTE semantic role (2026-11-20)

**Status:** `ADOPTED` (owner decision in chat, 2026-11-20: "Adopt into V1"). The rule was drafted and qualified on `claude/v1-nte-semantic-role-draft` at `9e5943c` (tree `1fd490b`). It was folded into the V1 candidate `claude/eightforge-v1-integration` by fast-forward, so the qualified tree is the candidate's tree. The known false withholdings in decision 2 were accepted as part of the adoption. Nothing was pushed or applied to a persistent database.

*The migration and generator headers still read "DRAFT (owner decision pending)", because they are the exact qualified bytes. This record supersedes those headers.*

## The problem

`nte_amount` is verified from a located proof that a "not to exceed" / "NTE" / "maximum amount|contract|price" phrase precedes an amount. That proves an upper bound exists. It does not prove the bound is the agreement's compensation ceiling.

Only three NTE-pattern phrases appear in the whole real corpus (17 cohort documents, the Neenah contract, and the F-3 set of TDOT, MOUs, MDOT and MVSU):

| Document | Text | Is it the ceiling? | Before | V1 candidate | With this rule |
|---|---|---|---|---|---|
| Neenah signed contract, p3 | "The payment obligation of the Owner under this Agreement shall not exceed $150,000 unless mutually agreed to in writing by both parties." | **yes** | verified | verified | **verified** |
| Lee County, p98 | "…MAY BE PUNISHED BY… A CIVIL PENALTY NOT TO EXCEED $10,000.00." (disclosure form) | **no** (statutory penalty) | **verified** | withheld, **by accident**: an OCR conflict on p111 | **withheld by the rule** (and still by the conflict) |
| Lee County, p111 | OCR noise ("Rcl'm:nte … $3,022,273") | no | not the proof | conflict source | unchanged |

Without the conflict, the Lee penalty would still verify as the contract ceiling. Any contract whose only NTE phrase is a penalty, deductible, liability cap, approval threshold or task-order cap would be served as the ceiling, and invoice-versus-ceiling conclusions would be built on it.

## Proposed rule (D1 model: positive binding, withhold-only)

A located `nte_amount` proof that already replays and passes the monetary rule (`20261117220000`) verifies **only if the sentence holding the amount** contains all of:

1. **A compensation subject.** One of:
   - compensation, payment(s), payment obligation, amount payable, fee(s);
   - contract or agreement amount, price, sum, value, total or ceiling;
   - not-to-exceed or NTE amount, price, sum, value or ceiling;
   - total amount, price, cost or value;
   - maximum amount, price, value or compensation;
   - ceiling.
2. **An agreement scope.** One of:
   - this, the or said agreement or contract;
   - contract or agreement amount, price, sum, value, total or ceiling;
   - maximum contract or maximum agreement.

It must also contain **none** of these signs that the amount bounds something else:

- penalties, fines, punishment, imprisonment;
- damages, liquidated damages;
- deductibles, insurance, coverage, liability, indemnity;
- retainage, interest;
- bids, purchases, procurement, thresholds;
- change, task, work, purchase or delivery orders;
- travel, expenses, mobilization, subcontracts;
- "per day / diem / occurrence / claim / violation / incident / event";
- statutes, ordinances, `§`, `F.S.`, `U.S.C.`.

Otherwise the result is `claim_role_unproven` (pending, the D1 reason):

- the excerpt and location stay on the candidate;
- withholding is never evidence that the contract has no ceiling;
- the extractor is unchanged; the database decides, as in D1.

A sentence cut short by an abbreviation ("No.", "Inc.") can only lose words. Losing words can only withhold, never verify.

### Implementation

| File | Change |
|---|---|
| `supabase/migrations/20261117230000_gate3_nte_semantic_role.sql` | `a2_nte_role_withholding`. The semantic wrapper becomes: monetary reason, then NTE role reason, then D1 reason. Generations holding a now-refused verified NTE are revoked through the existing ledger, with history kept. No table or constraint change. |
| `scripts/gate3/generate-nte-semantic-role-sql.ts` → `scripts/sql/verify-gate3-nte-semantic-role.sql` | 23 cases built from real producer output, each first proven to be a formally valid, monetarily complete proof |
| `scripts/sql/verify-gate3-nte-role-upgrade-{pre,post}.sql` | Upgrade control |
| 4 positive fixtures (claim spans, P-C reader, D1 and monetary upgrade) | `"…$5,000,000.00 for all work."` becomes `"…$5,000,000.00 compensation under this Agreement."`, marked `[20261117230000]`. Quote and offsets are unchanged, as D1 did with its role labels. |
| Monetary MC2 | "Producer proofs still verified" now checks monetary completeness only (formal replay plus the monetary rule), marked `[20261117230000]`. The role is tested in the new suite. |

## Qualification (disposable PG17, 1 GB, 187 migrations)

| Gate | Result |
|---|---|
| Fresh replay plus 18 suites (the 17 Gate 3 suites plus NTE role) | **all PASS** (`logs/sql-suites.out`) |
| NR1: bound ceilings verify and are served | 7/7. The Neenah sentence; total compensation; scope after the amount; maximum contract amount; NTE amount of this Agreement; total payments; contract price with amendment. |
| NR2: other or unbound amounts withheld and not served | 16/16. Lee penalty; bare NTE; insurance deductible; change-order approval; task-order cap; liability cap; travel; procurement threshold; liquidated damages; fine; statute; interest; retainage; mobilization; subject without scope; scope only in the previous sentence. |
| NR3: monetary reason first | PASS |
| NR4: forged verified penalty row refused by the binding trigger | PASS |
| NTE-role upgrade (NRU0–NRU2) | PASS: bare NTE revoked with history kept; bound NTE keeps authority |
| Monetary upgrade (MU0–MU5) and D1 upgrade (UP0–UP5), applied together | PASS; both ledgers unchanged |
| Real cohort (17 documents) against the V1 expectation | **262 fields exact; 29 D1 withheld**; no further change |
| Neenah contract | `nte_amount` verified_scoped 150000 |
| `tsc --noEmit` | exit 0 |

## Decisions for the owner

1. **Adopt the rule?** Recommended: yes. It is the only rule that withholds the observed wrong fact for the right reason. On the real corpus it changes nothing else.
2. **Accept the known false withholdings.** These real ceilings are withheld until worded or confirmed:
   - "Fees shall not exceed $40,000." (no agreement scope in the sentence);
   - a scope stated only in the previous sentence;
   - any ceiling sentence that also mentions a disqualifier ("…including travel and expenses…").

   The operator path is a region-bound human fact assertion. The alternative is to widen scope to the preceding sentence. That trades safety for coverage and is not recommended for V1.
3. **Disqualifier list.** It is closed and versioned with the migration. Adding a word needs a migration and a control case.
4. **Legacy readers.** As with D1, the `typed_fields.nte_amount` / `contract_ceiling` legacy fallbacks in `projectFacts` and the TS producers are unchanged. Under guarded serving the P-C readers use only the A2 verdict.
5. **Sequencing.** If adopted, fold the branch into the V1 candidate before review. The migration sorts after `20261117220000` and before FDE r2 `20261118120000`. A merge to main is a production migration deploy.
