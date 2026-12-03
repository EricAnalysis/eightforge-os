import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { OperatorHandoffNotice } from '@/components/platform/AskEightForgeResponsePanel';

const base = { situation: 's', capabilityId: 'operator_guidance', nextAction: 'Ask the project Ask bar for guidance.', href: '/platform/projects/p1' };

describe('OperatorHandoffNotice (Phase C)', () => {
  it('links to the project Ask bar when ForgeWing would invoke another capability', () => {
    const html = renderToStaticMarkup(<OperatorHandoffNotice handoff={{ ...base, action: 'invoke' }} />);
    expect(html).toContain('Ask the project Ask bar for guidance.');
    expect(html).toContain('href="/platform/projects/p1"');
    expect(html).toContain('Continue in the project Ask bar');
  });

  it('only explains a blocked or clarify decision, with no link and no button that could invoke anything', () => {
    for (const action of ['blocked', 'clarify'] as const) {
      const html = renderToStaticMarkup(<OperatorHandoffNotice handoff={{ ...base, action }} />);
      expect(html).toContain(base.nextAction);
      expect(html).not.toContain('href=');
      expect(html).not.toContain('<button');
    }
  });
});
