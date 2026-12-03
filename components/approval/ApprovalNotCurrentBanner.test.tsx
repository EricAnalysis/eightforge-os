import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ApprovalNotCurrentBanner, approvalNotCurrentText } from './ApprovalNotCurrentBanner';

// V1 A–D R-8: a held or changed project never shows an older validation as current.
describe('approval not current (R-8)', () => {
  it('names why the last validation no longer applies, for every S4 reason', () => {
    expect(approvalNotCurrentText('inputs_changed')).toMatch(/changed after the last validation/);
    for (const reason of ['run_not_complete', 'snapshot_without_run'] as const) {
      expect(approvalNotCurrentText(reason)).toMatch(/not backed by a completed validation run/);
    }
    // R-7 (rendered, o1): a held run reports inputs_unavailable; say it may be paused.
    expect(approvalNotCurrentText('inputs_unavailable')).toMatch(/cannot run on the current documents \(it is paused/);
    expect(approvalNotCurrentText('read_failed')).toMatch(/could not be read/);
    for (const reason of ['snapshot_project_mismatch', 'run_project_mismatch'] as const) {
      expect(approvalNotCurrentText(reason)).toMatch(/does not belong to this project/);
    }
    expect(approvalNotCurrentText(null)).toMatch(/not current/);
  });
  it('links to the Validator, which names the document and fields to correct', () => {
    const html = renderToStaticMarkup(<ApprovalNotCurrentBanner projectId="project 1" reason="inputs_changed" />);
    expect(html).toContain('Validation not current');
    expect(html).toContain('href="/platform/projects/project%201?activeTab=validator#project-validator"');
    expect(html).toContain('names the document and the fields to correct');
    expect(html).not.toMatch(/\$\d/);
  });
});
