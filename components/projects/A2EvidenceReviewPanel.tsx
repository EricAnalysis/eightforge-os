import Link from 'next/link';
import type { CanonicalProjectGovernedAuthorityInput } from '@/lib/projectFacts';

type Authority = NonNullable<CanonicalProjectGovernedAuthorityInput>;

function reasonText(reason: string | null): string {
  switch (reason) {
    case 'claim_evidence_missing': return 'Source claim evidence is missing';
    case 'claim_role_unproven': return 'The source does not establish this field’s role';
    case 'claim_clause_unproven': return 'Clause meaning needs source review';
    case 'claim_obligation_unproven': return 'The claimed obligation needs source review';
    case 'claim_label_not_found': return 'Matching source label was not found';
    case 'claim_span_invalid': return 'Source span could not be verified';
    case 'amount_due_not_explicit': return 'Amount due is not explicit in the source';
    case 'claim_derived_value_unsupported': return 'Derived value lacks supported evidence';
    default: return reason ? reason.replaceAll('_', ' ') : 'Evidence review is required';
  }
}

/** Read-only explanation of governed A2 state. Review does not promote a generation. */
export function A2EvidenceReviewPanel({ authority, documentNames = {} }: {
  authority: Authority | null;
  documentNames?: Readonly<Record<string, string>>;
}) {
  if (!authority || authority.completeness.state === 'complete') return null;
  const documents = authority.documents ?? [];
  const missing = authority.completeness.reasons.filter((reason) => reason.startsWith('required_source_missing:'));
  if (documents.length === 0 && missing.length === 0) return null;
  return <section aria-label="Evidence needing review" className="rounded-sm border border-[#F59E0B]/40 bg-[#111827] p-4">
    <h3 className="text-sm font-semibold text-[#E5EDF7]">Evidence needing review</h3>
    <p className="mt-1 text-xs text-[#CBD5E1]">Incomplete or withheld machine facts are not established project truth. Review the source and its evidence before taking an existing correction action.</p>
    {missing.length > 0 ? <ul className="mt-3 list-disc pl-5 text-xs text-[#FBBF24]">
      {missing.map((reason) => <li key={reason}>Required {reason.slice('required_source_missing:'.length).replaceAll('_', ' ')} source is missing from this project.</li>)}
    </ul> : null}
    <ul className="mt-3 space-y-3 text-xs text-[#CBD5E1]">
      {documents.filter((document) => document.coverage !== 'complete').map((document) => <li key={document.documentId}>
        <div>{documentNames[document.documentId] ?? `Document ${document.documentId}`}: {document.coverage}; {document.inventory.eligibleCount ?? 0} of {document.inventory.candidateCount ?? 0} candidates verified.</div>
        {document.withheld.length > 0 ? <ul className="mt-1 list-disc pl-5">
          {document.withheld.map((fact) => <li key={`${fact.candidateOrdinal}:${fact.fieldKey}`}>{fact.fieldKey.replaceAll('_', ' ')}: {reasonText(fact.reason)}</li>)}
        </ul> : <p className="mt-1">No verified candidate inventory is available for this document.</p>}
        <Link className="mt-1 inline-block text-[#93C5FD] underline" href={`/platform/documents/${document.documentId}`}>
          Review source document
        </Link>
      </li>)}
    </ul>
    <p className="mt-3 text-xs text-[#94A3B8]">A review or correction does not itself complete A2. The current generation must satisfy every evidence requirement before it can serve as complete authority.</p>
  </section>;
}
