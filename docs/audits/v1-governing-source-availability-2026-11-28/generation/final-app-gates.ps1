$ErrorActionPreference = 'Continue'
$env:CI='1'
$env:NODE_OPTIONS='--max-old-space-size=8192'
$env:NEXT_TELEMETRY_DISABLED='1'
$env:EIGHTFORGE_A2_GUARDED_SERVING_ENABLED='false'
$corpus='C:/Users/ADMS Thompson/Desktop/EightForgeTrainingDocsV1'
$out='C:/Dev/eightforge-availability-evidence/app'
function Mark($gate, $code) { "$gate exit=$code" | Add-Content "$out/application-status.txt"; Write-Output "$gate exit=$code" }
$env:NEXT_PUBLIC_SUPABASE_URL='http://127.0.0.1:1'
$env:NEXT_PUBLIC_SUPABASE_ANON_KEY='disposable-build-placeholder'
& npm.cmd run build *> "$out/build.log"
Mark 'build' $LASTEXITCODE
Remove-Item Env:NEXT_PUBLIC_SUPABASE_URL,Env:NEXT_PUBLIC_SUPABASE_ANON_KEY -ErrorAction SilentlyContinue
& node node_modules/vitest/vitest.mjs run --maxWorkers=1 --testTimeout=180000 lib/validator lib/canonical lib/ask lib/extraction/money lib/server/documentEvidencePipelineV1.test.ts lib/server/guardedA2FactRead.test.ts lib/server/governedScopedFactRead.postgrest.test.ts lib/projectFacts lib/projectOverview lib/validationSummaryEvidence.acceptance.test.ts lib/documentPrecedence.test.ts lib/documentPrecedenceAvailability.test.ts lib/server/contractCeilingFreshness.test.ts lib/server/contractCeilingPresentation lib/server/documentPrecedence lib/server/ai/projectAskRoute.test.ts lib/server/ai/projectAskGuidanceRoute.test.ts lib/architecture/projectIntelligenceBoundaries.test.ts lib/architecture/forgewingAuthorityWriterBoundaries.test.ts *> "$out/focused-vitest.log"
Mark 'focused' $LASTEXITCODE
$env:NEENAH_CORPUS_ROOT="$corpus/Neenah"
& node node_modules/vitest/vitest.mjs run --maxWorkers=1 --testTimeout=180000 lib/extraction/email *> "$out/neenah-eml.log"
Mark 'neenah eml' $LASTEXITCODE
Remove-Item Env:NEENAH_CORPUS_ROOT
$env:GOLDEN_COMPLETE_EXPORT_ROOT=$corpus
& node node_modules/vite-node/vite-node.mjs --config vitest.config.ts scripts/evaluation/golden/qualify-golden-complete-export.ts "$out/golden-export.json" *> "$out/golden-export.log"
Mark 'golden export' $LASTEXITCODE
$env:GOLDEN_CORPUS_ROOT="$corpus/Golden Project-Williamson"
$env:RUN_GOLDEN_REAL_FIXTURE_TESTS='1'
& node node_modules/vitest/vitest.mjs run --maxWorkers=1 --testTimeout=1800000 lib/evaluation/canonicalPricingRealFixtureParity.test.ts lib/evaluation/canonicalGoldenFullChainRealFixtureParity.test.ts *> "$out/golden-pricing-pinned.log"
Mark 'golden pricing and pinned' $LASTEXITCODE
Remove-Item Env:GOLDEN_CORPUS_ROOT,Env:GOLDEN_COMPLETE_EXPORT_ROOT,Env:RUN_GOLDEN_REAL_FIXTURE_TESTS
& node node_modules/vitest/vitest.mjs run --maxWorkers=2 --testTimeout=180000 *> "$out/full-vitest.log"
Mark 'full vitest' $LASTEXITCODE
