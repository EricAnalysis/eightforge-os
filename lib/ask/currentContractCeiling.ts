import type { SupabaseClient } from '@supabase/supabase-js';
import {
  contractCeilingNoteSource, contractCeilingNoteTitle, formatCeilingHold, isHeldCeilingNote, type ContractCeilingPresentation,
} from '@/lib/contracts/contractCeilingPresentation';
import { contractCeilingDocumentIds, sameContractCeilingAuthority } from '@/lib/documentPrecedence';
import { governedCeilingHold, resolveGovernedContractCeiling } from '@/lib/projectFacts';
import { readContractCeilingPresentation } from '@/lib/server/contractCeilingPresentation';
import { loadContractCeilingPrecedence } from '@/lib/server/documentPrecedence';
import { readScopedProjectCorrections, readScopedProjectFacts } from '@/lib/server/governedScopedFactRead';
import { retrieveProjectTruth } from './retrieval';
import type { AskProjectRecord, AskResponse, ClassifiedQuestion, Source } from './types';

const currency = new Intl.NumberFormat('en-US', {
  style: 'currency', currency: 'USD', maximumFractionDigits: 2, minimumFractionDigits: 0,
});

type CeilingAnswer = {
  answer: string;
  support: string[];
  sources: Source[];
  comparableCeiling?: { amount: number; documentId: string; publicationId: string; generationId: string };
};

const unavailable: CeilingAnswer = {
  answer: 'The authorized contract ceiling is unavailable.',
  support: [], sources: [],
};

function noteAnswer(note: ContractCeilingPresentation): CeilingAnswer {
  const label = contractCeilingNoteSource(note);
  return {
    answer: contractCeilingNoteTitle(note),
    support: [note.condition, label],
    sources: [{ type: 'document', label, documentId: note.documentId, documentName: note.documentName,
      page: note.amountPage, snippet: note.condition, confidence: 0, timestamp: new Date(0).toISOString() }],
  };
}

function verifiedAnswer(value: number, label: string, document: { id: string; title: string | null; name: string; created_at: string }): CeilingAnswer {
  const documentName = document.title ?? document.name;
  return {
    answer: `${label}: ${currency.format(value)}.`,
    support: [documentName],
    sources: [{ type: 'document', label, documentId: document.id, documentName, confidence: 0, timestamp: document.created_at }],
  };
}

export function isHistoricalContractCeilingQuestion(question: string): boolean {
  return !/\b(?:current|now|use (?:it )?to approve|for enforcement)\b/i.test(question)
    && /\b(?:historical|archived|superseded|previous|former|originally|before the amendment)\b/i.test(question);
}

export function formatAskCeilingAnswer(result: CeilingAnswer): string {
  return [result.answer, ...result.support].join('\n');
}

/** Use the same amount, scope, and governing-source resolution as Project Truth.
 * Document evidence may be quoted as history only on an explicit historical
 * question. The scoped observation never enters comparison or approval logic.
 */
export async function readAskContractCeiling(
  admin: SupabaseClient,
  scope: { organizationId: string; projectId: string | null },
  options: { documentId?: string; historical?: boolean } = {},
): Promise<CeilingAnswer> {
  if (options.historical && !options.documentId) {
    return { ...unavailable, answer: 'Ask from the specific contract document to see its historical ceiling.' };
  }
  if (!scope.projectId) return unavailable;
  const projectScope = { organizationId: scope.organizationId, projectId: scope.projectId };

  try {
    const precedence = await loadContractCeilingPrecedence(admin, projectScope);
    const facts = await readScopedProjectFacts(admin, projectScope.organizationId, projectScope.projectId);
    if (facts.status !== 'read') return unavailable;

    const ids = options.historical && options.documentId
      ? [options.documentId] : contractCeilingDocumentIds(precedence);
    const sourceById = new Map(precedence.documents.map((doc) => [doc.id, doc]));
    // The final recheck is required: a failed statement read, changed
    // statements, sources, relationships or ceiling generations all mean the
    // answer is no longer the current authority.
    async function isCurrentRead() {
      const current = await loadContractCeilingPrecedence(admin, projectScope);
      if (!sameContractCeilingAuthority(current, precedence, ids, { historical: options.historical })) return false;
      const currentFacts = await readScopedProjectFacts(admin, projectScope.organizationId, projectScope.projectId!);
      if (currentFacts.status !== 'read') return false;
      const identity = (read: typeof facts, id: string) => {
        const doc = read.documents.find((entry) => entry.documentId === id);
        return doc ? [doc.publicationId, doc.generationId, doc.status].join('|') : null;
      };
      return ids.every((id) => identity(currentFacts, id) === identity(facts, id));
    }

    if (options.historical && options.documentId) {
      const source = sourceById.get(options.documentId);
      const observation = facts.documents.find((doc) => doc.documentId === options.documentId);
      const values = observation?.facts.filter((fact) => fact.fieldKey === 'nte_amount') ?? [];
      const amount = values[0]?.valueNumber;
      if (!source || !['archived', 'superseded'].includes(source.authority_status ?? '')
        || !observation?.publicationId || !observation.generationId
        || !['complete', 'evidence_qualified_partial'].includes(observation.status) || values.length !== 1
        || typeof amount !== 'number' || !Number.isFinite(amount) || !await isCurrentRead()) {
        return { ...unavailable, answer: 'Verified historical ceiling evidence is unavailable for this document.' };
      }
      const result = verifiedAnswer(amount, 'Historical document ceiling', source);
      return { ...result, support: [...result.support, 'Retained document evidence only. Current governing authority is separate.'] };
    }

    const corrections = await readScopedProjectCorrections(admin, projectScope.organizationId, facts);
    if (!corrections) return unavailable;
    const ceiling = resolveGovernedContractCeiling(precedence, { documents: facts.documents, corrections });
    // V1 operational continuity (C-1): name the governing documents that hold
    // the ceiling, why, and the supported action. Served only after the final
    // freshness recheck, like every other answer here.
    const holdLines = async () => {
      const hold = governedCeilingHold(precedence, { documents: facts.documents, corrections }, precedence.documents);
      return hold && await isCurrentRead() ? formatCeilingHold(hold) : [];
    };
    if (ceiling.status === 'conflict') {
      return { ...unavailable, answer: 'The authorized contract ceiling is unavailable because governing amendments conflict.',
        support: await holdLines() };
    }

    if (ceiling.status === 'selected') {
      if (options.documentId && options.documentId !== ceiling.documentId) return unavailable;
      const source = sourceById.get(ceiling.documentId);
      if (!source) return unavailable;
      const note = await readContractCeilingPresentation(admin, projectScope, precedence, { facts, corrections });
      if (!await isCurrentRead()) return unavailable;
      const scoped = ceiling.value.origin === 'verified_scoped';
      // V1 S3: an operator correction is operator authority, not a statement of the document.
      const operator = ceiling.value.origin === 'human_correction';
      const result = verifiedAnswer(ceiling.value.value, operator ? 'Operator-corrected contract ceiling'
        : scoped ? 'Verified scoped contract ceiling' : 'Current authorized contract ceiling', source);
      if (operator) {
        result.support.push(`Recorded by an operator as a correction on ${source.title ?? source.name}; it is not a value verified from the document text.`);
      }
      const observed = facts.documents.find((doc) => doc.documentId === ceiling.documentId);
      if (!scoped && observed?.status === 'complete' && observed.publicationId && observed.generationId) {
        result.comparableCeiling = { amount: ceiling.value.value, documentId: ceiling.documentId,
          publicationId: observed.publicationId, generationId: observed.generationId };
      } else {
        result.support.push(operator
          ? 'Ask does not calculate a billing comparison from this partial document publication. Review the current Validator result for the effect of the operator correction.'
          : 'Complete authority for billing comparisons and enforcement is unavailable.');
      }
      if (note?.kind === 'future_increase' && note.documentId === ceiling.documentId) {
        const increase = noteAnswer(note);
        result.support.push(increase.answer, ...increase.support);
        result.sources = increase.sources;
      }
      return result;
    }

    const note = await readContractCeilingPresentation(admin, projectScope, precedence, { facts, corrections });
    if (!isHeldCeilingNote(note) || (options.documentId && note.documentId !== options.documentId
        && !(note.kind === 'applicability_unresolved' && note.statedDocumentId === options.documentId))
      || !await isCurrentRead()) {
      if (ceiling.status === 'unavailable' && !options.documentId) {
        const lines = await holdLines();
        if (lines.length > 0) return { ...unavailable, support: lines };
      }
      return unavailable;
    }
    const result = noteAnswer(note);
    result.support.push('The authorized ceiling is unavailable for billing comparisons and enforcement.');
    return result;
  } catch {
    return unavailable;
  }
}


export async function answerProjectContractCeiling(params: {
  admin: SupabaseClient;
  orgId: string;
  project: AskProjectRecord;
  question: ClassifiedQuestion;
}): Promise<AskResponse> {
  const { admin, orgId, project, question } = params;
  const scope = { organizationId: orgId, projectId: project.id };
  const options = { historical: isHistoricalContractCeilingQuestion(question.originalQuestion) };
  let result = await readAskContractCeiling(admin, scope, options);
  const pinned = result.comparableCeiling;
  const comparisonRequested = /\b(?:above|over|below|exceeds?|exceeded|compare|remaining)\b/i.test(question.originalQuestion);
  let comparison = pinned && comparisonRequested
    ? await retrieveProjectTruth({ admin, orgId, projectId: project.id, project, question })
      .then((retrieval) => retrieval.relationships.find((row) => row.type === 'ceiling_vs_billed'
        && row.ceiling === pinned.amount))
      .catch(() => undefined)
    : undefined;
  if (comparison && pinned) {
    result = await readAskContractCeiling(admin, scope, options);
    const current = result.comparableCeiling;
    if (!current || current.amount !== pinned.amount || current.documentId !== pinned.documentId
      || current.publicationId !== pinned.publicationId || current.generationId !== pinned.generationId) {
      comparison = undefined;
    }
  }
  const answer = formatAskCeilingAnswer(result) + (comparison && 'message' in comparison ? '\n\n' + comparison.message : '');
  return {
    answer, sources: result.sources, relationships: comparison ? [comparison] : undefined,
    confidence: result.comparableCeiling != null ? 'high' : result.sources.length > 0 ? 'medium' : 'low',
    confidenceScore: result.comparableCeiling != null ? 96 : result.sources.length > 0 ? 65 : 0,
    validationState: result.comparableCeiling != null ? 'Confirmed' : 'Requires Review',
    intent: question.intent, retrievalUsed: comparison ? 'relationships' : 'documents',
    originalQuestion: question.originalQuestion, projectId: project.id, orgId, createdAt: new Date().toISOString(),
  };
}
