import { describe, expect, it } from 'vitest';
import { classifyTableColumnRole, resolveTableColumnRoles, tableHeaderUnitBasis } from './tableColumnRoles';

// The same vectors as NT6 in scripts/sql/verify-gate3-native-table-rate-rows.sql
// (extraction_authority_private.a2_table_column_role_v1 / a2_table_unit_basis_v1).
const VECTORS: ReadonlyArray<readonly [string, string, string | null]> = [
  ['Positions', 'description', null], ['Hourly Rate ($)', 'unit_rate', 'Hour'], ['Est. Staff', 'quantity', null],
  ['Avg. Hours per Day', 'quantity', 'Day'], ['Est. Days', 'quantity', null], ['Est. Total', 'aggregate', null],
  ['Total Amount', 'aggregate', null], ['Extended Cost', 'aggregate', null], ['Unit Price', 'unit_rate', null],
  ['Unit', 'unit', null], ['U/M', 'unit', null], ['Rate per Hour', 'unit_rate', 'Hour'], ['Rate/Day', 'unit_rate', 'Day'],
  ['Item No.', 'code', null], ['Cost', 'unknown', null], ['Origin / Destination', 'origin_destination', null],
  ['Description', 'description', null], ['Not to Exceed Rate', 'aggregate', null], ['Units', 'quantity', null],
  ['Hourly Daily Rate', 'unit_rate', 'ambiguous'], ['Rate', 'unit_rate', null],
];

describe('table column roles (table_column_roles@1)', () => {
  it('classifies header labels exactly as the SQL mirror does', () => {
    for (const [label, role, basis] of VECTORS) {
      expect([label, classifyTableColumnRole(label), tableHeaderUnitBasis(label)]).toEqual([label, role, basis]);
    }
  });

  it('never takes an aggregate column as the unit rate', () => {
    expect(resolveTableColumnRoles(['Description', 'Unit', 'Destination', 'Total Amount']))
      .toEqual({ map: null, reason: 'header_rate_unresolved' });
    expect(resolveTableColumnRoles(['Description', 'Unit', 'Extended Cost'])).toEqual({ map: null, reason: 'header_rate_unresolved' });
  });

  it('resolves the staffing header with the rate header as the unit basis', () => {
    expect(resolveTableColumnRoles(['Positions', 'Hourly Rate ($)', 'Est. Staff', 'Avg. Hours per Day', 'Est. Days', 'Est. Total']))
      .toEqual({ map: { description: 0, unitRate: 1, unit: null, originDestination: null, headerUnitBasis: 'Hour' }, reason: null });
  });

  it('refuses unknown, duplicated or basis-less maps', () => {
    expect(resolveTableColumnRoles(['Description', 'Unit', 'Cost']).reason).toBe('header_role_unknown');
    expect(resolveTableColumnRoles(['Description', 'Unit Price', 'Rate', 'Unit']).reason).toBe('header_rate_unresolved');
    expect(resolveTableColumnRoles(['Description', 'Rate']).reason).toBe('header_unit_basis_unresolved');
    expect(resolveTableColumnRoles(['Description', 'Hourly Rate', 'Unit']).reason).toBe('header_unit_basis_unresolved');
    expect(resolveTableColumnRoles(['Description', 'Hourly Daily Rate']).reason).toBe('header_unit_basis_ambiguous');
    expect(resolveTableColumnRoles(['Rate', 'Description', 'Unit']).map)
      .toEqual({ description: 1, unitRate: 0, unit: 2, originDestination: null, headerUnitBasis: null });
  });
});
