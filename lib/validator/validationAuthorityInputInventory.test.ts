import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * Tripwire for the authority-input fence (20261211120000): every table the
 * Validator's read path queries is either fenced (a write to it bumps the
 * project's authority_input_revision) or explicitly classified here. Adding a
 * read of a new table to these modules fails this test until the table is
 * fenced by a migration or classified with a reason.
 *
 * The read path is loadValidatorSourceReads (lib/validator/projectValidator.ts)
 * and the server readers it calls.
 */
const ROOT = path.resolve(__dirname, '..', '..');
const READ_PATH = [
  'lib/validator/projectValidator.ts',
  'lib/server/loadInvoiceFactOverrides.ts',
  'lib/server/documentPrecedence.ts',
  'lib/server/transactionDataPersistence.ts',
  'lib/contracts/contractUploadGuidance.ts',
  'lib/server/regionBoundHumanAssertions.ts',
] as const;
const MIGRATION = 'supabase/migrations/20261211120000_validation_authority_input_fence.sql';
const ROLLBACK = 'scripts/sql/rollback-20261211120000-validation-authority-input-fence.sql';

/** Read but not fenced by the statement triggers, with the reason. */
const CLASSIFIED: Record<string, string> = {
  // validation_phase and organization_id are fenced by the project-row
  // trigger; validation_summary_json is a publication output read back as an
  // input, fenced by publication identity; name and code are labels.
  projects: 'project-row trigger and publication identity',
  // Read through loadStructuredRows, which tolerates their absence: neither
  // table exists on main. S1 cannot fence a table that does not exist.
  mobile_tickets: 'absent on main',
  load_tickets: 'absent on main',
};

function source(file: string): string {
  return readFileSync(path.join(ROOT, file), 'utf8');
}

function tablesRead(): Set<string> {
  const tables = new Set<string>();
  for (const file of READ_PATH) {
    const text = source(file);
    for (const match of text.matchAll(/\.from\(\s*'([a-z_]+)'\s*\)/g)) tables.add(match[1]!);
    // Indirect table names: constants and the structured-row union.
    if (/\.from\(\s*HUMAN_FACT_ASSERTIONS_TABLE\s*\)/.test(text)) tables.add('human_fact_assertions');
    const structured = /type StructuredTable\s*=([^;]+);/.exec(text);
    if (structured) for (const match of structured[1]!.matchAll(/'([a-z_]+)'/g)) tables.add(match[1]!);
    for (const match of text.matchAll(/\.from\(\s*([A-Za-z_]+)\s*\)/g)) {
      const name = match[1]!;
      if (name !== 'HUMAN_FACT_ASSERTIONS_TABLE' && name !== 'table') {
        throw new Error(`${file}: unresolved table reference .from(${name}); classify it in this test`);
      }
    }
  }
  return tables;
}

function fencedTables(text: string): Map<string, string> {
  const fenced = new Map<string, string>();
  for (const match of text.matchAll(/\('([a-z_]+)', '(project|documents|document|source_document|project_document)'\)/g)) {
    fenced.set(match[1]!, match[2]!);
  }
  return fenced;
}

describe('Validator authority-input inventory (20261211120000)', () => {
  it('fences exactly the tables the Validator read path queries, less the classified ones', () => {
    const read = [...tablesRead()].filter((table) => !(table in CLASSIFIED)).sort();
    const fenced = [...fencedTables(source(MIGRATION)).keys()].sort();
    expect(fenced).toEqual(read);
    expect(fenced).toHaveLength(13);
  });

  it('maps each fenced table to the projects it belongs to', () => {
    expect(Object.fromEntries(fencedTables(source(MIGRATION)))).toEqual({
      documents: 'documents',
      document_relationships: 'project',
      invoice_line_rate_links: 'project',
      project_validation_rule_state: 'project',
      contract_upload_guidance: 'project_document',
      transaction_data_datasets: 'project_document',
      transaction_data_rows: 'project_document',
      document_extractions: 'document',
      document_fact_overrides: 'document',
      document_fact_reviews: 'document',
      document_fact_anchors: 'document',
      extraction_source_artifacts: 'source_document',
      human_fact_assertions: 'source_document',
    });
  });

  it('classifies absent tables only while no migration creates them', () => {
    const directory = path.join(ROOT, 'supabase/migrations');
    const created = readdirSync(directory)
      .filter((file) => file.endsWith('.sql'))
      .flatMap((file) => [...readFileSync(path.join(directory, file), 'utf8')
        .matchAll(/CREATE TABLE(?: IF NOT EXISTS)?\s+(?:public\.)?([a-z_]+)/gi)].map((match) => match[1]!.toLowerCase()));
    for (const [table, reason] of Object.entries(CLASSIFIED)) {
      if (reason === 'absent on main') expect(created).not.toContain(table);
    }
  });

  it('the rollback removes the fence from every fenced table', () => {
    const rollback = source(ROLLBACK);
    for (const table of fencedTables(source(MIGRATION)).keys()) {
      expect(rollback).toContain(`'${table}'`);
    }
  });

  it('never fences a publication output (no self-invalidation)', () => {
    const fenced = fencedTables(source(MIGRATION));
    for (const output of [
      'project_validation_runs',
      'project_validation_findings',
      'project_validation_evidence',
      'project_validation_publications',
      'project_validation_publication_changes',
      'activity_events',
      'decisions',
      'execution_items',
      'workflow_tasks',
    ]) {
      expect(fenced.has(output)).toBe(false);
    }
    // The project-row trigger fires on inputs only, never on the published state.
    expect(source(MIGRATION)).toMatch(/AFTER UPDATE OF validation_phase, organization_id ON public\.projects/);
  });
});
