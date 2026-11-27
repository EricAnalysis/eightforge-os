// Runs the real evidence_v1 producer and normalization-candidate builder from
// the implementation worktree over each case's page text.
import { readFileSync, writeFileSync } from 'node:fs';
import { buildEvidenceV1 } from '../../eightforge-os-case-a-clauses/lib/server/documentEvidencePipelineV1';
import { buildNormalizationCandidates } from '../../eightforge-os-case-a-clauses/lib/server/sourceBoundNormalizationPublication';

const dir = 'C:/Dev/eightforge-case-a-clauses-evidence/gen';
const cases = JSON.parse(readFileSync(dir + '/case-a-cases.json', 'utf8')) as [string, number, string, string][];
const out: Record<string, { evidence: unknown; candidates: unknown }> = {};
for (const [name, , page1, page2] of cases) {
  const pages = [page1, page2].filter((text, i) => i === 0 || text !== '');
  const evidence = buildEvidenceV1({
    documentTypeHint: 'contract',
    pageText: pages.map((text, i) => ({
      page_number: i + 1, text, source_method: 'pdf_text', physical_page_mapping_origin: 'extractor_page',
    })),
  });
  const candidates = buildNormalizationCandidates({
    documentId: '00000000-0000-4000-8000-000000000001', organizationId: '00000000-0000-4000-8000-000000000002',
    sourceArtifactId: null, payload: { extraction: { evidence_v1: evidence } },
  });
  out[name] = { evidence, candidates };
  const fields = (evidence as { structured_fields?: Record<string, unknown> }).structured_fields ?? {};
  console.log(JSON.stringify({ name, nte: fields.nte_amount }));
}
writeFileSync(dir + '/case-a-producer.json', JSON.stringify(out), 'utf8');
