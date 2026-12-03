import { execFileSync } from 'node:child_process';
import { createHmac, randomUUID } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';

import { publishNewBlobExtraction } from '@/lib/server/blobExtractionPublication';
import {
  readPublishedExtractionAuthority,
  type PublishedExtractionAuthorityReadClient,
} from '@/lib/server/publishedExtractionAuthorityRead';

const container = process.env.A1_PSQL_CONTAINER;
const database = process.env.A1_PSQL_DATABASE ?? 'postgres';
const restUrl = process.env.A1_POSTGREST_URL;
const jwtSecret = process.env.A1_JWT_SECRET;
if (process.env.A1_DISPOSABLE_DB !== '1'
  || !container || !/^a1-authority-db(?:-[a-z0-9]+)?$/.test(container)
  || !/^(postgres|a1_full_replay[0-9]*|a1_cumulative)$/.test(database)
  || !restUrl || !['localhost', '127.0.0.1', '::1', '[::1]'].includes(new URL(restUrl).hostname)
  || !jwtSecret) {
  throw new Error('A1 disposable PostgREST, container, and JWT settings are required.');
}

function token(role: 'service_role' | 'authenticated'): string {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(JSON.stringify({ role, exp: Math.floor(Date.now() / 1000) + 3600 }))
    .toString('base64url');
  const body = `${header}.${payload}`;
  const signature = createHmac('sha256', jwtSecret!).update(body).digest('base64url');
  return `${body}.${signature}`;
}

function sql(statement: string): void {
  execFileSync('docker', ['exec', '-i', container!, 'psql', '-X', '-q', '-v', 'ON_ERROR_STOP=1',
    '-U', 'postgres', '-d', database], { input: statement, stdio: ['pipe', 'pipe', 'pipe'] });
}

// supabase-js targets /rest/v1; the disposable PostgREST container serves at /.
const restFetch: typeof fetch = (input, init) => {
  const url = String(input).replace('/rest/v1', '');
  return fetch(url, init);
};

async function main(): Promise<void> {
  const org = randomUUID();
  const doc = randomUUID();
  const empty = randomUUID();
  const sourceId = randomUUID();
  const emptySourceId = randomUUID();
  let seeded = false;
  try {
    sql(`INSERT INTO public.organizations(id,name) VALUES ('${org}','A1 REST fixture');
      INSERT INTO public.documents(id,organization_id,name,storage_path) VALUES
      ('${doc}','${org}','A1 REST document','a1/rest'),
      ('${empty}','${org}','A1 REST empty','a1/empty');
      INSERT INTO public.extraction_source_artifacts(
        id,organization_id,source_document_id,source_sha256,storage_object_version,
        media_type_sniffed,byte_length,storage_bucket,storage_path) VALUES
      ('${sourceId}','${org}','${doc}','${'a'.repeat(64)}','fixture-version-1',
       'application/pdf',1,'documents','a1/rest'),
      ('${emptySourceId}','${org}','${empty}','${'a'.repeat(64)}','fixture-version-1',
       'application/pdf',1,'documents','a1/empty');
      NOTIFY pgrst, 'reload schema';`);
    seeded = true;
    const admin = createClient(restUrl!, token('service_role'), {
      auth: { persistSession: false }, global: { fetch: restFetch },
    });
    const browser = createClient(restUrl!, token('authenticated'), {
      auth: { persistSession: false }, global: { fetch: restFetch },
    });
    const readAdmin = admin as unknown as PublishedExtractionAuthorityReadClient;
    const publishFixture = (documentId: string, data: Record<string, unknown>) =>
      publishNewBlobExtraction(admin, { documentId, organizationId: org, data,
        verifiedSource: { sourceArtifactId: documentId === empty ? emptySourceId : sourceId,
          sourceSha256: 'a'.repeat(64), storageObjectVersion: 'fixture-version-1' },
        requestId: randomUUID() });

    const before = await readPublishedExtractionAuthority({ organizationId: org, documentId: doc }, readAdmin);
    if (before.status !== 'uninitialized') {
      throw new Error(`Reservation-free document status: ${before.status}.`);
    }

    const a = await publishFixture(doc, { extraction: { text_preview: 'usable source A' } });
    const b = await publishFixture(doc, { fields: { detected_document_type: 'contract' } });
    if (a.preferredExtractionId !== a.extraction.id || b.preferredExtractionId !== a.extraction.id
      || b.authorityVersion !== '2') {
      throw new Error('PostgREST adapter did not preserve preferred A after unusable B.');
    }
    const read = await readPublishedExtractionAuthority({ organizationId: org, documentId: doc }, readAdmin);
    if (read.status !== 'published' || read.preferredExtractionId !== a.extraction.id
      || read.authorityVersion !== '2') {
      throw new Error('Published read contract did not observe the committed authority.');
    }
    const emptyBackfill = await admin.rpc('backfill_blob_extraction_authority', {
      p_document_id: empty, p_organization_id: org,
      p_expected_candidate_ids: [], p_preferred_extraction_id: null,
    });
    if (emptyBackfill.error || !Array.isArray(emptyBackfill.data)
      || emptyBackfill.data[0]?.changed !== true) {
      throw new Error('PostgREST no-blob backfill failed.');
    }
    const repeated = await admin.rpc('backfill_blob_extraction_authority', {
      p_document_id: empty, p_organization_id: org,
      p_expected_candidate_ids: [], p_preferred_extraction_id: null,
    });
    const emptyRead = await readPublishedExtractionAuthority({ organizationId: org, documentId: empty }, readAdmin);
    if (repeated.error || !Array.isArray(repeated.data) || repeated.data[0]?.changed !== false
      || emptyRead.status !== 'published' || emptyRead.preferredExtractionId !== null
      || emptyRead.authorityVersion !== '0') {
      throw new Error('PostgREST repeated no-blob backfill changed authority.');
    }
    const onlyUnusable = await publishFixture(empty, { fields: { detected_document_type: 'contract' } });
    if (onlyUnusable.preferredExtractionId !== onlyUnusable.extraction.id
      || onlyUnusable.authorityVersion !== '1') {
      throw new Error('Only-unusable extraction was not the preferred fallback.');
    }
    const repeatedWithBlob = await admin.rpc('backfill_blob_extraction_authority', {
      p_document_id: empty, p_organization_id: org,
      p_expected_candidate_ids: [onlyUnusable.extraction.id],
      p_preferred_extraction_id: onlyUnusable.extraction.id,
    });
    if (repeatedWithBlob.error || !Array.isArray(repeatedWithBlob.data)
      || repeatedWithBlob.data[0]?.changed !== false) {
      throw new Error('Backfill changed an already published extraction.');
    }
    const staleReservation = await admin.rpc('reserve_blob_extraction_publication', {
      p_document_id: doc, p_organization_id: org, p_operation: 'insert',
      p_candidate_data: { extraction: { text_preview: 'stale candidate' } },
    });
    const pinned = Array.isArray(staleReservation.data) ? staleReservation.data[0] : null;
    if (staleReservation.error || !pinned?.reservation_id || !pinned?.candidate_id) {
      throw new Error('Could not reserve the stale-publication probe.');
    }
    await publishFixture(doc, { extraction: { text_preview: 'winning candidate' } });
    const refusal = async (name: string, payload: Record<string, unknown>, expectedMessage: string) => {
      const started = Date.now();
      const response = await fetch(`${restUrl}/rpc/${name}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token('service_role')}` },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(5000),
      });
      const body = await response.json() as { code?: string; message?: string };
      if (response.status !== 500 || body.code !== '55000' || body.message !== expectedMessage) {
        throw new Error(`Unexpected ${name} refusal: ${response.status} ${JSON.stringify(body)}`);
      }
      return Date.now() - started;
    };
    const stalePublicationMs = await refusal('publish_blob_extraction_reservation', {
      p_reservation_id: pinned.reservation_id, p_expected_version: pinned.authority_version,
      p_candidate_ids: [pinned.candidate_id], p_preferred_extraction_id: pinned.candidate_id,
    }, 'stale blob authority version');
    const staleBackfillMs = await refusal('backfill_blob_extraction_authority', {
      p_document_id: doc, p_organization_id: org,
      p_expected_candidate_ids: [], p_preferred_extraction_id: null,
    }, 'incomplete or invalid backfill candidates');
    const direct = await admin.from('document_extractions').insert({
      document_id: doc, organization_id: org, data: { extraction: { text_preview: 'bypass' } },
    });
    if (direct.error?.code !== '42501') {
      throw new Error(`Service-role direct blob insert had unexpected result: ${direct.error?.code ?? 'success'}`);
    }
    const unauthorized = await browser.rpc('reserve_blob_extraction_publication', {
      p_document_id: doc, p_organization_id: org, p_operation: 'insert',
      p_candidate_data: { extraction: { text_preview: 'unauthorized' } },
    });
    if (unauthorized.error?.code !== '42501') {
      throw new Error(`Authenticated publication RPC had unexpected result: ${unauthorized.error?.code ?? 'success'}`);
    }
    process.stdout.write(JSON.stringify({ postgrest: 'passed', preferredExtractionId: a.extraction.id,
      authorityVersion: read.authorityVersion, noBlobBackfill: 'passed',
      onlyUnusableFallback: 'passed', repeatBackfill: 'unchanged',
      stalePublication: { code: '55000', httpStatus: 500, elapsedMs: stalePublicationMs },
      staleBackfill: { code: '55000', httpStatus: 500, elapsedMs: staleBackfillMs },
      directServiceRoleBypass: { code: direct.error.code, message: direct.error.message },
      authenticatedRpc: { code: unauthorized.error.code, message: unauthorized.error.message } }) + '\n');
  } finally {
    if (seeded) sql(`DELETE FROM public.documents WHERE organization_id='${org}';
      DELETE FROM public.organizations WHERE id='${org}';`);
  }
}

void main().catch(error => {
  process.stderr.write(`${error instanceof Error ? error.message : 'A1 REST verification failed.'}\n`);
  process.exitCode = 1;
});
