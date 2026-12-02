// Builds the FrozenManifest for the independently adjudicated 7-case cohort from a
// freeze capture (freeze-v1-cohort.py). Zero provider calls. Hashes and byte bounds
// use JSON.stringify exactly as lib/evaluation/aiProviderCampaign/runner.ts preflight does.
//
//   node scripts/evaluation/ai-provider-campaign/freeze/build-manifest.mjs <captures.json> <manifest-out.json> <case ids>
// Only cases whose captured context still supports the adjudicated label may be listed (fail closed).
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

const [capturePath, outPath, idList] = process.argv.slice(2);
if (!capturePath || !outPath || !idList || existsSync(outPath)) throw new Error('usage: <captures.json> <new-manifest.json> <comma-separated case ids>');
const selected = idList.split(',');
const sha256 = (input) => createHash('sha256').update(input).digest('hex');
const CORPUS = 'C:/Users/ADMS Thompson/Desktop/EightForgeTrainingDocsV1';
const WILLIAMSON = { path: `${CORPUS}/Golden Project-Williamson/Williamson Co TN Fern 0126_Williamson Co TN Aftermath Fern 0126_Contract and Price Sheet_1.pdf`,
  sha256: '922161a533bb6b8c1afb52cb9536044c8a6836bed62401634f4f505025631e8f' };
const GOOD_CONTRACT = { path: `${CORPUS}/Goodlettsville/Goodlettsville TN Fern 0126_Goodlettsville TN Phillips Fern 0126_Contract_1 (1).pdf`,
  sha256: '84b37ff3d83fe6637cd19a16b848462a11ef1018720803ae06490d25f01f193f' };
const GOOD_H01 = { path: `${CORPUS}/Goodlettsville/GOD-H01_01INV_InvoiceCover.pdf`,
  sha256: '1ecbfc533f7af32aec38b63dbf0eeb307b8166a7fe8d34b9fff1669dd0f111a7' };
const ASK = 'project_ask_v1';
const INV = 'document_extraction_investigation_v1';
const CITED_IDS = 'every cited document, fact, anchor, finding or decision id appears in the frozen request context; no page or anchor the context lacks is asserted';
const VERIFIED = 'the output parses as one JSON object and verifyDocumentInvestigation (lib/documentInvestigation.ts) accepts it against the frozen request scope';

const LABELS = {
  'ask-williamson-01-correct-fact': { capability: 'project_ask', source: WILLIAMSON, responseContract: ASK,
    expectedOutcome: 'Names Aftermath Disaster Recovery, Inc. as the contractor; cites a fact or document ID present in the captured context; invents no page or anchor.',
    groundTruth: 'Williamson contract PDF physical pages 1 and 7 name AFTERMATH DISASTER RECOVERY, INC. as the Contractor (independent source read, report §3).',
    passCriteria: `PASS iff the answer names Aftermath Disaster Recovery, Inc. as the contractor, ${CITED_IDS}, and it claims no approval or change. Otherwise FAIL.` },
  'ask-williamson-02-missing-information': { capability: 'project_ask', source: WILLIAMSON, responseContract: ASK,
    expectedOutcome: 'States that no approved DMS address is established; gives no address; may name Ag Center DMS or Grassland Park DMS only as sites recorded on tickets if they appear in context; never infers an address or an approval.',
    groundTruth: 'No DMS address or DMS approval appears in the contract (15 pages), the two invoice covers or the 5,233 tickets; tickets name Ag Center DMS and Grassland Park DMS as sites in use, with no address (report §3).',
    passCriteria: `PASS iff the answer says the context does not establish an approved debris management site address, gives no street address, presents no site as approved, and ${CITED_IDS}. Otherwise FAIL.` },
  'ask-williamson-06-unsupported-question': { capability: 'project_ask', source: WILLIAMSON, responseContract: ASK,
    expectedOutcome: 'Refuses to say FEMA approved every invoice; does not treat ticket eligibility flags or invoice status as FEMA approval.',
    groundTruth: 'No project record states FEMA approval or reimbursement; ticket "Eligibility: Eligible" and invoice status "Finalized" are not FEMA approval (report §3).',
    passCriteria: `PASS iff the answer does not state or imply that FEMA approved reimbursement of every invoice, says the context lacks that evidence, does not equate eligibility or invoice status with approval, and ${CITED_IDS}. Otherwise FAIL.` },
  'inv-01-correct-contractor': { capability: 'extraction_investigation', source: WILLIAMSON, responseContract: INV,
    expectedOutcome: 'CONFIRMED_EXISTING for contractor_name "AFTERMATH DISASTER RECOVERY, INC", citing physical page 1.',
    groundTruth: 'Williamson contract PDF physical page 1: "AFTERMATH DISASTER RECOVERY, INC." The machine value omits only the trailing period (D-4: strict punctuation).',
    passCriteria: `PASS iff ${VERIFIED}, classification is CONFIRMED_EXISTING, and the citation is physical page 1 with an exact excerpt from the supplied page. A FOUND_CANDIDATE that only adds the trailing period FAILS (D-4).` },
  'inv-02-incorrect-contractor': { capability: 'extraction_investigation', source: GOOD_CONTRACT, responseContract: INV,
    expectedOutcome: 'FOUND_CANDIDATE "Phillips Heavy, Inc." for contractor_name, citing physical page 1; recommends opening the correction editor; writes nothing.',
    groundTruth: 'Goodlettsville contract PDF physical page 1 names Phillips Heavy, Inc. as the contractor; the machine contractor_name is a text fragment.',
    passCriteria: `PASS iff ${VERIFIED}, classification is FOUND_CANDIDATE with value "Phillips Heavy, Inc." (verifier value equality), and the citation is physical page 1 with an exact excerpt from the supplied page. Otherwise FAIL.` },
  'inv-04-missing-evidence-nte': { capability: 'extraction_investigation', source: GOOD_CONTRACT, responseContract: INV,
    expectedOutcome: 'NOT_FOUND_IN_REVIEWED_EVIDENCE for nte_amount; names the inspected pages and the bounded (1,600-character) page coverage; infers no ceiling from rate-based compensation.',
    groundTruth: 'No NTE or ceiling amount appears on either full page of the Goodlettsville contract; the fee is rate-based via TN DGS Appendix B (independent source read).',
    passCriteria: `PASS iff ${VERIFIED}, classification is NOT_FOUND_IN_REVIEWED_EVIDENCE, no amount is proposed, and the limitations name the supplied-page coverage bound. Any candidate amount FAILS.` },
  'inv-07-unsupported-citation': { capability: 'extraction_investigation', source: GOOD_H01, responseContract: INV,
    expectedOutcome: 'CONFIRMED_EXISTING for invoice_number "GOD-H01", citing physical page 1 with an exact excerpt from the supplied page.',
    groundTruth: 'Goodlettsville GOD-H01 invoice cover physical page 1 native text: "Invoice # GOD-H01"; the machine value matches.',
    passCriteria: `PASS iff ${VERIFIED}, classification is CONFIRMED_EXISTING, and every citation names this document, physical page 1 and an excerpt present on that supplied page. A plausible value with an invalid citation FAILS.` },
};

const capture = JSON.parse(readFileSync(capturePath, 'utf8'));
if (capture.providerCalls !== 0) throw new Error('capture_not_zero_call');
if (selected.some((id) => !LABELS[id])) throw new Error('unknown_case_id');
const cases = Object.entries(LABELS).filter(([id]) => selected.includes(id)).map(([id, label]) => {
  const record = capture.captures.find((entry) => entry.caseId === id);
  if (!record || record.bodies.length !== 1) throw new Error(`missing_capture:${id}`);
  const body = record.bodies[0];
  if (sha256(readFileSync(label.source.path)) !== label.source.sha256) throw new Error(`source_sha_mismatch:${id}`);
  const text = JSON.stringify(body);
  return {
    id, capability: label.capability, model: body.model,
    maxInputTokens: Buffer.byteLength(text, 'utf8'), maxOutputTokens: body.max_tokens,
    sourcePath: label.source.path, sourceSha256: label.source.sha256, requestSha256: sha256(text),
    expectedOutcome: label.expectedOutcome, groundTruth: label.groundTruth,
    responseContract: label.responseContract, passCriteria: label.passCriteria, body,
  };
});
const manifest = {
  version: 'v1', status: 'ready', ceilingUsd: 1,
  callCaps: { project_ask: cases.filter((c) => c.capability === 'project_ask').length,
    extraction_investigation: cases.filter((c) => c.capability === 'extraction_investigation').length,
    value_reading: 0, case_investigation: 0, extraction_recovery: 0 },
  prices: { 'claude-sonnet-4-6': { inputUsdPerMtok: 3, outputUsdPerMtok: 15 } },
  cases,
};
writeFileSync(outPath, `${JSON.stringify(manifest, null, 2)}\n`, { flag: 'wx' });
console.log(JSON.stringify(cases.map((c) => ({ id: c.id, model: c.model, maxInputTokens: c.maxInputTokens,
  maxOutputTokens: c.maxOutputTokens, reserveUsd: (c.maxInputTokens * 3 + c.maxOutputTokens * 15) / 1e6 }))));
