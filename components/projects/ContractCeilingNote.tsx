import { contractCeilingNoteSource, contractCeilingNoteTitle, type ContractCeilingPresentation } from '@/lib/contracts/contractCeilingPresentation';

export function ContractCeilingNote({ note }: { note: ContractCeilingPresentation }) {
  return (
    <div className="mt-2 space-y-1 whitespace-normal text-xs text-[var(--ef-text-secondary)]">
      <p className="font-semibold">{contractCeilingNoteTitle(note)}</p>
      <p>“{note.condition}”</p>
      <p className="text-[var(--ef-text-muted)]">{contractCeilingNoteSource(note)}</p>
    </div>
  );
}
