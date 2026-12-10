import { collapseWhitespace } from '@/lib/contracts/textCleanupPrimitives';

export type CanonicalRouteKind =
  | 'row_to_dms'
  | 'dms_to_final_disposal'
  | 'row_to_final_disposal'
  | 'site_to_site'
  | 'other'
  | 'unresolved';

export type PricingDimensionParseState =
  | 'explicit'
  | 'partial'
  | 'ambiguous'
  | 'unresolved';

export type ParsedDistanceBand = {
  readonly minMiles: number | null;
  readonly maxMiles: number | null;
  readonly openEnded: boolean;
  readonly exactMiles: number | null;
  readonly rawExpression: string | null;
};

export type ParsedPricingDimensions = {
  readonly routeKind: CanonicalRouteKind;
  readonly routeRawSpan: string | null;
  readonly distanceBand: ParsedDistanceBand | null;
  readonly distanceRawSpan: string | null;
  /** Null because regex interpretation has no calibrated probability. */
  readonly confidence: number | null;
  readonly parseState: PricingDimensionParseState;
  readonly unresolvedReason: string | null;
};

type RouteMatch = {
  readonly kind: Exclude<CanonicalRouteKind, 'unresolved'>;
  readonly rawSpan: string;
};

type DistanceMatch = {
  readonly band: ParsedDistanceBand;
  readonly ambiguous: boolean;
};

// Dimension fields describe one line or cell. Bound synchronous parsing even
// when a persisted human override bypassed the extraction reader.
const MAX_PRICING_DIMENSION_TEXT_LENGTH = 4096;

export function canReadPricingDimensionText(value: string | null | undefined): boolean {
  return (value?.length ?? 0) <= MAX_PRICING_DIMENSION_TEXT_LENGTH;
}

const ROUTE_SEPARATOR = String.raw`(?:-*to-*|t[06]|10|[-\u2013\u2014]|(?:-+>)|\u2192)`;

function uniqueBy<T>(values: readonly T[], key: (value: T) => string): readonly T[] {
  const seen = new Set<string>();
  return values.filter((value) => {
    const candidate = key(value);
    if (seen.has(candidate)) return false;
    seen.add(candidate);
    return true;
  });
}

function rawMatches(value: string, expression: RegExp): readonly string[] {
  return [...value.matchAll(expression)]
    .map((match) => match[0])
    .filter((match) => match.trim().length > 0);
}

function routeMatches(value: string): readonly RouteMatch[] {
  const matches: RouteMatch[] = [];
  const add = (kind: RouteMatch['kind'], expression: RegExp) => {
    for (const rawSpan of rawMatches(value, expression)) matches.push({ kind, rawSpan });
  };

  add('row_to_final_disposal', new RegExp(String.raw`\bROW\)?\s*${ROUTE_SEPARATOR}\s*(?:final\s+disposal|FDS)\b`, 'gi'));
  add('dms_to_final_disposal', new RegExp(String.raw`\bDMS\s*${ROUTE_SEPARATOR}\s*(?:final\s+disposal|FDS)\b`, 'gi'));
  add('row_to_dms', new RegExp(String.raw`\bROW\)?\s*${ROUTE_SEPARATOR}\s*DMS\b`, 'gi'));

  if (matches.length === 0) {
    add(
      'site_to_site',
      new RegExp(
        String.raw`\b(?:site|facility|yard|DMS)\s+[A-Z0-9][A-Z0-9._-]{0,127}\s*${ROUTE_SEPARATOR}\s*(?:site|facility|yard|DMS)\s+[A-Z0-9][A-Z0-9._-]{0,127}\b`,
        'gi',
      ),
    );
  }
  if (matches.length === 0) {
    add(
      'other',
      new RegExp(
        String.raw`\b(?:plant|landfill|facility|site|yard)\b[^|\r\n]{0,40}?\s${ROUTE_SEPARATOR}\s[^|\r\n]{0,40}?\b(?:plant|landfill|facility|site|yard)\b`,
        'gi',
      ),
    );
  }

  return matches;
}

/** Read a named site route without parsing unrelated mileage expressions. */
export function readNamedPricingRoute(value: string): string | null {
  if (!canReadPricingDimensionText(value) || !/\b(?:plant|landfill|facility|site|yard|dms)\b/i.test(value)) return null;
  const routes = uniqueBy(routeMatches(value), (match) => match.rawSpan.toLowerCase());
  const route = routes.length === 1 ? routes[0] : null;
  return route?.kind === 'site_to_site' || route?.kind === 'other' ? route.rawSpan : null;
}

function distanceBand(input: {
  readonly minMiles: number | null;
  readonly maxMiles: number | null;
  readonly openEnded?: boolean;
  readonly exactMiles?: number | null;
  readonly rawExpression: string;
}): ParsedDistanceBand {
  return {
    minMiles: input.minMiles,
    maxMiles: input.maxMiles,
    openEnded: input.openEnded ?? false,
    exactMiles: input.exactMiles ?? null,
    rawExpression: input.rawExpression,
  };
}

function distanceMatches(value: string): readonly DistanceMatch[] {
  const matches: DistanceMatch[] = [];

  for (const match of value.matchAll(/\b(\d{1,3})\s*(?:-|\u2013|\u2014|to)\s*(\d{1,3})\s*mil(?:es|as?)\b/gi)) {
    const rawExpression = match[0];
    let minMiles = Number(match[1]);
    let maxMiles = Number(match[2]);
    let ambiguous = false;
    if (minMiles === 0 && maxMiles === 16) {
      maxMiles = 15;
      ambiguous = true;
    } else if (minMiles === 81 && maxMiles === 60) {
      minMiles = 31;
      ambiguous = true;
    }
    if (minMiles > maxMiles && !ambiguous) ambiguous = true;
    matches.push({
      band: distanceBand({ minMiles: Math.min(minMiles, maxMiles), maxMiles: Math.max(minMiles, maxMiles), rawExpression }),
      ambiguous,
    });
  }
  for (const match of value.matchAll(/\b(0|16|31|60)\s*(?:-|\u2013|\u2014|to)\s*(15|16|30|60)\b(?!\s*mil(?:es|as?))/gi)) {
    const rawExpression = match[0];
    const minMiles = Number(match[1]);
    let maxMiles = Number(match[2]);
    let ambiguous = false;
    if (minMiles === 0 && maxMiles === 16) {
      maxMiles = 15;
      ambiguous = true;
    }
    matches.push({ band: distanceBand({ minMiles, maxMiles, rawExpression }), ambiguous });
  }
  for (const match of value.matchAll(/\b(\d{1,3})\s*(?:\+|plus)(?:\s*mil(?:es|as?))?(?!\w)/gi)) {
    const minMiles = Number(match[1]);
    matches.push({
      band: distanceBand({ minMiles, maxMiles: null, openEnded: true, rawExpression: match[0] }),
      ambiguous: false,
    });
  }
  for (const match of value.matchAll(/\b(?:over|more\s+than)\s+(\d{1,3})\s*mil(?:es|as?)\b/gi)) {
    const minMiles = Number(match[1]);
    matches.push({
      band: distanceBand({ minMiles, maxMiles: null, openEnded: true, rawExpression: match[0] }),
      ambiguous: false,
    });
  }
  for (const match of value.matchAll(/\bup\s+to\s+(\d{1,3})\s*mil(?:es|as?)\b/gi)) {
    const maxMiles = Number(match[1]);
    matches.push({
      band: distanceBand({ minMiles: 0, maxMiles, rawExpression: match[0] }),
      ambiguous: false,
    });
  }
  for (const match of value.matchAll(/\bany\s+distance\b/gi)) {
    matches.push({
      band: distanceBand({ minMiles: 0, maxMiles: null, openEnded: true, rawExpression: match[0] }),
      ambiguous: false,
    });
  }
  if (matches.length === 0) {
    for (const match of value.matchAll(/\b(?:exactly\s+)?(\d{1,3})\s*mil(?:es|as?)\b/gi)) {
      const exactMiles = Number(match[1]);
      matches.push({
        band: distanceBand({ minMiles: exactMiles, maxMiles: exactMiles, exactMiles, rawExpression: match[0] }),
        ambiguous: false,
      });
    }
  }
  return matches;
}

function distanceKey(band: ParsedDistanceBand): string {
  if (band.rawExpression?.match(/\bany\s+distance\b/i)) return 'miles:any';
  if (band.exactMiles != null) return `miles:exact:${band.exactMiles}`;
  return `miles:${band.minMiles ?? '*'}:${band.openEnded ? '*' : (band.maxMiles ?? '*')}`;
}

/** Read mileage independently of routes when the caller only needs a distance. */
export function readUnambiguousPricingDistance(value: string | null | undefined): ParsedDistanceBand | null {
  if (!canReadPricingDimensionText(value)) return null;
  const distances = uniqueBy(distanceMatches(collapseWhitespace(value ?? '')), (match) => distanceKey(match.band));
  const match = distances.length === 1 ? distances[0] : null;
  return match && !match.ambiguous ? match.band : null;
}

export type PricingSizeRange = { min: number; max: number };

/** Only inch-marked expressions identify size. Bare numbers may be haul mileage. */
export function readPricingSizeRanges(text: string): PricingSizeRange[] {
  if (!canReadPricingDimensionText(text)) return [];
  const matches = collapseWhitespace(text).matchAll(
    /\b(\d{1,4}(?:\.\d{1,4})?)\s*(?:"|inch(?:es)?\b|in\.)?\s*(?:[-–—]|to)\s*(\d{1,4}(?:\.\d{1,4})?)\s*(?:"|inch(?:es)?\b|in\.)|\b(\d{1,4}(?:\.\d{1,4})?)\s*(?:"|inch(?:es)?\b|in\.)(?:\s*(and\s+(?:greater|larger|above|over|up)\b|or\s+(?:greater|larger|more)\b|\+))?/gi,
  );
  return [...uniqueBy([...matches].map((match) => ({
    min: Number(match[1] ?? match[3]),
    max: match[2] ? Number(match[2]) : match[4] ? Number.POSITIVE_INFINITY : Number(match[3]),
  })).filter(({ min, max }) => Number.isFinite(min) && min <= max), ({ min, max }) => `${min}:${max}`)];
}

/**
 * A structured size cell takes precedence. Otherwise read each source field
 * independently. Null identifies unreadable evidence, while [] means the
 * available fields contained no size constraint.
 */
export function readContractPricingSizeEvidence(
  sizeCell: string | null | undefined,
  description: string | null | undefined,
  rawText: string | null | undefined,
): readonly PricingSizeRange[] | null {
  if (sizeCell?.trim()) {
    const ranges = readPricingSizeRanges(sizeCell);
    return ranges.length > 0 ? ranges : null;
  }
  if (!canReadPricingDimensionText(description) || !canReadPricingDimensionText(rawText)) return null;
  return uniqueBy([
    ...readPricingSizeRanges(description ?? ''),
    ...readPricingSizeRanges(rawText ?? ''),
  ], ({ min, max }) => `${min}:${max}`);
}

export function parseAuthoredPricingDimensions(value: string | null | undefined): ParsedPricingDimensions {
  const source = canReadPricingDimensionText(value) ? value?.trim() ?? '' : '';
  if (!source) {
    return {
      routeKind: 'unresolved', routeRawSpan: null, distanceBand: null,
      distanceRawSpan: null, confidence: null, parseState: 'unresolved',
      unresolvedReason: 'source_text_unavailable',
    };
  }

  const routes = uniqueBy(routeMatches(source), (match) => match.kind);
  const distances = uniqueBy(distanceMatches(source), (match) => distanceKey(match.band));
  const routeAmbiguous = routes.length > 1;
  const distanceAmbiguous = distances.length > 1;
  const selectedRoute = routeAmbiguous ? null : routes[0] ?? null;
  const selectedDistance = distanceAmbiguous ? null : distances[0] ?? null;
  const anyAmbiguity = routeAmbiguous || distanceAmbiguous || selectedDistance?.ambiguous === true;
  const hasRoute = selectedRoute != null;
  const hasDistance = selectedDistance != null;

  return {
    routeKind: selectedRoute?.kind ?? 'unresolved',
    routeRawSpan: selectedRoute?.rawSpan ?? null,
    distanceBand: selectedDistance?.band ?? null,
    distanceRawSpan: selectedDistance?.band.rawExpression ?? null,
    confidence: null,
    parseState: anyAmbiguity
      ? 'ambiguous'
      : hasRoute && hasDistance
        ? 'explicit'
        : hasRoute || hasDistance
          ? 'partial'
          : 'unresolved',
    unresolvedReason: routeAmbiguous
      ? 'multiple_explicit_routes'
      : distanceAmbiguous
        ? 'multiple_explicit_distance_bands'
        : selectedDistance?.ambiguous
          ? 'ocr_ambiguous_distance'
          : hasRoute || hasDistance
            ? null
            : 'no_explicit_pricing_dimensions',
  };
}

export function pricingRouteMatchingKey(value: CanonicalRouteKind | ParsedPricingDimensions): string | null {
  const kind = typeof value === 'string' ? value : value.routeKind;
  return kind === 'unresolved' ? null : kind;
}

export function pricingDistanceMatchingKey(band: ParsedDistanceBand | null): string | null {
  return band ? distanceKey(band) : null;
}

export function pricingRouteDisplayLabel(
  kind: CanonicalRouteKind,
  rawSpan: string | null = null,
): string | null {
  switch (kind) {
    case 'row_to_dms': return 'ROW to DMS';
    case 'dms_to_final_disposal': return /\bFDS\b/i.test(rawSpan ?? '') ? 'DMS to FDS' : 'DMS to Final Disposal';
    case 'row_to_final_disposal': return 'ROW to Final Disposal';
    case 'site_to_site':
    case 'other': return rawSpan ? collapseWhitespace(rawSpan) : null;
    default: return null;
  }
}

export function pricingDistanceDisplayLabel(band: ParsedDistanceBand | null): string | null {
  if (!band) return null;
  if (band.rawExpression?.match(/\bany\s+distance\b/i)) return 'Any Distance';
  if (band.exactMiles != null) return `${band.exactMiles} Miles`;
  if (band.openEnded && band.minMiles != null) return `${band.minMiles}+ Miles`;
  if (band.minMiles != null && band.maxMiles != null) return `${band.minMiles} to ${band.maxMiles} Miles`;
  return null;
}

/** Compatibility translation for the assembler's legacy display vocabulary. */
export function toLegacyContractPricingDimensions(parsed: ParsedPricingDimensions): {
  readonly route: string | null;
  readonly distanceBand: string | null;
  readonly ocrAmbiguous: boolean;
} {
  return {
    route: pricingRouteDisplayLabel(parsed.routeKind, parsed.routeRawSpan),
    distanceBand: pricingDistanceDisplayLabel(parsed.distanceBand),
    ocrAmbiguous: parsed.parseState === 'ambiguous',
  };
}
