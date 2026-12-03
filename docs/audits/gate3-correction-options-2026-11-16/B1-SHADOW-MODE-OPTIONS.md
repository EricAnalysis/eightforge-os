# B1: Flag-off shadow safety options

Status: decision memo only. No shadow-mode behavior is implemented here.

## Confirmed boundary

The independent audit reproduced that migration `20261115163300` invalidates existing active facts when A1 advances, while its old six-argument fact publisher refuses writes. Legacy readers still select `status = 'active'` when `EIGHTFORGE_A2_GUARDED_SERVING_ENABLED` is off. Thus flag-off is not currently a safe shadow mode: a partial or failed A2 attempt can make an existing result disappear. Turning guarded serving on instead makes non-complete documents fail closed; evidence coverage is not yet sufficient for broad serving.

## Options

1. **Stage the write-path cutover separately (recommended).** Keep the legacy fact writer and active-fact state intact during shadow qualification. Run the existing A2 normalizer and candidate ledger diagnostically, without invalidating or inserting active facts. Place old-writer retirement, generation invalidation, and guarded-reader enablement in a separately authorized activation step with a Processing Hold, drain, and serving-instance convergence. The activation step must atomically establish that pointer, publication, generation, and reader agree. This needs a reviewed migration/application split; it is not supplied by the present corrections.
2. **Keep Gate 3 entirely undeployed until activation.** This preserves current readers but defers shadow collection in production. Disposable shadow qualification remains possible.
3. **Change legacy readers to explicit nonserving when A2 is incomplete.** This avoids silent empty results but changes production reader behavior with serving disabled, contrary to the stated flag-off preservation requirement. It is not recommended for the current Gate 3 scope.

Do not select an instance-local environment flag as the database authority switch: mixed instances could disagree about the writer contract. Do not reintroduce a second active-fact writer alongside A2. The release owner must choose and qualify a coordinated cutover before Gate 3 serving or active-fact invalidation is authorized.

Required acceptance proof for option 1: a fixture with existing active facts has the same legacy reader output before and after shadow A1/A2 work, including incomplete and failed A2 outcomes; Processing Hold still refuses unadmitted writes. That proof has not run for a staged shadow implementation.
