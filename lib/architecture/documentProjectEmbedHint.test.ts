import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

// V1 A–D rendered verification (R-7): spreadsheet_project_contributions
// (PRIMARY KEY organization_id, project_id, document_id; FKs to documents and
// projects; migration 20261110220125) gives PostgREST a second, many-to-many
// path between documents and projects. An unhinted `projects(...)` embed in a
// documents query then fails with PGRST201, and the document page could not
// load. Every such embed must name the direct foreign key.
const ROOTS = ['app', 'components', 'lib'];
const SKIP = /\.test\.tsx?$|node_modules/;

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (SKIP.test(path)) return [];
    if (statSync(path).isDirectory()) return files(path);
    return /\.(ts|tsx)$/.test(path) ? [path] : [];
  });
}

describe('documents → projects embeds name the direct foreign key', () => {
  it('no documents select embeds projects without !documents_project_id_fkey', () => {
    const offenders: string[] = [];
    for (const file of ROOTS.flatMap(files)) {
      const text = readFileSync(file, 'utf8');
      if (!/from\(['"]documents['"]\)|DOCUMENT_[A-Z_]*SELECT|documents\?select/.test(text)) continue;
      for (const match of text.matchAll(/[\s,'"`]projects\(/g)) {
        offenders.push(`${relative(process.cwd(), file).replaceAll('\\', '/')}@${match.index}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it('the hinted embeds are present where the document page and detail API read the project', () => {
    for (const file of ['app/api/documents/[id]/route.ts', 'app/platform/documents/page.tsx', 'lib/server/intelligencePersistence.ts']) {
      expect(readFileSync(file, 'utf8')).toContain('projects!documents_project_id_fkey(');
    }
  });
});
