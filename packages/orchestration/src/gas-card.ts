/**
 * A handyman's Gas Safe card, from his sending it to its lapse.
 *
 * He sends his licence number and a photo of each side from the app's Me tab. Ben has one queue card
 * per card sent (`gas_card_check`), checks the register by hand (it has no API), and records what it
 * shows. Only a card he checked gives gas work (`currentGasCards` in @handy-os/scheduling). A watch
 * asks for the new card `GAS_RENEWAL_NOTICE_DAYS` before an end date, marks a run-out card lapsed,
 * and puts each booked gas day the card no longer covers on Ben's queue to reassign.
 *
 * A newer card does not stop the checked one counting while it waits: he renews before it runs out.
 */
import { createHash, randomUUID } from 'node:crypto';
import {
  ensureConversation,
  HANDYMAN_NOTICE_TEMPLATE,
  originOf,
  sendInSlots,
  sendMessage,
  slotKey,
  type GateDeps,
} from '@handy-os/comms';
import {
  exceptionKey,
  GAS_SAFE_ACCREDITATION,
  greetingFirstName,
  HANDYMAN_NOTICE_REFUSAL,
  isUuid,
  partyActor,
  systemActor,
  type Actor,
  type DeskGasCardView,
  type GasCardDecision,
  type GasCardSendRequest,
  type GasCardSummary,
  type HandymanGasCardView,
} from '@handy-os/contracts';
import {
  appendEvent,
  enqueueJob,
  schema,
  withBusiness,
  type BusinessContext,
  type BusinessScope,
  type Database,
} from '@handy-os/db';
import { raiseException, raiseMessageUnsent, resolveException } from '@handy-os/desk';
import { gasCoverEndsOn, gasRenewalDue, rentalDate } from '@handy-os/domain';
import type { ObjectStore, SignedUpload } from '@handy-os/money';
import { currentGasCards, gasWorkOn, jobNeeds, ukDay, type CheckedGasCard } from '@handy-os/scheduling';
import { and, desc, eq, inArray, isNull } from 'drizzle-orm';
import { documentUploaded, signDocumentRead } from './storage';

const { bookings, contractorProfiles, documents, exceptions, gasCards, jobs, parties } = schema;

const PHOTO_TYPE = /^image\/(jpeg|png|webp)$/;
const SHA256 = /^[a-f0-9]{64}$/;
/** The largest card photo taken. */
export const GAS_CARD_PHOTO_MAX_BYTES = 8 * 1024 * 1024;
const NOTIFIER = systemActor('handyman_notice');
const WATCH = systemActor('gas_card_watch');
/** Jobs whose booking has nothing left to do. */
const CANCELLED_STAGES: ReadonlySet<string> = new Set(['cancelled', 'not_serviceable']);
const ENDED_STAGES: ReadonlySet<string> = new Set(['done', 'closed', ...CANCELLED_STAGES]);

export type GasCardRefusal =
  'no_profile' | 'invalid' | 'not_found' | 'not_uploaded' | 'not_waiting' | 'not_checked' | 'run_out';

export class GasCardError extends Error {
  constructor(readonly refusal: GasCardRefusal) {
    super(`the Gas Safe card was refused: ${refusal}`);
    this.name = 'GasCardError';
  }
}

type CardRow = typeof gasCards.$inferSelect;

async function requireProfile(scope: BusinessScope, partyId: string) {
  if (!isUuid(partyId)) throw new GasCardError('no_profile');
  const [profile] = await scope.tx
    .select({ id: contractorProfiles.id })
    .from(contractorProfiles)
    .where(and(eq(contractorProfiles.businessId, scope.businessId), eq(contractorProfiles.partyId, partyId)));
  if (!profile) throw new GasCardError('no_profile');
}

/** Ask to upload one side of his card: the document is recorded and a signed URL is returned. */
export async function prepareGasCardPhoto(
  scope: BusinessScope,
  input: { partyId: string; contentType: string; byteLength: number; sha256: string; by: Actor },
  store: ObjectStore,
): Promise<SignedUpload & { documentId: string }> {
  const contentType = input.contentType.toLowerCase();
  const sha256 = input.sha256.toLowerCase();
  if (
    !PHOTO_TYPE.test(contentType) ||
    !SHA256.test(sha256) ||
    !Number.isInteger(input.byteLength) ||
    input.byteLength <= 0 ||
    input.byteLength > GAS_CARD_PHOTO_MAX_BYTES
  )
    throw new GasCardError('invalid');
  await requireProfile(scope, input.partyId);
  const { documentId, storageKey } = await recordCardPhoto(scope, input.partyId, sha256, input.by);
  const signed = await store.signUpload({ storageKey, contentType, byteLength: input.byteLength, sha256 });
  return { documentId, ...signed };
}

/** One side of his card as a document of his own, once for the same bytes, however it reached us. */
async function recordCardPhoto(scope: BusinessScope, partyId: string, sha256: string, by: Actor) {
  const storageKey = `${scope.businessId}/party/${partyId}/gas_safe_card/${sha256}`;
  const [held] = await scope.tx
    .select({ id: documents.id })
    .from(documents)
    .where(and(eq(documents.businessId, scope.businessId), eq(documents.storageKey, storageKey)));
  const documentId = held?.id ?? randomUUID();
  if (!held) {
    await scope.tx.insert(documents).values({
      id: documentId,
      businessId: scope.businessId,
      kind: 'gas_safe_card',
      storageKey,
      durability: 'local_only',
      contentHash: sha256,
      // Kept while he works with the business; removed by erasure.
      retentionClass: 'job_record',
      partyId,
    });
    await appendEvent(scope, {
      type: 'document.recorded',
      actor: by,
      subjectId: documentId,
      payload: { kind: 'gas_safe_card' },
      idempotencyKey: `document.recorded:${storageKey}`,
      partyId,
    });
  }
  return { documentId, storageKey };
}

/**
 * He sent his card as two photos on WhatsApp, when the team skill asked for it: each photo he sent is
 * copied to a card photo of his own, as the Me tab's upload makes one, and the card goes to Ben's
 * check as if he had sent it from there. Only his own stored photos are taken.
 */
export async function sendGasCardFromPhotos(
  scope: BusinessScope,
  input: { partyId: string; licenceNumber: string; frontDocumentId: string; backDocumentId: string },
  store: ObjectStore,
  now: Date,
): Promise<void> {
  const by = partyActor(input.partyId);
  const sides: string[] = [];
  for (const sourceId of [input.frontDocumentId, input.backDocumentId]) {
    const [source] = await scope.tx
      .select({ storageKey: documents.storageKey, erasedAt: documents.erasedAt })
      .from(documents)
      .where(
        and(
          eq(documents.businessId, scope.businessId),
          eq(documents.id, sourceId),
          eq(documents.partyId, input.partyId),
          eq(documents.kind, 'customer_photo'),
        ),
      );
    if (!source || source.erasedAt || source.storageKey.startsWith('provider/'))
      throw new GasCardError('not_found');
    const photo = await store.get(source.storageKey);
    if (!photo || !PHOTO_TYPE.test(photo.contentType) || photo.bytes.length > GAS_CARD_PHOTO_MAX_BYTES)
      throw new GasCardError('invalid');
    const sha256 = createHash('sha256').update(photo.bytes).digest('hex');
    const card = await recordCardPhoto(scope, input.partyId, sha256, by);
    await store.put(card.storageKey, photo.bytes, photo.contentType);
    sides.push(card.documentId);
  }
  await sendGasCard(
    scope,
    {
      partyId: input.partyId,
      licenceNumber: input.licenceNumber,
      frontDocumentId: sides[0]!,
      backDocumentId: sides[1]!,
    },
    store,
    now,
  );
}

/** Check the bytes of one of his card photos are in the store, and mark the document stored. */
async function confirmPhoto(
  scope: BusinessScope,
  input: { partyId: string; documentId: string; by: Actor },
  store: ObjectStore,
) {
  const [document] = await scope.tx
    .select()
    .from(documents)
    .where(and(eq(documents.businessId, scope.businessId), eq(documents.id, input.documentId)));
  if (
    !document ||
    document.kind !== 'gas_safe_card' ||
    document.partyId !== input.partyId ||
    document.erasedAt
  )
    throw new GasCardError('not_found');
  const head = await store.head(document.storageKey);
  if (!head || !PHOTO_TYPE.test(head.contentType) || head.byteLength > GAS_CARD_PHOTO_MAX_BYTES)
    throw new GasCardError('not_uploaded');
  if (!(await documentUploaded({ durability: 'local_only', get: store.get.bind(store) }, document)))
    throw new GasCardError('not_uploaded');
  if (store.durability === 'stored' && document.durability !== 'stored') {
    await scope.tx
      .update(documents)
      .set({ durability: 'stored' })
      .where(and(eq(documents.businessId, scope.businessId), eq(documents.id, document.id)));
    await appendEvent(scope, {
      type: 'document.stored',
      actor: input.by,
      subjectId: document.id,
      payload: { durability: 'stored' },
      idempotencyKey: `document.stored:${document.id}`,
      partyId: input.partyId,
    });
  }
}

const cardsOf = (scope: BusinessScope, partyId: string) =>
  scope.tx
    .select()
    .from(gasCards)
    .where(and(eq(gasCards.businessId, scope.businessId), eq(gasCards.partyId, partyId)))
    .orderBy(desc(gasCards.sentAt));

const updateCard = (scope: BusinessScope, cardId: string, set: Partial<CardRow>) =>
  scope.tx
    .update(gasCards)
    .set(set)
    .where(and(eq(gasCards.businessId, scope.businessId), eq(gasCards.id, cardId)));

/** Mark a waiting card refused and close Ben's queue card for it. */
async function refuse(
  scope: BusinessScope,
  card: CardRow,
  by: Actor,
  now: Date,
  resolution: 'declined' | 'cleared',
) {
  await updateCard(scope, card.id, { status: 'refused', decidedBy: by });
  await appendEvent(scope, {
    type: 'gas_card.refused',
    actor: by,
    subjectId: card.id,
    payload: { partyId: card.partyId },
    idempotencyKey: `gas_card.refused:${card.id}`,
    occurredAt: now,
    partyId: card.partyId,
  });
  await resolveException(scope, { key: exceptionKey.gasCardCheck(card.id), resolution, by, at: now });
}

/**
 * Ben closed a card's queue item without checking it, which refuses the card: one left waiting would
 * say it is being checked for good, and no renewal would be asked for while it did.
 */
export async function refuseUncheckedGasCard(
  scope: BusinessScope,
  input: { cardId: string; by: Actor },
  now: Date,
): Promise<void> {
  const [card] = await scope.tx
    .select()
    .from(gasCards)
    .where(and(eq(gasCards.businessId, scope.businessId), eq(gasCards.id, input.cardId)))
    .for('update');
  if (card?.status === 'sent') await refuse(scope, card, input.by, now, 'declined');
}

/**
 * He sends his card: both photos are checked, any card still waiting is replaced, and Ben gets one
 * queue card for this one. Sending the same card again while it waits changes nothing.
 */
export async function sendGasCard(
  scope: BusinessScope,
  input: GasCardSendRequest & { partyId: string },
  store: ObjectStore,
  now: Date,
): Promise<void> {
  const { partyId, licenceNumber, frontDocumentId, backDocumentId } = input;
  const by = partyActor(partyId);
  await requireProfile(scope, partyId);
  if (frontDocumentId === backDocumentId) throw new GasCardError('invalid');
  // One send at a time for him, so two taps raise one card.
  await scope.tx
    .select({ id: parties.id })
    .from(parties)
    .where(and(eq(parties.businessId, scope.businessId), eq(parties.id, partyId)))
    .for('update');
  const waiting = (await cardsOf(scope, partyId)).filter((card) => card.status === 'sent');
  const same = waiting.some(
    (card) =>
      card.licenceNumber === licenceNumber &&
      card.frontDocumentId === frontDocumentId &&
      card.backDocumentId === backDocumentId,
  );
  if (same) return;
  for (const documentId of [frontDocumentId, backDocumentId])
    await confirmPhoto(scope, { partyId, documentId, by }, store);
  for (const card of waiting) await refuse(scope, card, by, now, 'cleared');
  const cardId = randomUUID();
  await scope.tx.insert(gasCards).values({
    id: cardId,
    businessId: scope.businessId,
    partyId,
    licenceNumber,
    frontDocumentId,
    backDocumentId,
    status: 'sent',
    sentAt: now,
  });
  await appendEvent(scope, {
    type: 'gas_card.sent',
    actor: by,
    subjectId: cardId,
    payload: { partyId },
    idempotencyKey: `gas_card.sent:${cardId}`,
    occurredAt: now,
    partyId,
  });
  const { conversationId } = await ensureConversation(scope, partyId, by);
  await raiseException(scope, {
    conversationId,
    jobId: null,
    kind: 'held',
    reason: 'gas_card_check',
    context: { handymanPartyId: partyId, gasCardId: cardId },
    key: exceptionKey.gasCardCheck(cardId),
    by,
    at: now,
  });
}

/** Ben records what the register shows, refuses the card, or ends a checked one. */
export async function decideGasCard(
  scope: BusinessScope,
  input: { partyId: string; cardId: string; decision: GasCardDecision; by: Actor },
  now: Date,
): Promise<void> {
  const { partyId, cardId, decision, by } = input;
  if (!isUuid(partyId) || !isUuid(cardId)) throw new GasCardError('not_found');
  const [card] = await scope.tx
    .select()
    .from(gasCards)
    .where(
      and(eq(gasCards.businessId, scope.businessId), eq(gasCards.id, cardId), eq(gasCards.partyId, partyId)),
    )
    .for('update');
  if (!card) throw new GasCardError('not_found');
  if (decision.decision === 'refused') {
    if (card.status !== 'sent') throw new GasCardError('not_waiting');
    await refuse(scope, card, by, now, 'declined');
    return;
  }
  if (decision.decision === 'lapsed') {
    if (card.status !== 'checked') throw new GasCardError('not_checked');
    await lapse(scope, card, 'ben', by, now);
  } else {
    if (card.status !== 'sent') throw new GasCardError('not_waiting');
    if (decision.registrationEndsOn < ukDay(now)) throw new GasCardError('run_out');
    await updateCard(scope, card.id, {
      status: 'checked',
      registrationEndsOn: decision.registrationEndsOn,
      kindEnds: decision.kinds,
      insuranceCoversGas: decision.insuranceCoversGas,
      listedUnderHandy: decision.listedUnderHandy,
      checkedAt: now,
      decidedBy: by,
    });
    await appendEvent(scope, {
      type: 'gas_card.checked',
      actor: by,
      subjectId: card.id,
      payload: { partyId, registrationEndsOn: decision.registrationEndsOn },
      idempotencyKey: `gas_card.checked:${card.id}`,
      occurredAt: now,
      partyId,
    });
    await resolveException(scope, {
      key: exceptionKey.gasCardCheck(card.id),
      resolution: 'checked',
      by,
      at: now,
    });
  }
  const current = (await currentGasCards(scope)).get(partyId);
  if (current) await reconcileGasBookings(scope, current, by, now);
}

async function lapse(
  scope: BusinessScope,
  card: { id: string; partyId: string },
  why: 'ran_out' | 'ben',
  by: Actor,
  now: Date,
) {
  await updateCard(scope, card.id, { status: 'lapsed', decidedBy: by });
  await appendEvent(scope, {
    type: 'gas_card.lapsed',
    actor: by,
    subjectId: card.id,
    payload: { partyId: card.partyId, by: why },
    idempotencyKey: `gas_card.lapsed:${card.id}`,
    occurredAt: now,
    partyId: card.partyId,
  });
}

/**
 * Put each of his booked gas days that a lapsed card leaves uncovered on Ben's queue, once. Its queue
 * card is closed only when the booking left him, the job was cancelled, or a checked card covers him
 * again: a day that passed or a job marked done may be gas work he did uncovered, which Ben must see.
 *
 * Only a lapse does this: a day booked past the end date of a card still in date may yet be covered
 * by the renewal.
 */
async function reconcileGasBookings(scope: BusinessScope, card: CheckedGasCard, by: Actor, now: Date) {
  const today = ukDay(now);
  const lapsed = card.status === 'lapsed' || gasCoverEndsOn(card) < today;
  const uncovered = new Map<string, string>();
  const stillHis = new Set<string>();
  if (lapsed) {
    const theirs = await scope.tx
      .select({ id: bookings.id, jobId: bookings.jobId, days: bookings.days, stage: jobs.stage })
      .from(bookings)
      .innerJoin(jobs, and(eq(jobs.businessId, bookings.businessId), eq(jobs.id, bookings.jobId)))
      .where(
        and(
          eq(bookings.businessId, scope.businessId),
          eq(bookings.contractorPartyId, card.partyId),
          eq(bookings.status, 'confirmed'),
        ),
      );
    for (const booking of theirs) {
      if (!CANCELLED_STAGES.has(booking.stage)) stillHis.add(booking.id);
      if (ENDED_STAGES.has(booking.stage) || !booking.days.some((day) => day >= today)) continue;
      if (!(await jobNeeds(scope, booking.jobId)).accreditations.includes(GAS_SAFE_ACCREDITATION)) continue;
      uncovered.set(booking.id, booking.jobId);
    }
  }
  const open = await scope.tx
    .select({ key: exceptions.publicKey, context: exceptions.context })
    .from(exceptions)
    .where(
      and(
        eq(exceptions.businessId, scope.businessId),
        eq(exceptions.reason, 'gas_card_lapsed'),
        isNull(exceptions.resolvedAt),
      ),
    );
  for (const item of open) {
    if (item.context.handymanPartyId !== card.partyId) continue;
    const bookingId = item.key.slice(exceptionKey.gasCardLapsed('').length);
    if (!stillHis.has(bookingId))
      await resolveException(scope, { key: item.key, resolution: 'cleared', by, at: now });
  }
  for (const [bookingId, jobId] of uncovered) {
    const key = exceptionKey.gasCardLapsed(bookingId);
    // Raised once for a booking under one card: a card Ben has closed does not come back each watch.
    const raised = await scope.tx
      .select({ context: exceptions.context })
      .from(exceptions)
      .where(and(eq(exceptions.businessId, scope.businessId), eq(exceptions.publicKey, key)));
    if (raised.some((row) => row.context.gasCardId === card.cardId)) continue;
    await raiseException(scope, {
      jobId,
      kind: 'held',
      reason: 'gas_card_lapsed',
      context: { handymanPartyId: card.partyId, gasCardId: card.cardId },
      key,
      by,
      at: now,
    });
  }
}

/**
 * The watch, run on its own clock: a run-out card is marked lapsed, a card within the notice days of
 * an end date has its renewal ask queued (once for that date, and not while a newer card waits), and
 * the booked gas days are reconciled.
 */
export async function watchGasCards(
  scope: BusinessScope,
  now: Date,
): Promise<{ lapsed: number; asked: number }> {
  const today = ukDay(now);
  const waiting = await scope.tx
    .select({ partyId: gasCards.partyId })
    .from(gasCards)
    .where(and(eq(gasCards.businessId, scope.businessId), eq(gasCards.status, 'sent')));
  const renewing = new Set(waiting.map((card) => card.partyId));
  let lapsed = 0;
  let asked = 0;
  for (const card of (await currentGasCards(scope)).values()) {
    let current = card;
    if (card.status === 'checked' && gasCoverEndsOn(card) < today) {
      await lapse(scope, { id: card.cardId, partyId: card.partyId }, 'ran_out', WATCH, now);
      current = { ...card, status: 'lapsed' };
      lapsed++;
    }
    const endsOn = current.status === 'checked' ? gasRenewalDue(current, today) : null;
    if (endsOn && !renewing.has(current.partyId)) {
      const { enqueued } = await enqueueJob(
        scope,
        {
          type: 'gas_card.renewal',
          payload: { cardId: current.cardId, endsOn },
          dedupeKey: `gas_card.renewal:${current.cardId}:${endsOn}`,
        },
        now,
      );
      if (enqueued) asked++;
    }
    await reconcileGasBookings(scope, current, WATCH, now);
  }
  return { lapsed, asked };
}

export const gasRenewalLead = (endsOn: string): string =>
  `Your Gas Safe card runs out on ${rentalDate(endsOn)}. Send your new card from the Me tab, or gas work stops.`;

/** Ask him for the new card, through the one gate. A refusal goes on Ben's queue with its reason. */
export async function sendGasCardRenewal(
  db: Database,
  context: BusinessContext,
  ask: { cardId: string; endsOn: string },
  deps: GateDeps & { publicSiteOrigin?: string | null },
): Promise<'sent' | 'not_due' | 'refused' | 'retry' | 'exhausted'> {
  const now = deps.now?.() ?? new Date();
  const prepared = await withBusiness(db, context, async (scope) => {
    const [card] = await scope.tx
      .select({ partyId: gasCards.partyId })
      .from(gasCards)
      .where(and(eq(gasCards.businessId, scope.businessId), eq(gasCards.id, ask.cardId)));
    if (!card || ask.endsOn < ukDay(now)) return null;
    const current = (await currentGasCards(scope)).get(card.partyId);
    if (current?.cardId !== ask.cardId || !gasWorkOn(current, ukDay(now)).length) return null;
    const cards = await cardsOf(scope, card.partyId);
    if (cards.some((one) => one.status === 'sent')) return null;
    const [party] = await scope.tx
      .select({ name: parties.displayName, erasedAt: parties.erasedAt })
      .from(parties)
      .where(and(eq(parties.businessId, scope.businessId), eq(parties.id, card.partyId)));
    if (!party || party.erasedAt) return null;
    const origin = (await originOf(scope)) ?? deps.publicSiteOrigin?.replace(/\/+$/, '') ?? null;
    return { partyId: card.partyId, firstName: greetingFirstName(party.name) || 'there', origin };
  });
  if (!prepared) return 'not_due';
  const lead = gasRenewalLead(ask.endsOn);
  const link = `${prepared.origin ?? ''}/me`;
  let refusedFor = '';
  const outcome = await sendInSlots(3, async (slot) => {
    const result = await sendMessage(
      db,
      context,
      {
        sender: 'system.handyman_notice',
        approver: NOTIFIER,
        toPartyId: prepared.partyId,
        channel: 'whatsapp',
        body: `Hi ${prepared.firstName}. ${lead} ${link}`,
        ...(prepared.origin
          ? {
              closedWindowTemplate: {
                id: HANDYMAN_NOTICE_TEMPLATE,
                variables: { '1': lead, '2': 'your Gas Safe card', '3': 'all your work', '4': link },
              },
            }
          : {}),
        idempotencyKey: slotKey(`gas_card.renewal:${ask.cardId}:${ask.endsOn}`, slot),
      },
      deps,
    );
    if (result.outcome === 'refused') refusedFor = result.reason;
    return result;
  });
  // Only a refusal: the gate has already put each failed try on Ben's queue.
  if (outcome === 'refused')
    await withBusiness(db, context, async (scope) => {
      const { conversationId } = await ensureConversation(scope, prepared.partyId, NOTIFIER);
      await raiseMessageUnsent(scope, {
        conversationId,
        jobId: null,
        key: `gas_card.renewal:${ask.cardId}:${ask.endsOn}`,
        refusal: `${HANDYMAN_NOTICE_REFUSAL}${refusedFor}`,
        by: NOTIFIER,
        at: now,
      });
    });
  return outcome;
}

const summary = (row: CardRow): GasCardSummary => ({
  cardId: row.id,
  licenceNumber: row.licenceNumber,
  status: row.status,
  sentAt: row.sentAt.toISOString(),
  registrationEndsOn: row.registrationEndsOn,
  kinds: row.kindEnds,
});

/** His card as it stands: the checked one that counts, and any he sent after it. */
async function standing(scope: BusinessScope, partyId: string, now: Date) {
  const cards = await cardsOf(scope, partyId);
  const current = (await currentGasCards(scope)).get(partyId);
  const checked = cards.find((card) => card.id === current?.cardId) ?? null;
  const newest = cards[0];
  const sent =
    newest &&
    (newest.status === 'sent' || newest.status === 'refused') &&
    (!checked || newest.sentAt > checked.sentAt)
      ? newest
      : null;
  return { checked, sent, covers: gasWorkOn(current, ukDay(now)).length > 0 };
}

export async function handymanGasCard(
  scope: BusinessScope,
  partyId: string,
  now: Date,
): Promise<HandymanGasCardView> {
  const { checked, sent, covers } = await standing(scope, partyId, now);
  return { checked: checked && summary(checked), sent: sent && summary(sent), covers };
}

/** The same for Ben, with a signed read link for each photo. */
export async function deskGasCard(
  scope: BusinessScope,
  partyId: string,
  store: ObjectStore,
  now: Date,
): Promise<DeskGasCardView> {
  await requireProfile(scope, partyId);
  const { checked, sent, covers } = await standing(scope, partyId, now);
  const rows = [checked, sent].flatMap((card) => (card ? [card] : []));
  const files = rows.length
    ? await scope.tx
        .select()
        .from(documents)
        .where(
          and(
            eq(documents.businessId, scope.businessId),
            inArray(
              documents.id,
              rows.flatMap((row) => [row.frontDocumentId, row.backDocumentId]),
            ),
          ),
        )
    : [];
  const url = async (documentId: string) => {
    const file = files.find((one) => one.id === documentId);
    return file && !file.erasedAt ? signDocumentRead(store, file) : null;
  };
  const withPhotos = async (card: CardRow | null) =>
    card && {
      ...summary(card),
      frontUrl: await url(card.frontDocumentId),
      backUrl: await url(card.backDocumentId),
    };
  return { checked: await withPhotos(checked), sent: await withPhotos(sent), covers };
}
