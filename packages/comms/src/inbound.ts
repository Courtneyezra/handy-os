/**
 * What arrives: a WhatsApp or SMS message, an email, a web form, and what the phone provider says
 * about a call. Each lands as a turn on the person's conversation, on the event record, in the one
 * business the request was for.
 *
 * Three rules hold for every one of them:
 *
 *   One phone identity. The sender's address is parsed to E.164 (or a lower-case email) here, at
 *   ingest, or the turn is refused. Nothing downstream ever sees another spelling.
 *
 *   The business's own address. The address the provider delivered to must be this business's
 *   sender identity on that channel, or the turn is refused: a webhook cannot write into a business
 *   whose number it was not sent to.
 *
 *   Once. A provider's message id is one turn. A replay or a retry finds the turn already there and
 *   records nothing; the database's unique index is the backstop when two arrive at once.
 *
 * An opt-out is read from the words of a message or an email and recorded on the address it arrived
 * on. Nothing here replies: a second message to someone who just asked for none is the wrong move.
 *
 * The route that verifies a provider's signature and calls these is in apps/api. Nothing here is
 * reachable without that check.
 */
import { randomUUID } from 'node:crypto';
import {
  partyActor,
  systemActor,
  type Actor,
  type CallDirection,
  type CallStatus,
  type Channel,
  type ConsentScope,
  type DocumentKind,
  landlordJoinCodeOf,
  splitTouchRef,
} from '@handy-os/contracts';
import {
  appendEvent,
  enqueueJob,
  DuplicateEventError,
  schema,
  withBusiness,
  type BusinessContext,
  type BusinessScope,
  type Database,
} from '@handy-os/db';
import {
  addIdentifier,
  createParty,
  findPartyByAddress,
  parseAddress,
  parseEmail,
  parsePhone,
  partyArrivedFrom,
  recordFirstTouch,
  recordOptOut,
  recordReminderRefusal,
  type Address,
  type PartyIdentifier,
} from '@handy-os/identity';
import { approvedScopeJobIds, clearCallCardsOnReply, raiseException, turnWords } from '@handy-os/desk';
import { and, eq, sql } from 'drizzle-orm';
import { officeVoicemailAnswered } from './call-bridge';
import { callContentAllowed } from './call-content';
import { conversationOfReplyKey, deskMailboxKey, ensureConversation, noteEmailThread } from './conversations';
import { MAX_CUSTOMER_MEDIA_BYTES } from './inbound-media';
import { detectOptOut } from './opt-out-detect';
import { liveJobsOf } from './live-jobs';
import { formBotReason, ignoredReason, parseMailbox } from './prefilter';
import type { EmailProvider, ReceivedEmail } from './providers/types';
import { holdUnclearMaskedTurn, placeOnMaskedLine } from './masked-relay';
import { isOwnAddress, senderIdentityFor } from './sender-identities';

const { businesses, calls, conversations, documents, events, turns } = schema;

/** The system, taking a turn in: the bookkeeping round an arrival. The turn itself is the person's. */
const INTAKE: Actor = systemActor('intake');

export type InboundRefusal =
  /** The sender's address is not a phone number or an email address we can read. */
  | 'unparseable_sender'
  /** The address it was delivered to is not this business's own on that channel. */
  | 'not_our_address'
  /** It came from the business's own address: our own message, looped back. */
  | 'own_address'
  /** A form with neither a phone number nor an email address: nothing could carry a reply. */
  | 'no_reply_address'
  | 'unparseable_phone'
  | 'unparseable_email'
  | 'unknown_business'
  /** A recording for a call there is no record of. */
  | 'unknown_call'
  | 'erased';

export type InboundOutcome =
  | {
      outcome: 'recorded';
      turnId: string;
      partyId: string;
      conversationId: string;
      /** True when nobody held the address before. */
      newParty: boolean;
      /** The opt-out its words were, when they were one. */
      optOut: ConsentScope | null;
      /** Photos and videos kept as documents, and attachments of any other kind that were not. */
      documents: number;
      mediaSkipped: number;
      /**
       * A text to a handyman's masked number from a customer of his live job (the job it is on), or
       * from the handyman himself (his one live job's, else none).
       */
      masked?: { jobId: string | null; from: 'customer' | 'handyman' };
    }
  | { outcome: 'duplicate' }
  | { outcome: 'refused'; reason: InboundRefusal }
  /** Mail that is never a customer's turn: automated, bulk, or from a no-reply address. */
  | { outcome: 'ignored'; reason: string };

export interface InboundDeps {
  now?: () => Date;
  /**
   * The seasonal offer (`marketing.offers`) a form or a WhatsApp message came from: a form's offer
   * field, or the fixed words an offer's WhatsApp button sends. Returns the offer's key only while it is live, else
   * null. Supplied by the API, which reads the setting; comms never does.
   */
  offerOf?: (
    scope: BusinessScope,
    claim: { channel: Channel; body: string; offer?: string | null },
    at: Date,
  ) => Promise<string | null>;
}

const clock = (deps: InboundDeps) => (deps.now ?? (() => new Date()))();

// ---------------------------------------------------------------- shared steps

async function alreadyReceived(scope: BusinessScope, channel: Channel, deliveryId: string): Promise<boolean> {
  const [row] = await scope.tx
    .select({ id: turns.id })
    .from(turns)
    .where(
      and(
        eq(turns.businessId, scope.businessId),
        eq(turns.channel, channel),
        eq(turns.deliveryId, deliveryId),
      ),
    )
    .limit(1);
  return !!row;
}

/** One attachment as a provider described it. `ref` is where it can be fetched from, as a path, never a signed URL. */
export interface InboundMedia {
  contentType: string;
  ref: string;
}

/** An attachment the desk cannot open as it arrived; a voice note's carries the provider's pointer to its audio. */
type UnopenedMedia =
  { unopened: 'document'; ref?: string } | { unopened: 'voice note'; ref: string; contentType: string };

const mediaKind = (contentType: string): DocumentKind | null =>
  /^image\//i.test(contentType) ? 'customer_photo' : /^video\//i.test(contentType) ? 'customer_video' : null;

/**
 * Keep each photo and video as a document that points at the provider's copy. `local_only` says the
 * durable file store does not hold it yet. WhatsApp import and the email inbox fallback are documented
 * in docs/object-storage.md.
 */
async function recordMedia(
  scope: BusinessScope,
  about: { partyId: string; jobId: string | null; media: readonly InboundMedia[] },
): Promise<{ documentIds: string[]; unopened: UnopenedMedia[]; skipped: number }> {
  const documentIds: string[] = [];
  let skipped = 0;
  const unopened: UnopenedMedia[] = [];
  for (const item of about.media) {
    const kind = mediaKind(item.contentType);
    if (!kind) {
      // A voice note keeps where the provider holds it, so the worker can transcribe it (ruling 206).
      // A PDF keeps its pointer too: a landlord's safety paper is filed from it.
      unopened.push(
        /^audio\//i.test(item.contentType)
          ? { unopened: 'voice note', ref: item.ref, contentType: item.contentType }
          : item.contentType.toLowerCase() === 'application/pdf'
            ? { unopened: 'document', ref: item.ref }
            : { unopened: 'document' },
      );
      skipped += 1;
      continue;
    }
    const id = randomUUID();
    await scope.tx.insert(documents).values({
      id,
      businessId: scope.businessId,
      kind,
      storageKey: `provider/${item.ref}`,
      durability: 'local_only',
      retentionClass: 'job_record',
      jobId: about.jobId,
      partyId: about.partyId,
    });
    await appendEvent(scope, {
      type: 'document.recorded',
      actor: partyActor(about.partyId),
      subjectId: id,
      payload: { kind },
      idempotencyKey: `document.recorded:${id}`,
      partyId: about.partyId,
      ...(about.jobId ? { jobId: about.jobId } : {}),
    });
    documentIds.push(id);
  }
  return { documentIds, unopened, skipped };
}

interface NewInboundTurn {
  from: PartyIdentifier;
  channel: Channel;
  body: string;
  subject?: string | null;
  deliveryId: string;
  media?: readonly InboundMedia[];
  at: Date;
  /** The seasonal offer it names, already checked live (`InboundDeps.offerOf`). */
  offerKey?: string | null;
  /** The job it is about, when that is known on arrival: a text or a call to the job's masked number. */
  jobId?: string | null;
  /** A landlord's join message: recorded, and never handed to the desk. */
  landlordJoin?: boolean;
}

/** Write the turn on the person's conversation, with its documents and its event. */
export async function recordInboundTurn(scope: BusinessScope, turn: NewInboundTurn) {
  const conversation = await ensureConversation(scope, turn.from.partyId, INTAKE);
  const { documentIds, unopened, skipped } = await recordMedia(scope, {
    partyId: turn.from.partyId,
    jobId: turn.jobId ?? null,
    media: turn.media ?? [],
  });
  let candidateJobIds = (await liveJobsOf(scope, turn.from.partyId, true)).map((job) => job.jobId);
  const scopeReadersRequired = candidateJobIds.length > 1;
  const turnId = randomUUID();
  await scope.tx.insert(turns).values({
    id: turnId,
    businessId: scope.businessId,
    conversationId: conversation.conversationId,
    direction: 'inbound',
    channel: turn.channel,
    partyIdentifierId: turn.from.identifierId,
    status: 'received',
    subject: turn.subject ?? null,
    body: turn.body,
    media: [...documentIds, ...unopened],
    deliveryId: turn.deliveryId,
    retentionClass: 'conversation',
    jobId: turn.jobId ?? null,
    offerKey: turn.offerKey ?? null,
    occurredAt: turn.at,
  });
  if (scopeReadersRequired)
    candidateJobIds = [...new Set([...candidateJobIds, ...(await approvedScopeJobIds(scope, turnId))])];
  await appendEvent(scope, {
    type: 'turn.recorded',
    actor: partyActor(turn.from.partyId),
    subjectId: turnId,
    payload: {
      conversationId: conversation.conversationId,
      direction: 'inbound',
      channel: turn.channel,
      candidateJobIds,
      scopeReadersRequired,
      ...(turn.landlordJoin ? { landlordJoin: true as const } : {}),
    },
    // The provider's id is the key, so the same delivery handed over twice is one turn.
    idempotencyKey: `turn.recorded:in:${turn.channel}:${turn.deliveryId}`,
    occurredAt: turn.at,
    partyId: turn.from.partyId,
    channel: turn.channel,
    ...(turn.jobId ? { jobId: turn.jobId } : {}),
  });
  if (turn.channel !== 'call')
    await clearCallCardsOnReply(scope, {
      conversationId: conversation.conversationId,
      by: INTAKE,
      at: turn.at,
    });
  return {
    turnId,
    conversationId: conversation.conversationId,
    documents: documentIds.length,
    mediaSkipped: skipped,
  };
}

/** Record an opt-out the turn's words were, on the address they arrived on. */
async function recordOptOutIfAsked(
  scope: BusinessScope,
  said: { text: string | null | undefined; from: PartyIdentifier; channel: Channel; turnId: string },
): Promise<ConsentScope | null> {
  const match = detectOptOut(said.text);
  if (!match) return null;
  await recordOptOut(scope, {
    identifierId: said.from.identifierId,
    partyId: said.from.partyId,
    scope: match.scope,
    channel: said.channel,
    turnId: said.turnId,
    by: partyActor(said.from.partyId),
  });
  return match.scope;
}

// ---------------------------------------------------------------- WhatsApp and SMS

export interface InboundMessage {
  channel: 'whatsapp' | 'sms';
  /** The sender, as the provider gave it. Parsed here. */
  from: string;
  /** The number it was sent to, as the provider gave it. */
  to: string;
  body: string;
  /** The provider's id for the message: what makes a replay a replay. */
  providerMessageId: string;
  /** The name on the sender's WhatsApp profile. */
  profileName?: string | null;
  media?: readonly InboundMedia[];
}

export async function receiveMessage(
  db: Database,
  context: BusinessContext,
  message: InboundMessage,
  deps: InboundDeps = {},
): Promise<InboundOutcome> {
  const at = clock(deps);
  const phone = parsePhone(message.from);
  if (!phone) return { outcome: 'refused', reason: 'unparseable_sender' };
  const address: Address = { kind: 'phone_e164', value: phone };
  return withBusiness(db, context, async (scope) => {
    if (!(await isOwnAddress(scope, message.channel, message.to)))
      return { outcome: 'refused', reason: 'not_our_address' };
    if (await isOwnAddress(scope, message.channel, phone))
      return { outcome: 'refused', reason: 'own_address' };
    if (await alreadyReceived(scope, message.channel, message.providerMessageId))
      return { outcome: 'duplicate' };

    // A button on the website adds a short reference to its prefilled words. It is read and removed
    // here, so neither the desk nor the offer and join readers below ever see it.
    const split = message.channel === 'whatsapp' ? splitTouchRef(message.body) : null;
    // A message that was only the reference keeps a greeting, so the turn is never empty.
    const words = split && split.body !== message.body ? split.body || 'Hi' : message.body;
    const from = await partyArrivedFrom(scope, {
      address,
      channel: message.channel,
      createdFrom: message.channel,
      displayName: message.profileName,
      at,
      by: INTAKE,
    });
    if (split?.touch)
      await recordFirstTouch(scope, {
        partyId: from.partyId,
        touch: split.touch,
        via: 'whatsapp',
        by: INTAKE,
        at,
      });
    // A text to a handyman's masked number from a customer of his live job is on that job, and he is
    // told it is waiting in his app; his own text to it reaches nobody (TECHNICAL-DECISIONS 10; PRD
    // requirement 18). His number carries SMS only: WhatsApp stays on the business number.
    const place =
      message.channel === 'sms'
        ? await placeOnMaskedLine(scope, { to: message.to, fromPartyId: from.partyId }, at)
        : null;
    const landlordJoin = message.channel === 'whatsapp' && landlordJoinCodeOf(words) !== null;
    const maskedJobId =
      place?.from === 'customer' ? place.session.jobId : place?.from === 'handyman' ? place.jobId : null;
    const turn = await recordInboundTurn(scope, {
      from,
      channel: message.channel,
      body: words.trim(),
      deliveryId: message.providerMessageId,
      // A UK long code cannot receive MMS: media reported on an SMS is counted, never kept.
      media: message.channel === 'sms' ? [] : (message.media ?? []),
      at,
      jobId: maskedJobId,
      landlordJoin,
      offerKey:
        message.channel === 'whatsapp' && deps.offerOf
          ? await deps.offerOf(scope, { channel: 'whatsapp', body: words }, at)
          : null,
    });
    const optOut = await recordOptOutIfAsked(scope, {
      text: words,
      from,
      channel: message.channel,
      turnId: turn.turnId,
    });
    if (landlordJoin)
      await enqueueJob(
        scope,
        {
          type: 'landlord.join',
          payload: { turnId: turn.turnId },
          dedupeKey: `landlord.join:${turn.turnId}`,
          runAt: at,
        },
        at,
      );
    if (place?.from === 'customer' && place.unclear)
      await holdUnclearMaskedTurn(scope, { turnId: turn.turnId, jobId: place.session.jobId, at });
    // STOP is the sender's own opt-out, recorded on their contact above; it is never passed on.
    if (place && !optOut)
      await enqueueJob(scope, {
        type: 'masked.relay',
        payload: { turnId: turn.turnId },
        dedupeKey: `masked.relay:${turn.turnId}`,
        runAt: at,
      });
    const smsMedia = message.channel === 'sms' ? (message.media?.length ?? 0) : 0;
    return {
      outcome: 'recorded',
      ...turn,
      mediaSkipped: turn.mediaSkipped + smsMedia,
      partyId: from.partyId,
      newParty: from.created,
      optOut,
      ...(place ? { masked: { jobId: maskedJobId, from: place.from } } : {}),
    };
  });
}

// ---------------------------------------------------------------- email

/** The most photos and videos one email puts on a turn. */
export const MAX_EMAIL_MEDIA = 8;
/** An inline image smaller than this is a signature or a logo, not a picture of the job. */
export const MIN_INLINE_IMAGE_BYTES = 16 * 1024;

const header = (email: ReceivedEmail, name: string): string | null => {
  const want = name.toLowerCase();
  for (const [k, v] of Object.entries(email.headers))
    if (k.toLowerCase() === want) return v.replace(/\r?\n[ \t]+/g, ' ');
  return null;
};

/** An email's words: its text part, or its HTML with the markup taken off. */
export function emailText(email: ReceivedEmail): string {
  if (email.text?.trim()) return email.text.replace(/\r\n/g, '\n').trim();
  return (email.html ?? '')
    .replace(/<(style|script)[^>]*>[\s\S]*?<\/\1>/gi, '')
    .replace(/<br\s*\/?>|<\/(p|div|li|tr|h[1-6])>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function emailMedia(email: ReceivedEmail): { media: InboundMedia[]; skipped: number } {
  const media: InboundMedia[] = [];
  let kept = 0;
  let skipped = 0;
  for (const a of email.attachments) {
    if (/^image\//i.test(a.contentType) && a.inline && a.size < MIN_INLINE_IMAGE_BYTES) continue;
    const kind = mediaKind(a.contentType);
    // Other kinds go through as unopened, like WhatsApp's; too many or too large are counted only.
    if (kind && (kept >= MAX_EMAIL_MEDIA || a.size > MAX_CUSTOMER_MEDIA_BYTES)) skipped += 1;
    else {
      if (kind) kept += 1;
      media.push({ contentType: a.contentType, ref: `resend/emails/${email.id}/attachments/${a.id}` });
    }
  }
  return { media, skipped };
}

/**
 * The reply keys of each recipient that is the business's mailbox (`deskMailboxKey`): `''` for the
 * plain mailbox. Empty when the mail was for another mailbox, as mail for the other environment is
 * when two share one provider account and receiving domain.
 */
function deskKeysIn(own: string, email: ReceivedEmail): string[] {
  const recipients = [...email.to, ...(email.cc ?? []), ...(email.receivedFor ?? [])];
  return recipients.flatMap((raw) => {
    const key = deskMailboxKey(own, parseMailbox(raw).address);
    return key === null ? [] : [key];
  });
}

/** Whether a received email was sent to the business's mailbox, plainly or at a desk address. */
export async function sentToOurMailbox(
  db: Database,
  context: BusinessContext,
  email: ReceivedEmail,
): Promise<boolean> {
  return withBusiness(db, context, async (scope) => {
    const own = await senderIdentityFor(scope, 'email');
    return !!own && deskKeysIn(own.address, email).length > 0;
  });
}

/**
 * Take in a received email, by the provider's id for it: the provider's webhook carries no body, so
 * the email is read back from the provider first. A read that fails throws, so the route can answer
 * non-2xx and the provider delivers it again.
 *
 * Sent to a customer's own desk address (`deskEmailFor`), mail from an address nobody holds joins
 * that customer, and its photos land on their conversation: the reply key is a secret only their
 * conversation was told. An address another party holds stays theirs, and its mail goes to them.
 */
export async function receiveEmail(
  db: Database,
  context: BusinessContext,
  received: { emailId: string },
  deps: InboundDeps & { email: EmailProvider },
): Promise<InboundOutcome> {
  const at = clock(deps);
  const seen = await withBusiness(db, context, (scope) => alreadyReceived(scope, 'email', received.emailId));
  if (seen) return { outcome: 'duplicate' };
  const email = await deps.email.fetchReceived(received.emailId);
  const ignored = ignoredReason(email);
  if (ignored) return { outcome: 'ignored', reason: ignored };
  const sender = parseMailbox(header(email, 'from') ?? email.from);
  const address = sender.address ?? parseMailbox(email.from).address;
  if (!address) return { outcome: 'refused', reason: 'unparseable_sender' };

  return withBusiness(db, context, async (scope) => {
    const own = await senderIdentityFor(scope, 'email');
    const keys = own ? deskKeysIn(own.address, email) : [];
    if (!own || !keys.length) return { outcome: 'refused', reason: 'not_our_address' };
    if (deskMailboxKey(own.address, address) !== null) return { outcome: 'refused', reason: 'own_address' };
    if (await alreadyReceived(scope, 'email', email.id)) return { outcome: 'duplicate' };

    let keyed: { partyId: string } | null = null;
    for (const key of keys) keyed ??= key ? await conversationOfReplyKey(scope, key) : null;
    const from = await partyArrivedFrom(scope, {
      address: { kind: 'email', value: address },
      channel: 'email',
      createdFrom: 'email',
      displayName: sender.name,
      at,
      by: INTAKE,
      ...(keyed ? { joins: keyed.partyId } : {}),
    });
    const body = emailText(email);
    const { media, skipped } = emailMedia(email);
    const turn = await recordInboundTurn(scope, {
      from,
      channel: 'email',
      subject: email.subject,
      body,
      deliveryId: email.id,
      media,
      at,
    });
    if (turn.mediaSkipped + skipped)
      await raiseException(scope, {
        kind: 'held',
        key: `held:email_attachment_inbox:${turn.turnId}`,
        reason: 'email_attachment_inbox',
        jobId: null,
        conversationId: turn.conversationId,
        context: {},
        by: INTAKE,
        at,
      });
    const references = (header(email, 'references') ?? '').split(/\s+/).filter(Boolean);
    await noteEmailThread(scope, {
      conversationId: turn.conversationId,
      thread: {
        subject: email.subject,
        messageId: email.messageId,
        references: email.messageId ? [...references, email.messageId] : references,
      },
      by: INTAKE,
      eventKey: `email:${email.id}`,
    });
    const optOut = await recordOptOutIfAsked(scope, {
      text: turnWords({ channel: 'email', subject: email.subject, body }),
      from,
      channel: 'email',
      turnId: turn.turnId,
    });
    return {
      outcome: 'recorded',
      ...turn,
      mediaSkipped: turn.mediaSkipped + skipped,
      partyId: from.partyId,
      newParty: from.created,
      optOut,
    };
  });
}

// ---------------------------------------------------------------- the web form

export interface FormEnquiry {
  /** The form's own id for this submission: what makes a second POST of it a replay. */
  submissionId: string;
  name?: string | null;
  phone?: string | null;
  email?: string | null;
  /** The job, in the customer's words. */
  message: string;
  postcode?: string | null;
  /** The offer key the page named; kept only if that offer is live (`InboundDeps.offerOf`). */
  offer?: string | null;
  /** The reminder box: true ticked, false shown and left; undefined when the form never showed it. Kept on the enquiry. */
  noReminders?: boolean;
  /** Where the customer first landed and the tags they came with; checked by `cleanTouch` before it is kept. */
  touch?: unknown;
  /** The bot check's signals (`formBotReason`): the hidden field, and how long the form was open. */
  honeypot?: string | null;
  elapsedMs?: number | null;
}

/** The customer's own message in a recorded form, without the postcode line `receiveForm` adds. */
export const formMessageOf = (body: string): string => body.replace(/\n\nPostcode: [^\n]*$/, '');

/**
 * A customer whose unticked enquiry was recorded but whose answer was lost ticks the box and sends it
 * again under the same submission id: the tick is kept on that enquiry, and for a customer the form
 * made it is the marketing-only refusal. It adds no enquiry, and a refusal already kept is not kept twice.
 */
async function honourLateTick(scope: BusinessScope, submissionId: string): Promise<void> {
  const [turn] = await scope.tx
    .select({
      id: turns.id,
      partyIdentifierId: turns.partyIdentifierId,
      partyId: conversations.partyId,
    })
    .from(turns)
    .innerJoin(
      conversations,
      and(eq(conversations.businessId, turns.businessId), eq(conversations.id, turns.conversationId)),
    )
    .where(
      and(
        eq(turns.businessId, scope.businessId),
        eq(turns.channel, 'form'),
        eq(turns.deliveryId, submissionId),
      ),
    )
    .limit(1);
  if (!turn?.partyIdentifierId) return;
  const kept = await scope.tx
    .select({ payload: events.payload })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.type, 'enquiry.reminder_choice'),
        eq(events.subjectId, turn.id),
      ),
    );
  if (kept.some((e) => (e.payload as { noReminders: boolean }).noReminders)) return;
  await appendEvent(scope, {
    type: 'enquiry.reminder_choice',
    actor: INTAKE,
    subjectId: turn.id,
    payload: { noReminders: true, offeredTo: [] },
    idempotencyKey: `enquiry.reminder_choice:${turn.id}:ticked`,
    partyId: turn.partyId,
    channel: 'form',
  });
  // An enquiry sent again without the field for an older route has no choice kept. It is the form's own
  // customer only if this very submission created them: the form turn is the first thing the party has, so
  // a customer another form made earlier, or any record before it, is left as it is (ruling 126).
  const [made] = kept.length
    ? [null]
    : ((
        await scope.tx.execute(sql`
    select 1
      from turns f
      join events fr on fr.business_id = f.business_id and fr.subject_id = f.id and fr.type = 'turn.recorded'
      join conversations c on c.business_id = f.business_id and c.id = f.conversation_id
      join parties p on p.business_id = c.business_id and p.id = c.party_id
      join party_identifiers pi on pi.business_id = f.business_id and pi.id = f.party_identifier_id
     where f.business_id = ${scope.businessId}
       and f.id = ${turn.id}
       and p.created_from = 'web_form'
       and pi.source = 'web_form'
       and not exists (
         select 1
           from turns x
           join conversations xc on xc.business_id = x.business_id and xc.id = x.conversation_id
           join events xr on xr.business_id = x.business_id and xr.subject_id = x.id and xr.type = 'turn.recorded'
          where x.business_id = f.business_id and xc.party_id = c.party_id and x.id <> f.id and xr.seq < fr.seq)
     limit 1`)
      ).rows as unknown[]);
  const madeByForm =
    !!made || kept.some((e) => ((e.payload as { offeredTo: string[] }).offeredTo ?? []).length > 0);
  if (!madeByForm) return;
  await recordFormRefusal(scope, {
    identifierId: turn.partyIdentifierId,
    partyId: turn.partyId,
    turnId: turn.id,
  });
}

/** The marketing-only refusal a ticked box records for a customer the form made, marked as the reminder refusal. */
async function recordFormRefusal(
  scope: BusinessScope,
  refusal: { identifierId: string; partyId: string; turnId: string },
): Promise<void> {
  const recorded = await recordOptOut(scope, {
    ...refusal,
    scope: 'marketing',
    channel: 'form',
    by: partyActor(refusal.partyId),
  });
  if (recorded.recorded)
    await recordReminderRefusal(scope, {
      consentId: recorded.consentId,
      partyId: refusal.partyId,
      turnId: refusal.turnId,
      channel: 'form',
      by: partyActor(refusal.partyId),
    });
}

/**
 * Take in a web form. It is the one channel that gives a phone number and an email together, and
 * the one whose addresses anybody could have typed. So a typed address finds the party who already
 * holds it, but proves nothing and adds nothing to them (ruling 126): only a turn that arrives from
 * an address proves it. Someone new is recorded with what they typed, unproven.
 */
export async function receiveForm(
  db: Database,
  context: BusinessContext,
  form: FormEnquiry,
  deps: InboundDeps = {},
): Promise<InboundOutcome> {
  const at = clock(deps);
  // A bot's form never becomes a turn, and the route answers it as it answers a person's (prefilter.ts).
  const bot = formBotReason(form);
  if (bot) return { outcome: 'ignored', reason: `form_bot_${bot}` };
  const phone = form.phone?.trim() ? parsePhone(form.phone) : null;
  if (form.phone?.trim() && !phone) return { outcome: 'refused', reason: 'unparseable_phone' };
  const email = form.email?.trim() ? parseEmail(form.email) : null;
  if (form.email?.trim() && !email) return { outcome: 'refused', reason: 'unparseable_email' };
  const typed: Address[] = [
    ...(phone ? [{ kind: 'phone_e164', value: phone } as const] : []),
    ...(email ? [{ kind: 'email', value: email } as const] : []),
  ];
  const first = typed[0];
  if (!first) return { outcome: 'refused', reason: 'no_reply_address' };

  return withBusiness(db, context, async (scope) => {
    const [business] = await scope.tx.select({ id: businesses.id }).from(businesses).limit(1);
    if (!business) return { outcome: 'refused', reason: 'unknown_business' };
    if (await alreadyReceived(scope, 'form', form.submissionId)) {
      if (form.noReminders === true) await honourLateTick(scope, form.submissionId);
      return { outcome: 'duplicate' };
    }

    let from = await findPartyByAddress(scope, first);
    const newParty = !from;
    const created: string[] = [];
    if (!from) {
      const partyId = await createParty(scope, {
        displayName: form.name,
        createdFrom: 'web_form',
        by: INTAKE,
      });
      for (const address of typed) {
        // An address another party already holds stays theirs.
        if (address !== first && (await findPartyByAddress(scope, address))) continue;
        const identifierId = await addIdentifier(scope, {
          partyId,
          address,
          source: 'web_form',
          at,
          by: INTAKE,
        });
        created.push(identifierId);
        from ??= { ...address, identifierId, partyId, provenOn: null };
      }
    }
    await recordFirstTouch(scope, {
      partyId: from!.partyId,
      touch: form.touch,
      via: 'form',
      by: INTAKE,
      at,
    });
    const postcode = form.postcode?.trim();
    const turn = await recordInboundTurn(scope, {
      from: from!,
      channel: 'form',
      body: [form.message.trim(), postcode ? `Postcode: ${postcode}` : ''].filter(Boolean).join('\n\n'),
      deliveryId: form.submissionId,
      at,
      offerKey: deps.offerOf
        ? await deps.offerOf(scope, { channel: 'form', body: form.message, offer: form.offer ?? null }, at)
        : null,
    });
    // A form's address proves no one (ruling 126), so the box's answer stays on the enquiry. Only a
    // customer this form created has no record it could change, and a refusal there only narrows.
    if (form.noReminders !== undefined) {
      await appendEvent(scope, {
        type: 'enquiry.reminder_choice',
        actor: INTAKE,
        subjectId: turn.turnId,
        payload: { noReminders: form.noReminders, offeredTo: form.noReminders ? [] : created },
        idempotencyKey: `enquiry.reminder_choice:${turn.turnId}`,
        partyId: from!.partyId,
        channel: 'form',
      });
      if (form.noReminders && newParty)
        await recordFormRefusal(scope, {
          identifierId: from!.identifierId,
          partyId: from!.partyId,
          turnId: turn.turnId,
        });
    }
    return { outcome: 'recorded', ...turn, partyId: from!.partyId, newParty, optOut: null };
  });
}

// ---------------------------------------------------------------- calls

export type CallOutcome =
  | { outcome: 'recorded'; callId: string; turnId: string | null; partyId: string | null }
  | { outcome: 'updated'; callId: string; status: CallStatus }
  /** The same status again, or one the call had already moved past. */
  | { outcome: 'unchanged'; callId: string }
  | { outcome: 'recording_attached'; callId: string; documentId: string }
  /** Kept, so retention and erasure reach it, and never read as the call's recording. */
  | { outcome: 'recording_set_aside'; callId: string; documentId: string }
  | { outcome: 'duplicate' }
  | { outcome: 'refused'; reason: InboundRefusal };

export interface CallStatusReport {
  /** The provider's id for the call. */
  providerCallId: string;
  direction: CallDirection;
  from: string;
  to: string;
  status: CallStatus;
  durationSeconds?: number | null;
}

/** How far along a call is. A report never moves a call backwards, and a finished call stays finished. */
const CALL_RANK: Record<CallStatus, number> = {
  queued: 0,
  ringing: 1,
  in_progress: 2,
  completed: 3,
  busy: 3,
  no_answer: 3,
  failed: 3,
  canceled: 3,
};

/**
 * What the phone provider says about a call. The first report of an inbound call from a number we
 * can read puts it on the caller's conversation as a turn; a withheld number is a call on record
 * with nobody on it. Later reports move the call's status forward.
 */
export async function recordCallStatus(
  db: Database,
  context: BusinessContext,
  report: CallStatusReport,
  deps: InboundDeps = {},
): Promise<CallOutcome> {
  const at = clock(deps);
  const ours = report.direction === 'inbound' ? report.to : report.from;
  return withBusiness(db, context, async (scope) => {
    if (!(await isOwnAddress(scope, 'call', ours))) return { outcome: 'refused', reason: 'not_our_address' };
    const known = await lockCall(scope, report.providerCallId);
    if (known) return moveCall(scope, known, report, at);
    const recorded = await recordNewCall(scope, report, at);
    if (recorded) return recorded;
    // The call bridge committed this call's row while the report was being written, as when a caller
    // hangs up while the bridge is still answering: the report moves that row, as it would had it
    // come a moment later.
    const committed = await lockCall(scope, report.providerCallId);
    if (!committed) throw new Error('a call row another writer committed is not there');
    return moveCall(scope, committed, report, at);
  });
}

async function lockCall(
  scope: BusinessScope,
  providerCallId: string,
): Promise<{ id: string; status: CallStatus } | null> {
  const [known] = await scope.tx
    .select({ id: calls.id, status: calls.status })
    .from(calls)
    .where(and(eq(calls.businessId, scope.businessId), eq(calls.providerCallId, providerCallId)))
    .for('update');
  return known ?? null;
}

/** When a finished call ended and how long it lasted; nothing for a call still going. */
const endOf = (report: CallStatusReport, at: Date) =>
  CALL_RANK[report.status] === 3 ? { endedAt: at, durationSeconds: report.durationSeconds ?? null } : {};

async function moveCall(
  scope: BusinessScope,
  known: { id: string; status: CallStatus },
  report: CallStatusReport,
  at: Date,
): Promise<CallOutcome> {
  if (CALL_RANK[report.status] <= CALL_RANK[known.status]) return { outcome: 'unchanged', callId: known.id };
  await scope.tx
    .update(calls)
    .set({ status: report.status, ...endOf(report, at) })
    .where(and(eq(calls.businessId, scope.businessId), eq(calls.id, known.id)));
  await appendEvent(scope, {
    type: 'call.status_changed',
    actor: INTAKE,
    subjectId: known.id,
    payload: { from: known.status, to: report.status },
    idempotencyKey: `call.status_changed:${known.id}:${report.status}`,
    occurredAt: at,
    channel: 'call',
  });
  return { outcome: 'updated', callId: known.id, status: report.status };
}

/**
 * The first report of a call, in a savepoint. Its row is written last, and only when no other writer
 * has one: the bridge locks the caller and their conversation before it writes the same call's row,
 * so a row written before this report's party and turn would deadlock with it. Null when another
 * writer's row is there; the party and turn written for it are undone.
 */
async function recordNewCall(
  scope: BusinessScope,
  report: CallStatusReport,
  at: Date,
): Promise<CallOutcome | null> {
  const taken = new Error('another writer recorded this call');
  try {
    return await scope.tx.transaction(async (tx): Promise<CallOutcome> => {
      const inner = { ...scope, tx };
      const theirs = report.direction === 'inbound' ? report.from : report.to;
      const address = parseAddress(theirs);
      const phone = address?.kind === 'phone_e164' ? address : null;
      // An inbound call is the caller's turn. An outbound one is put on the conversation by whoever placed it.
      const from =
        phone && report.direction === 'inbound'
          ? await partyArrivedFrom(inner, {
              address: phone,
              channel: 'call',
              createdFrom: 'call',
              at,
              by: INTAKE,
            })
          : phone
            ? await findPartyByAddress(inner, phone)
            : null;
      const turn =
        from && report.direction === 'inbound'
          ? await recordInboundTurn(inner, {
              from,
              channel: 'call',
              body: '',
              deliveryId: report.providerCallId,
              at,
            })
          : null;
      const callId = randomUUID();
      // A row another writer has not committed yet is waited for, then left as theirs.
      const [inserted] = await tx
        .insert(calls)
        .values({
          id: callId,
          businessId: scope.businessId,
          providerCallId: report.providerCallId,
          direction: report.direction,
          status: report.status,
          partyId: from?.partyId ?? null,
          conversationId: turn?.conversationId ?? null,
          turnId: turn?.turnId ?? null,
          occurredAt: at,
          ...endOf(report, at),
        })
        .onConflictDoNothing({ target: [calls.businessId, calls.providerCallId] })
        .returning({ id: calls.id });
      if (!inserted) throw taken;
      await appendEvent(inner, {
        type: 'call.recorded',
        actor: INTAKE,
        subjectId: callId,
        payload: { direction: report.direction, status: report.status },
        idempotencyKey: `call.recorded:${report.providerCallId}`,
        occurredAt: at,
        channel: 'call',
        ...(from ? { partyId: from.partyId } : {}),
      });
      return { outcome: 'recorded', callId, turnId: turn?.turnId ?? null, partyId: from?.partyId ?? null };
    });
  } catch (error) {
    if (error === taken) return null;
    throw error;
  }
}

export interface CallRecordingReport {
  providerCallId: string;
  /** The provider's id for the recording. */
  recordingId: string;
  /** What the provider says recorded it: `DialVerb` for a joined call, `RecordVerb` for a message left. */
  source?: string | null;
}

/**
 * A call's recording is ready at the provider. It is kept as a document pointing at the provider's
 * copy and tied to the call; one recording is one document, however often it is reported.
 */
export async function recordCallRecording(
  db: Database,
  context: BusinessContext,
  report: CallRecordingReport,
): Promise<CallOutcome> {
  return withBusiness(db, context, async (scope) => {
    const [call] = await scope.tx
      .select()
      .from(calls)
      .where(and(eq(calls.businessId, scope.businessId), eq(calls.providerCallId, report.providerCallId)));
    if (!call) return { outcome: 'refused', reason: 'unknown_call' };
    if (!(await callContentAllowed(scope, call))) return { outcome: 'refused', reason: 'erased' };
    await scope.tx
      .select({ id: calls.id })
      .from(calls)
      .where(and(eq(calls.businessId, scope.businessId), eq(calls.id, call.id)))
      .for('update');
    const storageKey = `provider/twilio/recordings/${report.recordingId}`;
    const [kept] = await scope.tx
      .select({ id: documents.id })
      .from(documents)
      .where(and(eq(documents.businessId, scope.businessId), eq(documents.storageKey, storageKey)));
    if (kept) return { outcome: 'duplicate' };

    const documentId = randomUUID();
    await scope.tx.insert(documents).values({
      id: documentId,
      businessId: scope.businessId,
      kind: 'call_recording',
      storageKey,
      durability: 'local_only',
      retentionClass: 'call_recording',
      partyId: call.partyId,
    });
    await appendEvent(scope, {
      type: 'document.recorded',
      actor: INTAKE,
      subjectId: documentId,
      payload: { kind: 'call_recording' },
      idempotencyKey: `document.recorded:${documentId}`,
      ...(call.partyId ? { partyId: call.partyId } : {}),
    });
    // The office voicemail's greeting: read as the call's recording, it would be taken for the
    // caller's message and the message they left would not be read.
    if (report.source === 'DialVerb' && (await officeVoicemailAnswered(scope, report.providerCallId)))
      return { outcome: 'recording_set_aside', callId: call.id, documentId };
    await scope.tx
      .update(calls)
      .set({ recordingDocumentId: documentId })
      .where(and(eq(calls.businessId, scope.businessId), eq(calls.id, call.id)));
    await appendEvent(scope, {
      type: 'call.recording_attached',
      actor: INTAKE,
      subjectId: call.id,
      payload: { documentId },
      idempotencyKey: `call.recording_attached:${call.id}:${report.recordingId}`,
      channel: 'call',
    });
    await enqueueJob(scope, {
      type: 'call.recording.store',
      payload: { documentId },
      dedupeKey: `call.recording.store:${report.recordingId}`,
      maxAttempts: 8,
    });
    return { outcome: 'recording_attached', callId: call.id, documentId };
  });
}

/** The durable store a stored call recording is read from. */
export interface RecordingStore {
  get(key: string): Promise<{ bytes: Uint8Array; contentType: string } | null>;
}

/** Why a call's recording could not be read: it is not stored yet, or the store would not give it. */
export type RecordingNotStored = (
  about: { documentId: string; callId: string | null },
  reason: unknown,
) => void;

/**
 * The audio of a call's recording, read from the durable store. Null for a document this business
 * does not have. A recording the store does not hold yet, or will not give, is also null: the call
 * is marked `call.recording_not_stored` once, and `onNotStored` is told.
 */
export async function readCallRecording(
  db: Database,
  context: BusinessContext,
  documentId: string,
  store: RecordingStore,
  onNotStored?: RecordingNotStored,
): Promise<{ bytes: Uint8Array; contentType: string } | null> {
  const found = await withBusiness(db, context, async (scope) => {
    const [doc] = await scope.tx
      .select({ storageKey: documents.storageKey, durability: documents.durability })
      .from(documents)
      .where(and(eq(documents.businessId, scope.businessId), eq(documents.id, documentId)));
    return doc ?? null;
  });
  if (!found) return null;
  let reason: unknown = 'recording not stored yet';
  if (found.durability === 'stored') {
    try {
      const audio = await store.get(found.storageKey);
      if (audio && audio.bytes.byteLength > 0) return audio;
    } catch (error) {
      reason = error;
    }
  }
  const callId = await withBusiness(db, context, async (scope) => {
    const [call] = await scope.tx
      .select({ id: calls.id })
      .from(calls)
      .where(and(eq(calls.businessId, scope.businessId), eq(calls.recordingDocumentId, documentId)));
    if (!call) return null;
    try {
      await appendEvent(scope, {
        type: 'call.recording_not_stored',
        actor: INTAKE,
        subjectId: call.id,
        payload: { documentId },
        idempotencyKey: `call.recording_not_stored:${call.id}:${documentId}`,
        channel: 'call',
      });
    } catch (error) {
      if (!(error instanceof DuplicateEventError)) throw error;
    }
    return call.id;
  });
  onNotStored?.({ documentId, callId }, reason);
  return null;
}
