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
  recordOptOut,
  type Address,
  type PartyIdentifier,
} from '@handy-os/identity';
import { raiseException } from '@handy-os/desk';
import { and, eq } from 'drizzle-orm';
import { callContentAllowed } from './call-content';
import { ensureConversation, noteEmailThread } from './conversations';
import { liveJobsOf, repeatJobIdOf, unendedJob } from './live-jobs';
import { detectOptOut } from './opt-out-detect';
import type { EmailProvider, ReceivedEmail } from './providers/types';
import { isOwnAddress, senderIdentityFor } from './sender-identities';

const { businesses, calls, documents, turns } = schema;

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
    }
  | { outcome: 'duplicate' }
  | { outcome: 'refused'; reason: InboundRefusal }
  /** Mail that is never a customer's turn: automated, bulk, or from a no-reply address. */
  | { outcome: 'ignored'; reason: string };

export interface InboundDeps {
  now?: () => Date;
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
): Promise<{ documentIds: string[]; unopened: { unopened: string }[]; skipped: number }> {
  const documentIds: string[] = [];
  let skipped = 0;
  const unopened: { unopened: string }[] = [];
  for (const item of about.media) {
    const kind = mediaKind(item.contentType);
    if (!kind) {
      unopened.push({ unopened: /^audio\//i.test(item.contentType) ? 'voice note' : 'document' });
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
}

/** Write the turn on the person's conversation, with its documents and its event. */
async function recordInboundTurn(scope: BusinessScope, turn: NewInboundTurn) {
  const conversation = await ensureConversation(scope, turn.from.partyId, INTAKE);
  // One live job: the turn and its photos are about that job. More than one: neither is guessed.
  // None yet: the desk attributes it when it opens the enquiry (live-jobs.ts).
  const live = await liveJobsOf(scope, turn.from.partyId);
  // A completed-job repeat button starts new work at the desk, even if another visit is live.
  const repeatRequest = repeatJobIdOf(turn) !== null;
  const jobId = !repeatRequest && live.length === 1 ? live[0]!.jobId : null;
  const { documentIds, unopened, skipped } = await recordMedia(scope, {
    partyId: turn.from.partyId,
    jobId: repeatRequest || live.length > 1 ? null : (jobId ?? (await unendedJob(scope, conversation.jobId))),
    media: turn.media ?? [],
  });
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
    jobId,
    occurredAt: turn.at,
  });
  await appendEvent(scope, {
    type: 'turn.recorded',
    actor: partyActor(turn.from.partyId),
    subjectId: turnId,
    payload: {
      conversationId: conversation.conversationId,
      direction: 'inbound',
      channel: turn.channel,
      ...(jobId ? { jobId } : {}),
    },
    // The provider's id is the key, so the same delivery handed over twice is one turn.
    idempotencyKey: `turn.recorded:in:${turn.channel}:${turn.deliveryId}`,
    occurredAt: turn.at,
    partyId: turn.from.partyId,
    channel: turn.channel,
    ...(jobId ? { jobId } : {}),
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

    const from = await partyArrivedFrom(scope, {
      address,
      channel: message.channel,
      createdFrom: message.channel,
      displayName: message.profileName,
      at,
      by: INTAKE,
    });
    const turn = await recordInboundTurn(scope, {
      from,
      channel: message.channel,
      body: message.body.trim(),
      deliveryId: message.providerMessageId,
      // A UK long code cannot receive MMS: media reported on an SMS is counted, never kept.
      media: message.channel === 'sms' ? [] : (message.media ?? []),
      at,
    });
    const optOut = await recordOptOutIfAsked(scope, {
      text: message.body,
      from,
      channel: message.channel,
      turnId: turn.turnId,
    });
    const smsMedia = message.channel === 'sms' ? (message.media?.length ?? 0) : 0;
    return {
      outcome: 'recorded',
      ...turn,
      mediaSkipped: turn.mediaSkipped + smsMedia,
      partyId: from.partyId,
      newParty: from.created,
      optOut,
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

/** `Karen Doyle <karen@example.invalid>` as its name and its address. */
export function parseMailbox(raw: string): { name: string | null; address: string | null } {
  const angled = /^\s*"?([^"<]*?)"?\s*<([^<>]+)>\s*$/.exec(raw);
  const address = parseEmail(angled ? angled[2] : raw);
  const name = angled?.[1]?.trim() || null;
  return { name: name && !name.includes('=?') ? name : null, address };
}

const AUTOMATED_SENDER = /^(?:no[-_.]?reply|do[-_.]?not[-_.]?reply|mailer[-_.]?daemon|postmaster)$/i;
const IGNORED_PRECEDENCE = new Set(['bulk', 'list', 'junk']);

/**
 * Why a received email must not become a customer's turn, or null when it may. The reason is a fixed
 * label, never a value from the email. Ported from handyservices-app `resend-inbound.ts`.
 */
export function ignoredReason(email: ReceivedEmail): string | null {
  const autoSubmitted = (header(email, 'auto-submitted') ?? '').split(';')[0]!.trim().toLowerCase();
  if (autoSubmitted && autoSubmitted !== 'no') return 'auto_submitted';
  const precedence = (header(email, 'precedence') ?? '').trim().toLowerCase();
  if (IGNORED_PRECEDENCE.has(precedence)) return `precedence_${precedence}`;
  const { address } = parseMailbox(header(email, 'from') ?? email.from);
  if (!address) return null;
  const local = address.split('@')[0]!.split('+')[0]!;
  return AUTOMATED_SENDER.test(local) ? 'automated_sender' : null;
}

/** An email's words: its text part, or its HTML with the markup taken off. */
function emailText(email: ReceivedEmail): string {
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
  let skipped = 0;
  for (const a of email.attachments) {
    if (/^image\//i.test(a.contentType) && a.inline && a.size < MIN_INLINE_IMAGE_BYTES) continue;
    if (!mediaKind(a.contentType) || media.length >= MAX_EMAIL_MEDIA) skipped += 1;
    else media.push({ contentType: a.contentType, ref: `resend/emails/${email.id}/attachments/${a.id}` });
  }
  return { media, skipped };
}

/**
 * Take in a received email, by the provider's id for it: the provider's webhook carries no body, so
 * the email is read back from the provider first. A read that fails throws, so the route can answer
 * non-2xx and the provider delivers it again.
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
    if (!own || !email.to.some((to) => parseMailbox(to).address === own.address))
      return { outcome: 'refused', reason: 'not_our_address' };
    if (address === own.address) return { outcome: 'refused', reason: 'own_address' };
    if (await alreadyReceived(scope, 'email', email.id)) return { outcome: 'duplicate' };

    const from = await partyArrivedFrom(scope, {
      address: { kind: 'email', value: address },
      channel: 'email',
      createdFrom: 'email',
      displayName: sender.name,
      at,
      by: INTAKE,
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
    if (media.length || skipped)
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
      text: body || email.subject,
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
    if (await alreadyReceived(scope, 'form', form.submissionId)) return { outcome: 'duplicate' };

    let from = await findPartyByAddress(scope, first);
    const newParty = !from;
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
        from ??= { ...address, identifierId, partyId, provenOn: null };
      }
    }
    const postcode = form.postcode?.trim();
    const turn = await recordInboundTurn(scope, {
      from: from!,
      channel: 'form',
      body: [form.message.trim(), postcode ? `Postcode: ${postcode}` : ''].filter(Boolean).join('\n\n'),
      deliveryId: form.submissionId,
      at,
    });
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
  const [ours, theirs] = report.direction === 'inbound' ? [report.to, report.from] : [report.from, report.to];
  return withBusiness(db, context, async (scope) => {
    if (!(await isOwnAddress(scope, 'call', ours))) return { outcome: 'refused', reason: 'not_our_address' };
    const [known] = await scope.tx
      .select({ id: calls.id, status: calls.status })
      .from(calls)
      .where(and(eq(calls.businessId, scope.businessId), eq(calls.providerCallId, report.providerCallId)))
      .for('update');
    const ended = CALL_RANK[report.status] === 3;
    const finished = ended ? { endedAt: at, durationSeconds: report.durationSeconds ?? null } : {};

    if (known) {
      if (CALL_RANK[report.status] <= CALL_RANK[known.status])
        return { outcome: 'unchanged', callId: known.id };
      await scope.tx
        .update(calls)
        .set({ status: report.status, ...finished })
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

    const address = parseAddress(theirs);
    const phone = address?.kind === 'phone_e164' ? address : null;
    // An inbound call is the caller's turn. An outbound one is put on the conversation by whoever placed it.
    const from =
      phone && report.direction === 'inbound'
        ? await partyArrivedFrom(scope, {
            address: phone,
            channel: 'call',
            createdFrom: 'call',
            at,
            by: INTAKE,
          })
        : phone
          ? await findPartyByAddress(scope, phone)
          : null;
    const turn =
      from && report.direction === 'inbound'
        ? await recordInboundTurn(scope, {
            from,
            channel: 'call',
            body: '',
            deliveryId: report.providerCallId,
            at,
          })
        : null;
    const callId = randomUUID();
    await scope.tx.insert(calls).values({
      id: callId,
      businessId: scope.businessId,
      providerCallId: report.providerCallId,
      direction: report.direction,
      status: report.status,
      partyId: from?.partyId ?? null,
      conversationId: turn?.conversationId ?? null,
      turnId: turn?.turnId ?? null,
      occurredAt: at,
      ...finished,
    });
    await appendEvent(scope, {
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
}

export interface CallRecordingReport {
  providerCallId: string;
  /** The provider's id for the recording. */
  recordingId: string;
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
