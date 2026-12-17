/**
 * THE OPT-OUT LEDGER. One row on the address a stop arrived on (ruling 133), keyed on the canonical
 * identifier: E.164 or a lower-case email. Whether a send may go is asked over every address the
 * person is known by, so a stop that arrived on WhatsApp holds for an email and the reverse.
 *
 * The ledger scopes (customer interpretation policy lives in README.md's message rules):
 *
 *   marketing  bars everything the business chose to start. It does not
 *              normally bar a reply to the person's own enquiry or a message their job needs
 *              (rulings 196, 213); sender policy is applied by optOutCovers below.
 *   all        nothing reaches them, a service reply
 *              included; the one exception is a sender registered to pass it (ruling 214).
 *   call       bars outbound calls. A newer sourced call permission can lift call-only withdrawals;
 *              the source-event order, under the customer lock, prevents older readings undoing it.
 *
 * Marketing consent is a separate flag from service contact (PRD non-negotiable 2; WP11): a live
 * `consent` row of scope `marketing` on one of the person's addresses. Service contact needs none;
 * a marketing or all-contact withdrawal withdraws it; a call-only preference leaves it intact.
 * Win-back messages and broadcasts always need it (the sender registry's `requiresMarketingConsent`,
 * rule O7), checked again at delivery. Whether any other marketing needs it before a send goes is the
 * business's setting `compliance.marketing_requires_consent` (marketingNeedsConsent below), off by
 * default while the quiet-enquiry follow-up relies on the soft opt-in; the outbound gate reads both.
 * It is recorded only where a person gives it: an unticked box at the quote page's checkout and on the
 * landlord sign-up page, or their own written opt-in in a chat (rule O6).
 */
import { randomUUID } from 'node:crypto';
import type { Actor, Channel, ConsentScope, OutboundPurpose, StopLiftReason } from '@handy-os/contracts';
import { appendEvent, schema, type BusinessScope } from '@handy-os/db';
import { and, asc, desc, eq, gt, gte, isNotNull, isNull, ne, or } from 'drizzle-orm';

const { consents, partyIdentifiers, settings } = schema;

export interface OptOut {
  consentId: string;
  identifierId: string;
  scope: ConsentScope;
  recordedAt: Date;
}

export interface NewOptOut {
  identifierId: string;
  partyId: string;
  scope: ConsentScope;
  /** The channel it was given on; omitted when a person recorded it by hand. */
  channel?: Channel;
  /** The turn that said it. */
  turnId?: string;
  by: Actor;
  /** Original timestamp when carrying an existing suppression across at cutover. */
  recordedAt?: Date;
}

/**
 * A person's STOP and a message of ours to them take the same lock on the person, so a send either
 * comes wholly before the STOP or reads it: no message is handed to a provider on consent that a
 * committing STOP has just withdrawn.
 */
export async function lockPartyForConsent(scope: BusinessScope, partyId: string): Promise<void> {
  await scope.tx
    .select({ id: schema.parties.id })
    .from(schema.parties)
    .where(and(eq(schema.parties.businessId, scope.businessId), eq(schema.parties.id, partyId)))
    .for('update');
}

export async function newerCallPreference(
  scope: BusinessScope,
  partyId: string,
  turnId: string,
  lock = true,
) {
  if (lock)
    await scope.tx
      .select({ id: schema.parties.id })
      .from(schema.parties)
      .where(and(eq(schema.parties.businessId, scope.businessId), eq(schema.parties.id, partyId)))
      .for('update');
  const [source] = await scope.tx
    .select({ seq: schema.events.seq })
    .from(schema.events)
    .where(
      and(
        eq(schema.events.businessId, scope.businessId),
        eq(schema.events.subjectId, turnId),
        eq(schema.events.type, 'turn.recorded'),
      ),
    );
  if (!source) throw new TypeError('call preference requires a recorded source');
  const [newer] = await scope.tx
    .select({ id: consents.id })
    .from(consents)
    .innerJoin(
      partyIdentifiers,
      and(
        eq(partyIdentifiers.businessId, consents.businessId),
        eq(partyIdentifiers.id, consents.partyIdentifierId),
      ),
    )
    .innerJoin(
      schema.events,
      and(
        eq(schema.events.businessId, consents.businessId),
        eq(schema.events.subjectId, consents.recordedFromTurnId),
        eq(schema.events.type, 'turn.recorded'),
      ),
    )
    .where(
      and(
        eq(consents.businessId, scope.businessId),
        eq(partyIdentifiers.partyId, partyId),
        eq(consents.scope, 'call'),
        gt(schema.events.seq, source.seq),
      ),
    )
    .orderBy(desc(schema.events.seq))
    .limit(1);
  return newer;
}

/**
 * Record that an address asked us to stop. An address already holding a live opt-out of that scope
 * keeps the wish it has: `recorded` is false (a no-call wish moves to the later turn it was read from).
 */
export async function recordOptOut(
  scope: BusinessScope,
  optOut: NewOptOut,
): Promise<{ consentId: string; recorded: boolean; obsolete?: boolean }> {
  if (optOut.scope === 'call' && optOut.turnId) {
    const newer = await newerCallPreference(scope, optOut.partyId, optOut.turnId);
    if (newer) return { consentId: newer.id, recorded: false, obsolete: true };
  }
  if (optOut.recordedAt && !Number.isFinite(optOut.recordedAt.getTime()))
    throw new TypeError('recordedAt must be a valid instant');
  await lockPartyForConsent(scope, optOut.partyId);
  if (optOut.scope !== 'call') await cancelPendingLandlordTick(scope, optOut);
  const [held] = await scope.tx
    .select({ id: consents.id, turnId: consents.recordedFromTurnId })
    .from(consents)
    .where(
      and(
        eq(consents.businessId, scope.businessId),
        eq(consents.partyIdentifierId, optOut.identifierId),
        eq(consents.kind, 'opt_out'),
        eq(consents.scope, optOut.scope),
        isNull(consents.liftedAt),
      ),
    );
  // Withdraw consent for the affected purpose on every address the person is known by.
  await withdrawConsent(
    scope,
    { partyId: optOut.partyId, by: optOut.by },
    optOut.scope === 'call' ? 'call' : 'marketing',
  );
  if (held) {
    if (optOut.scope !== 'call' || !optOut.turnId || held.turnId === optOut.turnId)
      return { consentId: held.id, recorded: false };
    // The same no-call wish read again on a later turn moves the opt-out to that turn, so a late read
    // of a call request between the two stays obsolete. It is the wish the person already has, so
    // it is not newly recorded and never confirmed again.
    await liftOptOut(scope, { consentId: held.id, by: optOut.by });
    return { consentId: await insertOptOut(scope, optOut), recorded: false };
  }
  return { consentId: await insertOptOut(scope, optOut), recorded: true };
}

/**
 * A STOP takes back the marketing box a landlord ticked on the offer form and has not yet confirmed.
 * Every STOP does, a repeat of one already live too: that one keeps its old time and is lifted later,
 * and a tick still waiting would then be written as if nobody had stopped it.
 */
/**
 * Whether the person holds a marketing or all-messages STOP that overrides a tick given at `since`: one
 * still live, one recorded at or after `since`, or one lifted at or after `since`. The last is what a
 * repeat STOP leaves of an older one: it keeps its old time, so only its lift shows that the tick was
 * given while it stood. A lift restores service contact and gives no marketing consent; the person
 * ticks again. Takes the person's lock first, so a STOP committing now is seen and one arriving later
 * waits for the write.
 */
export async function stoppedSince(scope: BusinessScope, partyId: string, since: Date): Promise<boolean> {
  await lockPartyForConsent(scope, partyId);
  const [stop] = await scope.tx
    .select({ id: consents.id })
    .from(consents)
    .innerJoin(
      schema.partyIdentifiers,
      and(
        eq(schema.partyIdentifiers.businessId, consents.businessId),
        eq(schema.partyIdentifiers.id, consents.partyIdentifierId),
      ),
    )
    .where(
      and(
        eq(consents.businessId, scope.businessId),
        eq(schema.partyIdentifiers.partyId, partyId),
        eq(consents.kind, 'opt_out'),
        ne(consents.scope, 'call'),
        or(isNull(consents.liftedAt), gte(consents.recordedAt, since), gte(consents.liftedAt, since)),
      ),
    )
    .limit(1);
  return Boolean(stop);
}

async function cancelPendingLandlordTick(scope: BusinessScope, optOut: NewOptOut): Promise<void> {
  const cancelled = await scope.tx
    .update(schema.landlords)
    .set({ marketingConsentIdentifierId: null, marketingConsentAskedAt: null })
    .where(
      and(
        eq(schema.landlords.businessId, scope.businessId),
        eq(schema.landlords.partyId, optOut.partyId),
        isNotNull(schema.landlords.marketingConsentIdentifierId),
      ),
    )
    .returning({ id: schema.landlords.id });
  for (const { id } of cancelled)
    await appendEvent(scope, {
      type: 'landlord.marketing_tick_cancelled',
      actor: optOut.by,
      subjectId: id,
      payload: {},
      idempotencyKey: `landlord.marketing_tick_cancelled:${id}:${optOut.turnId ?? randomUUID()}`,
      partyId: optOut.partyId,
    });
}

async function insertOptOut(scope: BusinessScope, optOut: NewOptOut): Promise<string> {
  const consentId = randomUUID();
  await scope.tx.insert(consents).values({
    id: consentId,
    businessId: scope.businessId,
    partyIdentifierId: optOut.identifierId,
    kind: 'opt_out',
    scope: optOut.scope,
    channel: optOut.channel ?? null,
    recordedFromTurnId: optOut.turnId ?? null,
    ...(optOut.recordedAt ? { recordedAt: optOut.recordedAt } : {}),
  });
  await appendEvent(scope, {
    type: 'consent.recorded',
    actor: optOut.by,
    subjectId: consentId,
    payload: { kind: 'opt_out', scope: optOut.scope },
    idempotencyKey: `consent.recorded:${consentId}`,
    partyId: optOut.partyId,
    ...(optOut.recordedAt ? { occurredAt: optOut.recordedAt } : {}),
    ...(optOut.channel ? { channel: optOut.channel } : {}),
  });
  return consentId;
}

/**
 * Lift an opt-out, by its row. The row stays as history, marked with who lifted it and when. A
 * person lifting a stop by hand gives the closed reason word, which goes on the event.
 */
export async function liftOptOut(
  scope: BusinessScope,
  lift: { consentId: string; by: Actor; reason?: StopLiftReason; at?: Date },
): Promise<{ lifted: boolean }> {
  const [row] = await scope.tx
    .update(consents)
    .set({ liftedAt: lift.at ?? new Date(), liftedBy: lift.by })
    .where(
      and(
        eq(consents.businessId, scope.businessId),
        eq(consents.id, lift.consentId),
        eq(consents.kind, 'opt_out'),
        isNull(consents.liftedAt),
      ),
    )
    .returning({ id: consents.id });
  if (!row) return { lifted: false };
  await appendEvent(scope, {
    type: 'consent.lifted',
    actor: lift.by,
    subjectId: row.id,
    payload: lift.reason ? { reason: lift.reason } : {},
    idempotencyKey: `consent.lifted:${row.id}`,
  });
  return { lifted: true };
}

export async function recordCallConsent(
  scope: BusinessScope,
  consent: NewMarketingConsent,
): Promise<{ consentId: string; recorded: boolean; obsolete?: boolean }> {
  if (!consent.turnId) throw new TypeError('call consent requires a source turn');
  const newer = await newerCallPreference(scope, consent.partyId, consent.turnId);
  if (newer) return { consentId: newer.id, recorded: false, obsolete: true };
  const [prior] = await scope.tx
    .select({ id: consents.id })
    .from(consents)
    .where(
      and(
        eq(consents.businessId, scope.businessId),
        eq(consents.recordedFromTurnId, consent.turnId),
        eq(consents.kind, 'consent'),
        eq(consents.scope, 'call'),
      ),
    );
  if (prior) return { consentId: prior.id, recorded: false };
  let stopped = false;
  for (const stop of await optOutsOfParty(scope, consent.partyId))
    if (stop.scope === 'call') {
      stopped = true;
      await liftOptOut(scope, { consentId: stop.consentId, by: consent.by });
    }
  // As with a no-call wish, a call request read again on a later turn moves to that turn unconfirmed.
  const restated = !stopped && (await consentsOf(scope, consent.partyId, 'call')).length > 0;
  await withdrawConsent(scope, { partyId: consent.partyId, by: consent.by }, 'call');
  const consentId = randomUUID();
  await scope.tx.insert(consents).values({
    id: consentId,
    businessId: scope.businessId,
    partyIdentifierId: consent.identifierId,
    kind: 'consent',
    scope: 'call',
    channel: consent.channel ?? null,
    recordedFromTurnId: consent.turnId,
  });
  await appendEvent(scope, {
    type: 'consent.recorded',
    actor: consent.by,
    subjectId: consentId,
    payload: { kind: 'consent', scope: 'call' },
    idempotencyKey: `consent.recorded:${consentId}`,
    partyId: consent.partyId,
    ...(consent.channel ? { channel: consent.channel } : {}),
  });
  return { consentId, recorded: !restated };
}

/** Every live opt-out on any address the party is known by, oldest first. */
export async function optOutsOfParty(scope: BusinessScope, partyId: string): Promise<OptOut[]> {
  return scope.tx
    .select({
      consentId: consents.id,
      identifierId: consents.partyIdentifierId,
      scope: consents.scope,
      recordedAt: consents.recordedAt,
    })
    .from(consents)
    .innerJoin(
      partyIdentifiers,
      and(
        eq(partyIdentifiers.businessId, consents.businessId),
        eq(partyIdentifiers.id, consents.partyIdentifierId),
      ),
    )
    .where(
      and(
        eq(consents.businessId, scope.businessId),
        eq(partyIdentifiers.partyId, partyId),
        eq(consents.kind, 'opt_out'),
        isNull(consents.liftedAt),
      ),
    )
    .orderBy(asc(consents.recordedAt), asc(consents.id));
}

/**
 * Whether a live opt-out of this scope bars a send of this purpose: the one place scope is read
 * against purpose and sender policy. A sender registered to respect every opt-out cannot bypass
 * a withdrawal by using a service-reply purpose or the do-not-contact exception. Call-only scope
 * applies only to calls; marketing scope bars marketing, and all-contact scope bars service replies
 * unless the sender may pass it. Incoming-message interpretation is owned by README.md's message rules.
 */
export function optOutCovers(
  scope: ConsentScope,
  purpose: OutboundPurpose,
  sender: { passesDoNotContact?: boolean; respectsEveryOptOut?: boolean; channel?: Channel } = {},
): boolean {
  if (scope === 'call') return sender.channel === 'call';
  if (sender.respectsEveryOptOut || purpose === 'marketing') return true;
  return scope === 'all' && !sender.passesDoNotContact;
}

/** The opt-out that bars a send of this purpose to this party, or null when it may go. */
export async function optOutBarring(
  scope: BusinessScope,
  partyId: string,
  purpose: OutboundPurpose,
  sender: { passesDoNotContact?: boolean; respectsEveryOptOut?: boolean; channel?: Channel } = {},
): Promise<OptOut | null> {
  const live = await optOutsOfParty(scope, partyId);
  return live.find((o) => optOutCovers(o.scope, purpose, sender)) ?? null;
}

// ---------------------------------------------------------------- marketing consent

/** The setting that makes marketing wait for consent. */
export const MARKETING_CONSENT_SETTING = 'compliance.marketing_requires_consent';

export interface NewMarketingConsent {
  identifierId: string;
  partyId: string;
  /** The channel it was given on; omitted when a person recorded it by hand. */
  channel?: Channel;
  /** The turn that gave it. */
  turnId?: string;
  by: Actor;
}

/**
 * Record that an address gave marketing consent. An address already holding one keeps it: nothing is
 * written and `recorded` is false. It does not lift a stop: a person who said stop is asked again only
 * by a person, who lifts the stop by hand.
 */
export async function recordMarketingConsent(
  scope: BusinessScope,
  consent: NewMarketingConsent,
): Promise<{ consentId: string; recorded: boolean }> {
  const [held] = await scope.tx
    .select({ id: consents.id })
    .from(consents)
    .where(
      and(
        eq(consents.businessId, scope.businessId),
        eq(consents.partyIdentifierId, consent.identifierId),
        eq(consents.kind, 'consent'),
        eq(consents.scope, 'marketing'),
        isNull(consents.liftedAt),
      ),
    );
  if (held) return { consentId: held.id, recorded: false };
  const consentId = randomUUID();
  await scope.tx.insert(consents).values({
    id: consentId,
    businessId: scope.businessId,
    partyIdentifierId: consent.identifierId,
    kind: 'consent',
    scope: 'marketing',
    channel: consent.channel ?? null,
    recordedFromTurnId: consent.turnId ?? null,
  });
  await appendEvent(scope, {
    type: 'consent.recorded',
    actor: consent.by,
    subjectId: consentId,
    payload: { kind: 'consent', scope: 'marketing' },
    idempotencyKey: `consent.recorded:${consentId}`,
    partyId: consent.partyId,
    ...(consent.channel ? { channel: consent.channel } : {}),
  });
  return { consentId, recorded: true };
}

/** The live marketing consents on any address the party is known by. */
async function consentsOf(
  scope: BusinessScope,
  partyId: string,
  consentScope: ConsentScope,
): Promise<string[]> {
  const rows = await scope.tx
    .select({ id: consents.id })
    .from(consents)
    .innerJoin(
      partyIdentifiers,
      and(
        eq(partyIdentifiers.businessId, consents.businessId),
        eq(partyIdentifiers.id, consents.partyIdentifierId),
      ),
    )
    .where(
      and(
        eq(consents.businessId, scope.businessId),
        eq(partyIdentifiers.partyId, partyId),
        eq(consents.kind, 'consent'),
        eq(consents.scope, consentScope),
        isNull(consents.liftedAt),
      ),
    );
  return rows.map((row) => row.id);
}

/** Withdraw marketing consent on every address the party is known by. The rows stay as history. */
export async function withdrawMarketingConsent(
  scope: BusinessScope,
  withdrawal: { partyId: string; by: Actor },
): Promise<{ withdrawn: number }> {
  await lockPartyForConsent(scope, withdrawal.partyId);
  return withdrawConsent(scope, withdrawal, 'marketing');
}

async function withdrawConsent(
  scope: BusinessScope,
  withdrawal: { partyId: string; by: Actor },
  consentScope: ConsentScope,
): Promise<{ withdrawn: number }> {
  let withdrawn = 0;
  for (const consentId of await consentsOf(scope, withdrawal.partyId, consentScope)) {
    const [row] = await scope.tx
      .update(consents)
      .set({ liftedAt: new Date(), liftedBy: withdrawal.by })
      .where(
        and(eq(consents.businessId, scope.businessId), eq(consents.id, consentId), isNull(consents.liftedAt)),
      )
      .returning({ id: consents.id });
    if (!row) continue;
    await appendEvent(scope, {
      type: 'consent.lifted',
      actor: withdrawal.by,
      subjectId: row.id,
      payload: {},
      idempotencyKey: `consent.lifted:${row.id}`,
      partyId: withdrawal.partyId,
    });
    withdrawn += 1;
  }
  return { withdrawn };
}

/** Whether the party has live marketing consent and no marketing or all-contact withdrawal. */
export async function hasMarketingConsent(scope: BusinessScope, partyId: string): Promise<boolean> {
  if ((await optOutsOfParty(scope, partyId)).some((optOut) => optOut.scope !== 'call')) return false;
  return (await consentsOf(scope, partyId, 'marketing')).length > 0;
}

/** Whether this business makes marketing wait for consent. Off unless the setting is exactly true. */
export async function marketingNeedsConsent(scope: BusinessScope): Promise<boolean> {
  const [row] = await scope.tx
    .select({ value: settings.value })
    .from(settings)
    .where(and(eq(settings.businessId, scope.businessId), eq(settings.key, MARKETING_CONSENT_SETTING)));
  return row?.value === true;
}
