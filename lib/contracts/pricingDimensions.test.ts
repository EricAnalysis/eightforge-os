import { canReadPricingDimensionText, readPricingSizeRanges } from '@/lib/contracts/pricingDimensions';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import {
  parseAuthoredPricingDimensions,
  pricingDistanceDisplayLabel,
  pricingDistanceMatchingKey,
  pricingRouteDisplayLabel,
  pricingRouteMatchingKey,
} from '@/lib/contracts/pricingDimensions';

describe('pricing dimensions', () => {
  it.each([
    ['ROW to DMS', 'row_to_dms'], ['ROW → DMS', 'row_to_dms'],
    ['ROWtoDMS', 'row_to_dms'], ['ROW t6 DMS', 'row_to_dms'], ['ROW 10 DMS', 'row_to_dms'],
    ['DMS to final disposal', 'dms_to_final_disposal'], ['DMS to FDS', 'dms_to_final_disposal'],
    ['ROW to final disposal', 'row_to_final_disposal'],
    ['12 miles from ROW to DMS', 'row_to_dms'],
  ] as const)('parses route alias %s', (source, expected) => {
    const parsed = parseAuthoredPricingDimensions(source);
    assert.equal(parsed.routeKind, expected);
    assert.ok(parsed.routeRawSpan);
    assert.equal(parsed.confidence, null);
  });

  it.each([
    ['0 to 15 Miles', 0, 15, false], ['0–15 Miles', 0, 15, false],
    ['0-15 Miles', 0, 15, false], ['16 to 30 Miles', 16, 30, false],
    ['31 to 60 Miles', 31, 60, false], ['60+ Miles', 60, null, true],
    ['over 60 Miles', 60, null, true], ['up to 15 Miles', 0, 15, false],
    ['0  to   15  Milas', 0, 15, false],
  ] as const)('parses distance expression %s', (source, min, max, openEnded) => {
    const parsed = parseAuthoredPricingDimensions(source);
    assert.equal(parsed.distanceBand?.minMiles, min);
    assert.equal(parsed.distanceBand?.maxMiles, max);
    assert.equal(parsed.distanceBand?.openEnded, openEnded);
    assert.ok(parsed.distanceRawSpan);
  });

  it('keeps conflicting routes and distances ambiguous', () => {
    const routes = parseAuthoredPricingDimensions('ROW to DMS or DMS to final disposal');
    assert.equal(routes.routeKind, 'unresolved');
    assert.equal(routes.parseState, 'ambiguous');
    const distances = parseAuthoredPricingDimensions('0 to 15 Miles or 16 to 30 Miles');
    assert.equal(distances.distanceBand, null);
    assert.equal(distances.parseState, 'ambiguous');
  });

  it('produces stable matching keys and compatibility display labels', () => {
    const parsed = parseAuthoredPricingDimensions('ROW → DMS, 60+ Miles');
    assert.equal(pricingRouteMatchingKey(parsed), 'row_to_dms');
    assert.equal(pricingDistanceMatchingKey(parsed.distanceBand), 'miles:60:*');
    assert.equal(pricingRouteDisplayLabel(parsed.routeKind, parsed.routeRawSpan), 'ROW to DMS');
    assert.equal(pricingDistanceDisplayLabel(parsed.distanceBand), '60+ Miles');
  });

  it('preserves exact authored spans while tolerating OCR spelling', () => {
    const parsed = parseAuthoredPricingDimensions('  ROWt6DMS  0\u201315 Milas  ');
    assert.equal(parsed.routeRawSpan, 'ROWt6DMS');
    assert.equal(parsed.distanceRawSpan, '0\u201315 Milas');
  });

  it('contains no source-family or fixture-specific behavior', () => {
    const parserSource = readFileSync('lib/contracts/pricingDimensions.ts', 'utf8');
    assert.doesNotMatch(parserSource, /Golden|TDOT|MDOT|Goodlettsville|Williamson|fixture|contractor|documentId|pageNumber/i);
  });
});

describe('pricing dimension input bounds', () => {
  it('normalizes authored spacing and leaves overlong fields unresolved', () => {
    expect(readPricingSizeRanges('6"     to 12"')).toEqual([{ min: 6, max: 12 }]);
    expect(canReadPricingDimensionText('Long source note '.repeat(500))).toBe(false);
    expect(readPricingSizeRanges('Long source note '.repeat(500))).toEqual([]);
  });

  it('parses decimal haul distances without truncating at the decimal point', () => {
    const decimal = parseAuthoredPricingDimensions('Haul 20.5 miles');
    assert.equal(decimal.distanceBand?.exactMiles, 20.5);
    assert.equal(decimal.distanceBand?.minMiles, 20.5);
    assert.equal(decimal.distanceBand?.maxMiles, 20.5);

    const decimalRange = parseAuthoredPricingDimensions('15.5 to 30 miles');
    assert.equal(decimalRange.distanceBand?.minMiles, 15.5);
    assert.equal(decimalRange.distanceBand?.maxMiles, 30);

    const oversized = parseAuthoredPricingDimensions('1234.5 miles');
    assert.equal(oversized.distanceBand, null);
  });

  it('parses prefix and suffix diameter thresholds accurately', () => {
    expect(readPricingSizeRanges('>2"')).toEqual([{ min: 2, max: Number.POSITIVE_INFINITY, minExclusive: true }]);
    expect(readPricingSizeRanges('greater than 2"')).toEqual([{ min: 2, max: Number.POSITIVE_INFINITY, minExclusive: true }]);
    expect(readPricingSizeRanges('over 2 inches')).toEqual([{ min: 2, max: Number.POSITIVE_INFINITY, minExclusive: true }]);
    expect(readPricingSizeRanges('>= 2"')).toEqual([{ min: 2, max: Number.POSITIVE_INFINITY }]);
    expect(readPricingSizeRanges('25" and greater')).toEqual([{ min: 25, max: Number.POSITIVE_INFINITY }]);
    expect(readPricingSizeRanges('< 6"')).toEqual([{ min: 0, max: 6, maxExclusive: true }]);
    expect(readPricingSizeRanges('up to 6"')).toEqual([{ min: 0, max: 6 }]);
    expect(readPricingSizeRanges('6" and under')).toEqual([{ min: 0, max: 6 }]);
    expect(readPricingSizeRanges('between 6" and 12"')).toEqual([{ min: 6, max: 12 }]);
  });
});
