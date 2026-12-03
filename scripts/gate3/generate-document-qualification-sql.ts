/**
 * Gate 3 document qualification (four-project tooling). Extracts a real
 * document with a provenance context, runs the production pipeline, binds the
 * contract pricing scope record exactly as bindContractRateRows does, and
 * writes a disposable-database SQL script that publishes that final payload
 * through verified A1, with the document's ACTUAL source SHA-256 and byte
 * length, and promotes BOTH A2 owners on it:
 *   - normalization (buildNormalizationCandidates, the production set), and
 *   - contract_rate_rows (buildContractRateRowCandidates), when contract
 *     intelligence produced a pricing scope record.
 * The operator guidance range, when given, is written to
 * contract_upload_guidance exactly as the record names it.
 *
 * `copies` > 1 uploads the same bytes as that many documents (each extracted
 * under its own document/artifact provenance): duplicate-upload behavior.
 * With an expectation file, the script asserts per copy: rate-row generation
 * status, the guarded reader's listed rows (identity, description, unit,
 * candidate rate, verdict, reason) in order, the served-row count, the bound
 * scope (priced pages, family), and the verified artifact identity and hash.
 * Without one it only reports (NOTICE lines starting with QUALIFY).
 *
 * Usage: npx vite-node --config vitest.config.ts scripts/gate3/generate-document-qualification-sql.ts --
 *          <pdf> <out.sql> [document_type] [pageStart-pageEnd|-] [copies] [expect.json]
 * Never connects to a database.
 */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { extractDocument } from '@/lib/server/documentExtraction';
import { buildContractRateRowCandidates } from '@/lib/server/contractRateRowPublication';
import { buildNormalizationCandidates } from '@/lib/server/sourceBoundNormalizationPublication';
import { runDocumentPipeline } from '@/lib/pipeline/documentPipeline';

const ORG = '30000000-0000-4000-8000-000000000001';
const doc = (i: number) => `30000000-0000-4000-8000-0000000001${String(i).padStart(2, '0')}`;
const art = (i: number) => `30000000-0000-4000-8000-0000000002${String(i).padStart(2, '0')}`;
const PROJECT = '30000000-0000-4000-8000-000000000301';
/** The upload media type by extension (Word and text documents qualify through their own extraction paths). */
function mediaTypeFor(fileName: string): string {
  const extension = fileName.split('.').pop()?.toLowerCase();
  if (extension === 'docx') return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  if (extension === 'doc') return 'application/msword';
  if (extension === 'txt') return 'text/plain';
  if (extension === 'eml') return 'message/rfc822';
  return 'application/pdf';
}

type Expectation = {
  rate_rows: {
    status: string;
    served: number;
    priced_pages: number[];
    family: string;
    rows: Array<{ row_id: string; description: string | null; unit: string | null; candidate_rate: number | null;
      evidence_verdict: string; withholding_reason: string | null }>;
  };
};

async function main(): Promise<void> {
  const [pdfPath, outPath, documentType = 'contract', guidanceArg = '-', copiesArg = '1', expectPath]
    = process.argv.slice(2).filter((a) => a !== '--');
  if (!pdfPath || !outPath) throw new Error('usage: <pdf> <out.sql> [document_type] [range|-] [copies] [expect.json]');
  const name = pdfPath.split(/[\\/]/).pop()!;
  const bytes = readFileSync(pdfPath);
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const copies = Math.max(1, Number(copiesArg));
  const guidance = guidanceArg === '-' ? null : guidanceArg;
  const ranges = guidance
    ? [{ start: Number(guidance.split('-')[0]), end: Number(guidance.split('-')[1] ?? guidance.split('-')[0]) }]
    : null;
  const expected = expectPath ? JSON.parse(readFileSync(expectPath, 'utf8')) as Expectation : null;
  const json = (value: unknown) => `$json$${JSON.stringify(value)}$json$::jsonb`;
  const q = (value: string) => `'${value.replace(/'/g, "''")}'`;

  const blocks: string[] = [];
  const summary: unknown[] = [];
  for (let i = 1; i <= copies; i += 1) {
    const payload = await extractDocument(
      { id: doc(i), title: 'qualification', name, document_type: documentType, storage_path: pdfPath },
      bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
      mediaTypeFor(name), name, { sourceArtifactId: art(i), sourceDocumentId: doc(i) },
    ) as unknown as Record<string, unknown>;
    const pipeline = runDocumentPipeline({
      documentId: doc(i), documentType, documentName: name, documentTitle: 'qualification', projectName: 'qualification',
      extractionData: payload, relatedDocs: [],
      ...(ranges ? { rateSchedulePageHints: ranges.flatMap((r) => Array.from({ length: r.end - r.start + 1 }, (_, k) => r.start + k)),
        rateSchedulePageRanges: ranges } : {}),
    });
    const record = pipeline.contractAnalysis?.pricing_scope_record ?? null;
    if (record) {
      const extraction = payload.extraction as Record<string, unknown>;
      extraction.diagnostics = { ...(extraction.diagnostics as Record<string, unknown> | undefined ?? {}), contract_pricing_scope_v1: record };
    }
    const normalization = buildNormalizationCandidates({ organizationId: ORG, documentId: doc(i), sourceArtifactId: art(i), payload });
    const rateRows = record
      ? buildContractRateRowCandidates({ payload, consumerRows: pipeline.contractAnalysis?.rate_schedule_rows ?? [] })
      : null;
    summary.push({ copy: i, normalization_candidates: normalization.length, rate_row_candidates: rateRows?.length ?? null,
      pricing_family: record?.source_family ?? null });
    const owner = (o: string) => `
  SELECT g.status, g.id INTO v_status, v_gen FROM public.source_output_generations g
    WHERE g.document_id = '${doc(i)}' AND g.owner = '${o}' ORDER BY g.attempt_ordinal DESC LIMIT 1;
  SELECT count(*), count(*) FILTER (WHERE c.evidence_verdict = 'verified') INTO v_total, v_verified
    FROM public.source_output_generation_candidates c WHERE c.generation_id = v_gen;
  SELECT coalesce(jsonb_object_agg(reason, n), '{}'::jsonb) INTO v_reasons FROM (
    SELECT coalesce(withholding_reason, 'verified') reason, count(*) n FROM public.source_output_generation_candidates
    WHERE generation_id = v_gen GROUP BY 1) t;
  RAISE NOTICE 'QUALIFY copy=${i} owner=${o} status=% candidates=% verified=% reasons=%', v_status, v_total, v_verified, v_reasons;
  SELECT coalesce(jsonb_object_agg(coalesce(c.fact->>'field_key', c.fact->>'row_id', c.candidate_ordinal::text),
      jsonb_build_array(c.evidence_verdict, c.withholding_reason)), '{}'::jsonb) INTO v_reasons
    FROM public.source_output_generation_candidates c WHERE c.generation_id = v_gen;
  RAISE NOTICE 'QUALIFY copy=${i} owner=${o} fields=%', v_reasons;`;
    blocks.push(`
INSERT INTO public.documents(id, organization_id, project_id, name, storage_path, document_type, created_at)
  VALUES ('${doc(i)}', '${ORG}', '${PROJECT}', ${q(`qualification ${i}`)}, ${q(`q/doc${i}`)}, ${q(documentType)},
    now() + interval '${i} second');
INSERT INTO public.extraction_source_artifacts(id, organization_id, source_document_id, source_sha256,
  storage_object_version, media_type_sniffed, byte_length, storage_bucket, storage_path)
  VALUES ('${art(i)}', '${ORG}', '${doc(i)}', '${sha256}', 'v1', '${mediaTypeFor(name)}', ${bytes.byteLength}, 'documents', ${q(`q/doc${i}`)});
${ranges ? `INSERT INTO public.contract_upload_guidance(organization_id, document_id, rate_schedule_included, rate_schedule_page_ranges)
  VALUES ('${ORG}', '${doc(i)}', 'yes', ${json(ranges)});` : ''}
DO $q$
DECLARE v_r record; v_p record; v_g record; v_status text; v_gen uuid; v_total integer; v_verified integer;
  v_reasons jsonb; v_rows jsonb; v_served integer; v_pub record;
BEGIN
  SELECT * INTO v_r FROM public.reserve_blob_extraction_publication('${doc(i)}', '${ORG}', 'insert', ${json(payload)}, NULL, NULL);
  SELECT * INTO v_p FROM public.publish_verified_blob_extraction_reservation(v_r.reservation_id, 0,
    ARRAY[v_r.candidate_id], v_r.candidate_id, '${art(i)}', '${sha256}', 'v1', 'q:pub:${i}', 'qualification');
  SELECT * INTO v_g FROM public.promote_evidence_qualified_normalization('${ORG}', '${doc(i)}', v_p.publication_id, 'q:norm:${i}',
    ${json(normalization)});
${owner('normalization')}
${rateRows ? `  SELECT * INTO v_g FROM public.promote_contract_rate_rows('${ORG}', '${doc(i)}', v_p.publication_id, 'q:rr:${i}', ${json(rateRows)});
${owner('contract_rate_rows')}
  SELECT coalesce(jsonb_agg(jsonb_build_object('row_id', coalesce(x.row_fact, x.withheld_fact)->'row_id',
      'description', coalesce(x.row_fact, x.withheld_fact)->'description', 'unit', coalesce(x.row_fact, x.withheld_fact)->'unit',
      'candidate_rate', coalesce(x.row_fact->'rate', x.withheld_fact->'candidate_rate'),
      'evidence_verdict', x.evidence_verdict, 'withholding_reason', x.withholding_reason) ORDER BY x.candidate_ordinal), '[]'::jsonb),
    count(x.row_fact)
    INTO v_rows, v_served
    FROM public.read_a2_current_contract_rate_rows('${ORG}', '${doc(i)}') x WHERE x.candidate_ordinal IS NOT NULL;
  RAISE NOTICE 'QUALIFY copy=${i} reader served=% rows=%', v_served, v_rows;
  SELECT p.source_artifact_id, a.source_sha256, a.byte_length,
      p.preferred_payload_snapshot #> '{extraction,diagnostics,contract_pricing_scope_v1,priced_pages}' AS pages,
      p.preferred_payload_snapshot #>> '{extraction,diagnostics,contract_pricing_scope_v1,source_family}' AS family
    INTO v_pub FROM public.document_extraction_publications p
    JOIN public.extraction_source_artifacts a ON a.id = p.source_artifact_id WHERE p.id = v_p.publication_id;
  RAISE NOTICE 'QUALIFY copy=${i} artifact=% sha256=% bytes=% priced_pages=% family=%',
    v_pub.source_artifact_id, v_pub.source_sha256, v_pub.byte_length, v_pub.pages, v_pub.family;
${expected ? `  IF v_status IS DISTINCT FROM ${q(expected.rate_rows.status)}
     OR v_served IS DISTINCT FROM ${expected.rate_rows.served}
     OR v_rows IS DISTINCT FROM ${json(expected.rate_rows.rows)}
     OR v_pub.pages IS DISTINCT FROM ${json(expected.rate_rows.priced_pages)}
     OR v_pub.family IS DISTINCT FROM ${q(expected.rate_rows.family)}
     OR v_pub.source_artifact_id IS DISTINCT FROM '${art(i)}'::uuid
     OR v_pub.source_sha256 IS DISTINCT FROM '${sha256}' OR v_pub.byte_length IS DISTINCT FROM ${bytes.byteLength} THEN
    RAISE EXCEPTION 'QUALIFICATION MISMATCH copy ${i}: status % served % rows % pages % family %',
      v_status, v_served, v_rows, v_pub.pages, v_pub.family;
  END IF;
  RAISE NOTICE 'QUALIFY copy=${i} RATE_ROW_EXPECTATION=PASS';` : ''}` : `  RAISE NOTICE 'QUALIFY copy=${i} owner=contract_rate_rows status=no_pricing_scope_record';`}
END $q$;`);
  }
  const sql = `-- GENERATED by scripts/gate3/generate-document-qualification-sql.ts from ${name}
-- (document_type ${documentType}, guidance ${guidance ?? 'none'}, ${copies} upload(s) of sha256 ${sha256}, ${bytes.byteLength} bytes).
-- Disposable databases only; rolls back.
\\set ON_ERROR_STOP 1
BEGIN;
UPDATE extraction_authority_private.canonical_authority_mode SET mode = 'authoritative', reason = 'disposable document qualification';
INSERT INTO public.organizations(id, name) VALUES ('${ORG}', 'document qualification');
INSERT INTO public.projects(id, organization_id, name) VALUES ('${PROJECT}', '${ORG}', 'document qualification');
SELECT set_config('request.jwt.claim.role', 'service_role', false);
${blocks.join('\n')}
${copies > 1 ? `DO $d$ BEGIN
  IF (SELECT count(DISTINCT publication_id) FROM public.source_output_generations WHERE owner = 'normalization') <> ${copies}
     OR (SELECT count(DISTINCT a.source_sha256) FROM public.extraction_source_artifacts a WHERE a.organization_id = '${ORG}') <> 1 THEN
    RAISE EXCEPTION 'duplicate uploads did not stay separate documents of one source';
  END IF;
  RAISE NOTICE 'QUALIFY DUPLICATE_UPLOADS_ONE_SOURCE_SEPARATE_AUTHORITY=PASS';
END $d$;` : ''}
-- Gate 3 P-C: what the governed scoped readers serve for these uploads.
DO $pc$
DECLARE v_doc record; v_facts jsonb; v_withheld jsonb; v_rates jsonb;
BEGIN
  FOR v_doc IN SELECT DISTINCT r.document_id, r.document_coverage, r.inventory_state, r.duplicate_of_document_id
      FROM public.read_a2_scoped_project_facts('${ORG}', '${PROJECT}') r ORDER BY r.document_id LOOP
    SELECT coalesce(jsonb_object_agg(r.field_key, jsonb_build_array(r.fact_scope,
        coalesce(r.field_value_number::text, r.field_value_date::text, r.field_value_text, r.field_value_boolean::text))), '{}'::jsonb),
      coalesce(jsonb_object_agg(r.field_key, r.withholding_reason) FILTER (WHERE r.fact_scope = 'withheld'), '{}'::jsonb)
      INTO v_facts, v_withheld
      FROM public.read_a2_scoped_project_facts('${ORG}', '${PROJECT}') r
     WHERE r.document_id = v_doc.document_id AND r.field_key IS NOT NULL;
    SELECT jsonb_build_object('authority', max(x.schedule_authority),
        'governing', count(*) FILTER (WHERE x.row_scope = 'governing'),
        'verified_scoped', count(*) FILTER (WHERE x.row_scope = 'verified_scoped'),
        'review_required', count(*) FILTER (WHERE x.row_scope = 'review_required'),
        'scoped_rates', coalesce(jsonb_agg(jsonb_build_array(x.row_fact->>'description', x.row_fact->'rate', x.row_fact->>'unit'))
          FILTER (WHERE x.row_scope IN ('governing', 'verified_scoped')), '[]'::jsonb))
      INTO v_rates FROM public.read_a2_scoped_contract_rate_rows('${ORG}', v_doc.document_id) x;
    RAISE NOTICE 'QUALIFY PC document=% coverage=% inventory=% duplicate_of=%', v_doc.document_id, v_doc.document_coverage,
      v_doc.inventory_state, v_doc.duplicate_of_document_id;
    RAISE NOTICE 'QUALIFY PC document=% served=%', v_doc.document_id,
      (SELECT coalesce(jsonb_object_agg(k, v), '{}'::jsonb) FROM jsonb_each(v_facts) e(k, v) WHERE v->>0 <> 'withheld');
    RAISE NOTICE 'QUALIFY PC document=% withheld=%', v_doc.document_id, v_withheld;
    RAISE NOTICE 'QUALIFY PC document=% rates=%', v_doc.document_id, v_rates;
  END LOOP;
END $pc$;
DO $done$ BEGIN RAISE NOTICE 'QUALIFY_DONE'; END $done$;
ROLLBACK;
`;
  writeFileSync(outPath, sql, 'utf8');
  console.log(JSON.stringify({ file: name, sha256, bytes: bytes.byteLength, document_type: documentType, copies, summary }));
}

void main();
