/**
 * Who may be tagged as spam, and what the tick on Ben's desk does. The desk tags a stranger the
 * router read as selling to us; Ben tags one from a card. Nothing of a tagged sender's is answered
 * until Ben unticks them. The tag itself is `spam_tags` (`spam-tags.ts` in @handy-os/comms);
 * `router.known_suppliers` holds real suppliers added by hand, and numbers ignored before tags.
 */
import {
  isSpamAddress,
  knownSuppliersOf,
  raiseCardForMissedCall,
  setSupplierListed,
  spamTagFloorOf,
  spamTagsOn,
  supplierAddress,
  supplierListedSince,
  tagSpam,
  untagSpam,
} from '@handy-os/comms';
import { agentActor, type Actor } from '@handy-os/contracts';
import { appendEvent, jobInvolves, schema, type BusinessScope } from '@handy-os/db';
import { addressesOfParty, can, knownLandlordOf, liveTenanciesOf, loadPrincipal } from '@handy-os/identity';
import { and, asc, desc, eq, gt, inArray, lte, notExists } from 'drizzle-orm';
import { resolveCommunicationRecovery } from './communication-recovery';
import { openCaseFilesOf } from './database-store';
import type { OpenException } from './exceptions';

export const SPAM_TAGGER = agentActor('spam_tag');

const { bridgeCalls, jobs, partyIdentifiers, turns } = schema;

/** A reply of ours: not the text that follows a missed call by itself, which answers nothing. */
const aReply = (scope: BusinessScope) =>
  and(
    eq(turns.businessId, scope.businessId),
    eq(turns.direction, 'outbound'),
    inArray(turns.status, ['sent', 'delivered']),
    notExists(
      scope.tx
        .select({ id: bridgeCalls.id })
        .from(bridgeCalls)
        .where(and(eq(bridgeCalls.businessId, turns.businessId), eq(bridgeCalls.missedTextTurnId, turns.id))),
    ),
  );

/**
 * The address a sender may be tagged on, or null. Never anyone who may be a customer or works with
 * us: ignoring them would leave them unheard.
 */
async function strangerAddress(scope: BusinessScope, partyId: string, raw: string): Promise<string | null> {
  const address = supplierAddress(raw);
  if (!address || (await knownSuppliersOf(scope)).has(address)) return null;
  const principal = await loadPrincipal(scope, partyId);
  if (principal && (can(principal, 'desk.view_all') || can(principal, 'offers.respond'))) return null;
  if (await knownLandlordOf(scope, partyId)) return null;
  if ((await liveTenanciesOf(scope, partyId)).length) return null;
  const [job] = await scope.tx
    .select({ id: jobs.id })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), jobInvolves(partyId)))
    .limit(1);
  if (job || (await openCaseFilesOf(scope, partyId, true)).length) return null;
  return address;
}

/**
 * Tag the sender of a message or call the router read as spam. False when the reading is under the
 * floor, they are not a stranger, or the address has a tag already, an unticked one included.
 */
export async function tagReadAsSpam(
  scope: BusinessScope,
  input: { turnId: string; confidence: number; at: Date },
): Promise<boolean> {
  if (input.confidence < (await spamTagFloorOf(scope))) return false;
  const from = await senderOf(scope, input.turnId);
  const address = from && (await strangerAddress(scope, from.partyId, from.address));
  if (!address || (await spamTagsOn(scope, [address])).length) return false;
  await tagSpam(scope, {
    partyId: from.partyId,
    address,
    turnId: input.turnId,
    by: SPAM_TAGGER,
    confidence: input.confidence,
    status: 'tagged',
    at: input.at,
  });
  return true;
}

async function senderOf(scope: BusinessScope, turnId: string) {
  const [from] = await scope.tx
    .select({ address: partyIdentifiers.value, partyId: partyIdentifiers.partyId })
    .from(turns)
    .innerJoin(
      partyIdentifiers,
      and(
        eq(partyIdentifiers.businessId, turns.businessId),
        eq(partyIdentifiers.id, turns.partyIdentifierId),
      ),
    )
    .where(and(eq(turns.businessId, scope.businessId), eq(turns.id, turnId)));
  return from ?? null;
}

/**
 * The address a card may be closed as spam for, or null. Only the stall watch's card for someone the
 * router read as not a customer, who is still a stranger.
 */
export async function spamSenderOf(scope: BusinessScope, row: OpenException<'held'>): Promise<string | null> {
  const recovery = row.context.recovery;
  if (recovery?.failureKind !== 'customer_waiting' || recovery.failureCode !== 'router_unattached')
    return null;
  if (!recovery.turnId) return null;
  const from = await senderOf(scope, recovery.turnId);
  const address = from && (await strangerAddress(scope, from.partyId, from.address));
  return address && !(await isSpamAddress(scope, address)) ? address : null;
}

/** Close the card as spam. False when the card no longer offers it, or has already closed. */
export async function closeAsSpam(
  scope: BusinessScope,
  input: { row: OpenException<'held'>; by: Actor; at: Date },
): Promise<boolean> {
  const address = await spamSenderOf(scope, input.row);
  if (!address) return false;
  const turnId = input.row.context.recovery!.turnId!;
  const from = (await senderOf(scope, turnId))!;
  await tagSpam(scope, {
    partyId: from.partyId,
    address,
    turnId,
    by: input.by,
    confidence: null,
    status: 'checked',
    at: input.at,
  });
  const closed = await resolveCommunicationRecovery(scope, {
    row: input.row,
    by: input.by,
    note: 'Spam: this sender is ignored from here on',
    at: input.at,
  });
  // Thrown, so the transaction takes the tag back with it.
  if (!closed) throw new TypeError('the card closed meanwhile');
  return true;
}

export interface SpamTick {
  /** Whether anything of theirs is being ignored now. */
  ticked: boolean;
  addresses: string[];
  /** When it was ticked, or when it was unticked. */
  since: Date;
}

/** A person's tick on their card, or null when they were never tagged or listed. */
export async function spamTickOf(scope: BusinessScope, partyId: string): Promise<SpamTick | null> {
  const listed = await knownSuppliersOf(scope);
  const theirs = (await addressesOfParty(scope, partyId))
    .map((entry) => supplierAddress(entry.value))
    .filter((value): value is string => !!value);
  const tags = await spamTagsOn(scope, theirs);
  const ignored = new Map<string, Date | null>();
  for (const tag of tags) if (tag.status !== 'untagged') ignored.set(tag.address, tag.taggedAt);
  for (const address of theirs)
    if (listed.has(address) && !ignored.has(address))
      ignored.set(address, await supplierListedSince(scope, address));
  const dates = [...ignored.values()].filter((date): date is Date => !!date);
  if (dates.length)
    return {
      ticked: true,
      addresses: [...ignored.keys()],
      since: new Date(Math.min(...dates.map((date) => date.getTime()))),
    };
  const lifted = tags.filter((tag) => tag.checkedAt);
  if (!lifted.length) return null;
  return {
    ticked: false,
    addresses: lifted.map((tag) => tag.address),
    since: new Date(Math.max(...lifted.map((tag) => tag.checkedAt!.getTime()))),
  };
}

/** Which of a person's addresses are being ignored, and since when; null when none is. */
export async function ignoredSenderOf(
  scope: BusinessScope,
  partyId: string,
): Promise<{ addresses: string[]; since: Date } | null> {
  const tick = await spamTickOf(scope, partyId);
  return tick?.ticked ? { addresses: tick.addresses, since: tick.since } : null;
}

/**
 * The untick: their addresses are no longer ignored, the desk never tags them again by itself, and
 * the latest message nobody answered goes back to the desk, once.
 */
export async function stopIgnoringSender(
  scope: BusinessScope,
  input: { partyId: string; by: Actor; at: Date },
): Promise<void> {
  const ignored = await ignoredSenderOf(scope, input.partyId);
  if (!ignored) return;
  const tagged = new Set(
    (await spamTagsOn(scope, ignored.addresses))
      .filter((tag) => tag.status !== 'untagged')
      .map((tag) => tag.address),
  );
  for (const address of ignored.addresses) {
    // A number ignored before there were tags gets one, so its untick is remembered too.
    if (!tagged.has(address))
      await tagSpam(scope, {
        partyId: input.partyId,
        address,
        turnId: null,
        by: input.by,
        confidence: null,
        status: 'checked',
        at: input.at,
      });
    await setSupplierListed(scope, address, false, input.by, input.at);
  }
  await untagSpam(scope, { addresses: ignored.addresses, by: input.by, at: input.at });
  await releaseLatest(scope, input.partyId, ignored.addresses, input.by, input.at);
}

/** Tick again: back to ignored, already checked. */
export async function tagSenderAgain(
  scope: BusinessScope,
  input: { partyId: string; by: Actor; at: Date },
): Promise<boolean> {
  const tick = await spamTickOf(scope, input.partyId);
  if (!tick || tick.ticked) return false;
  for (const tag of await spamTagsOn(scope, tick.addresses))
    await tagSpam(scope, {
      partyId: input.partyId,
      address: tag.address,
      turnId: tag.turnId,
      by: input.by,
      confidence: null,
      status: 'checked',
      at: input.at,
    });
  return true;
}

async function releaseLatest(
  scope: BusinessScope,
  partyId: string,
  addresses: readonly string[],
  by: Actor,
  at: Date,
): Promise<void> {
  const [latest] = await scope.tx
    .select({
      id: turns.id,
      conversationId: turns.conversationId,
      occurredAt: turns.occurredAt,
      channel: turns.channel,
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
        eq(partyIdentifiers.partyId, partyId),
        inArray(partyIdentifiers.value, [...addresses]),
      ),
    )
    .orderBy(desc(turns.occurredAt), desc(turns.id))
    .limit(1);
  if (!latest || (await answeredSince(scope, latest.conversationId, latest.occurredAt))) return;
  await appendEvent(scope, {
    type: 'turn.spam_released',
    actor: by,
    subjectId: latest.id,
    payload: {},
    // With the untick's time: a sender ignored again and unticked again is read again.
    idempotencyKey: `turn.spam_released:${latest.id}:${at.toISOString()}`,
    occurredAt: at,
    partyId,
  });
  // The tag cleared Ben's card for their missed call: it is theirs to ring back again.
  if (latest.channel === 'call') await raiseCardForMissedCall(scope, latest.id, at);
}

async function answeredSince(scope: BusinessScope, conversationId: string, since: Date): Promise<boolean> {
  const [sent] = await scope.tx
    .select({ id: turns.id })
    .from(turns)
    .where(and(aReply(scope), eq(turns.conversationId, conversationId), gt(turns.occurredAt, since)))
    .limit(1);
  return !!sent;
}

/**
 * Where Ben unticked the sender of this turn: every message of theirs nobody has answered, up to
 * it, which the desk reads together. Null for any other turn.
 */
export async function releasedBurst(scope: BusinessScope, turnId: string): Promise<string[] | null> {
  const { events } = schema;
  const [released] = await scope.tx
    .select({ id: events.id })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.type, 'turn.spam_released'),
        eq(events.subjectId, turnId),
      ),
    )
    .limit(1);
  if (!released) return null;
  const [turn] = await scope.tx
    .select()
    .from(turns)
    .where(and(eq(turns.businessId, scope.businessId), eq(turns.id, turnId)));
  if (!turn?.partyIdentifierId) return null;
  const [answered] = await scope.tx
    .select({ at: turns.occurredAt })
    .from(turns)
    .where(
      and(
        aReply(scope),
        eq(turns.conversationId, turn.conversationId),
        lte(turns.occurredAt, turn.occurredAt),
      ),
    )
    .orderBy(desc(turns.occurredAt))
    .limit(1);
  const rows = await scope.tx
    .select({ id: turns.id })
    .from(turns)
    .where(
      and(
        eq(turns.businessId, scope.businessId),
        eq(turns.conversationId, turn.conversationId),
        eq(turns.partyIdentifierId, turn.partyIdentifierId),
        eq(turns.channel, turn.channel),
        eq(turns.direction, 'inbound'),
        lte(turns.occurredAt, turn.occurredAt),
        answered ? gt(turns.occurredAt, answered.at) : undefined,
      ),
    )
    .orderBy(asc(turns.occurredAt), asc(turns.id));
  return rows.map((row) => row.id);
}
