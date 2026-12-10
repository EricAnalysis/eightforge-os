import { ceilingAvailabilityMessage, type ProjectContractCeiling } from '@/lib/contracts/contractCeilingApplicability';
import type { Source } from '@/lib/ask/types';

export function isCeilingFactKey(field: string | undefined): boolean {
  return /^(?:nteamount|contractceiling)$/.test((field ?? '').toLowerCase().replace(/[_ -]/g, ''));
}

export function asksAboutContractCeiling(question: string): boolean {
  return /\b(?:ceiling|not[- ]to[- ]exceed|nte|contractual (?:cap|limit)|contract (?:cap|limit))\b/i.test(question);
}

export function ceilingQuestionDate(question: string): { asOfDate?: string; needsDate?: boolean } {
  // Invoice periods must be specified. The current ceiling cannot establish a
  // historical overrun or current headroom.
  const dates = [...new Set(question.match(/\b\d{4}-\d{2}-\d{2}\b/g) ?? [])];
  if (dates.length === 1) return { asOfDate: dates[0] };
  return { needsDate: dates.length > 1
    || /\b(?:original|historical|previous|before|retroactive|prior|as of|in effect on|invoices?|period|exceed(?:ed|s)?|approach(?:ing)?|over|under|remaining)\b/i.test(question.replace(/not[- ]to[- ]exceed/gi, 'NTE')) };
}

export function describeAskContractCeiling(ceiling: ProjectContractCeiling | null | undefined, question: string) {
  const { asOfDate, needsDate } = ceilingQuestionDate(question);
  const amount = ceiling?.amount;
  const selected = ceiling?.status === 'selected' && amount != null;
  const sources: Source[] = (ceiling?.documentIds ?? []).map((documentId) => ({
    type: 'document',
    label: selected ? 'Governing ceiling instrument' : 'Contractual ceiling evidence',
    documentId, page: ceiling?.sourcePage ?? undefined, factId: ceiling?.factId ?? undefined,
    confidence: selected ? 100 : 0, timestamp: ceiling?.asOfDate ?? new Date(0).toISOString(),
  }));
  const currency = amount == null ? null : new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(amount);
  const label = asOfDate ? 'Contractual ceiling on ' + asOfDate : 'Current governing contractual ceiling';
  const answer = needsDate
    ? 'The comparison is unavailable without dated cumulative billing evidence. Provide one billing or effective date in YYYY-MM-DD format to check the applicable ceiling, or open Validator for cumulative billing findings.'
    : selected
      ? label + ' is ' + currency + (ceiling?.effectiveDate ? ', effective from ' + ceiling.effectiveDate : '') + '.'
      : ceilingAvailabilityMessage(ceiling) + (ceiling?.status === 'estimate' && currency ? ' The source estimate is ' + currency + '.' : '');
  return { answer, sources, selected };
}
