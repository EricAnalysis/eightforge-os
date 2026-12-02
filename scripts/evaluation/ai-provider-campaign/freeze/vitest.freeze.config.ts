import path from 'path';
import { defineConfig } from 'vitest/config';

const root = path.resolve(__dirname, '../../../..');

export default defineConfig({
  root,
  test: {
    environment: 'node',
    include: ['scripts/evaluation/ai-provider-campaign/freeze/*.postgrest.test.ts'],
  },
  resolve: { alias: { '@': root } },
});
