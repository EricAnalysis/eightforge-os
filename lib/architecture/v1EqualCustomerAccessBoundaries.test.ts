import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * V1 user access policy (owner decision, 2026-12-03): every authenticated
 * member of an organization has the same customer-facing access within that
 * organization and its projects. There is no owner/admin tier, so no
 * customer-facing code path, UI or SQL writer may gate on the stored
 * organization role. Internal platform boundaries (platform owner, service
 * role, worker and cron tokens) are separate and are not organization roles.
 */
const ROOT = process.cwd();
const SOURCE_DIRS = ['app', 'lib', 'components'];
const ROLE_GATES: readonly RegExp[] = [
  /hasProjectAdminRole|requireProjectAdminRole|PROJECT_ADMIN_ROLES/,
  /organization_owner_or_admin/,
  /\brole\s*(===|!==)\s*['"](owner|admin)['"]/,
  /\[\s*['"]owner['"]\s*,\s*['"]admin['"]\s*\]/,
];
const SQL_ROLE_GATE = /role\)?\)?\s*IN\s*\(\s*'owner'\s*,\s*'admin'\s*\)|role\s*=\s*'(owner|admin)'/i;

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(path.join(ROOT, dir))) {
    const rel = path.join(dir, entry);
    if (statSync(path.join(ROOT, rel)).isDirectory()) out.push(...sourceFiles(rel));
    else if (/\.(ts|tsx)$/.test(entry) && !/\.test\.tsx?$/.test(entry)) out.push(rel);
  }
  return out;
}

/** The definition each function has after every migration has run, in order. */
function finalFunctionDefinitions(): Map<string, { file: string; text: string }> {
  const dir = path.join(ROOT, 'supabase/migrations');
  const finals = new Map<string, { file: string; text: string }>();
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) {
    const sql = readFileSync(path.join(dir, file), 'utf8');
    const header = /CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+([\w.]+)\s*\(/gi;
    for (let m = header.exec(sql); m; m = header.exec(sql)) {
      const tag = /AS\s+(\$[A-Za-z_]*\$)/.exec(sql.slice(m.index));
      if (!tag) continue;
      const bodyStart = m.index + tag.index + tag[0].length;
      const bodyEnd = sql.indexOf(tag[1], bodyStart);
      if (bodyEnd < 0) continue;
      finals.set(m[1].toLowerCase(), { file, text: sql.slice(m.index, bodyEnd) });
    }
  }
  return finals;
}

describe('V1 equal customer access', () => {
  it('no customer-facing source gates on an owner/admin organization role', () => {
    const offenders: string[] = [];
    for (const file of SOURCE_DIRS.flatMap(sourceFiles)) {
      const text = readFileSync(path.join(ROOT, file), 'utf8');
      for (const gate of ROLE_GATES) if (gate.test(text)) offenders.push(`${file} ${gate}`);
    }
    expect(offenders).toEqual([]);
  });

  it('no current SQL function definition gates on an owner/admin organization role', () => {
    const finals = finalFunctionDefinitions();
    for (const name of ['public.submit_operator_improvement_request', 'public.approve_operator_improvement_disclosure',
      'public.replace_operator_improvement_disclosure', 'public.approve_customer_header_mapping',
      'public.transition_customer_header_mapping', 'spreadsheet_authority_private.operator_actor']) {
      expect(finals.get(name)?.file, name).toBe('20261203230000_v1_equal_customer_access.sql');
    }
    const offenders = [...finals].filter(([, d]) => SQL_ROLE_GATE.test(d.text)).map(([name, d]) => `${name} (${d.file})`);
    expect(offenders).toEqual([]);
  });

  it('keeps organization membership, not role, as the SQL actor check', () => {
    const finals = finalFunctionDefinitions();
    expect(finals.get('spreadsheet_authority_private.operator_actor')!.text)
      .toMatch(/p\.organization_id IS NOT NULL FOR SHARE\) THEN\s+RAISE EXCEPTION 'organization member required' USING ERRCODE = '42501'/);
    for (const name of ['public.submit_operator_improvement_request', 'public.approve_operator_improvement_disclosure',
      'public.replace_operator_improvement_disclosure']) {
      expect(finals.get(name)!.text, name).toContain('AND u.organization_id = p_organization_id)');
    }
    for (const name of ['public.approve_customer_header_mapping', 'public.transition_customer_header_mapping']) {
      expect(finals.get(name)!.text, name).toContain('WHERE id=p_actor_id AND organization_id=p_organization_id FOR SHARE');
    }
  });
});
