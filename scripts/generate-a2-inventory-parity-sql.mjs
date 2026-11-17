// Pipe this output to psql against a disposable database after Gate 3 migrations.
// The same payload table is used by extractionNormalizer.inventory.test.ts.
import { readFileSync } from 'node:fs';

const cases = JSON.parse(readFileSync(new URL('./fixtures/a2-inventory-parity.json', import.meta.url), 'utf8'));
const literal = (value) => `'${JSON.stringify(value).replaceAll("'", "''")}'::jsonb`;

process.stdout.write('\\set ON_ERROR_STOP 1\n');
for (const { name, payload, paths, a2_paths: a2Paths } of cases) {
  // The A2 inventory: the shared derivation minus P-D diagnostic paths.
  const expected = literal(a2Paths ?? paths);
  const source = literal(payload);
  process.stdout.write(`DO $a2_parity$ DECLARE actual jsonb; expected jsonb; BEGIN
    SELECT coalesce(jsonb_agg(path ORDER BY path::text), '[]'::jsonb) INTO actual
      FROM extraction_authority_private.a2_expected_paths(${source});
    SELECT coalesce(jsonb_agg(path ORDER BY path::text), '[]'::jsonb) INTO expected
      FROM jsonb_array_elements(${expected}) AS paths(path);
    IF actual IS DISTINCT FROM expected THEN
      RAISE EXCEPTION 'A2 inventory parity failed for ${name.replaceAll("'", "''")}: % != %', actual, expected;
    END IF;
    RAISE NOTICE 'A2 inventory parity PASS: ${name.replaceAll("'", "''")}';
  END $a2_parity$;\n`);
}
