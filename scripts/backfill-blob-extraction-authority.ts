import { createClient } from '@supabase/supabase-js';

import {
  runBlobAuthorityBackfill,
  type BlobAuthorityBackfillCandidate,
} from '@/lib/extraction/persistence/blobAuthorityBackfill';

async function main(): Promise<void> {
  if (process.argv.slice(2).join(' ') !== '--isolated') {
    throw new Error('This backfill is restricted to an explicit disposable --isolated run.');
  }
  const url = process.env.A1_DISPOSABLE_SUPABASE_URL;
  const key = process.env.A1_DISPOSABLE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error('Disposable PostgREST URL and service-role key are required.');
  const host = new URL(url).hostname;
  if (!['localhost', '127.0.0.1', '::1', '[::1]'].includes(host)) {
    throw new Error('A1 backfill refuses a non-loopback database endpoint.');
  }
  // A disposable PostgREST container serves at /; supabase-js appends /rest/v1.
  const restFetch: typeof fetch = (input, init) =>
    fetch(String(input).replace('/rest/v1', ''), init);
  const admin = createClient(url, key, {
    auth: { persistSession: false }, global: { fetch: restFetch },
  });
  const report = await runBlobAuthorityBackfill({
    async listDocuments(afterId, limit) {
      let query = admin.from('documents').select('id, organization_id')
        .order('id', { ascending: true }).limit(limit);
      if (afterId) query = query.gt('id', afterId);
      const { data, error } = await query;
      if (error) throw new Error(`A1 document read failed: ${error.code ?? error.message}`);
      return (data ?? []).map(row => ({ id: String(row.id), organizationId: String(row.organization_id) }));
    },
    async listCandidates(document, offset, limit) {
      const { data, error } = await admin.from('document_extractions')
        .select('id, created_at, data')
        .eq('document_id', document.id)
        .eq('organization_id', document.organizationId)
        .is('field_key', null)
        .order('created_at', { ascending: false })
        .order('id', { ascending: false })
        .range(offset, offset + limit - 1);
      if (error) throw new Error(`A1 candidate read failed: ${error.code ?? error.message}`);
      return (data ?? []) as BlobAuthorityBackfillCandidate[];
    },
    async publish({ document, orderedCandidateIds, preferredExtractionId }) {
      const { data, error } = await admin.rpc('backfill_blob_extraction_authority', {
        p_document_id: document.id,
        p_organization_id: document.organizationId,
        p_expected_candidate_ids: orderedCandidateIds,
        p_preferred_extraction_id: preferredExtractionId,
      });
      if (error) throw new Error(`A1 authority backfill rejected: ${error.code ?? error.message}`);
      const result = Array.isArray(data) ? data[0] : data;
      if (!result || typeof result.changed !== 'boolean') {
        throw new Error('A1 authority backfill returned an invalid result.');
      }
      return { changed: result.changed };
    },
  });
  process.stdout.write(`${JSON.stringify(report)}\n`);
}

void main().catch(error => {
  process.stderr.write(`${error instanceof Error ? error.message : 'A1 backfill failed.'}\n`);
  process.exitCode = 1;
});
