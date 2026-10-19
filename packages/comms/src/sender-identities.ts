import { randomUUID } from 'node:crypto';
import type { Actor, SenderChannel } from '@handy-os/contracts';
import { appendEvent, schema, type BusinessScope } from '@handy-os/db';
import { parseEmail, parsePhone } from '@handy-os/identity';
import { and, eq, isNull } from 'drizzle-orm';
import { loadCallSettings } from './call-settings';

const { senderIdentities } = schema;

/** One of the business's own addresses: the number or mailbox it sends from and is reached at. */
export interface SenderIdentity {
  id: string;
  channel: SenderChannel;
  address: string;
  label: string;
}

/** The business's live address on a channel, or null when it has none. */
export async function senderIdentityFor(
  scope: BusinessScope,
  channel: SenderChannel,
): Promise<SenderIdentity | null> {
  const [row] = await scope.tx
    .select({
      id: senderIdentities.id,
      channel: senderIdentities.channel,
      address: senderIdentities.address,
      label: senderIdentities.label,
    })
    .from(senderIdentities)
    .where(
      and(
        eq(senderIdentities.businessId, scope.businessId),
        eq(senderIdentities.channel, channel),
        isNull(senderIdentities.retiredAt),
      ),
    );
  return row ?? null;
}

/**
 * Whether an address a provider says it delivered to is this business's own on that channel. An
 * inbound webhook for a number the business does not hold is refused: the URL names the business,
 * and this is what holds the URL to the truth.
 */
export async function isOwnAddress(
  scope: BusinessScope,
  channel: SenderChannel,
  raw: string | null | undefined,
): Promise<boolean> {
  const own = await senderIdentityFor(scope, channel);
  const address = channel === 'email' ? parseEmail(raw) : parsePhone(raw);
  if (own && address === own.address) return true;
  // A masked pool number is the business's own for SMS and calls: a reply to a handyman's text, or a
  // call back to the number Ben rang from, lands on the customer's case (TECHNICAL-DECISIONS 10). The
  // relay to the handyman is WP6's.
  return (
    (channel === 'sms' || channel === 'call') &&
    !!address &&
    (await loadCallSettings(scope)).poolNumbers.includes(address)
  );
}

/**
 * Give the business its address on a channel. The address is parsed to its one stored form or
 * refused, and a channel holds one live address: retire the old one first.
 */
export async function registerSenderIdentity(
  scope: BusinessScope,
  identity: { channel: SenderChannel; address: string; label: string; by: Actor },
): Promise<SenderIdentity> {
  const address = identity.channel === 'email' ? parseEmail(identity.address) : parsePhone(identity.address);
  if (!address)
    throw new TypeError(
      `a ${identity.channel} sender identity needs ${identity.channel === 'email' ? 'an email address' : 'a phone number that parses to E.164'}`,
    );
  const id = randomUUID();
  const label = identity.label.trim();
  await scope.tx
    .insert(senderIdentities)
    .values({ id, businessId: scope.businessId, channel: identity.channel, address, label });
  await appendEvent(scope, {
    type: 'sender.registered',
    actor: identity.by,
    subjectId: id,
    payload: { channel: identity.channel },
    idempotencyKey: `sender.registered:${id}`,
  });
  return { id, channel: identity.channel, address, label };
}

/** Retire the business's address on a channel. The row stays as history. */
export async function retireSenderIdentity(
  scope: BusinessScope,
  retire: { channel: SenderChannel; by: Actor },
): Promise<{ retired: boolean }> {
  const [row] = await scope.tx
    .update(senderIdentities)
    .set({ retiredAt: new Date() })
    .where(
      and(
        eq(senderIdentities.businessId, scope.businessId),
        eq(senderIdentities.channel, retire.channel),
        isNull(senderIdentities.retiredAt),
      ),
    )
    .returning({ id: senderIdentities.id });
  if (!row) return { retired: false };
  await appendEvent(scope, {
    type: 'sender.retired',
    actor: retire.by,
    subjectId: row.id,
    payload: {},
    idempotencyKey: `sender.retired:${row.id}`,
  });
  return { retired: true };
}
