import assert from 'node:assert/strict';
import { describe, it, vi } from 'vitest';
import { resolveCanonicalProjectTruthSections } from '@/lib/projectFacts';

vi.mock('@/lib/server/supabaseAdmin', () => ({ getSupabaseAdmin: () => null }));
import { generateAndPersistCanonicalIntelligence } from '@/lib/server/intelligencePersistence';

const sourceA = { sourceArtifactId: 'artifact-a', sourceSha256: 'a'.repeat(64) };
const sourceB = { sourceArtifactId: 'artifact-b', sourceSha256: 'b'.repeat(64) };
const document = {
  id: 'contract', title: 'Executed agreement', name: 'agreement.pdf', project_id: null,
  document_type: 'contract', document_subtype: 'base_contract', created_at: '2025-02-01T00:00:00Z',
  authority_status: 'active',
};

function extraction(amount: string, date: string, dateText: string) {
  const text = `EXECUTED SERVICES AGREEMENT\nThis agreement is effective ${dateText}. The not-to-exceed amount is $${amount}.`;
  return {
    fields: { detected_document_type: 'contract', typed_fields: { schema_type: 'contract', effective_date: date,
      nte_amount: Number(amount.replaceAll(',', '')) } },
    extraction: { text_preview: text, evidence_v1: { page_text: [{ page_number: 1, text, source_method: 'pdf_text' }] } },
  };
}
const payloadA = extraction('58,800', '2025-02-01', 'February 1, 2025');
const payloadB = extraction('61,700', '2026-03-02', 'March 2, 2026');

function persistenceFixture(options: { replace?: boolean; manual?: boolean; shadow?: boolean; sameBytes?: boolean } = {}) {
  const replacement = options.sameBytes ? { ...sourceB, sourceSha256: sourceA.sourceSha256 } : sourceB;
  let source = options.replace ? sourceA : replacement;
  const previousTrace: Record<string, unknown> = {
    source_identity: { version: 'trace_source_identity_v1', source_sha256: sourceA.sourceSha256 },
    facts: { nte_amount: 58800 },
  };
  let trace = previousTrace;
  let fixtureId = 0;
  const traceWrites: unknown[] = [];
  const admin = {
    rpc: async (name: string) => ({ data: name === 'read_canonical_authority_mode' ? 'shadow' : null, error: null }),
    from(table: string) {
      let selection = '';
      let action = 'read';
      let update: Record<string, unknown> = {};
      const conditions = new Map<string, unknown>();
      const respond = () => {
        const result = (data: unknown) => ({ data, error: null });
        if (table === 'documents' && action === 'read') {
          const snapshot = { ...document, current_source_sha256: source.sourceSha256 };
          if (options.replace) source = replacement;
          return result(snapshot);
        }
        if (table === 'documents' && action === 'update') {
          traceWrites.push(Object.fromEntries(conditions));
          if ((conditions.has('current_source_sha256') && conditions.get('current_source_sha256') !== source.sourceSha256)
            || (conditions.has('current_source_artifact_id') && conditions.get('current_source_artifact_id') !== source.sourceArtifactId)) {
            return result(null);
          }
          trace = update.intelligence_trace as Record<string, unknown>;
          return result({ id: document.id });
        }
        // The live development blob deliberately contains A. A manual
        // evaluation must analyze the immutable B payload it can actually bind.
        if (options.manual && table === 'document_extractions' && selection === 'id, data') {
          return result([{ id: 'extraction-b', data: payloadA }]);
        }
        if (table === 'document_extraction_publications') return result(options.shadow ? null : {
          preferred_payload_snapshot: payloadB, source_artifact_id: sourceB.sourceArtifactId, source_sha256: sourceB.sourceSha256,
        });
        if (table === 'document_extraction_shadow_writes') return result({ data: payloadB, source_artifact_id: sourceB.sourceArtifactId });
        if (table === 'extraction_source_artifacts') return result({ source_sha256: sourceB.sourceSha256 });
        return result(action === 'insert' ? { id: `fixture-${++fixtureId}` } : []);
      };
      const query = {
        select(fields: string) { selection = fields; return query; },
        insert() { action = 'insert'; return query; },
        update(values: Record<string, unknown>) { action = 'update'; update = values; return query; },
        delete() { return query; },
        eq(key: string, value: unknown) { conditions.set(key, value); return query; },
        is() { return query; }, not() { return query; }, contains() { return query; }, in() { return query; },
        order() { return query; }, limit() { return query; },
        maybeSingle: async () => respond(), single: async () => respond(),
        then: <T>(resolve: (value: ReturnType<typeof respond>) => T) => Promise.resolve(respond()).then(resolve),
      };
      return query;
    },
  };
  return { admin, traceWrites, previousTrace, readTrace: () => trace };
}

function contractTruth(trace: Record<string, unknown>) {
  return resolveCanonicalProjectTruthSections({
    documents: [{ ...document, current_source_sha256: sourceB.sourceSha256, intelligence_trace: trace }],
    documentRelationships: [], servingMode: 'legacy',
  }).find((section) => section.key === 'contract')?.rows;
}

describe('intelligence trace binds the extraction actually analyzed', () => {
  it('keeps the old trace as history when B becomes current during an A run', async () => {
    const fixture = persistenceFixture({ replace: true });
    const result = await generateAndPersistCanonicalIntelligence({
      admin: fixture.admin as never, documentId: document.id, organizationId: 'fixture-org',
      extractionData: payloadA, extractionSource: sourceA, providerWorkAllowed: false,
    });
    assert.equal(result.execution_trace_persisted, false);
    assert.match(result.canonical_persistence_error ?? '', /no longer current/);
    assert.equal(fixture.readTrace(), fixture.previousTrace);
    assert.deepEqual(fixture.traceWrites, [{
      id: document.id, organization_id: 'fixture-org', current_source_sha256: sourceA.sourceSha256,
      current_source_artifact_id: sourceA.sourceArtifactId,
    }]);
    assert.doesNotMatch(JSON.stringify(contractTruth(fixture.readTrace())), /58,800|Feb 1, 2025/);
  });

  it('a same-byte artifact replacement fences the old producer even when the SHA matches', async () => {
    const stale = persistenceFixture({ replace: true, sameBytes: true });
    const replacement = { ...sourceB, sourceSha256: sourceA.sourceSha256 };

    const oldResult = await generateAndPersistCanonicalIntelligence({
      admin: stale.admin as never, documentId: document.id, organizationId: 'fixture-org',
      extractionData: payloadA, extractionSource: sourceA, providerWorkAllowed: false,
    });
    assert.equal(oldResult.execution_trace_persisted, false);
    assert.equal(stale.readTrace(), stale.previousTrace);

    const current = persistenceFixture({ sameBytes: true });
    const accepted = await generateAndPersistCanonicalIntelligence({
      admin: current.admin as never, documentId: document.id, organizationId: 'fixture-org',
      extractionData: payloadA, extractionSource: replacement, providerWorkAllowed: false,
    });
    assert.equal(accepted.execution_trace_persisted, true, accepted.canonical_persistence_error ?? '');
    assert.notEqual(current.readTrace(), current.previousTrace);
  });

  it('holds explicit extraction input without verified source evidence', async () => {
    const fixture = persistenceFixture();
    const result = await generateAndPersistCanonicalIntelligence({
      admin: fixture.admin as never, documentId: document.id, organizationId: 'fixture-org',
      extractionData: payloadA, providerWorkAllowed: false,
    });
    assert.equal(result.execution_trace_persisted, false);
    assert.equal(fixture.traceWrites.length, 0);
    assert.equal(fixture.readTrace(), fixture.previousTrace);
  });

  it.each(['explicit', 'publication', 'shadow'] as const)('serves fresh B from %s evidence', async (path) => {
    const fixture = persistenceFixture({ manual: path !== 'explicit', shadow: path === 'shadow' });
    const result = await generateAndPersistCanonicalIntelligence({
      admin: fixture.admin as never, documentId: document.id, organizationId: 'fixture-org',
      ...(path === 'explicit' ? { extractionData: payloadB, extractionSource: sourceB } : {}),
      providerWorkAllowed: false,
    });
    assert.equal(result.execution_trace_persisted, true, result.canonical_persistence_error ?? '');
    assert.deepEqual(fixture.readTrace().source_identity, { version: 'trace_source_identity_v2', source_sha256: sourceB.sourceSha256 });
    assert.match(JSON.stringify(contractTruth(fixture.readTrace())), /61,700/);
    assert.match(JSON.stringify(contractTruth(fixture.readTrace())), /Mar 2, 2026/);
  });
});
