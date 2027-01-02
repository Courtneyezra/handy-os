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
 * Whether marketing needs it before a send goes is the business's
 * setting `compliance.marketing_requires_consent` (marketingNeedsConsent below), off by default while
 * the quiet-enquiry follow-up relies on the soft opt-in; the outbound gate reads both.
 */
import { randomUUID } from 'node:crypto';
import type { Actor, Channel, ConsentScope, OutboundPurpose, StopLiftReason } from '@handy-os/contracts';
import { appendEvent, schema, type BusinessScope } from '@handy-os/db';
import { and, asc, desc, eq, gt, isNull, or, sql } from 'drizzle-orm';

const { consents, events, partyIdentifiers, settings, turns } = schema;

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
  sender: {
    passesDoNotContact?: boolean;
    respectsEveryOptOut?: boolean;
    passesReminderRefusal?: boolean;
    channel?: Channel;
  } = {},
): Promise<OptOut | null> {
  const live = sender.passesReminderRefusal
    ? await optOutsExceptReminderRefusals(scope, partyId)
    : await optOutsOfParty(scope, partyId);
  return live.find((o) => optOutCovers(o.scope, purpose, sender)) ?? null;
}

// ---------------------------------------------------------------- the reminder opt-out offer

/** Where a message goes: its channel and the address record it goes to. */
export interface ReminderRecipient {
  channel: 'whatsapp' | 'sms' | 'email';
  identifierId: string;
}

/**
 * How long a claimed offer whose own part the provider never confirmed taking holds its address: that
 * hand-off had no answer, so no receipt can ever place it. After this, an offer may go there again; one
 * that arrives late still counts. An offer the provider took holds until its receipt says how it went,
 * so a phone that is off for a day is not sent the line twice.
 */
const REMINDER_OFFER_HOLD_MS = 24 * 60 * 60 * 1000;

/**
 * Whether the provider confirmed taking an offer's own part: the claim's turn's last receipt on the
 * claimed channel carries the provider's id. A WhatsApp bubble keeps its `pending:` slot until the gate
 * stores that id, and a text or an email of unknown outcome has no receipt at all.
 */
const offerTaken = (channel: ReminderRecipient['channel']) =>
  sql<boolean>`coalesce((select r.value->>'deliveryId' not like 'pending:%' from jsonb_array_elements(${turns.deliveryReceipts}) r where r.value->>'channel' = ${channel} order by (r.value->>'bubble')::int desc nulls last limit 1), false)`;

/**
 * Whether an offer claimed at an address still stands: its own part has no definitive failure. The
 * part is the claim's turn's receipt on the claimed channel, its last WhatsApp bubble or the one text
 * or email; a `pending:` bubble the provider never took is failed once the turn has left that channel,
 * and so is a claim whose turn went elsewhere with no receipt there. A receipt that came after the turn
 * left is its own event (`reminder.offer_failed`). Taken, pending or of unknown outcome, it stands.
 */
const offerStands = (channel: ReminderRecipient['channel']) =>
  sql`not exists (select 1 from ${events} failed where failed.business_id = ${events.businessId} and failed.type = 'reminder.offer_failed' and failed.subject_id = ${events.subjectId}) and coalesce((select case when r.value->>'deliveryId' like 'pending:%' and ${turns.channel} <> ${channel} then 'failed' else r.value->>'status' end from jsonb_array_elements(${turns.deliveryReceipts}) r where r.value->>'channel' = ${channel} order by (r.value->>'bubble')::int desc nulls last limit 1), case when ${turns.channel} <> ${channel} or ${turns.status} = 'failed' then 'failed' else 'accepted' end) <> 'failed'`;

/**
 * An address record's revision: the seq of its last `party.identifier_changed`, or 0 while it keeps
 * the value it was added with. `replaceIdentifier` keeps the record when a number or email address
 * changes, so an offer is claimed, and counts, for the record at one revision; told by the event
 * record's order, never by clocks or by the value, which a change and a change back would repeat.
 */
export async function addressRevision(scope: BusinessScope, identifierId: string): Promise<number> {
  const [changed] = await scope.tx
    .select({ seq: events.seq })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.type, 'party.identifier_changed'),
        eq(events.subjectId, identifierId),
      ),
    )
    .orderBy(desc(events.seq))
    .limit(1);
  return changed?.seq ?? 0;
}

/**
 * Whether the customer was shown the way to refuse reminders about this quote at this very address:
 * the offer was reported delivered there (`reminder.offer_delivered`), at the address's current
 * revision, before the quote first went to them. A reminder is marketing sent under the soft opt-in,
 * which needs a simple refusal offered when the details were taken, ahead of the marketing (PECR reg
 * 22; HAO-1956), so only an offer delivered to the channel and address the reminder itself goes to
 * counts (HAO-2015): one seen by email says nothing about their phone, and one sent before the number
 * changed says nothing about the new one. The record is append-only, so an offer that arrived keeps
 * counting whatever happens to the rest of its reply. A web form's unticked box is the other offer
 * (`reminderOfferedOnForm`).
 */
export async function reminderOptOutOffered(
  scope: BusinessScope,
  partyId: string,
  to: ReminderRecipient,
  quoteVersionId: string,
): Promise<boolean> {
  const revision = await addressRevision(scope, to.identifierId);
  const quoted = sql`(select min(quoted.seq) from ${events} quoted where quoted.business_id = ${scope.businessId} and quoted.type = 'turn.recorded' and quoted.party_id = ${partyId} and quoted.payload->>'quoteVersionId' = ${quoteVersionId})`;
  const [offered] = await scope.tx
    .select({ id: events.id })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.type, 'reminder.offer_delivered'),
        eq(events.partyId, partyId),
        sql`${events.payload}->>'channel' = ${to.channel}`,
        sql`${events.payload}->>'identifierId' = ${to.identifierId}`,
        sql`(${events.payload}->>'revision')::bigint = ${revision}`,
        sql`${events.seq} < ${quoted}`,
      ),
    )
    .limit(1);
  return !!offered;
}

/**
 * Whether a web form's enquiry showed this customer the refusal, unticked, at the address a reminder
 * would go to (HAO-1997). A form's address proves no one (ruling 126), so the offer counts only through
 * explicit links, and where one is missing it is off: the form itself made the customer and the address
 * (`offeredTo` on its `enquiry.reminder_choice`), the enquiry turn is routed to this job (`turns.job_id`),
 * our acknowledgement of that very enquiry (`answersEnquiry` on the send's record) reads delivered to that
 * address, and the customer then wrote after that delivery receipt (never after the reservation), on the channel
 * the delivery went by and from the address it was reserved to, so after a fallback to email the reserved phone
 * never qualifies. A reply to any other send, a call, a message nobody asked for, and a customer already on
 * record all prove nothing. The proof is of the reminder's own channel and of the address at its current
 * revision (`addressRevision`): `replaceIdentifier` keeps the record when a number changes, so every link
 * must come after the last change, and a form, acknowledgement or reply of the old value proves nothing
 * for the new one (HAO-2015).
 */
export async function reminderOfferedOnForm(
  scope: BusinessScope,
  partyId: string,
  to: ReminderRecipient,
  jobId: string,
): Promise<boolean> {
  const revision = await addressRevision(scope, to.identifierId);
  const rows = (await scope.tx.execute(sql`
    select e.id
      from events e
      join turns f on f.business_id = e.business_id and f.id = e.subject_id and f.channel = 'form'
     where e.business_id = ${scope.businessId}
       and e.type = 'enquiry.reminder_choice'
       and e.party_id = ${partyId}
       and f.job_id = ${jobId}
       and (e.payload -> 'noReminders') = 'false'::jsonb
       and (e.payload -> 'offeredTo') @> ${JSON.stringify([to.identifierId])}::jsonb
       and e.seq > ${revision}
       and not exists (
         select 1 from events x
          where x.business_id = e.business_id and x.subject_id = e.subject_id
            and x.type = 'enquiry.reminder_choice' and (x.payload -> 'noReminders') = 'true'::jsonb)
       and exists (
         select 1
           from turns o
           join events orr on orr.business_id = o.business_id and orr.subject_id = o.id and orr.type = 'turn.recorded'
           join events d on d.business_id = o.business_id and d.subject_id = o.id and d.type = 'turn.delivered'
          where o.business_id = f.business_id
            and o.conversation_id = f.conversation_id
            and o.direction = 'outbound'
            and o.status = 'delivered'
            and o.party_identifier_id = ${to.identifierId}
            and (o.job_id = ${jobId} or o.job_id is null)
            and (orr.payload ->> 'answersEnquiry') = f.id::text
            and d.payload ->> 'channel' = ${to.channel}
            and d.seq > ${revision}
            and exists (
              select 1
                from turns i
                join events ir on ir.business_id = i.business_id and ir.subject_id = i.id and ir.type = 'turn.recorded'
               where i.business_id = o.business_id
                 and i.direction = 'inbound'
                 and i.party_identifier_id = o.party_identifier_id
                 and i.channel = d.payload ->> 'channel'
                 and (i.job_id = ${jobId} or i.job_id is null)
                 and ir.seq > d.seq
                 and ir.seq > ${revision}))
     limit 1`)) as unknown as { rows: unknown[] };
  return rows.rows.length > 0;
}

/**
 * Whether the customer ticked the refusal on the enquiry this job's quote carries: a tick on the form
 * turn routed to this job (`turns.job_id`). A tick on an enquiry routed nowhere holds back no quote, so
 * no quote is held or released by creation order, and another enquiry's tick or a later unticked form
 * leaves it alone.
 */
export async function reminderRefusedOnEnquiry(scope: BusinessScope, jobId: string): Promise<boolean> {
  const rows = (await scope.tx.execute(sql`
    select 1
      from turns f
      join events e on e.business_id = f.business_id and e.subject_id = f.id
                   and e.type = 'enquiry.reminder_choice'
     where f.business_id = ${scope.businessId}
       and f.channel = 'form'
       and f.job_id = ${jobId}
       and (e.payload -> 'noReminders') = 'true'::jsonb
     limit 1`)) as unknown as { rows: unknown[] };
  return rows.rows.length > 0;
}

/**
 * Where the offer stands at an address, for the gate deciding whether a reply carries it at `at`.
 * `standing` is an offer claimed there since the address last changed that arrived
 * (`reminder.offer_delivered`, kept whatever befell the rest of its reply), or one whose own part has
 * no definitive failure, whatever channel the rest of its reply moved to: taken by the provider, or
 * pending or of unknown outcome and claimed within the last `REMINDER_OFFER_HOLD_MS`. Only the offer's
 * own part failing, never going, or going unconfirmed for that long lets another go. `key` is the once-only
 * key of the next offer there: one per channel, address revision and attempt, so a second claim of it
 * is refused by the event record.
 */
export async function reminderOfferStanding(
  scope: BusinessScope,
  to: ReminderRecipient,
  at: Date,
): Promise<{ standing: boolean; key: string; attempt: number; revision: number }> {
  const revision = await addressRevision(scope, to.identifierId);
  const [arrived] = await scope.tx
    .select({ id: events.id })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.type, 'reminder.offer_delivered'),
        sql`${events.payload}->>'channel' = ${to.channel}`,
        sql`${events.payload}->>'identifierId' = ${to.identifierId}`,
        sql`(${events.payload}->>'revision')::bigint = ${revision}`,
      ),
    )
    .limit(1);
  const [onItsWay] = arrived
    ? [arrived]
    : await scope.tx
        .select({ id: events.id })
        .from(events)
        .innerJoin(turns, and(eq(turns.businessId, events.businessId), eq(turns.id, events.subjectId)))
        .where(
          and(
            eq(events.businessId, scope.businessId),
            eq(events.type, 'reminder.offered'),
            sql`${events.payload}->>'channel' = ${to.channel}`,
            sql`${events.payload}->>'identifierId' = ${to.identifierId}`,
            sql`(${events.payload}->>'revision')::bigint = ${revision}`,
            or(
              gt(events.occurredAt, new Date(at.getTime() - REMINDER_OFFER_HOLD_MS)),
              offerTaken(to.channel),
            ),
            offerStands(to.channel),
          ),
        )
        .limit(1);
  const prefix = `reminder.offered:${to.identifierId}:${to.channel}:${revision}:`;
  const [{ attempts } = { attempts: 0 }] = await scope.tx
    .select({ attempts: sql<number>`count(*)::int` })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.type, 'reminder.offered'),
        sql`starts_with(${events.idempotencyKey}, ${prefix})`,
      ),
    );
  return { standing: !!onItsWay, key: `${prefix}${attempts}`, attempt: attempts, revision };
}

/** Mark a live marketing opt-out as the customer's refusal of reminders, once, when it was just recorded. */
export async function recordReminderRefusal(
  scope: BusinessScope,
  refusal: { consentId: string; partyId: string; turnId: string; channel?: Channel; by: Actor },
): Promise<void> {
  await appendEvent(scope, {
    type: 'reminder.refused',
    actor: refusal.by,
    subjectId: refusal.consentId,
    payload: { turnId: refusal.turnId },
    idempotencyKey: `reminder.refused:${refusal.consentId}`,
    partyId: refusal.partyId,
    ...(refusal.channel ? { channel: refusal.channel } : {}),
  });
}

/**
 * The party's live opt-outs other than a refusal of quote reminders. What a customer's invoice and
 * balance messages and the first quote check-in are held to: refusing quote reminders never stops
 * them. The opt-outs and their refusal marks are read in one statement: read apart, a refusal
 * committed between the two reads would show as an opt-out without its mark, a broad withdrawal
 * that drops those messages.
 */
export async function optOutsExceptReminderRefusals(
  scope: BusinessScope,
  partyId: string,
): Promise<OptOut[]> {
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
        sql`not exists (select 1 from ${events} where ${events.businessId} = ${consents.businessId} and ${events.type} = 'reminder.refused' and ${events.subjectId} = ${consents.id})`,
      ),
    )
    .orderBy(asc(consents.recordedAt), asc(consents.id));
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
