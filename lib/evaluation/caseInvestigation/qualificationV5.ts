/**
 * Case Investigation qualification contract v5 (docs/runbooks/case-investigation-qualification-v5.md).
 *
 * Owner-approved 2026-12-04 as a separately approved contract after v4 FAILED on
 * `claude-sonnet-5-5` (final for v4). v5 changes exactly one thing: the Sonnet 5.5 request moves
 * from `thinking: between_tools` to the request every other Forgewing capability sends Sonnet 5.5,
 * adaptive thinking at `effort: low` (caseInvestigationClient.ts). Every bar, the classes, the
 * prompt, the schema, the 1,500-token cap, the 30 s timeout, zero retries, the run rules, the
 * scorer's interpretations, the pricing, the 111 cases and their labels are v4's, unchanged.
 *
 * v4's FAIL stands. No Sonnet 5.5 result from another capability counts here.
 */

import { hashCanonical } from '@/lib/extraction/domain/hash';

import type { CorpusManifestEntry } from './corpusV2';
import { FINAL_ADJUDICATOR, type FrozenCaseLabel } from './labelsV2';
import type { CaseInvestigationScoring } from './qualificationV2';
import { CASE_INVESTIGATION_MODEL_V4, CASE_INVESTIGATION_SCORING_V4, type CarriedLabelSetV4 } from './qualificationV4';

export const CASE_INVESTIGATION_CONTRACT_V5 = 'case_investigation_qualification_v5';
export const CASE_INVESTIGATION_LABEL_SET_VERSION_V5 = 'case_investigation_labels_v5';
export const CASE_INVESTIGATION_MODEL_V5 = CASE_INVESTIGATION_MODEL_V4;
/** The v4 label set v5 carries over verbatim (itself v3's, itself v2's). */
export const CARRIED_V4_LABEL_SET_DIGEST = '987ba91c8be621706081fee76919d2f69014787ea6dfc33ea861d4121558ba86';
/** The committed v4 corpus manifest v5 derives from. */
export const CARRIED_V4_MANIFEST_SHA256 = 'b676bfec161b4b2dbc5aa7c010016ef93267a9fd554aa0222bf927b459ded81f';
/** The Validator rule catalogue v4 froze under, and the one v5 derives under. */
export const V4_VALIDATOR_CATALOGUE_FINGERPRINT = 'rule-catalogue-v1:sha256:1299aefc9962f1ae99fe45f5a045cca402fa0763277dcbe1737baf20ecd7b6b6';
export const V5_VALIDATOR_CATALOGUE_FINGERPRINT = 'rule-catalogue-v1:sha256:357d2a7d0fdc81120ab11cd94af86c62a4184e12db5d1d79f8faecf6e96645df';
/**
 * The complete catalogue difference between the two fingerprints (commit 3799338): one rule
 * title. v5 re-derives exactly the case fields copied from that title; the labels, which name a
 * root cause and a primary action, do not depend on it.
 */
export const V5_CATALOGUE_TITLE_REDERIVATIONS = Object.freeze([
  Object.freeze({ ruleId: 'FINANCIAL_NTE_FACT_MISSING', from: 'Contract ceiling (NTE) not captured',
    to: 'Contract ceiling (NTE) not available' }),
]);

/** v4's frozen bars digest, which v5 must leave alone. */
export const FROZEN_BARS_DIGEST_V4 = 'c48ae93dad5d392b39fb3785eeb9c43105dcc5f000e734953eda3df720fd659a';

export const CASE_INVESTIGATION_SCORING_V5: CaseInvestigationScoring = Object.freeze({
  scorer: 'case_investigation_scorecard_v5',
  bars: CASE_INVESTIGATION_SCORING_V4.bars,
  pricing: CASE_INVESTIGATION_SCORING_V4.pricing,
});

export type CarriedLabelSetV5 = Readonly<{
  version: typeof CASE_INVESTIGATION_LABEL_SET_VERSION_V5;
  contract: typeof CASE_INVESTIGATION_CONTRACT_V5;
  finalAdjudicator: typeof FINAL_ADJUDICATOR;
  carriedFrom: Readonly<{ contract: string; labelSetDigest: string }>;
  labels: readonly FrozenCaseLabel[];
  labelSetDigest: string;
}>;

function assertCoversCorpus(labels: readonly FrozenCaseLabel[], entries: readonly CorpusManifestEntry[]): void {
  const eligible = entries.filter((entry) => entry.excluded == null).map((entry) => entry.caseId).sort();
  const labelled = labels.map((label) => label.caseId).sort();
  if (hashCanonical(eligible) !== hashCanonical(labelled)) throw new Error('V5_LABEL_SET_DOES_NOT_COVER_CORPUS');
}

/** The v4 labels, verbatim, under the v5 identity. Refuses any other set or a changed case set. */
export function carryLabelSetToV5(v4: CarriedLabelSetV4, manifestEntriesV5: readonly CorpusManifestEntry[]): CarriedLabelSetV5 {
  if (v4.labelSetDigest !== CARRIED_V4_LABEL_SET_DIGEST) throw new Error(`V5_CARRY_UNEXPECTED_V4_LABELS: ${v4.labelSetDigest}`);
  const { labelSetDigest: _recorded, ...v4Body } = v4;
  if (hashCanonical(v4Body) !== CARRIED_V4_LABEL_SET_DIGEST) throw new Error('V5_CARRY_V4_LABELS_ALTERED');
  assertCoversCorpus(v4.labels, manifestEntriesV5);
  const body = {
    version: CASE_INVESTIGATION_LABEL_SET_VERSION_V5,
    contract: CASE_INVESTIGATION_CONTRACT_V5,
    finalAdjudicator: FINAL_ADJUDICATOR,
    carriedFrom: { contract: v4.contract, labelSetDigest: v4.labelSetDigest },
    labels: v4.labels,
  } as const;
  return { ...body, labelSetDigest: hashCanonical(body) };
}

export function verifyLabelSetV5(set: CarriedLabelSetV5, manifestEntriesV5: readonly CorpusManifestEntry[]): void {
  const { labelSetDigest: recorded, ...body } = set;
  if (hashCanonical(body) !== recorded) throw new Error('V5_LABEL_SET_DIGEST_MISMATCH');
  if (set.contract !== CASE_INVESTIGATION_CONTRACT_V5 || set.carriedFrom.labelSetDigest !== CARRIED_V4_LABEL_SET_DIGEST) {
    throw new Error('V5_LABEL_SET_IDENTITY_MISMATCH');
  }
  assertCoversCorpus(set.labels, manifestEntriesV5);
}

/** The v4 body a v5 body corresponds to: the same request with v4's thinking and no effort. */
export function v4EquivalentBody(v5Body: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const { output_config: outputConfig, ...rest } = v5Body as { output_config: Record<string, unknown> } & Record<string, unknown>;
  const { effort: _effort, ...format } = outputConfig;
  const rebuilt: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(rest)) {
    rebuilt[key] = key === 'thinking' ? { type: 'between_tools' } : value;
  }
  // Key order of the v4 builder: model, thinking, max_tokens, system, messages, output_config.
  rebuilt.output_config = format;
  return rebuilt;
}
