/** The tags in force, as the "Spam to check" card and "All tags" read them. */
import { liveSpamTags } from '@handy-os/comms';
import { knownName, type DeskSpamTag } from '@handy-os/contracts';
import { schema, type BusinessScope } from '@handy-os/db';
import { and, desc, eq, inArray } from 'drizzle-orm';

const { parties, partyIdentifiers, turns } = schema;
const WORDS = 160;

export async function deskSpamTags(scope: BusinessScope): Promise<{ tags: DeskSpamTag[] }> {
  const tags = await liveSpamTags(scope);
  if (!tags.length) return { tags: [] };
  const partyIds = tags.map((tag) => tag.partyId);
  const names = new Map(
    (
      await scope.tx
        .select({ id: parties.id, name: parties.displayName })
        .from(parties)
        .where(and(eq(parties.businessId, scope.businessId), inArray(parties.id, partyIds)))
    ).map((row) => [row.id, row.name]),
  );
  const theirs = await scope.tx
    .select({
      id: turns.id,
      address: partyIdentifiers.value,
      channel: turns.channel,
      body: turns.body,
      at: turns.occurredAt,
    })
    .from(turns)
    .innerJoin(
      partyIdentifiers,
      and(
        eq(partyIdentifiers.businessId, turns.businessId),
        eq(partyIdentifiers.id, turns.partyIdentifierId),
      ),
    )
    .where(
      and(
        eq(turns.businessId, scope.businessId),
        eq(turns.direction, 'inbound'),
        inArray(partyIdentifiers.partyId, partyIds),
      ),
    )
    .orderBy(desc(turns.occurredAt), desc(turns.id));
  const rows = tags.map((tag): DeskSpamTag => {
    const from = theirs.filter((turn) => turn.address === tag.address);
    const tagging = from.find((turn) => turn.id === tag.turnId) ?? from[0];
    const since = from.filter((turn) => turn.id !== tag.turnId && turn.at > (tagging?.at ?? tag.taggedAt));
    return {
      id: tag.id,
      partyId: tag.partyId,
      name: knownName(names.get(tag.partyId)) ?? tag.address,
      address: tag.address,
      channel: tagging?.channel ?? (tag.address.includes('@') ? 'email' : 'whatsapp'),
      status: tag.status === 'tagged' ? 'tagged' : 'checked',
      sure: tag.confidence,
      taggedAt: tag.taggedAt.toISOString(),
      words: (tagging?.body ?? '').trim().slice(0, WORDS),
      call: tagging?.channel === 'call',
      again: since.length,
      lastAt: (since[0]?.at ?? tag.taggedAt).toISOString(),
    };
  });
  return { tags: rows.sort((a, b) => b.lastAt.localeCompare(a.lastAt)) };
}
