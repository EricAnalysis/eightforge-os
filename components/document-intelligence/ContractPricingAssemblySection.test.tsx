import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { ContractPricingAssemblyRow } from '@/lib/contracts/contractPricingAssembly';
import {
  ContractPricingAssemblySection,
  ExpandablePricingDescription,
} from './FactLedger';

function makePricingRow(
  overrides: Partial<ContractPricingAssemblyRow> = {},
): ContractPricingAssemblyRow {
  const id = overrides.id ?? 'row-1';
  const description = overrides.description ?? 'Debris removal per cubic yard';
  return {
    id,
    sourceDocumentId: 'doc-contract-1',
    sourceDescription: description,
    authoredEquivalenceKey: null,
    category: 'Debris Removal',
    description,
    route: null,
    distanceBand: null,
    unit: 'CY',
    rate: 12.5,
    page: 4,
    sourceAnchor: 'anchor-1',
    confidence: 'high',
    authoredValueCorrection: false,
    ...overrides,
  };
}

describe('ContractPricingAssemblySection', () => {
  it('renders nothing when there are no pricing rows', () => {
    const html = renderToStaticMarkup(<ContractPricingAssemblySection rows={[]} />);
    expect(html).toBe('');
  });

  it('is collapsed by default while preserving title, description, total row count, chevron, and review count', () => {
    const rows = [
      makePricingRow({ id: 'r-1', confidence: 'high' }),
      makePricingRow({ id: 'r-2', confidence: 'needs_review', category: null, rate: null, unit: null, page: null, sourceAnchor: null }),
    ];
    const html = renderToStaticMarkup(<ContractPricingAssemblySection rows={rows} />);

    expect(html).toContain('Contract Pricing Assembly');
    expect(html).toContain(
      'Assembled pricing structures from the contract rate schedule. Used by validation to compare invoice work against governing contract pricing.',
    );
    expect(html).toContain('2 rows');
    expect(html).toContain('1 needs review');
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain('aria-controls=');
    expect(html).toContain('<svg');
    expect(html).not.toContain('<table');
  });

  it('renders singular row label and omits needs-review badge when no rows need review', () => {
    const html = renderToStaticMarkup(
      <ContractPricingAssemblySection rows={[makePricingRow({ id: 'r-1', confidence: 'high' })]} />,
    );

    expect(html).toContain('1 row');
    expect(html).not.toContain('needs review');
    expect(html).toContain('aria-expanded="false"');
  });

  it('preserves all rows, raw-row evidence, review indicators, and unavailable states when expanded (short table)', () => {
    const rows = [
      makePricingRow({
        id: 'r-confirmed',
        category: 'Vegetative Debris',
        description: 'Right-of-way vegetative debris collection and haul',
        quantityText: '1,200 CY',
        totalAmount: 15000,
        unit: 'CY',
        rate: 12.5,
        page: 7,
        confidence: 'high',
        rawText: '1A | Vegetative Debris | CY | $12.50',
      }),
      makePricingRow({
        id: 'r-derived',
        category: 'Stump Removal',
        description: 'Hazardous stump extraction',
        unit: 'Each',
        rate: 185,
        page: null,
        sourceAnchor: 'anchor-stump',
        confidence: 'medium',
      }),
      makePricingRow({
        id: 'r-needs-review',
        category: null,
        description: 'Raw row needs review',
        unit: null,
        rate: null,
        page: null,
        sourceAnchor: null,
        confidence: 'needs_review',
        rawText: 'Unparsed row token 9Z ??? $--',
      }),
      makePricingRow({
        id: 'r-missing-evidence',
        category: 'Tipping Fee',
        description: 'Landfill disposal pass-through',
        unit: 'Ton',
        rate: 42,
        page: null,
        sourceAnchor: null,
        confidence: 'low',
      }),
    ];

    const html = renderToStaticMarkup(
      <ContractPricingAssemblySection rows={rows} defaultExpanded />,
    );

    expect(html).toContain('aria-expanded="true"');
    expect(html).toContain('role="region"');
    expect(html).toContain('aria-labelledby=');
    expect(html).toContain('2 needs review');
    expect(html).toContain('4 rows');
    expect(html).toContain('<table');

    // All review states preserved
    expect(html).toContain('Confirmed');
    expect(html).toContain('Derived');
    expect(html).toContain('Needs review');
    expect(html).toContain('Missing evidence');

    // Raw-row evidence, quantity/total, anchor fallback, and unavailable states preserved
    expect(html).toContain('1,200 CY / $15,000.00');
    expect(html).toContain('Raw row');
    expect(html).toContain('1A | Vegetative Debris | CY | $12.50');
    expect(html).toContain('Unparsed row token 9Z ??? $--');
    expect(html).toContain('Evidence anchor');
    expect(html).toContain('Page 7');
    expect(html).toContain('Unavailable');
  });

  it('renders all rows without dropping review items on large pricing tables', () => {
    const rows: ContractPricingAssemblyRow[] = Array.from({ length: 60 }, (_, index) => {
      const isReview = index % 10 === 0;
      return makePricingRow({
        id: `large-row-${index + 1}`,
        category: `Category ${index + 1}`,
        description:
          index % 5 === 0
            ? `Extended scope item ${index + 1}: `.repeat(8)
            : `Standard scope item ${index + 1}`,
        confidence: isReview ? 'needs_review' : 'high',
        rate: isReview ? null : 25 + index,
        page: index + 1,
        rawText: `RAW-${index + 1}`,
      });
    });

    const collapsedHtml = renderToStaticMarkup(<ContractPricingAssemblySection rows={rows} />);
    expect(collapsedHtml).toContain('60 rows');
    expect(collapsedHtml).toContain('6 needs review');
    expect(collapsedHtml).not.toContain('<table');

    const expandedHtml = renderToStaticMarkup(
      <ContractPricingAssemblySection rows={rows} defaultExpanded />,
    );
    expect(expandedHtml.match(/<tbody[\s\S]*<\/tbody>/)?.[0].match(/<tr/g)).toHaveLength(60);
    expect(expandedHtml).toContain('Extended scope item 1');
    expect(expandedHtml.match(/Needs review/g)).toHaveLength(6);
    expect(expandedHtml).toContain('Standard scope item 60');
    expect(expandedHtml).toContain('RAW-1');
    expect(expandedHtml).toContain('RAW-60');
  });
});

describe('ExpandablePricingDescription', () => {
  it('renders short descriptions inline without a Show more toggle', () => {
    const html = renderToStaticMarkup(
      <ExpandablePricingDescription description="Short debris haul description" />,
    );

    expect(html).toContain('Short debris haul description');
    expect(html).not.toContain('Show more');
    expect(html).not.toContain('line-clamp-2');
  });

  it('clamps overly long descriptions with an accessible Show more toggle', () => {
    const longText =
      'Comprehensive disaster debris clearance, grubbing, chipping, hauling, and final disposal across municipal right-of-way corridors including emergency tree limb removal and traffic control support.';
    const html = renderToStaticMarkup(
      <ExpandablePricingDescription description={longText} />,
    );

    expect(html).toContain('line-clamp-2');
    expect(html).toContain('Show more');
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain('aria-controls=');
    expect(html).toContain(longText);
  });
});
