import path from 'path';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    // Architecture tests walk the whole tree and exceed vitest's 5 s default under a
    // parallel full-suite run; explicit per-test timeouts still take precedence.
    testTimeout: 30_000,
    hookTimeout: 30_000,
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
