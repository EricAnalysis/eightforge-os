import {
  canonicalSummaryEvidence,
  resolveCanonicalProjectValidatorWorkspace,
  resolveValidationSummaryFromProjectFacts,
  type CanonicalProjectDocumentRelationshipInput,
  type CanonicalProjectGovernedAuthorityInput,
  type CanonicalProjectTransactionDatasetInput,
  type CanonicalProjectTruthDocumentInput,
  type CanonicalProjectValidatorWorkspace,
} from '@/lib/projectFacts';
import type { SummaryServingMode } from '@/lib/validationSummarySource';
import type { ValidationFinding, ValidationStatus, ValidationSummary } from '@/types/validator';

type ValidatorWorkspaceInputs = Parameters<typeof resolveCanonicalProjectValidatorWorkspace>[0];

/** The Validator tab's stored read: the project's summary exactly as written, with the status and findings read beside it. */
export type ValidatorTabStoredSummary = {
  raw: unknown;
  status: ValidationStatus;
  findings: readonly ValidationFinding[];
  transactionDatasets: readonly CanonicalProjectTransactionDatasetInput[];
};

/** The current evidence the Validator tab compares a stored summary with. */
export type ValidatorTabCurrentAuthority = {
  documents: readonly CanonicalProjectTruthDocumentInput[];
  documentRelationships?: readonly CanonicalProjectDocumentRelationshipInput[];
  /** undefined: no governed read supplied (unknown, holds); null: legacy serving; an object: guarded. */
  governedAuthority?: CanonicalProjectGovernedAuthorityInput | null;
};

export function validatorTabServingMode(
  governedAuthority: CanonicalProjectGovernedAuthorityInput | null | undefined,
): SummaryServingMode {
  return governedAuthority === undefined ? 'unknown' : governedAuthority === null ? 'legacy' : 'guarded';
}

/**
 * November 26 acceptance (STA-2), stage 1: the tab's summary cards. The stored
 * summary is projected against the current authority, so a fresh summary shows
 * its values and a stale or unread one holds them.
 */
export function resolveValidatorTabSummary(
  stored: ValidatorTabStoredSummary,
  current: ValidatorTabCurrentAuthority,
): ValidationSummary {
  return resolveValidationSummaryFromProjectFacts({
    validationStatus: stored.status,
    validationSummary: stored.raw,
    validationFindings: stored.findings,
    transactionDatasets: stored.transactionDatasets,
    currentEvidence: canonicalSummaryEvidence({
      documents: current.documents,
      documentRelationships: current.documentRelationships,
      governedAuthority: current.governedAuthority ?? null,
      servingMode: validatorTabServingMode(current.governedAuthority),
    }),
  });
}

/**
 * Stage 2: the workspace (Project Truth, coverage). It evaluates the stored
 * summary itself, with its evidence envelope intact; the stage-1 projection
 * has no envelope and would hold every contract value.
 */
export function resolveValidatorTabWorkspace(
  loading: boolean,
  stored: ValidatorTabStoredSummary | null,
  summary: ValidationSummary,
  current: ValidatorTabCurrentAuthority,
  extras: Pick<ValidatorWorkspaceInputs, 'precomputed'> & { transactionDatasets: readonly CanonicalProjectTransactionDatasetInput[] },
): CanonicalProjectValidatorWorkspace | null {
  return resolveLoadedValidatorWorkspace(loading, {
    validationStatus: summary.status,
    validationSummary: stored?.raw,
    validationFindings: stored?.findings,
    documents: current.documents,
    documentRelationships: current.documentRelationships,
    governedAuthority: current.governedAuthority ?? null,
    servingMode: validatorTabServingMode(current.governedAuthority),
    transactionDatasets: extras.transactionDatasets,
    precomputed: extras.precomputed,
  });
}

/**
 * The initial Validator render has no current project validation state yet.
 * Keep that state visibly loading; construct canonical workspace data only
 * after the initial read has supplied the summary it represents.
 */
export function resolveLoadedValidatorWorkspace(
  loading: boolean,
  inputs: ValidatorWorkspaceInputs,
): CanonicalProjectValidatorWorkspace | null {
  return loading ? null : resolveCanonicalProjectValidatorWorkspace(inputs);
}
