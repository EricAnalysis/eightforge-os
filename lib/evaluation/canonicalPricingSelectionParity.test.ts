import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'vitest';

describe('canonical pricing selection shadow parity', () => {
  it('guards the current candidate-presence versus selected-match distinction', () => {
    const reconciliation = readFileSync(
      'lib/validator/rulePacks/contractInvoiceReconciliation.ts',
      'utf8',
    );
    const verification = readFileSync(
      'lib/validator/rulePacks/crossDocumentRateVerification.ts',
      'utf8',
    );

    // Only a selected row counts as matched (V1-10).
    assert.match(reconciliation, /if \(scheduleItem\) \{\s*matchedInvoiceLines \+= 1;/);
    assert.match(verification, /const automated = [^;]*matchRateScheduleItemForInvoiceLine\([\s\S]{0,300}\);[\s\S]{0,350}automated\?\.match/);
    assert.doesNotMatch(reconciliation, /canonical\/reconciliation\/pricingMatch/);
    assert.doesNotMatch(verification, /canonical\/reconciliation\/pricingMatch/);
  });
});
