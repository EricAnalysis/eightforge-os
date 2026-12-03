/**
 * Native PDF table semantic column roles, version 1 (Gate 3,
 * structural_table.semantic_roles@2). A header label is classified into a
 * closed role set by exact, closed vocabularies; anything else is `unknown`,
 * and a table with an unknown, duplicated or missing required role has no
 * column model. Aggregate columns (totals, extensions, amounts) are never a
 * unit rate. Mirrored step for step in SQL by
 * extraction_authority_private.a2_table_column_role_v1 /
 * a2_table_unit_basis_v1; a divergence can only withhold.
 */

export type TableColumnRole =
  | 'description' | 'unit_rate' | 'unit' | 'origin_destination' | 'quantity' | 'aggregate' | 'code' | 'unknown';

export const TABLE_COLUMN_ROLES_VERSION = 'table_column_roles@1' as const;

/** lower-case; '/' isolated; every other run of non [a-z0-9$#/] is one space. */
export function normalizeTableHeaderLabel(label: string): string {
  return label.toLowerCase()
    .replace(/\//g, ' / ')
    .replace(/[^a-z0-9$#/]+/g, ' ')
    .replace(/ +/g, ' ')
    .trim();
}

const AGGREGATE_WORDS = new Set(['total', 'totals', 'subtotal', 'extended', 'extension', 'ext', 'amount', 'sum', 'budget', 'nte']);
const RATE_WORDS = new Set(['rate', 'rates', 'price', 'pricing']);
const QUANTITY_WORDS = new Set(['qty', 'quantity', 'quantities', 'staff', 'hours', 'hrs', 'days', 'count', 'units',
  'number', 'no', '#', 'weeks', 'months', 'crew', 'crews', 'trucks', 'loads']);
const CODE_LABELS = new Set(['no', '#', 'item', 'item no', 'item #', 'item number', 'code', 'clin', 'line', 'line no',
  'line item', 'ref', 'pay item', 'bid item']);
const UNIT_LABELS = new Set(['unit', 'uom', 'u / m', 'unit of measure', 'unit of measurement', 'units of measure',
  'measure', 'unit type']);
const ORIGIN_DESTINATION_LABELS = new Set(['origin', 'destination', 'origin / destination', 'origin destination']);
const DESCRIPTION_LABELS = new Set(['description', 'item description', 'service description', 'description of service',
  'description of services', 'service', 'services', 'position', 'positions', 'position title', 'labor classification',
  'labor category', 'classification', 'job title', 'title', 'equipment', 'equipment description', 'equipment type',
  'work activity', 'activity', 'material', 'material description', 'debris type', 'task', 'task description', 'personnel']);

export function classifyTableColumnRole(label: string): TableColumnRole {
  const norm = normalizeTableHeaderLabel(label);
  if (!norm) return 'unknown';
  const words = norm.split(' ');
  const phrase = ` ${norm} `;
  if (words.some((w) => AGGREGATE_WORDS.has(w)) || phrase.includes(' not to exceed ')) return 'aggregate';
  if (words.some((w) => RATE_WORDS.has(w)) || phrase.includes(' unit cost ') || phrase.includes(' cost per ')
    || phrase.includes(' fee per ')) return 'unit_rate';
  if (CODE_LABELS.has(norm)) return 'code';
  if (words.some((w) => QUANTITY_WORDS.has(w))) return 'quantity';
  if (UNIT_LABELS.has(norm)) return 'unit';
  if (ORIGIN_DESTINATION_LABELS.has(norm)) return 'origin_destination';
  if (DESCRIPTION_LABELS.has(norm)) return 'description';
  return 'unknown';
}

const BASIS_PATTERNS: ReadonlyArray<readonly [string, readonly string[]]> = [
  ['Hour', [' hourly ', ' per hour ', ' per hr ', ' / hour ', ' / hr ']],
  ['Day', [' daily ', ' per day ', ' / day ']],
  ['Week', [' weekly ', ' per week ', ' / week ']],
  ['Month', [' monthly ', ' per month ', ' / month ']],
  ['Ton', [' per ton ', ' / ton ']],
  ['Cubic Yard', [' per cubic yard ', ' per cy ', ' / cy ']],
  ['Mile', [' per mile ', ' / mile ']],
];

/**
 * The unit basis a unit-rate header states itself ("Hourly Rate ($)" ->
 * Hour): exactly one basis, else null; `ambiguous` when it names several.
 */
export function tableHeaderUnitBasis(label: string): string | null | 'ambiguous' {
  const phrase = ` ${normalizeTableHeaderLabel(label)} `;
  const found = BASIS_PATTERNS.filter(([, patterns]) => patterns.some((p) => phrase.includes(p))).map(([basis]) => basis);
  if (found.length === 0) return null;
  return found.length === 1 ? found[0] : 'ambiguous';
}

export type TableColumnRoleMap = Readonly<{
  description: number;
  unitRate: number;
  unit: number | null;
  originDestination: number | null;
  /** The rate header's own basis when there is no unit column. */
  headerUnitBasis: string | null;
}>;

/**
 * The table's semantic role map, or the reason there is none: exactly one
 * description and one unit-rate column, no unknown labels, at most one
 * origin/destination, and exactly one unit basis (a unit column or the rate
 * header's own basis, never both).
 */
export function resolveTableColumnRoles(labels: readonly string[]):
  { map: TableColumnRoleMap; reason: null } | { map: null; reason: string } {
  const roles = labels.map(classifyTableColumnRole);
  const indexes = (role: TableColumnRole) => roles.flatMap((r, i) => (r === role ? [i] : []));
  if (roles.includes('unknown')) return { map: null, reason: 'header_role_unknown' };
  const description = indexes('description');
  const unitRate = indexes('unit_rate');
  const unit = indexes('unit');
  const od = indexes('origin_destination');
  if (description.length !== 1) return { map: null, reason: 'header_description_unresolved' };
  if (unitRate.length !== 1) return { map: null, reason: 'header_rate_unresolved' };
  if (unit.length > 1 || od.length > 1) return { map: null, reason: 'header_role_duplicated' };
  const basis = tableHeaderUnitBasis(labels[unitRate[0]]);
  if (basis === 'ambiguous') return { map: null, reason: 'header_unit_basis_ambiguous' };
  if ((unit.length === 1) === (basis !== null)) return { map: null, reason: 'header_unit_basis_unresolved' };
  return { map: { description: description[0], unitRate: unitRate[0], unit: unit[0] ?? null,
    originDestination: od[0] ?? null, headerUnitBasis: basis }, reason: null };
}
