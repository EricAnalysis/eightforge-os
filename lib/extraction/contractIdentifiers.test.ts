import { describe, expect, it } from 'vitest';
import { findContractIdentifierConflicts, identifierConflictGuidance } from './contractIdentifiers';
import { extractContractFields } from '@/lib/server/documentExtraction';
import { forgeDecisionGenerator } from '@/lib/forgeDecisionGenerator';

// Project truth review item 8 (2026-12-04): a heading and a purpose sentence
// that name different Edison contracts (synthetic text of that class).
const mou = [
  'MEMORANDUM OF UNDERSTANDING #4 Edison #85445',
  'The purpose of this MOU is to add line items to Statewide Contract SWC #820, Edison #85444,',
  'between the State of Tennessee and Phillips Heavy, Inc. (hereinafter "Contractor").',
].join('\n');

describe('conflicting contract identifiers', () => {
  it('keeps both identifiers with their context and chooses neither', () => {
    const conflicts = findContractIdentifierConflicts(mou);
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]).toMatchObject({ kind: 'edison', values: ['85445', '85444'] });
    expect(conflicts[0]!.occurrences.map((o) => o.value)).toEqual(['85445', '85444']);
    expect(conflicts[0]!.occurrences[1]!.context).toMatch(/purpose of this MOU/);
  });

  it('reports nothing when the document is consistent', () => {
    expect(findContractIdentifierConflicts('Edison #85444. This MOU amends Edison #85444.')).toEqual([]);
  });

  it('stores the observation on the typed contract fields without touching scalar fields', () => {
    const fields = extractContractFields(mou);
    expect(fields.identifier_conflicts?.[0]?.values).toEqual(['85445', '85444']);
    expect(fields.vendor_name).toBe('Phillips Heavy, Inc.');
  });

  it('guidance explains, cites, recommends documentation and requires an authorized decision', () => {
    const guidance = identifierConflictGuidance(findContractIdentifierConflicts(mou)[0]!, 'Phillips MOU #4');
    expect(guidance.issue).toMatch(/85445 vs 85444/);
    expect(guidance.issue).toMatch(/does not choose/);
    expect(guidance.conflictingInformation).toHaveLength(2);
    expect(guidance.recommendedDocumentation.join(' ')).toMatch(/issuing office/);
    expect(guidance.decisionRequirements.join(' ')).toMatch(/authorized person, not by automation or an AI proposal/);
  });

  it('becomes one critical human-decision item with no preselected value', () => {
    const decisions = forgeDecisionGenerator({
      documentId: 'doc-1',
      documentTitle: 'Phillips MOU #4',
      documentType: 'contract',
      facts: {},
      missingFields: [],
      derivedFields: [],
      conflicts: [],
      identifierConflicts: findContractIdentifierConflicts(mou),
    });
    expect(decisions).toHaveLength(1);
    const decision = decisions[0]!;
    expect(decision.field).toBe('contract_identifier:edison');
    expect(decision.severity).toBe('critical');
    expect(decision.answer_type).toMatch(/no automatic selection/);
    expect(decision.prompt).toMatch(/authorized decision/);
    expect(decision.reason).toMatch(/85445/);
    expect(decision.reason).toMatch(/85444/);
  });
});
