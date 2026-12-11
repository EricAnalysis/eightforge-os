import { hasContractDateResolution } from '@/lib/extraction/contractDateRoles';
import { assessValueEvidence } from '@/lib/extraction/claimEvidence/claimSupport';
import { claimRoleForPipelineFact } from '@/lib/pipeline/claimEvidenceRoles';
import { CLAUSE_PATTERN_LIBRARY_V1_BY_ID } from '@/lib/contracts/clausePatternLibrary.v1';
import { resolveRateScheduleRowCategory } from '@/lib/contracts/rateScheduleRowCategory';
import { isSupportedPricedScheduleVersion, LEGACY_PRICED_SCHEDULE_RECONSTRUCTION_VERSION } from '@/lib/extraction/pdf/pricedScheduleVersion';
import {
  RATE_BASED_CEILING_EVIDENCE_REGEXES,
  classifyContractCeiling,
  contractCeilingSummary,
} from '@/lib/contracts/contractCeiling';
import {
  contractPricingSourceRowIdentity,
  lookupContractPricingCandidates,
  type ContractPricingAssemblyRow,
  type ContractPricingRateScheduleInputRole,
  type ContractPricingAssemblySourceScope,
  type ContractPricingSourceRowIdentity,
} from '@/lib/contracts/contractPricingAssembly';
import {
  buildContractRateScheduleRowsWithDiagnostics,
  type ContractRateScheduleSourceEntry,
} from '@/lib/contracts/contractRateScheduleRows';
import {
  type PagePricedScheduleReconstruction,
  type PricedSchedulePage,
} from '@/lib/extraction/pdf/pagePricedScheduleReconstruction';
import type { PricingAuthorityDiagnostic } from '@/lib/extraction/pdf/pricedScheduleAuthority';
import {
  resolvePdfLayoutObservationEvidenceByRow,
} from '@/lib/extraction/pdf/layoutObservationEvidence';
import { LANGUAGE_ENGINE_FIELDS_V1_BY_ID } from '@/lib/contracts/languageEngineFields.v1';
import {
  CLAUSE_PATTERN_LIBRARY_VERSION_V1,
  COVERAGE_LIBRARY_VERSION_V1,
  LANGUAGE_ENGINE_FIELDS_VERSION_V1,
} from '@/lib/contracts/types';
import { resolveContractorIdentity } from '@/lib/contracts/contractorIdentity';
import type {
  ContractAnalysisResult,
  ContractCriticality,
  ContractDocumentTypeProfile,
  ContractFieldAnalysis,
  ContractFieldId,
  ContractFieldState,
  ContractRateScheduleRow,
  DetectedClausePattern,
} from '@/lib/contracts/types';
import type { EvidenceObject } from '@/lib/extraction/types';
import type { PdfTable } from '@/lib/extraction/pdf/extractTables';
import type { NormalizedNodeDocument, PipelineFact } from '@/lib/pipeline/types';
import type { RatePageRange } from '@/lib/contracts/parseRatePageRanges';
import {
  classifyPageEligibility,
  resolvePricingCanonicalOutcome,
  resolvePricingSourceScope,
  type PricingSourceEligibilityDiagnostics,
} from '@/lib/contracts/pricingSourceScope';
import {
  pageScopeApplies,
  resolveProvenanceCaptureState,
} from '@/lib/extraction/provenance/provenanceCaptureState';
import { buildContractIssues } from '@/lib/server/buildContractIssues';
import { evaluateContractCoverage } from '@/lib/server/evaluateContractCoverage';
import { canonicalTaxonomyKeyForAllowedCategory } from '@/lib/validator/rateTaxonomy';

export type ContractIntelligencePricingAssemblyContext = {
  readonly sourceScope: ContractPricingAssemblySourceScope;
  readonly candidateInputRole: ContractPricingRateScheduleInputRole;
  readonly structuralRateScheduleRows: readonly ContractRateScheduleRow[];
  readonly candidatesBySourceRow: ReadonlyMap<
    ContractPricingSourceRowIdentity,
    readonly ContractPricingAssemblyRow[]
  >;
  readonly pricingSourceEligibility?: PricingSourceEligibilityDiagnostics;
  readonly pricingAuthorityDiagnostics?: readonly PricingAuthorityDiagnostic[];
};

export type ContractIntelligencePricingSourcePreparation = Readonly<{
  rows: readonly ContractRateScheduleRow[];
  eligibility: PricingSourceEligibilityDiagnostics;
  pricingAuthorityDiagnostics?: readonly PricingAuthorityDiagnostic[];
}>;

export class ContractPricingCandidateIdentityMissError extends Error {
  readonly code = 'contract_pricing_candidate_identity_miss';

  constructor(params: {
    sourceScope: ContractPricingAssemblySourceScope;
    inputRole: ContractPricingRateScheduleInputRole;
    sourceIndex: number;
  }) {
    super([
      'Contract pricing candidate identity miss',
      `document=${params.sourceScope.documentId}`,
      `version=${params.sourceScope.sourceVersionIdentity ?? 'null'}`,
      `role=${params.inputRole}`,
      `sourceIndex=${params.sourceIndex}`,
    ].join(' '));
    this.name = 'ContractPricingCandidateIdentityMissError';
  }
}

export type AnalyzeContractIntelligenceInput = {
  primaryDocument: NormalizedNodeDocument;
  relatedDocuments: NormalizedNodeDocument[];
  confirmedGoverningScheduleResolved?: boolean;
  confirmedDisposalTreatmentResolved?: boolean;
  /**
   * Operator-supplied page hints from contract_upload_guidance, captured at
   * upload time before extraction runs. Used as a sort preference only —
   * never a restriction on which pages get extracted.
   */
  operatorRateSchedulePageHints?: readonly number[];
  /** Raw persisted guidance used by the fail-closed pricing-scope resolver. */
  operatorRateSchedulePageRanges?: readonly RatePageRange[] | null;
  /**
   * Candidate rows produced by the caller's single coordinated pricing
   * assembly execution. Contract intelligence never assembles pricing.
   */
  pricingAssembly?: ContractIntelligencePricingAssemblyContext;
};

type FieldFamilies = Pick<
  ContractAnalysisResult,
  | 'contract_identity'
  | 'term_model'
  | 'activation_model'
  | 'scope_model'
  | 'pricing_model'
  | 'documentation_model'
  | 'compliance_model'
  | 'payment_model'
>;

type PatternDetectionContext = {
  document: NormalizedNodeDocument;
  text: string;
  normalizedText: string;
};

function asString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

function normalizeWhitespace(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

function normalizePatternSearchText(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function uniqueStrings(values: Array<string | null | undefined>): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const value of values) {
    if (!value) continue;
    const trimmed = value.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

function numberArray(value: unknown): number[] {
  if (Array.isArray(value)) {
    return value
      .map((entry) => {
        if (typeof entry === 'number' && Number.isFinite(entry)) return entry;
        if (typeof entry === 'string' && entry.trim().length > 0) {
          const parsed = Number.parseInt(entry.trim(), 10);
          return Number.isFinite(parsed) ? parsed : null;
        }
        return null;
      })
      .filter((entry): entry is number => entry != null);
  }

  if (typeof value === 'string') {
    return value
      .split(/[,\s]+/)
      .map((entry) => {
        const parsed = Number.parseInt(entry.trim(), 10);
        return Number.isFinite(parsed) ? parsed : null;
      })
      .filter((entry): entry is number => entry != null);
  }

  if (typeof value === 'number' && Number.isFinite(value)) {
    return [value];
  }

  return [];
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value != null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asArray<T>(value: unknown): T[] {
  return Array.isArray(value) ? (value as T[]) : [];
}

function evidenceText(evidence: EvidenceObject): string {
  return normalizeWhitespace(
    [
      evidence.text,
      typeof evidence.value === 'string' ? evidence.value : null,
      evidence.location.nearby_text,
      evidence.location.label,
      evidence.location.section,
      evidence.description,
    ]
      .filter((part): part is string => typeof part === 'string' && part.trim().length > 0)
      .join(' '),
  );
}

function summarizeEvidenceAnchor(evidence: EvidenceObject | undefined): string | null {
  if (!evidence) return null;
  const snippet = normalizeWhitespace(
    evidence.text
      ?? evidence.location.nearby_text
      ?? evidence.location.label
      ?? evidence.description
      ?? '',
  ).slice(0, 140);
  if (!snippet) return null;
  const pagePrefix = evidence.location.page ? `p.${evidence.location.page} ` : '';
  return `${pagePrefix}${snippet}`;
}

function findEvidenceIdsByRegex(document: NormalizedNodeDocument, regex: RegExp): string[] {
  const ids = new Set<string>();
  const flags = regex.flags.replace(/g/g, '');
  for (const evidence of document.evidence) {
    const text = evidenceText(evidence);
    if (!text) continue;
    if (new RegExp(regex.source, flags).test(text)) {
      ids.add(evidence.id);
    }
  }
  return [...ids];
}

function findEvidenceIdsByRegexes(document: NormalizedNodeDocument, regexes: RegExp[]): string[] {
  return uniqueStrings(regexes.flatMap((regex) => findEvidenceIdsByRegex(document, regex)));
}

function findEvidenceIdsByPhrases(document: NormalizedNodeDocument, phrases: string[]): string[] {
  const lowered = phrases.map((phrase) => normalizePatternSearchText(phrase));
  const ids = new Set<string>();
  for (const evidence of document.evidence) {
    const text = normalizePatternSearchText(evidenceText(evidence));
    if (!text) continue;
    if (lowered.some((phrase) => text.includes(phrase))) {
      ids.add(evidence.id);
    }
  }
  return [...ids];
}

function parseNumberWord(token: string): number | null {
  const normalized = token.toLowerCase().replace(/[^a-z0-9]/g, '');
  const numeric = Number(normalized);
  if (Number.isFinite(numeric) && numeric > 0) return numeric;
  const dictionary: Record<string, number> = {
    one: 1,
    two: 2,
    three: 3,
    four: 4,
    five: 5,
    six: 6,
    seven: 7,
    eight: 8,
    nine: 9,
    ten: 10,
    eleven: 11,
    twelve: 12,
    twenty: 20,
    thirty: 30,
    sixty: 60,
    seventytwo: 72,
    seventy: 70,
    ninety: 90,
    hundred: 100,
  };
  return dictionary[normalized] ?? null;
}

function extractDurationToken(
  text: string,
): { amount: number; unit: 'day' | 'month' | 'year' | 'hour'; label: string } | null {
  const match = /\b(?:within|for|term of|period of|initial term of)?\s*(\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|twenty|thirty|sixty|seventy[-\s]?two|ninety|hundred)\s*(?:\(\s*\d+\s*\))?\s*(day|days|month|months|year|years|hour|hours)\b/i.exec(
    normalizeWhitespace(text),
  );
  if (!match?.[1] || !match[2]) return null;
  const amount = parseNumberWord(match[1]);
  if (!amount) return null;
  const unitToken = match[2].toLowerCase();
  const unit =
    unitToken.startsWith('day') ? 'day' :
    unitToken.startsWith('month') ? 'month' :
    unitToken.startsWith('year') ? 'year' :
    'hour';
  return {
    amount,
    unit,
    label: `${amount} ${unit}${amount === 1 ? '' : 's'}`,
  };
}

function findFirstRegexValue(document: NormalizedNodeDocument, regexes: RegExp[]): {
  value: string | null;
  evidenceAnchors: string[];
} {
  for (const regex of regexes) {
    const match = regex.exec(document.text_preview);
    if (match?.[1]) {
      return {
        value: normalizeWhitespace(match[1]),
        evidenceAnchors: findEvidenceIdsByRegex(document, regex),
      };
    }
  }
  return { value: null, evidenceAnchors: [] };
}

function determineDocumentTypeProfile(
  document: NormalizedNodeDocument,
): ContractDocumentTypeProfile | null {
  const type = (document.document_type ?? '').toLowerCase();
  const textLower = document.text_preview.toLowerCase();
  const debrisLike =
    /\bdebris\b|\bvegetative\b|\bstump\b|\bdemolition\b|\bhazard(?:ous)?\b|\bwaterway\b|\bright[- ]of[- ]way\b|\breduction site\b|\bdms\b/.test(
      textLower,
    );
  const disasterLike =
    /\bemergency\b|\bdisaster\b|\bfema\b|\bstorm\b|\bhurricane\b|\bdeclared event\b|\bdeclaration\b/.test(
      textLower,
    ) || document.section_signals.fema_reference_present === true;

  if (type.includes('contract') && (debrisLike || disasterLike)) {
    return 'fema_disaster_recovery_debris_contract';
  }
  if (debrisLike && disasterLike) {
    return 'fema_disaster_recovery_debris_contract';
  }
  return null;
}

function buildPatternMatch(
  patternId: string,
  input: {
    confidence: number;
    evidenceAnchors: string[];
    semanticSlots?: Record<string, unknown>;
    matchedPhrases?: string[];
    conflict?: boolean;
  },
): DetectedClausePattern | null {
  const definition = CLAUSE_PATTERN_LIBRARY_V1_BY_ID.get(patternId);
  if (!definition) return null;
  return {
    pattern_id: definition.pattern_id,
    pattern_name: definition.pattern_name,
    family: definition.family,
    confidence: input.confidence,
    evidence_anchors: uniqueStrings(input.evidenceAnchors),
    semantic_slots: input.semanticSlots ?? {},
    matched_phrases: uniqueStrings(input.matchedPhrases ?? []),
    conflict: input.conflict ?? false,
  };
}

function detectExecutionBasedTerm(ctx: PatternDetectionContext): DetectedClausePattern | null {
  const duration = extractDurationToken(ctx.text);
  if (!duration) return null;
  const executionLike =
    /\b(term|initial term|agreement)[^.]{0,120}?(?:from|after)\s+(?:the\s+date\s+of\s+)?(?:execution|effective)\b/i.test(
      ctx.text,
    ) || /\beffective\s+for\b/i.test(ctx.text);
  if (!executionLike) return null;

  const anchorBasis =
    /\bfrom\s+(?:the\s+date\s+of\s+)?effective\b/i.test(ctx.text)
      ? 'effective_date'
      : 'executed_date';
  return buildPatternMatch('execution_based_term', {
    confidence: 0.84,
    evidenceAnchors: uniqueStrings([
      ...findEvidenceIdsByRegex(ctx.document, /(?:term|initial term|agreement)[^.]{0,120}?(?:from|after)\s+(?:the\s+date\s+of\s+)?(?:execution|effective)/i),
      ...findEvidenceIdsByRegex(ctx.document, /\b(\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|twenty|thirty|sixty|seventy[-\s]?two|ninety)\s+(?:day|days|month|months|year|years)\b/i),
    ]),
    semanticSlots: {
      initial_term_length: duration.label,
      expiration_basis: anchorBasis,
    },
    matchedPhrases: ['execution-based term'],
  });
}

function detectActivationPattern(
  ctx: PatternDetectionContext,
  patternId: 'ntp_activation' | 'task_order_activation' | 'disaster_triggered_activation',
  opts: {
    phrases: string[];
    triggerType: string;
    performanceBasis: string;
    contextRegexes: RegExp[];
  },
): DetectedClausePattern | null {
  const matchedPhrases = opts.phrases.filter((phrase) =>
    ctx.normalizedText.includes(normalizePatternSearchText(phrase)),
  );
  if (matchedPhrases.length === 0) return null;
  const phraseEvidenceAnchors = findEvidenceIdsByPhrases(ctx.document, opts.phrases);
  const contextMatched = opts.contextRegexes.some((regex) => regex.test(ctx.text));
  const contextEvidenceAnchors = findEvidenceIdsByRegexes(ctx.document, opts.contextRegexes);
  if (!contextMatched && contextEvidenceAnchors.length === 0) return null;
  const evidenceAnchors = uniqueStrings([...phraseEvidenceAnchors, ...contextEvidenceAnchors]);
  const mobilization = extractDurationToken(ctx.text.match(/(?:mobiliz|respond|commence)[^.]{0,120}/i)?.[0] ?? '');
  return buildPatternMatch(patternId, {
    confidence: 0.82,
    evidenceAnchors,
    semanticSlots: {
      activation_trigger_type: opts.triggerType,
      authorization_required: true,
      performance_start_basis: opts.performanceBasis,
      ...(mobilization ? { mobilization_sla: mobilization.label } : {}),
    },
    matchedPhrases,
  });
}

function detectSimplePhrasePattern(
  ctx: PatternDetectionContext,
  patternId: string,
  extra: {
    slotValues?: Record<string, unknown>;
    confidence?: number;
    contextRegexes?: RegExp[];
  } = {},
): DetectedClausePattern | null {
  const definition = CLAUSE_PATTERN_LIBRARY_V1_BY_ID.get(patternId);
  if (!definition) return null;
  const matchedPhrases = definition.trigger_phrases.filter((phrase) =>
    ctx.normalizedText.includes(normalizePatternSearchText(phrase)),
  );
  if (matchedPhrases.length === 0) return null;
  const phraseEvidenceAnchors = findEvidenceIdsByPhrases(ctx.document, definition.trigger_phrases);
  const contextRegexes = extra.contextRegexes ?? [];
  const contextEvidenceAnchors = findEvidenceIdsByRegexes(ctx.document, contextRegexes);
  const contextMatched = contextRegexes.length === 0
    || contextRegexes.some((regex) => regex.test(ctx.text))
    || contextEvidenceAnchors.length > 0;
  if (!contextMatched) return null;
  const evidenceAnchors = uniqueStrings([...phraseEvidenceAnchors, ...contextEvidenceAnchors]);
  return buildPatternMatch(patternId, {
    confidence: extra.confidence ?? 0.74,
    evidenceAnchors,
    semanticSlots: extra.slotValues ?? {},
    matchedPhrases,
  });
}

function detectMobilizationDeadline(ctx: PatternDetectionContext): DetectedClausePattern | null {
  const clause = ctx.text.match(/(?:mobiliz|respond|commence)[^.]{0,120}/i)?.[0] ?? null;
  const duration = clause ? extractDurationToken(clause) : null;
  const evidenceAnchors = findEvidenceIdsByRegex(ctx.document, /(?:mobiliz|respond|commence)[^.]{0,120}/i);
  if (!duration && evidenceAnchors.length === 0) return null;
  return buildPatternMatch('mobilization_deadline', {
    confidence: 0.8,
    evidenceAnchors,
    semanticSlots: duration ? { mobilization_sla: duration.label } : {},
    matchedPhrases: ['mobilization deadline'],
  });
}

function detectClausePatterns(document: NormalizedNodeDocument): DetectedClausePattern[] {
  const text = normalizeWhitespace(
    [
      document.text_preview,
      ...document.evidence.map((evidence) => evidenceText(evidence)),
    ].join(' '),
  );
  const ctx: PatternDetectionContext = {
    document,
    text,
    normalizedText: normalizePatternSearchText(text),
  };

  return [
    detectExecutionBasedTerm(ctx),
    detectActivationPattern(ctx, 'ntp_activation', {
      phrases: ['notice to proceed', 'written notice to proceed'],
      triggerType: 'notice_to_proceed',
      performanceBasis: 'after_notice_to_proceed',
      contextRegexes: [
        /\b(?:notice to proceed|written notice to proceed)\b[^.]{0,120}\b(?:begin|commence|mobiliz|respond|work|perform|issued?)\b/i,
        /\b(?:begin|commence|mobiliz|respond|work|perform)\b[^.]{0,120}\b(?:notice to proceed|written notice to proceed)\b/i,
      ],
    }),
    detectActivationPattern(ctx, 'task_order_activation', {
      phrases: ['task order', 'work order', 'written authorization'],
      triggerType: 'task_order',
      performanceBasis: 'after_task_order_or_work_order',
      contextRegexes: [
        /\b(?:task order|work order|written authorization)\b[^.]{0,140}\b(?:authorize|authorized|issue|issued|begin|commence|perform|start|activation?)\b/i,
        /\bno work\b[^.]{0,140}\b(?:task order|work order|written authorization)\b/i,
        /\b(?:task order|work order|written authorization)\b[^.]{0,140}\b(?:required|must be issued|must be executed|prior to work|before work)\b/i,
      ],
    }),
    detectActivationPattern(ctx, 'disaster_triggered_activation', {
      phrases: ['declaration of emergency', 'declared disaster', 'storm event', 'catastrophic event'],
      triggerType: 'disaster_trigger',
      performanceBasis: 'after_declared_event',
      contextRegexes: [
        /\b(?:declaration of emergency|declared disaster|storm event|catastrophic event)\b[^.]{0,140}\b(?:activate|activation|trigger|authorize|authorized|begin|commence|services?)\b/i,
        /\b(?:services?|work)\b[^.]{0,140}\b(?:declaration of emergency|declared disaster|storm event|catastrophic event)\b/i,
      ],
    }),
    detectSimplePhrasePattern(ctx, 'renewal_option'),
    detectSimplePhrasePattern(ctx, 'unit_rate_schedule', {
      slotValues: {
        rate_schedule_present: document.fact_map.rate_schedule_present?.value === true,
        rate_schedule_pages: document.fact_map.rate_schedule_pages?.value ?? null,
      },
      confidence:
        document.fact_map.rate_schedule_present?.value === true
          || document.section_signals.rate_section_present === true
          ? 0.86
          : 0.72,
    }),
    detectSimplePhrasePattern(ctx, 'not_to_exceed', {
      slotValues: {
        contract_ceiling: document.fact_map.contract_ceiling?.value ?? null,
        contract_ceiling_type: classifyContractCeiling({
          totalCeilingAmount:
            typeof document.fact_map.contract_ceiling?.value === 'number'
              ? document.fact_map.contract_ceiling.value
              : null,
          machineClassification: document.fact_map.contract_ceiling?.machine_classification ?? null,
          text,
          rateSchedulePresent:
            document.fact_map.rate_schedule_present?.value === true
            || document.section_signals.rate_section_present === true,
        }),
      },
      confidence:
        document.fact_map.contract_ceiling?.value != null
        || document.fact_map.contract_ceiling?.machine_classification === 'rate_price_no_ceiling'
          ? 0.86
          : 0.68,
    }),
    detectSimplePhrasePattern(ctx, 'no_guarantee_quantity', { slotValues: { no_guarantee_quantity: true } }),
    detectSimplePhrasePattern(ctx, 'pass_through_disposal', { slotValues: { disposal_fee_treatment: 'pass_through' } }),
    detectSimplePhrasePattern(ctx, 'monitoring_dependency', {
      slotValues: { monitoring_required: true },
      contextRegexes: [
        /\b(?:debris monitor|monitoring|verified by the monitor)\b[^.]{0,160}\b(?:invoice|payment|reimburse|load ticket|haul ticket|ticket|manifest|certif|verify|approved|approval)\b/i,
        /\b(?:invoice|payment|reimburse|load ticket|haul ticket|ticket|manifest|certif|verify|approved|approval)\b[^.]{0,160}\b(?:debris monitor|monitoring|verified by the monitor)\b/i,
      ],
    }),
    detectSimplePhrasePattern(ctx, 'ticket_load_documentation', {
      slotValues: { billing_documentation_required: true },
      contextRegexes: [
        /\b(?:load ticket|haul ticket|truck certification|manifest|tower log)\b[^.]{0,160}\b(?:invoice|payment|reimburse|submit|include|support|approved|approval)\b/i,
        /\b(?:invoice|payment|reimburse|submit|include|support|approved|approval)\b[^.]{0,160}\b(?:load ticket|haul ticket|truck certification|manifest|tower log)\b/i,
      ],
    }),
    detectSimplePhrasePattern(ctx, 'fema_eligibility_restriction', {
      slotValues: { fema_eligibility_gate: true },
      confidence: document.section_signals.fema_reference_present === true ? 0.82 : 0.72,
      contextRegexes: [
        /\b(?:fema[- ]eligible|eligible work|eligible costs|ineligible work|non[- ]reimbursable|not reimbursable)\b[^.]{0,180}\b(?:payment|invoice|reimburse|cost|costs|expense|expenses|scope|work|limited|only|approved)\b/i,
        /\b(?:payment|invoice|reimburse|cost|costs|expense|expenses|scope|work)\b[^.]{0,180}\b(?:fema[- ]eligible|eligible work|eligible costs|ineligible work|non[- ]reimbursable|not reimbursable)\b/i,
      ],
    }),
    detectMobilizationDeadline(ctx),
    detectSimplePhrasePattern(ctx, 'insurance_bond_requirements'),
    detectSimplePhrasePattern(ctx, 'subcontract_controls'),
    detectSimplePhrasePattern(ctx, 'audit_record_retention'),
    detectSimplePhrasePattern(ctx, 'termination_convenience_or_cause'),
  ].filter((pattern): pattern is DetectedClausePattern => pattern != null);
}

function fieldFamilyContainer(): FieldFamilies {
  return {
    contract_identity: {},
    term_model: {},
    activation_model: {},
    scope_model: {},
    pricing_model: {},
    documentation_model: {},
    compliance_model: {},
    payment_model: {},
  };
}

function setField(
  families: FieldFamilies,
  fieldId: ContractFieldId,
  input: {
    value: unknown;
    state: ContractFieldState;
    evidenceAnchors?: string[];
    sourceFactIds?: string[];
    patternIds?: string[];
    confidence?: number | null;
    notes?: string[];
  },
): void {
  const definition = LANGUAGE_ENGINE_FIELDS_V1_BY_ID.get(fieldId);
  if (!definition) return;
  const field: ContractFieldAnalysis = {
    field_id: definition.field_id,
    label: definition.label,
    object_family: definition.object_family,
    value_type: definition.value_type,
    value: input.value,
    state: input.state,
    criticality: definition.criticality,
    confidence: input.confidence ?? null,
    evidence_anchors: uniqueStrings(input.evidenceAnchors ?? []),
    source_fact_ids: uniqueStrings(input.sourceFactIds ?? []),
    pattern_ids: uniqueStrings(input.patternIds ?? []),
    notes: uniqueStrings(input.notes ?? []),
  };
  families[definition.object_family][fieldId] = field;
}

function stateFromFact(
  value: unknown,
  derivationStatus: string | undefined,
  _fallbackCriticality: ContractCriticality,
  diagnostic?: PipelineFact['evidence_diagnostic'],
): ContractFieldState {
  void _fallbackCriticality;
  if (value == null || value === '') return 'missing_critical';
  if (diagnostic === 'evidence_ambiguous_or_contradictory') return 'conflicted';
  if (derivationStatus === 'calculated' || diagnostic) return 'derived';
  return 'explicit';
}

function findScopeCategoryEvidence(document: NormalizedNodeDocument): string[] {
  return findEvidenceIdsByPhrases(document, [
    'debris',
    'vegetative',
    'waterway',
    'right-of-way',
    'stump',
    'hazard',
    'demolition',
    'monitoring',
    'disposal',
    'push',
    'reduction site',
  ]);
}

function buildFieldFamilies(
  document: NormalizedNodeDocument,
  patterns: DetectedClausePattern[],
  profile: ContractDocumentTypeProfile | null,
): { families: FieldFamilies; scopeCategoryEvidenceAnchors: string[] } {
  const families = fieldFamilyContainer();
  const patternById = new Map(patterns.map((pattern) => [pattern.pattern_id, pattern] as const));

  const contractorResolution = resolveContractorIdentity(document);
  const contractorFact = document.fact_map.contractor_name ?? null;
  if (contractorResolution.conflict) {
    setField(families, 'contractor_name', {
      value: contractorResolution.candidates.map((candidate) => candidate.value),
      state: 'conflicted',
      evidenceAnchors: contractorResolution.candidates.flatMap((candidate) => candidate.evidenceAnchors),
      sourceFactIds: uniqueStrings(contractorResolution.candidates.flatMap((candidate) => candidate.sourceFactIds)),
      confidence: contractorResolution.confidence ?? contractorFact?.confidence ?? 0.42,
      notes: contractorResolution.notes,
    });
  } else {
    const resolvedContractorValue =
      contractorResolution.selected?.value
      ?? contractorFact?.value
      ?? null;
    setField(families, 'contractor_name', {
      value: resolvedContractorValue,
      state: stateFromFact(
        resolvedContractorValue,
        contractorFact?.derivation_status,
        'P1',
        contractorFact?.evidence_diagnostic,
      ),
      evidenceAnchors: resolvedContractorValue === contractorFact?.value ? contractorFact?.evidence_refs ?? [] : [],
      sourceFactIds:
        contractorResolution.selected?.sourceFactIds
        ?? (contractorFact ? ['contractor_name'] : []),
      confidence:
        contractorResolution.confidence
        ?? contractorFact?.confidence
        ?? null,
      notes: contractorResolution.notes,
    });
  }

  const ownerFact = document.fact_map.owner_name ?? null;
  setField(families, 'owner_name', {
    value: ownerFact?.value ?? null,
    state: stateFromFact(ownerFact?.value ?? null, ownerFact?.derivation_status, 'P2', ownerFact?.evidence_diagnostic),
    evidenceAnchors: ownerFact?.evidence_refs ?? [],
    sourceFactIds: ownerFact ? ['owner_name'] : [],
    confidence: ownerFact?.confidence ?? null,
  });

  const contractNumber = findFirstRegexValue(document, [
    /(?:contract\s*(?:number|no\.?)|agreement\s*(?:number|no\.?))\s*[:#-]?\s*([A-Z0-9\-]+)/i,
  ]);
  setField(families, 'contract_number', {
    value:
      asString(document.typed_fields.contract_number)
      ?? asString(document.structured_fields.contract_number)
      ?? contractNumber.value,
    state: stateFromFact(
      asString(document.typed_fields.contract_number)
      ?? asString(document.structured_fields.contract_number)
      ?? contractNumber.value,
      undefined,
      'P2',
    ),
    evidenceAnchors: contractNumber.evidenceAnchors,
    confidence: contractNumber.value ? 0.7 : null,
  });

  const solicitationNumber = findFirstRegexValue(document, [
    /(?:solicitation\s*(?:number|no\.?)|rfp\s*(?:number|no\.?)|bid\s*(?:number|no\.?))\s*[:#-]?\s*([A-Z0-9\-]+)/i,
  ]);
  setField(families, 'solicitation_number', {
    value: asString(document.typed_fields.solicitation_number) ?? solicitationNumber.value,
    state: stateFromFact(
      asString(document.typed_fields.solicitation_number) ?? solicitationNumber.value,
      undefined,
      'P3',
    ),
    evidenceAnchors: solicitationNumber.evidenceAnchors,
    confidence: solicitationNumber.value ? 0.64 : null,
  });

  const executedFact = document.fact_map.executed_date ?? null;
  setField(families, 'executed_date', {
    value: executedFact?.value ?? null,
    state: executedFact?.evidence_diagnostic === 'evidence_ambiguous_or_contradictory' ? 'conflicted'
      : executedFact?.evidence_diagnostic ? 'missing_critical'
      : stateFromFact(executedFact?.value ?? null, executedFact?.derivation_status, 'P1'),
    evidenceAnchors: executedFact?.evidence_refs ?? [],
    sourceFactIds: executedFact ? ['executed_date'] : [],
    confidence: executedFact?.confidence ?? null,
    notes: executedFact?.missing_source_context ?? [],
  });

  const qualifiedExtraction = hasContractDateResolution(document.typed_fields, document.structured_fields);
  const effectiveDateDetection = qualifiedExtraction ? { value: null, evidenceAnchors: [] } : findFirstRegexValue(document, [
    /effective\s+(?:date\s+of\s+(?:this|the)\s+(?:agreement|contract)\s+is|as\s+of)\s*[:#-]?\s*([A-Za-z]+\s+\d{1,2},\s+\d{4}|\d{1,2}[\/\-]\d{1,2}[\/\-]\d{2,4})/i,
  ]);
  const typedEffectiveDate = Object.hasOwn(document.structured_fields, 'effective_date')
    ? asString(document.structured_fields.effective_date)
    : asString(document.typed_fields.effective_date);
  const effectiveInheritsExecution = !qualifiedExtraction &&
    /\beffective\s+(?:date|upon)\b[^.]{0,80}\bexecution\b/i.test(document.text_preview)
      && executedFact?.value != null;
  const directEffectiveDate = typedEffectiveDate ?? effectiveDateDetection.value;
  const effectiveAssessment = assessValueEvidence({
    documentId: document.document_id,
    value: directEffectiveDate,
    evidence: document.evidence,
    role: claimRoleForPipelineFact('contract', 'effective_date'),
    preferredRefs: effectiveDateDetection.evidenceAnchors,
  });
  setField(families, 'effective_date', {
    value:
      directEffectiveDate
      ?? (effectiveInheritsExecution ? executedFact?.value ?? null : null),
    state:
      directEffectiveDate
        ? stateFromFact(directEffectiveDate, undefined, 'P1', effectiveAssessment.diagnostic ?? undefined)
        : effectiveInheritsExecution
          ? 'derived'
          : 'missing_critical',
    evidenceAnchors: directEffectiveDate
      ? effectiveAssessment.supported.map((item) => item.id)
      : effectiveInheritsExecution ? executedFact?.evidence_refs ?? [] : [],
    sourceFactIds:
      directEffectiveDate
        ? ['effective_date']
        : executedFact?.value
          ? ['executed_date']
          : [],
    patternIds: effectiveInheritsExecution ? ['execution_based_term'] : [],
    confidence:
      directEffectiveDate
        ? 0.72
        : effectiveInheritsExecution
          ? 0.62
          : null,
    notes: effectiveInheritsExecution
      ? ['Effective date was inferred from execution-linked effective-date language.']
      : [],
  });

  const executionPattern = patternById.get('execution_based_term') ?? null;
  setField(families, 'initial_term_length', {
    value: executionPattern?.semantic_slots.initial_term_length ?? null,
    state: executionPattern?.semantic_slots.initial_term_length ? 'explicit' : 'missing_critical',
    evidenceAnchors: executionPattern?.evidence_anchors ?? [],
    patternIds: executionPattern ? [executionPattern.pattern_id] : [],
    confidence: executionPattern ? executionPattern.confidence : null,
  });

  const expirationFact = document.fact_map.expiration_date ?? null;
  const termEndFact = qualifiedExtraction ? null : document.fact_map.term_end_date ?? null;
  setField(families, 'expiration_date', {
    value: expirationFact?.value ?? termEndFact?.value ?? null,
    state: stateFromFact(
      expirationFact?.value ?? termEndFact?.value ?? null,
      expirationFact?.derivation_status ?? termEndFact?.derivation_status,
      'P1',
      expirationFact?.evidence_diagnostic ?? termEndFact?.evidence_diagnostic,
    ),
    evidenceAnchors: expirationFact?.evidence_refs ?? termEndFact?.evidence_refs ?? [],
    sourceFactIds: expirationFact ? ['expiration_date'] : termEndFact ? ['term_end_date'] : [],
    patternIds:
      executionPattern
      && (expirationFact?.derivation_dependency?.source_field === 'term_end_date'
        || termEndFact?.derivation_dependency != null)
        ? [executionPattern.pattern_id]
        : [],
    confidence: expirationFact?.confidence ?? termEndFact?.confidence ?? null,
  });

  const activationPatterns = [
    patternById.get('ntp_activation'),
    patternById.get('task_order_activation'),
    patternById.get('disaster_triggered_activation'),
  ].filter((pattern): pattern is DetectedClausePattern => pattern != null);
  const activationValues = uniqueStrings(
    activationPatterns.map((pattern) => asString(pattern.semantic_slots.activation_trigger_type)),
  );
  const performanceValues = uniqueStrings(
    activationPatterns.map((pattern) => asString(pattern.semantic_slots.performance_start_basis)),
  );
  const mobilizationPattern = patternById.get('mobilization_deadline') ?? null;
  const mobilizationValue =
    asString(mobilizationPattern?.semantic_slots.mobilization_sla)
      ?? activationPatterns
        .map((pattern) => asString(pattern.semantic_slots.mobilization_sla))
        .find(Boolean)
      ?? null;

  setField(families, 'activation_trigger_type', {
    value: activationValues.length > 1 ? activationValues : activationValues[0] ?? null,
    state: activationValues.length > 0 ? 'conditional' : profile ? 'missing_critical' : 'missing_critical',
    evidenceAnchors: activationPatterns.flatMap((pattern) => pattern.evidence_anchors),
    patternIds: activationPatterns.map((pattern) => pattern.pattern_id),
    confidence: activationPatterns[0]?.confidence ?? null,
    notes: activationValues.length > 0
      ? ['Activation dependency detected; trigger satisfaction is not resolved by the contract alone.']
      : [],
  });

  setField(families, 'authorization_required', {
    value: activationPatterns.length > 0 ? true : null,
    state: activationPatterns.length > 0 ? 'conditional' : profile ? 'missing_critical' : 'missing_critical',
    evidenceAnchors: activationPatterns.flatMap((pattern) => pattern.evidence_anchors),
    patternIds: activationPatterns.map((pattern) => pattern.pattern_id),
    confidence: activationPatterns.length > 0 ? 0.78 : null,
  });

  setField(families, 'performance_start_basis', {
    value: performanceValues.length > 1 ? performanceValues : performanceValues[0] ?? null,
    state: performanceValues.length > 0 ? 'conditional' : profile ? 'missing_critical' : 'missing_critical',
    evidenceAnchors: activationPatterns.flatMap((pattern) => pattern.evidence_anchors),
    patternIds: activationPatterns.map((pattern) => pattern.pattern_id),
    confidence: activationPatterns[0]?.confidence ?? null,
  });

  setField(families, 'mobilization_sla', {
    value: mobilizationValue,
    state: mobilizationValue ? 'conditional' : activationPatterns.length > 0 ? 'missing_critical' : 'missing_critical',
    evidenceAnchors: uniqueStrings([
      ...(mobilizationPattern?.evidence_anchors ?? []),
      ...activationPatterns.flatMap((pattern) => pattern.evidence_anchors),
    ]),
    patternIds: uniqueStrings([
      ...(mobilizationPattern ? [mobilizationPattern.pattern_id] : []),
      ...activationPatterns.map((pattern) => pattern.pattern_id),
    ]),
    confidence: mobilizationPattern?.confidence ?? null,
  });

  const rateFact = document.fact_map.rate_schedule_present ?? null;
  const ratePagesFact = document.fact_map.rate_schedule_pages ?? null;
  setField(families, 'rate_schedule_present', {
    value: rateFact?.value === true ? true : null,
    state: rateFact?.value === true ? 'explicit' : 'missing_critical',
    evidenceAnchors: rateFact?.evidence_refs ?? [],
    sourceFactIds: rateFact ? ['rate_schedule_present'] : [],
    confidence: rateFact?.value === true ? rateFact.confidence : null,
    patternIds: patternById.has('unit_rate_schedule') ? ['unit_rate_schedule'] : [],
  });
  setField(families, 'rate_schedule_pages', {
    value: ratePagesFact?.value ?? null,
    state: ratePagesFact?.value ? 'explicit' : rateFact?.value === true ? 'missing_critical' : 'missing_critical',
    evidenceAnchors: ratePagesFact?.evidence_refs ?? rateFact?.evidence_refs ?? [],
    sourceFactIds: ratePagesFact ? ['rate_schedule_pages'] : [],
    confidence: ratePagesFact?.confidence ?? null,
    patternIds: patternById.has('unit_rate_schedule') ? ['unit_rate_schedule'] : [],
  });

  const pricingApplicabilityExplicit =
    (
      /compensation shall be based on the unit prices[^.]{0,80}(?:exhibit|schedule)/i.test(
        document.text_preview,
      )
      || /\bat the unit prices specified[^.]{0,120}(?:unit rate price form|fee schedule|exhibit)/i.test(
        document.text_preview,
      )
      || /\b(?:exhibit|attachment)\s+[a-z]\b[^.]{0,120}\bfee schedule\b/i.test(document.text_preview)
      || /\bin accordance with[^.]{0,120}\bfee schedule\b/i.test(document.text_preview)
    )
    && !patternById.has('pass_through_disposal')
    && !patternById.has('fema_eligibility_restriction');
  setField(families, 'pricing_applicability', {
    value:
      rateFact?.value === true
        ? pricingApplicabilityExplicit
          ? 'unit_rate_schedule_controls_pricing'
          : 'requires_activation_scope_or_eligibility_resolution'
        : null,
    state:
      rateFact?.value === true
        ? pricingApplicabilityExplicit
          ? 'explicit'
          : 'conditional'
        : 'missing_critical',
    evidenceAnchors: uniqueStrings([
      ...(rateFact?.evidence_refs ?? []),
      ...(patternById.get('unit_rate_schedule')?.evidence_anchors ?? []),
      ...(patternById.get('pass_through_disposal')?.evidence_anchors ?? []),
      ...(patternById.get('fema_eligibility_restriction')?.evidence_anchors ?? []),
      ...activationPatterns.flatMap((pattern) => pattern.evidence_anchors),
    ]),
    sourceFactIds: rateFact ? ['rate_schedule_present'] : [],
    patternIds: uniqueStrings([
      ...(patternById.has('unit_rate_schedule') ? ['unit_rate_schedule'] : []),
      ...(patternById.has('pass_through_disposal') ? ['pass_through_disposal'] : []),
      ...(patternById.has('fema_eligibility_restriction') ? ['fema_eligibility_restriction'] : []),
      ...activationPatterns.map((pattern) => pattern.pattern_id),
    ]),
    confidence: rateFact?.value === true ? 0.7 : null,
    notes:
      rateFact?.value === true && !pricingApplicabilityExplicit
        ? ['Pricing presence is known, but applicability still depends on activation, scope, or eligibility context.']
        : [],
  });

  const ceilingFact = document.fact_map.contract_ceiling ?? null;
  const contractCeilingType = classifyContractCeiling({
    totalCeilingAmount:
      typeof ceilingFact?.value === 'number' ? ceilingFact.value : null,
    machineClassification: ceilingFact?.machine_classification ?? null,
    text: document.text_preview,
    rateSchedulePresent:
      rateFact?.value === true || document.section_signals.rate_section_present === true,
  });
  const rateBasedCeilingEvidenceAnchors = contractCeilingType === 'rate_based'
    ? uniqueStrings([
      ...(ceilingFact?.evidence_refs ?? []),
      ...findEvidenceIdsByRegexes(document, [...RATE_BASED_CEILING_EVIDENCE_REGEXES]),
    ])
    : [];
  const ceilingNotes = contractCeilingType === 'rate_based'
    ? [contractCeilingSummary('rate_based')]
    : [];
  setField(families, 'contract_ceiling_type', {
    value: contractCeilingType,
    state: contractCeilingType === 'total'
      ? stateFromFact(ceilingFact?.value, ceilingFact?.derivation_status, 'P1', ceilingFact?.evidence_diagnostic)
      : 'explicit',
    evidenceAnchors:
      contractCeilingType === 'total'
        ? ceilingFact?.evidence_refs ?? []
        : rateBasedCeilingEvidenceAnchors,
    sourceFactIds: ceilingFact ? ['contract_ceiling'] : [],
    confidence:
      contractCeilingType === 'total'
        ? ceilingFact?.confidence ?? null
        : contractCeilingType === 'rate_based'
          ? ceilingFact?.confidence ?? 0.78
          : 0.72,
    patternIds:
      contractCeilingType === 'none' || !patternById.has('not_to_exceed')
        ? []
        : ['not_to_exceed'],
    notes: ceilingNotes,
  });
  setField(families, 'contract_ceiling', {
    value: ceilingFact?.value ?? null,
    state:
      contractCeilingType === 'total'
        ? stateFromFact(ceilingFact?.value, ceilingFact?.derivation_status, 'P1', ceilingFact?.evidence_diagnostic)
        : contractCeilingType === 'rate_based'
          ? 'derived'
          : 'missing_critical',
    evidenceAnchors:
      contractCeilingType === 'rate_based'
        ? rateBasedCeilingEvidenceAnchors
        : ceilingFact?.evidence_refs ?? [],
    sourceFactIds: ceilingFact ? ['contract_ceiling'] : [],
    confidence:
      contractCeilingType === 'rate_based'
        ? ceilingFact?.confidence ?? 0.74
        : ceilingFact?.confidence ?? null,
    patternIds:
      contractCeilingType === 'none' || !patternById.has('not_to_exceed')
        ? []
        : ['not_to_exceed'],
    notes: ceilingNotes,
  });

  const noGuaranteePattern = patternById.get('no_guarantee_quantity') ?? null;
  setField(families, 'no_guarantee_quantity', {
    value: noGuaranteePattern ? true : null,
    state: noGuaranteePattern ? 'explicit' : 'missing_critical',
    evidenceAnchors: noGuaranteePattern?.evidence_anchors ?? [],
    patternIds: noGuaranteePattern ? [noGuaranteePattern.pattern_id] : [],
    confidence: noGuaranteePattern?.confidence ?? null,
  });

  const disposalFact = document.fact_map.disposal_fee_treatment ?? null;
  const disposalOverrideValue = typeof disposalFact?.value === 'string' ? disposalFact.value : null;
  const disposalPattern = patternById.get('pass_through_disposal') ?? null;
  setField(families, 'disposal_fee_treatment', {
    value: disposalOverrideValue ?? (disposalPattern ? 'pass_through' : null),
    state: (disposalOverrideValue !== null || disposalPattern !== null) ? 'explicit' : 'missing_critical',
    evidenceAnchors: disposalFact?.evidence_refs ?? disposalPattern?.evidence_anchors ?? [],
    patternIds: disposalPattern ? [disposalPattern.pattern_id] : [],
    confidence: disposalFact?.confidence ?? disposalPattern?.confidence ?? null,
  });

  const monitoringPattern = patternById.get('monitoring_dependency') ?? null;
  setField(families, 'monitoring_required', {
    value: monitoringPattern ? true : null,
    state: monitoringPattern ? 'conditional' : profile ? 'missing_critical' : 'missing_critical',
    evidenceAnchors: monitoringPattern?.evidence_anchors ?? [],
    patternIds: monitoringPattern ? [monitoringPattern.pattern_id] : [],
    confidence: monitoringPattern?.confidence ?? null,
  });

  const docsPattern = patternById.get('ticket_load_documentation') ?? null;
  setField(families, 'billing_documentation_required', {
    value: docsPattern ? true : null,
    state: docsPattern ? 'conditional' : profile ? 'missing_critical' : 'missing_critical',
    evidenceAnchors: uniqueStrings([
      ...(docsPattern?.evidence_anchors ?? []),
      ...(monitoringPattern?.evidence_anchors ?? []),
    ]),
    patternIds: uniqueStrings([
      ...(docsPattern ? [docsPattern.pattern_id] : []),
      ...(monitoringPattern ? [monitoringPattern.pattern_id] : []),
    ]),
    confidence: docsPattern?.confidence ?? monitoringPattern?.confidence ?? null,
  });

  const femaPattern = patternById.get('fema_eligibility_restriction') ?? null;
  setField(families, 'fema_eligibility_gate', {
    value: femaPattern ? true : null,
    state:
      femaPattern
        ? 'conditional'
        : document.section_signals.fema_reference_present === true || profile
          ? 'missing_critical'
          : 'missing_critical',
    evidenceAnchors: femaPattern?.evidence_anchors ?? [],
    patternIds: femaPattern ? [femaPattern.pattern_id] : [],
    confidence: femaPattern?.confidence ?? null,
    notes:
      !femaPattern && (document.section_signals.fema_reference_present === true || profile)
        ? ['FEMA/debris context is present, but an operational eligibility gate was not cleanly extracted.']
        : [],
  });

  return {
    families,
    scopeCategoryEvidenceAnchors: findScopeCategoryEvidence(document),
  };
}

export function buildContractPricingSelectedCategoryOverrides(
  rows: readonly ContractRateScheduleRow[],
  sourceScope: ContractPricingAssemblySourceScope,
  inputRole: ContractPricingRateScheduleInputRole,
): ReadonlyMap<ContractPricingSourceRowIdentity, string> {
  const entries: Array<readonly [ContractPricingSourceRowIdentity, string]> = [];
  for (const [sourceIndex, row] of rows.entries()) {
    const { allowedCategory } = resolveRateScheduleRowCategory(row);
    if (!allowedCategory) continue;
    entries.push([
      contractPricingSourceRowIdentity(row, sourceIndex, sourceScope, inputRole),
      allowedCategory,
    ] as const);
  }
  return new Map(entries);
}

function enrichRateScheduleRowsForPersistence(
  rows: readonly ContractRateScheduleRow[],
  pricingAssembly: ContractIntelligencePricingAssemblyContext | undefined,
): ContractRateScheduleRow[] {
  if (rows.length === 0) return [];

  return rows.map((row, index) => {
    const lookup = pricingAssembly
      ? lookupContractPricingCandidates(pricingAssembly.candidatesBySourceRow, {
          row,
          sourceIndex: index,
          sourceScope: pricingAssembly.sourceScope,
          inputRole: pricingAssembly.candidateInputRole,
        })
      : null;
    if (lookup?.state === 'identity_miss') {
      throw new ContractPricingCandidateIdentityMissError({
        sourceScope: pricingAssembly!.sourceScope,
        inputRole: pricingAssembly!.candidateInputRole,
        sourceIndex: index,
      });
    }
    const assembledCandidates = lookup?.state === 'candidates' ? lookup.candidates : [];
    const authoredValueCorrection = assembledCandidates.some(
      (candidate) => candidate.authoredValueCorrection === true,
    );
    const assembledCategories = [...new Set(
      assembledCandidates
        .map((candidate) => candidate.category)
        .filter((category): category is string => Boolean(category)),
    )];
    const assembledCategory = assembledCategories.length === 1 ? assembledCategories[0] : null;
    const { resolution, allowedCategory } = resolveRateScheduleRowCategory({
      ...row,
      category: assembledCategory ?? row.category,
    });
    const category = assembledCategory ?? allowedCategory;
    if (!category) {
      return authoredValueCorrection
        ? { ...row, authoredValueCorrection: true }
        : row;
    }

    const canonicalCategory =
      canonicalTaxonomyKeyForAllowedCategory(category)
      ?? resolution.canonical_category;

    return {
      ...row,
      category,
      source_category: row.source_category ?? category,
      canonical_category: canonicalCategory,
      category_confidence: row.category_confidence ?? resolution.category_confidence ?? (canonicalCategory ? 0.88 : null),
      ...(authoredValueCorrection ? { authoredValueCorrection: true } : {}),
    };
  });
}

export function buildContractIntelligenceRateScheduleRows(
  input: Pick<
    AnalyzeContractIntelligenceInput,
    'primaryDocument' | 'operatorRateSchedulePageHints' | 'operatorRateSchedulePageRanges'
  >,
): readonly ContractRateScheduleRow[] {
  return buildContractIntelligencePricingSourcePreparation(input).rows;
}

function pageNumberFromUnknownRow(value: unknown): number | null {
  const record = asRecord(value);
  if (!record) return null;
  for (const key of ['page', 'page_number', 'source_page']) {
    const candidate = record[key];
    if (typeof candidate === 'number' && Number.isSafeInteger(candidate) && candidate > 0) {
      return candidate;
    }
  }
  return null;
}

function filterPageScopedRows(
  value: unknown,
  eligiblePages: ReadonlySet<number>,
  preserveUnpaged: boolean,
): unknown {
  if (Array.isArray(value)) {
    return value.filter((entry) => {
      const page = pageNumberFromUnknownRow(entry);
      return page == null ? preserveUnpaged : eligiblePages.has(page);
    });
  }
  const record = asRecord(value);
  if (!record || !Array.isArray(record.rows)) return value;
  return {
    ...record,
    rows: record.rows.filter((entry) => {
      const page = pageNumberFromUnknownRow(entry);
      return page == null ? preserveUnpaged : eligiblePages.has(page);
    }),
  };
}

/** Resolves and applies Phase 3A eligibility once for one physical source. */
export function buildContractIntelligencePricingSourcePreparation(
  input: Pick<
    AnalyzeContractIntelligenceInput,
    'primaryDocument' | 'operatorRateSchedulePageHints' | 'operatorRateSchedulePageRanges'
  >,
): ContractIntelligencePricingSourcePreparation {
  const rateSchedulePages = uniqueStrings([
    ...numberArray(input.primaryDocument.fact_map.rate_schedule_pages?.value ?? null).map(String),
    ...numberArray(input.primaryDocument.section_signals.rate_section_pages ?? null).map(String),
  ]).map((value) => Number.parseInt(value, 10));
  const operatorRateSchedulePageHints = numberArray(input.operatorRateSchedulePageHints ?? null);
  const allSourceEntries = buildContractRateScheduleSourceEntries(input.primaryDocument.evidence);
  const extraction = asRecord(input.primaryDocument.extraction_data?.extraction);
  const rawProvenanceContainer = extraction?.physical_page_provenance_v1;
  const captureState = resolveProvenanceCaptureState(rawProvenanceContainer);
  const provenanceContainer = asRecord(rawProvenanceContainer);
  // Page-range scope only governs captured paginated sources. Every other state
  // keeps its prior row-building behaviour but is labelled for what it is.
  const scopeApplies = pageScopeApplies(captureState);
  const unscopedCompatibility = !scopeApplies;
  const sourceArtifactId = typeof provenanceContainer?.source_artifact_id === 'string'
    ? provenanceContainer.source_artifact_id.trim()
    : '';
  const totalPhysicalPages = typeof provenanceContainer?.total_physical_pages === 'number'
    ? provenanceContainer.total_physical_pages
    : null;
  const sourceArtifact = {
    id: sourceArtifactId,
    source_document_id: input.primaryDocument.document_id,
  } as const;
  const scope = resolvePricingSourceScope({
    sourceArtifact,
    operatorPageRanges: input.operatorRateSchedulePageRanges ?? null,
    totalPhysicalPages,
    pageCoordinates: allSourceEntries
      .map((entry) => entry.physicalPageCoordinate)
      .filter((coordinate): coordinate is NonNullable<typeof coordinate> => coordinate != null),
    machineDetectedPages: rateSchedulePages,
  });
  const classifiedEvidence = allSourceEntries.map((entry) => {
    const result = classifyPageEligibility({
      scope,
      coordinate: entry.physicalPageCoordinate,
      sourceArtifact,
      captureState,
    });
    const coordinate = entry.physicalPageCoordinate;
    return {
      entry,
      result,
      diagnostic: Object.freeze({
        observationId: entry.id ?? `source-entry:${input.primaryDocument.document_id}`,
        sourceDocumentId: input.primaryDocument.document_id,
        sourceArtifactId: sourceArtifactId || null,
        physicalPageNumber: coordinate?.physicalPageNumber ?? null,
        scopeKind: scope.kind,
        eligibility: result.eligibility,
        reason: result.reason,
      }),
    };
  });
  const canonicalEntries = classifiedEvidence
    .filter(({ result }) => result.eligibility === 'canonical_eligible')
    .map(({ entry }) => entry);
  const eligibleAnchorIds = new Set(
    canonicalEntries
      .map((entry) => entry.id)
      .filter((id): id is string => typeof id === 'string' && id.length > 0),
  );
  const eligiblePages = new Set(
    canonicalEntries
      .map((entry) => entry.physicalPageCoordinate?.physicalPageNumber ?? null)
      .filter((page): page is number => page != null),
  );
  const allPdfTables = asArray<PdfTable>(
    asRecord(asRecord(input.primaryDocument.content_layers?.pdf)?.tables)?.tables,
  );
  const canonicalPdfTables = unscopedCompatibility
    ? allPdfTables
    : allPdfTables.filter((table) => eligibleAnchorIds.has(table.id));

  // Generic single-page priced schedule reconstruction, restricted to pages the
  // deterministic pricing source scope already admits. This never widens scope.
  const rawPricedScheduleReconstruction = asRecord(
    asRecord(input.primaryDocument.content_layers?.pdf)?.priced_schedule_reconstruction_v1,
  );
  const bindingVersionAccepted = isSupportedPricedScheduleVersion(rawPricedScheduleReconstruction?.parser_version);
  const allPricedSchedulePages = asArray<PricedSchedulePage>(rawPricedScheduleReconstruction?.pages);
  const scopedPricedScheduleReconstruction: PagePricedScheduleReconstruction = {
    // Preserve supported history; unknown/unversioned legacy rows retain only
    // the existing synthetic compatibility anchors, never modern binding.
    parser_version: isSupportedPricedScheduleVersion(rawPricedScheduleReconstruction?.parser_version)
      ? rawPricedScheduleReconstruction.parser_version : LEGACY_PRICED_SCHEDULE_RECONSTRUCTION_VERSION,
    pages: unscopedCompatibility
      ? allPricedSchedulePages
      : allPricedSchedulePages.filter((page) =>
          eligiblePages.has(page.physical_page_number)),
  };
  const persistedLayoutObservations = asRecord(
    asRecord(input.primaryDocument.content_layers?.pdf)?.layout_observations_v1,
  );
  const observationBindingContext = sourceArtifactId && totalPhysicalPages != null
    ? {
        sourceDocumentId: input.primaryDocument.document_id,
        sourceArtifactId,
        totalPhysicalPages,
      }
    : null;
  const boundLayoutObservations = bindingVersionAccepted
    ? resolvePdfLayoutObservationEvidenceByRow({
    reconstruction: scopedPricedScheduleReconstruction,
    persistedLayer: persistedLayoutObservations,
    context: observationBindingContext,
      })
    : [];
  const classifiedLayoutObservations = boundLayoutObservations.map((entry) => {
    const result = classifyPageEligibility({
      scope,
      coordinate: entry.physical_page_coordinate,
      sourceArtifact,
      captureState,
    });
    return {
      entry,
      result,
      diagnostic: Object.freeze({
        observationId: entry.id,
        sourceDocumentId: entry.source_document_id,
        sourceArtifactId: entry.source_artifact_id,
        physicalPageNumber: entry.physical_page_number,
        scopeKind: scope.kind,
        eligibility: result.eligibility,
        reason: result.reason,
      }),
    };
  });
  for (const { entry, result } of classifiedLayoutObservations) {
    if (result.eligibility === 'canonical_eligible') eligibleAnchorIds.add(entry.id);
  }
  const classified = [...classifiedEvidence, ...classifiedLayoutObservations];
  const scopedPricedSchedulePages = new Set(
    scopedPricedScheduleReconstruction.pages.map((page) => page.physical_page_number),
  );
  const effectiveRateSchedulePages = unscopedCompatibility
    ? rateSchedulePages
    : scope.authoritativePages;
  const pricingResult = buildContractRateScheduleRowsWithDiagnostics({
    documentType: input.primaryDocument.document_type,
    rateTable: unscopedCompatibility
      ? input.primaryDocument.typed_fields.rate_table
      : filterPageScopedRows(input.primaryDocument.typed_fields.rate_table, eligiblePages, true),
    canonicalRateScheduleAssembly: unscopedCompatibility
      ? input.primaryDocument.extracted_record.canonicalContractRateScheduleAssembly
      : filterPageScopedRows(
          input.primaryDocument.extracted_record.canonicalContractRateScheduleAssembly,
          eligiblePages,
          true,
        ),
    pdfTables: canonicalPdfTables,
    pricedScheduleReconstruction: scopedPricedScheduleReconstruction,
    pricedScheduleLayoutObservations: bindingVersionAccepted ? persistedLayoutObservations : null,
    pricedScheduleObservationContext: bindingVersionAccepted ? observationBindingContext : null,
    pricedScheduleDiagnosticContext: { sourceDocumentId: input.primaryDocument.document_id,
      ...(sourceArtifactId ? { sourceArtifactId } : {}) },
    rateSchedulePages: effectiveRateSchedulePages,
    rateSchedulePagePreferencePages: operatorRateSchedulePageHints,
    sourceEntries: canonicalEntries,
    defaultAnchorIds: uniqueStrings([
      ...(input.primaryDocument.fact_map.rate_schedule_present?.evidence_refs ?? []),
      ...(input.primaryDocument.fact_map.rate_schedule_pages?.evidence_refs ?? []),
    ]),
    allowUnscopedCompatibility: unscopedCompatibility,
  });
  const rows = pricingResult.rows.filter((row) => unscopedCompatibility
    || row.source_anchor_ids.some((anchorId) => eligibleAnchorIds.has(anchorId))
    // Page-priced rows deliberately retain temporary synthetic row anchors
    // until anchor-identity remediation. Admit only rows produced by the known
    // reconstruction path on a page present in both the canonical page scope
    // and the already scope-filtered reconstruction payload.
    || (row.source_kind === 'page_priced_schedule'
      && row.page != null
      && eligiblePages.has(row.page)
      && scopedPricedSchedulePages.has(row.page)));
  const observations = classified.map(({ diagnostic }) => diagnostic);
  const canonicalEligibleCount = observations
    .filter((entry) => entry.eligibility === 'canonical_eligible').length;
  const eligibility = Object.freeze({
    sourceDocumentId: input.primaryDocument.document_id,
    sourceArtifactId: sourceArtifactId || null,
    provenanceDisposition: captureState,
    pageScopeApplicable: scopeApplies,
    canonicalOutcome: resolvePricingCanonicalOutcome({
      captureState,
      scope,
      observationReasons: observations.map((observation) => observation.reason),
      rowCount: rows.length,
      roleProvenRowCount: rows.filter((row) => !(row.rate_authority?.status === 'review_required'
        && row.rate_authority.basis === 'column_roles_unverified')).length,
    }),
    scope,
    observationCount: observations.length,
    canonicalEligibleCount,
    diagnosticOnlyCount: observations.filter((entry) => entry.eligibility === 'diagnostic_only').length,
    legacyCompatibilityCount: observations.filter((entry) => entry.reason === 'legacy_compatibility').length,
    observations: Object.freeze(observations),
  });
  return Object.freeze({ rows: Object.freeze(rows), eligibility,
    ...(pricingResult.diagnostics.length ? { pricingAuthorityDiagnostics: pricingResult.diagnostics } : {}) });
}

/**
 * Preserves validated provenance at the pricing-source boundary. The rate-row
 * assembler remains the sole consumer and does not consult the additive field.
 */
export function buildContractRateScheduleSourceEntries(
  evidence: readonly EvidenceObject[],
): ContractRateScheduleSourceEntry[] {
  return evidence.map((entry) => ({
    id: entry.id,
    page: entry.location.page ?? null,
    text: evidenceText(entry),
    physicalPageCoordinate: entry.physical_page_coordinate ?? null,
  }));
}

export function analyzeContractIntelligence(
  input: AnalyzeContractIntelligenceInput,
): ContractAnalysisResult | null {
  if (input.primaryDocument.family !== 'contract') return null;

  const profile = determineDocumentTypeProfile(input.primaryDocument);
  const patterns = detectClausePatterns(input.primaryDocument);
  const { families, scopeCategoryEvidenceAnchors } = buildFieldFamilies(
    input.primaryDocument,
    patterns,
    profile,
  );
  const ownPreparation = input.pricingAssembly ? null : buildContractIntelligencePricingSourcePreparation(input);
  const authorityDiagnostics = input.pricingAssembly?.pricingAuthorityDiagnostics ?? ownPreparation?.pricingAuthorityDiagnostics;
  const structuralRateScheduleRows = input.pricingAssembly?.structuralRateScheduleRows ?? ownPreparation!.rows;
  const rateScheduleRows = enrichRateScheduleRowsForPersistence(
    structuralRateScheduleRows,
    input.pricingAssembly,
  );

  const analysisWithoutIssues: Omit<ContractAnalysisResult, 'coverage_status' | 'issues' | 'trace_summary'> = {
    document_id: input.primaryDocument.document_id,
    document_family: 'contract',
    document_type_profile: profile,
    language_engine_version: LANGUAGE_ENGINE_FIELDS_VERSION_V1,
    pattern_library_version: CLAUSE_PATTERN_LIBRARY_VERSION_V1,
    coverage_library_version: COVERAGE_LIBRARY_VERSION_V1,
    contract_identity: families.contract_identity,
    term_model: families.term_model,
    activation_model: families.activation_model,
    scope_model: families.scope_model,
    pricing_model: families.pricing_model,
    documentation_model: families.documentation_model,
    compliance_model: families.compliance_model,
    payment_model: families.payment_model,
    rate_schedule_rows: rateScheduleRows,
    ...(authorityDiagnostics?.length ? { pricing_authority_diagnostics: authorityDiagnostics } : {}),
    ...(input.pricingAssembly?.pricingSourceEligibility
      ? { pricing_source_eligibility: input.pricingAssembly.pricingSourceEligibility }
      : {}),
    clause_patterns_detected: patterns,
  };

  const evidenceById = new Map(
    input.primaryDocument.evidence.map((evidence) => [evidence.id, evidence] as const),
  );
  const coverageStatus = evaluateContractCoverage({
    documentTypeProfile: profile,
    contractAnalysis: analysisWithoutIssues,
    evidenceById,
    scopeCategoryEvidenceAnchors,
  });
  const issueEvaluation = buildContractIssues({
    contractAnalysis: {
      ...analysisWithoutIssues,
      coverage_status: coverageStatus,
    },
    confirmedGoverningScheduleResolved:
      input.confirmedGoverningScheduleResolved ?? false,
    confirmedDisposalTreatmentResolved:
      input.confirmedDisposalTreatmentResolved ?? false,
  });

  return {
    ...analysisWithoutIssues,
    coverage_status: coverageStatus,
    issues: issueEvaluation.issues,
    trace_summary: {
      detected_pattern_ids: patterns.map((pattern) => pattern.pattern_id),
      coverage_gap_ids: coverageStatus
        .filter((coverage) => coverage.operator_review_required)
        .map((coverage) => coverage.coverage_id),
      emitted_issue_ids: issueEvaluation.issues.map((issue) => issue.issue_id),
      suppressed_issues: issueEvaluation.suppressed,
      issue_anchor_summary: issueEvaluation.issues.map((issue) => ({
        issue_id: issue.issue_id,
        field_ids: issue.field_ids,
        anchor_count: issue.evidence_anchors.length,
        anchor_ids: issue.evidence_anchors,
        anchor_previews: issue.evidence_anchors
          .map((anchorId) => summarizeEvidenceAnchor(evidenceById.get(anchorId)))
          .filter((preview): preview is string => preview != null),
      })),
    },
  };
}
