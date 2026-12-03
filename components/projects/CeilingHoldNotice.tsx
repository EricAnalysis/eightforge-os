import Link from 'next/link';
import { ceilingHoldActionText, ceilingHoldReasonText, type CeilingHoldExplanation } from '@/lib/contracts/contractCeilingPresentation';

/** V1 operational continuity (C-1): which governing document holds the ceiling, why, and the supported action. */
export function CeilingHoldNotice({ hold }: { hold: CeilingHoldExplanation }) {
  return (
    <div className="mt-2 space-y-1 whitespace-normal text-xs text-[var(--ef-text-secondary)]" data-testid="ceiling-hold-notice">
      <p className="font-semibold">
        {hold.kind === 'conflict' ? 'Governing amendments conflict' : 'Held by unavailable governing evidence'}
      </p>
      {hold.sources.map((source) => (
        <p key={source.documentId}>
          <Link className="font-semibold underline" href={`/platform/documents/${encodeURIComponent(source.documentId)}`}>
            {source.documentName ?? 'Governing document'}
          </Link>
          {': '}{ceilingHoldReasonText(source.reason)}. {ceilingHoldActionText(source.reason)}
        </p>
      ))}
    </div>
  );
}
