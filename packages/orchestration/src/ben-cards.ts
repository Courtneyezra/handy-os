/**
 * What is on Ben's list right now: the open commitments a person at the desk is accountable for, each
 * with the card it came from. Operate draws it and the red-line check `routine work reached Ben` reads
 * it, so both see one list. A note asks nothing of a person and is not on it.
 */
import { isNoteItem, type BenCard } from '@handy-os/contracts';
import { schema, type BusinessScope } from '@handy-os/db';
import { eq } from 'drizzle-orm';
import { readCommitments, type Commitment } from './commitments';

const { exceptions } = schema;

export type CardRow = typeof exceptions.$inferSelect;

export interface BenEntry {
  commitment: Commitment;
  card: CardRow;
  /** The card as the rulebook's short list reads it. */
  asked: BenCard;
}

export async function benEntries(scope: BusinessScope): Promise<BenEntry[]> {
  const cards = new Map(
    (await scope.tx.select().from(exceptions).where(eq(exceptions.businessId, scope.businessId))).map(
      (card) => [`card:${card.id}` as string, card] as const,
    ),
  );
  const entries: BenEntry[] = [];
  for (const commitment of await readCommitments(scope)) {
    if (commitment.state === 'closed' || commitment.accountableRole !== 'operator') continue;
    const card = cards.get(commitment.sourceKey);
    if (!card) continue;
    const context = card.context as { escalations?: string[]; recovery?: unknown; turnId?: unknown };
    if (
      isNoteItem({ kind: card.kind, reason: card.reason, recovery: context.recovery, turnId: context.turnId })
    )
      continue;
    entries.push({
      commitment,
      card,
      asked: {
        kind: card.kind,
        reason: card.reason,
        ...(context.escalations ? { escalations: context.escalations } : {}),
      },
    });
  }
  return entries;
}
