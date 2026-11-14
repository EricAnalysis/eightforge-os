import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * 20261109120000 re-creates 13 functions only to make their business refusals
 * non-retryable (55000 instead of 40001). Each body must stay exactly the
 * latest earlier migration's body except for those SQLSTATEs. A body copied
 * from an older lineage silently reverts a later migration: the first version
 * of this file did that to #305's region-bound assertion integrity rules.
 *
 * Compared on the function body (pg_proc.prosrc is the source between the
 * dollar quotes, kept verbatim), so header formatting cannot hide a change.
 */

const DIR = path.join(process.cwd(), 'supabase/migrations');
const REFUSAL_MIGRATION = '20261109120000_rpc_refusals_not_retryable.sql';
const FUNCTIONS = [
  'approve_customer_header_mapping',
  'begin_workflow_repository_plan_provider_call',
  'confirm_linear_projection_delivery',
  'fail_linear_projection_delivery',
  'fail_workflow_repository_plan_generation_job',
  'read_workflow_repository_plan_generation_signal_source',
  'read_workflow_repository_plan_generation_source',
  'record_fde_plan_review',
  'record_fde_plan_supplemental_document',
  'record_improvement_measurement_decision',
  'record_region_bound_human_fact_assertion',
  'succeed_workflow_repository_plan_generation_job',
  'transition_customer_header_mapping',
] as const;

const read = (file: string) => readFileSync(path.join(DIR, file), 'utf8').replace(/\r\n/g, '\n');

/** Bodies of every definition of `name` in `sql`, in order. */
function bodies(sql: string, name: string): string[] {
  const found: string[] = [];
  const header = new RegExp(`CREATE\\s+(?:OR\\s+REPLACE\\s+)?FUNCTION\\s+(?:"?public"?\\.)?"?${name}"?\\s*\\(`, 'gi');
  for (let match = header.exec(sql); match; match = header.exec(sql)) {
    const quote = /\bAS\s+(\$[A-Za-z_]*\$)/g;
    quote.lastIndex = match.index;
    const open = quote.exec(sql);
    if (!open) throw new Error(`${name}: no dollar-quoted body after offset ${match.index}`);
    const start = open.index + open[0].length;
    const end = sql.indexOf(open[1], start);
    if (end < 0) throw new Error(`${name}: unterminated body`);
    found.push(sql.slice(start, end));
    header.lastIndex = end;
  }
  return found;
}

/** Undo exactly the refusal change: 55000 back to the retryable codes it replaced. */
const refusalNeutral = (body: string) => body
  .replace(/ERRCODE\s*=\s*'(?:40001|serialization_failure|55000|object_not_in_prerequisite_state)'/gi, "ERRCODE='<refusal>'");

const earlier = readdirSync(DIR).filter((file) => file.endsWith('.sql') && file < REFUSAL_MIGRATION).sort();
const refusal = read(REFUSAL_MIGRATION);

describe('RPC refusal migration preserves each function\'s latest lineage', () => {
  it.each(FUNCTIONS)('%s is its latest earlier definition with only refusal SQLSTATEs changed', (name) => {
    const latest = earlier.flatMap((file) => bodies(read(file), name).map((body) => ({ file, body }))).at(-1);
    const [replacement, ...extra] = bodies(refusal, name);
    expect(latest, `${name} has no earlier definition`).toBeDefined();
    expect(extra).toHaveLength(0);
    expect(replacement).toBeDefined();
    expect(refusalNeutral(replacement!), `${name} differs from ${latest!.file} beyond refusal SQLSTATEs`)
      .toBe(refusalNeutral(latest!.body));
    expect(replacement).not.toMatch(/ERRCODE\s*=\s*'(?:40001|40P01|serialization_failure|deadlock_detected)'/i);
  });

  it('re-creates exactly these functions', () => {
    const names = [...refusal.matchAll(/CREATE\s+OR\s+REPLACE\s+FUNCTION\s+public\.([a-z_]+)\s*\(/gi)].map((m) => m[1]).sort();
    expect(names).toEqual([...FUNCTIONS].sort());
  });
});
