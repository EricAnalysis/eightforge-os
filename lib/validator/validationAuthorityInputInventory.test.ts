import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * Tripwire for the authority-input fence (20261211120000).
 *
 * Covering every table name a fixed list of files queries would not prove the
 * inventory complete: a new reader module, an RPC-backed read or a read in the
 * publication-plan step would pass unseen. So this test:
 *   1. derives the Validator's read path from the import closure of its
 *      execution entry point (runProjectValidation, projectValidator.ts),
 *      following every value import, and requires every database read in it
 *      to be a fenced table or a classified one;
 *   2. refuses any .rpc() or unresolved .from() in that closure: an RPC can
 *      read tables the closure cannot see, so it must be classified first;
 *   3. pins the reads of the publication-plan step (between execution and
 *      publish) as a separate, explicitly guarded class: they are not revision
 *      inputs, and each is listed with the mechanism that fences it.
 * Fencing is per table (statement triggers), so every writer is covered
 * whatever its path: PostgREST, a SECURITY DEFINER RPC such as #332
 * record_document_fact_anchor, cascades and TRUNCATE.
 */
const ROOT = path.resolve(__dirname, '..', '..');
const EXECUTION_ENTRY = 'lib/validator/projectValidator.ts';
/** The publication-plan step: everything read after execution and before publish_validation_run. */
const PUBLICATION_PLAN_MODULES = [
  'lib/validator/persistValidationRun.ts',
  'lib/validator/persistedFindingProjection.ts',
  'lib/validator/validationPublication.ts',
] as const;
const MIGRATION = 'supabase/migrations/20261211120000_validation_authority_input_fence.sql';
const ROLLBACK = 'scripts/sql/rollback-20261211120000-validation-authority-input-fence.sql';

/** Read by the execution but not fenced by the statement triggers, with the reason. */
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

/**
 * Read by the publication-plan step. Not authority-input revision inputs: the
 * plan is rebuilt from a fresh read on every publish attempt, and each read is
 * fenced as stated. decisions and execution_items cannot be revision inputs:
 * the publication's own downstream synchronization writes them, so fencing
 * them would make every publication invalidate the next one.
 */
const PUBLICATION_PLAN_READS: Record<string, string> = {
  project_validation_findings: 'publication output; #334 per-check_key open-finding identity under FOR UPDATE, unread open findings refused (validation_publication_read_stale)',
  project_validation_evidence: 'publication output; replaced only with its finding, under the same stale-read check',
  project_validation_publications: 'publication identity: bound at mark_validation_inputs_read, refused as inputs_changed or read_stale',
  project_validation_runs: 'previous completed run id (a label); runs are database-owned',
  projects: 'organization (project-row trigger) and labels',
  decisions: 'operator clearance of resolved findings; human resolution reaches the publication through the finding row (stale read); otherwise the next validation (S2 fences decision writers)',
  execution_items: 'operator clearance of resolved findings; same guard as decisions',
  decision_feedback: 'operator clearance of resolved findings; same guard as decisions',
  invoice_line_rate_links: 'fenced authority input (project)',
};

function source(file: string): string {
  return readFileSync(path.join(ROOT, file), 'utf8');
}

function resolveImport(specifier: string, from: string): string | null {
  let base: string;
  if (specifier.startsWith('@/')) base = specifier.slice(2);
  else if (specifier.startsWith('.')) base = path.posix.join(path.posix.dirname(from), specifier);
  else return null;
  for (const candidate of [`${base}.ts`, `${base}.tsx`, `${base}/index.ts`]) {
    if (existsSync(path.join(ROOT, candidate))) return path.posix.normalize(candidate);
  }
  return null;
}

/** Every module reachable from the entry through value imports (type-only imports carry no reads). */
function importClosure(entry: string): string[] {
  const seen = new Set<string>();
  const stack = [entry];
  while (stack.length > 0) {
    const file = stack.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    const text = source(file);
    for (const match of text.matchAll(/^\s*(?:import|export)\s+(?!type\b)[^;]*?from\s+'([^']+)'/gm)) {
      const resolved = resolveImport(match[1]!, file);
      if (resolved && !seen.has(resolved)) stack.push(resolved);
    }
    for (const match of text.matchAll(/\bimport\(\s*'([^']+)'\s*\)/g)) {
      const resolved = resolveImport(match[1]!, file);
      if (resolved && !seen.has(resolved)) stack.push(resolved);
    }
  }
  return [...seen].sort();
}

type Reads = { tables: Set<string>; rpcs: Set<string>; readers: Set<string> };

function databaseReads(files: readonly string[]): Reads {
  const reads: Reads = { tables: new Set(), rpcs: new Set(), readers: new Set() };
  for (const file of files) {
    const text = source(file);
    const before = reads.tables.size + reads.rpcs.size;
    for (const match of text.matchAll(/\.from\(\s*'([a-z_]+)'\s*\)/g)) reads.tables.add(match[1]!);
    for (const match of text.matchAll(/\.rpc\(\s*'([a-z_]+)'/g)) reads.rpcs.add(match[1]!);
    // Indirect table names: constants and the structured-row union.
    if (/\.from\(\s*HUMAN_FACT_ASSERTIONS_TABLE\s*\)/.test(text)) reads.tables.add('human_fact_assertions');
    const structured = /type StructuredTable\s*=([^;]+);/.exec(text);
    if (structured) for (const match of structured[1]!.matchAll(/'([a-z_]+)'/g)) reads.tables.add(match[1]!);
    // A table or function named by anything but a literal must be classified.
    // Capitalized receivers (Array.from, Buffer.from) are not database clients.
    for (const match of text.matchAll(/([A-Za-z_$][\w$]*)?\s*\??\.(from|rpc)\(\s*([^'\s)][^,)]*)/g)) {
      const receiver = match[1] ?? '';
      const name = match[3]!.trim();
      if (/^[A-Z]/.test(receiver)) continue;
      if (match[2] === 'from' && (name === 'HUMAN_FACT_ASSERTIONS_TABLE' || name === 'table')) continue;
      throw new Error(`${file}: unresolved database reference .${match[2]}(${name}); classify it in this test`);
    }
    if (reads.tables.size + reads.rpcs.size > before) reads.readers.add(file);
  }
  return reads;
}

function fencedTables(text: string): Map<string, string> {
  const fenced = new Map<string, string>();
  for (const match of text.matchAll(/\('([a-z_]+)', '(project|documents|document|source_document|project_document)'\)/g)) {
    fenced.set(match[1]!, match[2]!);
  }
  return fenced;
}

describe('Validator authority-input inventory (20261211120000)', () => {
  const closure = importClosure(EXECUTION_ENTRY);
  const execution = databaseReads(closure);

  it('derives the read path from the execution import closure, not a fixed file list', () => {
    expect(closure.length).toBeGreaterThan(50);
    expect([...execution.readers].sort()).toEqual([
      'lib/contracts/contractUploadGuidance.ts',
      'lib/server/documentPrecedence.ts',
      'lib/server/loadInvoiceFactOverrides.ts',
      'lib/server/regionBoundHumanAssertions.ts',
      'lib/server/transactionDataPersistence.ts',
      'lib/validator/projectValidator.ts',
    ]);
  });

  it('has no RPC-backed read in the execution: an RPC must be classified before it can read inputs', () => {
    expect([...execution.rpcs]).toEqual([]);
  });

  it('fences exactly the tables the execution reads, less the classified ones', () => {
    const read = [...execution.tables].filter((table) => !(table in CLASSIFIED)).sort();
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

  it('classifies every publication-plan read with the mechanism that fences it', () => {
    const plan = databaseReads(PUBLICATION_PLAN_MODULES);
    expect([...plan.tables].sort()).toEqual(Object.keys(PUBLICATION_PLAN_READS).sort());
    // The plan's RPCs are the publication boundary itself, not reads of inputs.
    expect([...plan.rpcs].sort()).toEqual([
      'check_validation_downstream_claim',
      'claim_validation_downstream',
      'mark_validation_inputs_read',
      'publish_validation_run',
      'record_validation_downstream_outcome',
    ]);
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
      'decision_feedback',
      'execution_items',
      'workflow_tasks',
    ]) {
      expect(fenced.has(output)).toBe(false);
    }
    // The project-row trigger fires on inputs only, never on the published state.
    expect(source(MIGRATION)).toMatch(/AFTER UPDATE OF validation_phase, organization_id ON public\.projects/);
  });
});
