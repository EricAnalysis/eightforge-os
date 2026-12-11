import { describe, expect, it } from 'vitest';
import {
  findContractIdentifierConflicts,
  findContractIdentifiers,
  identifierConflictGuidance,
  identifierConflictsFromTypedFields,
} from './contractIdentifiers';
import { extractContractFields } from '@/lib/server/documentExtraction';
import { buildIdentifierConflictOutput } from '@/lib/skills/contractSkill';

// Exact first-page wording of the TDOT originals (76ae6ce audit evidence,
// extraction-evidence/exact-*.json). Phillips MOU #4 heading names Edison
// 85445 while its purpose names Edison 85444; the AshBritt MOU #3 control
// names Edison 85444 in both places.
const phillipsMou4Page1 = [
  'Memorandum of Understanding For Statewide Contract #820 Edison Contracts #85445',
  'This Memorandum of Understanding ("MOU") is made and entered by and between the State of Tennessee,',
  'Department of General Services, Central Procurement Office, hereinafter referred to as the "State" and',
  'Phillips Heavy Inc, hereinafter referred to as the "Contractor". The purpose of this MOU is to',
  'add one (1) county as an option and eleven (11) line-items to SWC #820, Edison Contract #85444, the',
  'Emergency Debris Removal contract between the State and the Contractor ("Contract").',
].join('\n');

const ashBrittMou3Page1 = [
  'Memorandum of Understanding For Statewide Contract #820 Edison Contracts #85444',
  'This Memorandum of Understanding ("MOU") is made and entered by and between the State of Tennessee,',
  'hereinafter referred to as the "State" and Ash Britt Inc, hereinafter referred to as the "Contractor".',
  'The purpose of this MOU is to add forty-seven (47) counties to SWC #820, Edison Contract #85444, the',
  'Emergency Debris Removal contract between the State and the Contractor ("Contract").',
].join('\n');

describe('contract identifiers are typed by the scheme their label declares', () => {
  it('reads Statewide Contract #820 as SWC and both Edison headings (plural and singular) as Edison', () => {
    const identifiers = findContractIdentifiers(phillipsMou4Page1);
    const byKind = identifiers.map((i) => `${i.kind}:${i.value}`);
    expect(byKind).toEqual(['swc:820', 'edison:85445', 'edison:85444']);
    expect(identifiers.find((i) => i.kind === 'swc')!.occurrences).toHaveLength(2);
    // A qualified label is never re-read as a generic contract number.
    expect(identifiers.some((i) => i.kind === 'contract_number')).toBe(false);
  });

  it('distinguishes memorandum, amendment, agreement and purchase order identifiers', () => {
    const text = 'MOU #4 amends Agreement No. GS-2024-17 under Amendment No. 2. Purchase Order #PO-88812 applies. Contract No. 12345 is referenced.';
    const kinds = findContractIdentifiers(text).map((i) => `${i.kind}:${i.value}`);
    expect(kinds).toEqual([
      'memorandum:4',
      'agreement:GS-2024-17',
      'amendment:2',
      'purchase_order:PO-88812',
      'contract_number:12345',
    ]);
    expect(findContractIdentifierConflicts(text)).toEqual([]);
  });

  it('assigns each occurrence its physical page when per-page text is available', () => {
    const pages = [
      { page_number: 1, text: phillipsMou4Page1 },
      { page_number: 2, text: 'Signature page. IN WITNESS WHEREOF the parties have executed this MOU.' },
    ];
    const edison = findContractIdentifiers(`${pages[0]!.text}\n${pages[1]!.text}`, pages)
      .filter((i) => i.kind === 'edison');
    expect(edison.flatMap((i) => i.occurrences.map((o) => o.page))).toEqual([1, 1]);
  });

  it('retains bounded source evidence for a long list of identifiers', () => {
    const values = Array.from({ length: 60 }, (_, index) => String(85000 + index));
    const text = `Edison Contracts #${values.join(', #')}. Edison Contract #85059.`;
    const occurrences = findContractIdentifiers(text).flatMap((identifier) => identifier.occurrences);
    expect(occurrences).toHaveLength(9);
    expect(occurrences[0]).toMatchObject({ value: '85000', listed: true, list_truncated: true });
    expect(occurrences[1]!.offset).toBeGreaterThan(occurrences[0]!.offset);
    expect(occurrences.every((occurrence) => occurrence.context.length <= 190)).toBe(true);
    expect(findContractIdentifierConflicts(text)).toEqual([]);
  });
});

describe('conflicting base-contract identifiers', () => {
  it('Phillips MOU #4: Edison 85445 versus Edison 85444, never SWC 820 versus Edison 85444', () => {
    const conflicts = findContractIdentifierConflicts(phillipsMou4Page1);
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]).toMatchObject({ kind: 'edison', values: ['85445', '85444'] });
    expect(conflicts[0]!.occurrences.map((o) => o.value)).toEqual(['85445', '85444']);
    expect(conflicts[0]!.occurrences[1]!.context).toMatch(/line-items to SWC #820, Edison Contract #85444/);
  });

  it('AshBritt MOU #3 control: one consistent Edison and SWC identifier opens no conflict', () => {
    expect(findContractIdentifierConflicts(ashBrittMou3Page1)).toEqual([]);
  });

  it('a document that lists several Edison contracts is not a conflict', () => {
    expect(findContractIdentifierConflicts(
      'Edison Contracts #85444 and #85445. This MOU applies to Edison Contract #85444 and Edison Contract #85445.',
    )).toEqual([]);
    // …unless another occurrence names a value outside the declared list.
    expect(findContractIdentifierConflicts(
      'Edison Contracts #85444 and #85445. This MOU amends Edison Contract #85446.',
    )[0]?.values).toEqual(['85444', '85445', '85446']);
  });

  it('reports nothing when the document is consistent', () => {
    expect(findContractIdentifierConflicts('Edison #85444. This MOU amends Edison #85444.')).toEqual([]);
  });

  it('stores identifiers and conflicts on the typed contract fields without touching scalar fields', () => {
    const fields = extractContractFields(phillipsMou4Page1);
    expect(fields.identifier_conflicts?.map((c) => [c.kind, c.values])).toEqual([['edison', ['85445', '85444']]]);
    expect(fields.contract_identifiers?.map((i) => `${i.kind}:${i.value}`)).toEqual(['swc:820', 'edison:85445', 'edison:85444']);
    expect(fields.vendor_name).toBe('Phillips Heavy Inc');
    expect(extractContractFields(ashBrittMou3Page1).identifier_conflicts).toEqual([]);
  });

  it('ignores stored legacy conflicts of an unqualified scheme (the false 820/85444 pair)', () => {
    expect(identifierConflictsFromTypedFields({
      identifier_conflicts: [{ kind: 'contract_number', label: 'Contract number', values: ['820', '85444'], occurrences: [] }],
    })).toEqual([]);
  });

  it('guidance explains, cites, recommends documentation and requires an authorized decision', () => {
    const guidance = identifierConflictGuidance(findContractIdentifierConflicts(phillipsMou4Page1)[0]!, 'Phillips MOU #4');
    expect(guidance.issue).toMatch(/85445 vs 85444/);
    expect(guidance.issue).toMatch(/does not choose/);
    expect(guidance.conflictingInformation).toHaveLength(2);
    expect(guidance.recommendedDocumentation.join(' ')).toMatch(/issuing office/);
    expect(guidance.decisionRequirements.join(' ')).toMatch(/authorized person, not by automation or an AI proposal/);
  });

  it('the persisted contract skill path emits one anchored human decision and a documentation task', () => {
    const fields = extractContractFields(phillipsMou4Page1, {
      pdf: { text: { pages: [{ page_number: 1, text: phillipsMou4Page1 }] } },
    });
    const output = buildIdentifierConflictOutput({
      document_id: 'doc-4',
      document_name: 'MOU _4 for Phillips Heavy Inc.pdf',
      document_title: null,
      typed_fields: fields as unknown as Record<string, unknown>,
    } as unknown as Parameters<typeof buildIdentifierConflictOutput>[0]);
    expect(output.decisions).toHaveLength(1);
    const decision = output.decisions[0]!;
    expect(decision.rule_id).toBe('contract_identifier_conflict:edison');
    expect(decision.severity).toBe('critical');
    expect(decision.observed_value).toBe('85445 vs 85444');
    expect(decision.evidence_objects.map((e) => [e.value, e.location.page])).toEqual([['85445', 1], ['85444', 1]]);
    expect(decision.primary_action?.description).toMatch(/issuer documentation/);
    expect(output.actions).toHaveLength(1);
    expect(output.actions[0]!.source_decision_ids).toEqual([decision.id]);

    const control = buildIdentifierConflictOutput({
      document_id: 'doc-3',
      document_name: 'MOU _3 for Ash Britt.pdf',
      document_title: null,
      typed_fields: extractContractFields(ashBrittMou3Page1) as unknown as Record<string, unknown>,
    } as unknown as Parameters<typeof buildIdentifierConflictOutput>[0]);
    expect(control.decisions).toEqual([]);
  });
});
