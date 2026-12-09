import path from 'path';
import { defineConfig } from 'vitest/config';

// Guard the entrypoints and Phase 17 imports without editing byte-pinned sources.
const frozenEvaluation = /^(?:scripts\/evaluation\/(?:phase17\/runPhase17[^/]+Evaluation|b461\/runQualification(?:V[234])?|b46\/runValueReadingBenchmark)|lib\/evaluation\/forgewing\/phase17\/phase17[^/]*Run)\.ts$/;

export default defineConfig({
  plugins: [{
    name: 'eightforge-frozen-evaluation-credentials',
    enforce: 'pre',
    load(id) {
      const file = path.relative(__dirname, id.split('?', 1)[0]).split(path.sep).join('/');
      if (frozenEvaluation.test(file) && process.env.SUPABASE_SECRET_KEY?.trim()) {
        throw new Error('Frozen evaluation refuses SUPABASE_SECRET_KEY in the environment.');
      }
    },
  }],
  test: {
    environment: 'node',
    include: [
      'lib/**/*.test.ts',
      'lib/**/*.test.tsx',
      'components/**/*.test.tsx',
      'tests/projectRerunAndDedupe.test.ts',
      'tests/pipelineCrossDocumentGrounding.test.ts',
      'tests/contractValidation.test.ts',
      'tests/blobExtractionSelection.test.ts',
    ],
    exclude: ['node_modules', '.next', 'e2e'],
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, '.'),
    },
  },
});
