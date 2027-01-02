import { randomUUID } from 'node:crypto';
import {
  cleanTouch,
  knownName,
  readsAsRealFirstName,
  UNNAMED_PARTY,
  type Actor,
  type Channel,
  type PartyKind,
  type PartySource,
  type TouchPayload,
  type TouchVia,
} from '@handy-os/contracts';
import { appendEvent, schema, type BusinessScope } from '@handy-os/db';
import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { Address } from './addresses';

const { jobs, parties, partyIdentifiers } = schema;

/** One contact point of a party, in its stored form. */
export interface PartyIdentifier extends Address {
  identifierId: string;
  partyId: string;
  /** The channel a turn proved it on; null for an address somebody only typed. */
  provenOn: Channel | null;
}

/** The party an identifier's row names, following a merge to the party to use. */
async function livePartyOf(scope: BusinessScope, partyId: string): Promise<string> {
  let current = partyId;
  for (let hop = 0; hop < 8; hop++) {
    const [row] = await scope.tx
      .select({ mergedInto: parties.mergedIntoPartyId })
      .from(parties)
      .where(and(eq(parties.businessId, scope.businessId), eq(parties.id, current)));
    if (!row?.mergedInto) return current;
    current = row.mergedInto;
  }
  return current;
}

/**
 * Who holds an address in this business, or null. THE identity lookup: an address is an `Address`
 * (E.164 or a lower-case email, from `parseAddress`), so there is no second spelling to probe.
 */
export async function findPartyByAddress(
  scope: BusinessScope,
  address: Address,
): Promise<PartyIdentifier | null> {
  const [row] = await scope.tx
    .select({
      identifierId: partyIdentifiers.id,
      partyId: partyIdentifiers.partyId,
      provenOn: partyIdentifiers.provenOn,
    })
    .from(partyIdentifiers)
    .where(
      and(
        eq(partyIdentifiers.businessId, scope.businessId),
        eq(partyIdentifiers.kind, address.kind),
        eq(partyIdentifiers.value, address.value),
      ),
    );
  if (!row) return null;
  return { ...address, ...row, partyId: await livePartyOf(scope, row.partyId) };
}

/**
 * Every address a party is known by, the best one to reach them on first: one a turn has proven
 * (most recently proven first), then the primary, then the oldest.
 */
export async function addressesOfParty(scope: BusinessScope, partyId: string): Promise<PartyIdentifier[]> {
  return (await addressesOfParties(scope, [partyId])).get(partyId) ?? [];
}

/** `addressesOfParty` for several parties in one read. A party with none is absent from the map. */
export async function addressesOfParties(
  scope: BusinessScope,
  partyIds: readonly string[],
): Promise<Map<string, PartyIdentifier[]>> {
  const out = new Map<string, PartyIdentifier[]>();
  if (!partyIds.length) return out;
  const rows = await scope.tx
    .select({
      identifierId: partyIdentifiers.id,
      partyId: partyIdentifiers.partyId,
      kind: partyIdentifiers.kind,
      value: partyIdentifiers.value,
      provenOn: partyIdentifiers.provenOn,
    })
    .from(partyIdentifiers)
    .where(
      and(
        eq(partyIdentifiers.businessId, scope.businessId),
        inArray(partyIdentifiers.partyId, [...new Set(partyIds)]),
      ),
    )
    .orderBy(
      sql`${partyIdentifiers.provenAt} desc nulls last`,
      desc(partyIdentifiers.isPrimary),
      asc(partyIdentifiers.createdAt),
      asc(partyIdentifiers.id),
    );
  for (const row of rows.filter((r): r is PartyIdentifier => r.kind === 'phone_e164' || r.kind === 'email'))
    out.set(row.partyId, [...(out.get(row.partyId) ?? []), row]);
  return out;
}

/**
 * The best phone number to reach each of these parties on, by the same order as `addressesOfParty`:
 * proven most recently first, then the primary, then the oldest. An erased number is never returned;
 * a party with no number is absent from the map.
 */
export async function phonesOfParties(
  scope: BusinessScope,
  partyIds: readonly string[],
): Promise<Map<string, string>> {
  const ids = [...new Set(partyIds)];
  const phones = new Map<string, string>();
  if (!ids.length) return phones;
  const rows = await scope.tx
    .select({ partyId: partyIdentifiers.partyId, value: partyIdentifiers.value })
    .from(partyIdentifiers)
    .where(
      and(
        eq(partyIdentifiers.businessId, scope.businessId),
        inArray(partyIdentifiers.partyId, ids),
        eq(partyIdentifiers.kind, 'phone_e164'),
        isNull(partyIdentifiers.erasedAt),
      ),
    )
    .orderBy(
      sql`${partyIdentifiers.provenAt} desc nulls last`,
      desc(partyIdentifiers.isPrimary),
      asc(partyIdentifiers.createdAt),
      asc(partyIdentifiers.id),
    );
  for (const row of rows) if (!phones.has(row.partyId)) phones.set(row.partyId, row.value);
  return phones;
}

export interface NewParty {
  kind?: PartyKind;
  displayName?: string | null;
  createdFrom: PartySource;
  by: Actor;
}

/** Record a new party. The name is what they gave, or "Unknown" until they give one: a placeholder is not one. */
export async function createParty(scope: BusinessScope, party: NewParty): Promise<string> {
  const id = randomUUID();
  const kind = party.kind ?? 'person';
  await scope.tx.insert(parties).values({
    id,
    businessId: scope.businessId,
    kind,
    displayName: knownName(party.displayName) ?? UNNAMED_PARTY,
    createdFrom: party.createdFrom,
  });
  await appendEvent(scope, {
    type: 'party.created',
    actor: party.by,
    subjectId: id,
    payload: { kind, createdFrom: party.createdFrom },
    idempotencyKey: `party.created:${id}`,
    partyId: id,
  });
  return id;
}

export interface NewIdentifier {
  partyId: string;
  address: Address;
  /** Where the address came from: the channel it arrived on, or who typed it. */
  source: string;
  /** The channel a turn arrived on from this address, which proves the party holds it. */
  provenOn?: Channel;
  at?: Date;
  by: Actor;
}

/** Give a party an address. The database refuses one another party of the business already holds. */
export async function addIdentifier(scope: BusinessScope, identifier: NewIdentifier): Promise<string> {
  const id = randomUUID();
  const [first] = await scope.tx
    .select({ id: partyIdentifiers.id })
    .from(partyIdentifiers)
    .where(
      and(
        eq(partyIdentifiers.businessId, scope.businessId),
        eq(partyIdentifiers.partyId, identifier.partyId),
        eq(partyIdentifiers.kind, identifier.address.kind),
      ),
    )
    .limit(1);
  await scope.tx.insert(partyIdentifiers).values({
    id,
    businessId: scope.businessId,
    partyId: identifier.partyId,
    kind: identifier.address.kind,
    value: identifier.address.value,
    source: identifier.source,
    isPrimary: !first,
    provenOn: identifier.provenOn ?? null,
    provenAt: identifier.provenOn ? (identifier.at ?? new Date()) : null,
  });
  await appendEvent(scope, {
    type: 'party.identifier_added',
    actor: identifier.by,
    subjectId: id,
    payload: { partyId: identifier.partyId, kind: identifier.address.kind },
    idempotencyKey: `party.identifier_added:${id}`,
    partyId: identifier.partyId,
  });
  return id;
}

/**
 * Make a party's address of a kind this one: their primary address of that kind is changed to it,
 * and is no longer proven, or it is added when they have none. The same address again changes
 * nothing. The database refuses one another party of the business already holds.
 */
export async function replaceIdentifier(
  scope: BusinessScope,
  identifier: { partyId: string; address: Address; source: string; by: Actor },
): Promise<{ changed: boolean }> {
  // The lock every send takes on its party (@handy-os/comms `lockContact`): a send reads the address,
  // claims what it carries there, records itself and hands the words to the provider each under it, so
  // a new value never lands between a send's read of the address and its use.
  await scope.tx
    .select({ id: parties.id })
    .from(parties)
    .where(and(eq(parties.businessId, scope.businessId), eq(parties.id, identifier.partyId)))
    .for('update');
  const [held] = await scope.tx
    .select({ id: partyIdentifiers.id, value: partyIdentifiers.value })
    .from(partyIdentifiers)
    .where(
      and(
        eq(partyIdentifiers.businessId, scope.businessId),
        eq(partyIdentifiers.partyId, identifier.partyId),
        eq(partyIdentifiers.kind, identifier.address.kind),
      ),
    )
    .orderBy(desc(partyIdentifiers.isPrimary), asc(partyIdentifiers.createdAt), asc(partyIdentifiers.id))
    .limit(1);
  if (!held) {
    await addIdentifier(scope, { ...identifier });
    return { changed: true };
  }
  if (held.value === identifier.address.value) return { changed: false };
  await scope.tx
    .update(partyIdentifiers)
    .set({ value: identifier.address.value, source: identifier.source, provenOn: null, provenAt: null })
    .where(and(eq(partyIdentifiers.businessId, scope.businessId), eq(partyIdentifiers.id, held.id)));
  await appendEvent(scope, {
    type: 'party.identifier_changed',
    actor: identifier.by,
    subjectId: held.id,
    payload: { partyId: identifier.partyId, kind: identifier.address.kind },
    idempotencyKey: `party.identifier_changed:${held.id}:${randomUUID()}`,
    partyId: identifier.partyId,
  });
  return { changed: true };
}

/**
 * Mark an address proven: a turn arrived from it on a channel, so the party really holds it. The
 * first proof stands; proving a proven address changes nothing and records nothing.
 */
export async function proveIdentifier(
  scope: BusinessScope,
  proof: { identifier: PartyIdentifier; channel: Channel; at?: Date; by: Actor },
): Promise<boolean> {
  if (proof.identifier.provenOn) return false;
  const [row] = await scope.tx
    .update(partyIdentifiers)
    .set({ provenOn: proof.channel, provenAt: proof.at ?? new Date() })
    .where(
      and(
        eq(partyIdentifiers.businessId, scope.businessId),
        eq(partyIdentifiers.id, proof.identifier.identifierId),
        sql`${partyIdentifiers.provenOn} is null`,
      ),
    )
    .returning({ id: partyIdentifiers.id });
  if (!row) return false;
  await appendEvent(scope, {
    type: 'party.identifier_proven',
    actor: proof.by,
    subjectId: row.id,
    payload: { partyId: proof.identifier.partyId, channel: proof.channel },
    idempotencyKey: `party.identifier_proven:${row.id}`,
    partyId: proof.identifier.partyId,
    channel: proof.channel,
  });
  return true;
}

export interface ArrivedFrom {
  address: Address;
  /** The channel the turn arrived on, which proves the address. */
  channel: Channel;
  createdFrom: PartySource;
  displayName?: string | null;
  at?: Date;
  by: Actor;
  /**
   * The party an address nobody holds joins, instead of a new party: the customer whose own desk
   * address the email was sent to (`deskEmailFor` in @handy-os/comms). An address someone holds stays
   * theirs.
   */
  joins?: string;
}

/**
 * Hold an address nobody holds yet until this transaction ends. Without it, two turns arriving at
 * once from a new sender (two photos sent together) both find no party, and the second breaks the
 * one-holder rule on the address and is lost. Taken only on a miss. A known sender's turns already
 * queue on their party's row (`ensureConversation`), and the call bridge locks that row before it
 * gets here: were a known address held too, a call holding the row and a message holding the
 * address would each wait for the other.
 */
async function holdNewAddress(scope: BusinessScope, address: Address): Promise<void> {
  const key = `party-address:${scope.businessId}:${address.kind}:${address.value}`;
  await scope.tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${key}, 0))`);
}

/**
 * The party a turn arrived from, by the address it arrived on: the one who holds it, or a new party
 * holding it. Either way the address is now proven on that channel. Turns arriving at once from an
 * address nobody held all find the one party the first of them made.
 */
export async function partyArrivedFrom(
  scope: BusinessScope,
  from: ArrivedFrom,
): Promise<PartyIdentifier & { created: boolean }> {
  let held = await findPartyByAddress(scope, from.address);
  if (!held) {
    await holdNewAddress(scope, from.address);
    // Each statement reads what is committed when it starts, so after the wait this sees the party
    // a turn that held the address first committed.
    held = await findPartyByAddress(scope, from.address);
  }
  // A WhatsApp profile name is free text anyone can set: only one that reads as a real first name is
  // used, and it names a caller we only knew by their number (HAO-651).
  const profileName = from.channel === 'whatsapp' ? readsAsRealFirstName(from.displayName) : from.displayName;
  if (held) {
    await proveIdentifier(scope, { identifier: held, channel: from.channel, at: from.at, by: from.by });
    // keepKnown re-reads the name under the row lock, so a name typed meanwhile is never overwritten.
    if (profileName && from.channel === 'whatsapp')
      await confirmPartyName(scope, {
        partyId: held.partyId,
        name: profileName,
        by: from.by,
        idempotencyKey: `party.name_confirmed:whatsapp:${held.partyId}`,
        keepKnown: true,
      });
    return { ...held, provenOn: held.provenOn ?? from.channel, created: false };
  }
  const partyId =
    from.joins ??
    (await createParty(scope, {
      displayName: profileName,
      createdFrom: from.createdFrom,
      by: from.by,
    }));
  const identifierId = await addIdentifier(scope, {
    partyId,
    address: from.address,
    source: from.channel,
    provenOn: from.channel,
    at: from.at,
    by: from.by,
  });
  return { ...from.address, identifierId, partyId, provenOn: from.channel, created: !from.joins };
}

/**
 * The party who holds a number somebody typed, or a new party holding it. One number is one person:
 * a known one is never made again, and its holder keeps their own name unless they have none.
 * Typing a number proves nothing, so the address is not marked proven.
 */
export async function partyForTypedPhone(
  scope: BusinessScope,
  input: { phone: string; name: string; createdFrom: PartySource; by: Actor },
): Promise<{ partyId: string; created: boolean }> {
  const address: Address = { kind: 'phone_e164', value: input.phone };
  let held = await findPartyByAddress(scope, address);
  if (!held) {
    await holdNewAddress(scope, address);
    held = await findPartyByAddress(scope, address);
  }
  if (held) {
    const [party] = await scope.tx
      .select({ name: parties.displayName })
      .from(parties)
      .where(and(eq(parties.businessId, scope.businessId), eq(parties.id, held.partyId)));
    if (party?.name === UNNAMED_PARTY && knownName(input.name))
      await confirmPartyName(scope, {
        partyId: held.partyId,
        name: input.name,
        by: input.by,
        idempotencyKey: `party.name_confirmed:typed:${held.partyId}`,
      });
    return { partyId: held.partyId, created: false };
  }
  const partyId = await createParty(scope, {
    displayName: input.name,
    createdFrom: input.createdFrom,
    by: input.by,
  });
  await addIdentifier(scope, { partyId, address, source: input.createdFrom, by: input.by });
  return { partyId, created: true };
}

/**
 * A name confirmed by the customer or desk. The erasable party row owns it; events carry no name.
 * `keepKnown` leaves a name already held alone: a name heard on a call is a transcript's spelling,
 * and the one the customer typed is the more accurate (the captain, 6 Dec 2026).
 */
export async function confirmPartyName(
  scope: BusinessScope,
  input: { partyId: string; name: string; by: Actor; idempotencyKey: string; keepKnown?: boolean },
): Promise<void> {
  const name = knownName(input.name);
  if (!name || name.length > 120) throw new TypeError('a confirmed name is required');
  const mine = and(eq(parties.businessId, scope.businessId), eq(parties.id, input.partyId));
  const [party] = await scope.tx
    .select({ name: parties.displayName })
    .from(parties)
    .where(mine)
    .for('update');
  if (!party || party.name === name) return;
  if (input.keepKnown && knownName(party.name)) return;
  await scope.tx.update(parties).set({ displayName: name }).where(mine);
  await appendEvent(scope, {
    type: 'party.name_confirmed',
    subjectId: input.partyId,
    actor: input.by,
    payload: {},
    idempotencyKey: input.idempotencyKey,
  });
}

/**
 * Keep the touch a contact came with as the party's first touch. The first one that passes the
 * closed shape wins and later contacts change nothing, so a returning customer keeps the page and
 * campaign that first brought them. `touch` is checked here, so a caller may hand over what it was sent.
 */
export async function recordFirstTouch(
  scope: BusinessScope,
  input: { partyId: string; touch: unknown; via: TouchVia; by: Actor; at: Date },
): Promise<{ recorded: boolean }> {
  const touch = cleanTouch(input.touch);
  if (!touch) return { recorded: false };
  const payload: TouchPayload = { ...touch, via: input.via };
  const done = await scope.tx
    .update(parties)
    .set({ firstTouch: payload })
    .where(
      and(
        eq(parties.businessId, scope.businessId),
        eq(parties.id, input.partyId),
        isNull(parties.firstTouch),
      ),
    )
    .returning({ id: parties.id });
  if (!done.length) return { recorded: false };
  await appendEvent(scope, {
    type: 'party.first_touch_recorded',
    actor: input.by,
    subjectId: input.partyId,
    payload,
    idempotencyKey: `party.first_touch_recorded:${input.partyId}`,
    occurredAt: input.at,
    partyId: input.partyId,
  });
  return { recorded: true };
}

/**
 * Give a job its customer's first touch, once. A job whose customer has none is left as it is, and
 * a later call, a replay or a touch the customer gained afterwards changes nothing.
 */
export async function tagJobWithFirstTouch(
  scope: BusinessScope,
  input: { jobId: string; by: Actor; at: Date },
): Promise<{ tagged: boolean }> {
  const [row] = await scope.tx
    .select({ firstTouch: parties.firstTouch, held: jobs.firstTouch })
    .from(jobs)
    .innerJoin(parties, and(eq(parties.businessId, jobs.businessId), eq(parties.id, jobs.customerPartyId)))
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, input.jobId)));
  if (!row?.firstTouch || row.held) return { tagged: false };
  const done = await scope.tx
    .update(jobs)
    .set({ firstTouch: row.firstTouch })
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, input.jobId), isNull(jobs.firstTouch)))
    .returning({ id: jobs.id });
  if (!done.length) return { tagged: false };
  await appendEvent(scope, {
    type: 'job.touch_tagged',
    actor: input.by,
    subjectId: input.jobId,
    payload: row.firstTouch,
    idempotencyKey: `job.touch_tagged:${input.jobId}`,
    occurredAt: input.at,
    jobId: input.jobId,
  });
  return { tagged: true };
}
