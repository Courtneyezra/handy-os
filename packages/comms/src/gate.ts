import { hasNewerInbound } from './inbound-currentness';
import { customerContactHeld, lockContact } from './contact-lock';
import {
  approvedSms,
  emergencySms,
  emergencyFollowupSms,
  notOnWhatsApp,
  quoteFollowUpSms,
  quoteLinkSms,
  systemSms,
} from './sms-policy';
import { resolveApprovedTemplate } from './approved-templates';
import { isLandlordNotice, landlordNoticeTemplate } from './landlord-notices';
import { placeReminderOffer, REMINDER_OFFER_LINE, withoutReminderOffer } from './reminder-offer';
import {
  takeThread,
  staffSendFailed,
  typingGap,
  withoutBoldMarks,
  withoutDashPunctuation,
  DEFAULT_FIXED_LINES,
  RE_FIGURE,
} from '@handy-os/desk';
/**
 * THE ONE GATE. A message leaves the system only through `sendMessage` (and the SMS that
 * `deliveryReported` sends in a failed WhatsApp's place). Nothing else in the repository calls a
 * provider's wire, and the lint refuses a call that tries (eslint.config.mjs).
 *
 * What it decides, in order, before any provider is asked. Ported from handyservices-app
 * `server/outbound.ts`, with the rulings that shaped it:
 *
 *   1. The sender is registered and the approver is who that sender allows (./sender-registry):
 *      a person holding the capability, a handyman assigned to this customer, or the one named
 *      agent or system. No row, no send. An agent's send names the run that produced it.
 *   2. The sender is switched on, if it is one that can be switched off.
 *   3. Contact ownership permits the sender and the draft's contact revision is still current;
 *      Ben's takeover also stops the assigned handyman. See decide and guardedDelivery below.
 *   4. The person has an address on the channel, in its one stored form.
 *   5. The opt-out ledger, over every address the person is known by, applying purpose and sender
 *      policy through identity's optOutCovers (rulings 133, 196, 213).
 *   6. The business has its own address to send from. Every send goes from it, a handyman's too.
 *   7. The WhatsApp window: free text goes only inside 24 hours of the person's last WhatsApp
 *      message. Outside it the send is refused, on every channel: a shut window never becomes the
 *      same free text by SMS (ruling 34). An approved template may go at any time.
 *
 * A channel is obeyed, but for one thing: once WhatsApp has refused a number (`notOnWhatsApp`), it
 * is not asked there again until something shows the number can be reached. Approved copy goes by
 * SMS in its place, the desk's own words by email where there is an address, and anything else is
 * recorded as failed for Ben's unsent-message card (`insteadOfWhatsApp`). The send that meets the
 * refusal, at once or from a delivery report, takes the same way in its own turn. The SMS copy, evidence
 * requirements and sender exceptions are documented in packages/comms/README.md; sms-policy.ts owns
 * the approved-copy registry.
 *
 * Every send is on the record before it is on the wire: the turn is written `pending` with its
 * event, and the outcome is written with its own event. Delivery re-checks contact ownership immediately before each provider attempt;
 * A refusal is an event too. A send retried with the same idempotency key is answered from
 * the local record without another provider attempt: the answer carries the words that went and the fixed lines they
 * carried, which are kept on the turn, so a caller that died before it recorded the send records
 * what went. The one gap this leaves is a process that dies between the provider's answer and the
 * second write: the turn stays `pending`, which the worker reconciles to an owned unknown outcome.
 */
import { randomUUID } from 'node:crypto';
import {
  Actor,
  EXCEPTION_REASON,
  HANDYMAN_INVITATION_TEMPLATE,
  TENANT_WELCOME_TEMPLATE,
  HANDYMAN_NOTICE_REFUSAL,
  PRICE_ARRIVED_TEMPLATE,
  BOOKING_CONFIRMATION_TEMPLATE,
  BOOKING_REMINDER_TEMPLATE,
  EARLY_START_DOOR_TEMPLATE,
  EXTRA_WORK_ASK_TEMPLATE,
  VISIT_RUNNING_LATE_TEMPLATE,
  QUOTE_READY_TEMPLATE,
  LANDLORD_PRICE_TEMPLATE,
  VIDEO_REQUEST_JOB_TEMPLATE,
  POST_CALL_QUOTE_TEMPLATE,
  POST_CALL_GENERAL_TEMPLATE,
  POST_CALL_BENS_ASK_TEMPLATE,
  PICKS_JOB_ALERT_TEMPLATE,
  TEAM_FEEDBACK_TEMPLATE,
  TEAM_PAPERWORK_ASK_TEMPLATE,
  PREFERENCE_CONFIRMATIONS,
  STOP_LINES,
  exceptionKey,
  isUuid,
  SendLine,
  type LineType,
  type MessageChannel,
  type OutboundPurpose,
  type SendRefusal,
  type EventPayload,
  type ThreadUndelivered,
  type TurnStatus,
  type WhatsAppFailure,
  quoteLinkSendKeys,
  PROPOSED_TEMPLATES,
  quoteLinkPath,
  quotePagePath,
} from '@handy-os/contracts';
import {
  jobInvolves,
  jobContactPartyId,
  appendEvent,
  enqueueJob,
  schema,
  withBusiness,
  type BusinessContext,
  type BusinessScope,
  type Database,
  notLandlordJoin,
} from '@handy-os/db';
import {
  addressesOfParty,
  addressAt,
  addressRevision,
  can,
  isUkNonMobile,
  loadPrincipal,
  optOutBarring,
  hasMarketingConsent,
  marketingNeedsConsent,
  reminderOptOutOffered,
  type PartyIdentifier,
  repairLandlordStands,
} from '@handy-os/identity';
import {
  clearCallCardsOnPersonReply,
  raiseCommunicationRecovery,
  raiseMessageUnsent,
  resolveException,
} from '@handy-os/desk';
import { and, asc, desc, eq, gt, inArray, isNull, isNotNull, lte, or, sql } from 'drizzle-orm';
import { conversationOf, conversationControl, ensureConversation, type EmailThread } from './conversations';
import { cardIfNotOnWhatsApp, noticeReachedHandyman, recipientOf } from './handyman-whatsapp-card';
import { ProviderSendError, type Providers, type TemplateRef } from './providers/types';
import { liveJobsOf, unendedJob } from './live-jobs';
import { carriesSomeoneElsesContact } from './personal-contact';
import { maskedSessionForJob } from './masked-sessions';
import { handymanOnLine, maskedNumberOf } from './masked-numbers';
import { senderIdentityFor } from './sender-identities';
import {
  isSwitchable,
  optOutPolicy,
  senderEntry,
  senderSwitchKey,
  type SenderEntry,
  type SenderKey,
} from './sender-registry';

const { assignments, events, jobs, parties, settings, turns } = schema;

/**
 * Twilio's codes for "this recipient cannot be reached on WhatsApp": 63003 (no such WhatsApp
 * address), 63005 (not a valid recipient), 63013 (failed a policy check for this recipient), 63024
 * (invalid recipient; seen arriving after a 200, as a failed delivery). SMS is the right answer.
 */
export const NOT_A_WHATSAPP_RECIPIENT_CODES: ReadonlySet<number> = new Set([63003, 63005, 63013, 63024]);
/**
 * Codes meaning our own sender is wrong, not their number: 63007 (no WhatsApp channel for the From
 * address), 63015 (sandbox sender against a real recipient), 21910 (From and To channel mismatch).
 * The turn fails and the record says why; it is never retried as SMS.
 */
export const SENDER_MISCONFIGURED_CODES: ReadonlySet<number> = new Set([63007, 63015, 21910]);
/** The provider's own word that the window is shut. Never retried as SMS. */
export const WINDOW_SHUT_CODES: ReadonlySet<number> = new Set([63016]);

/** How long after a person's last WhatsApp message free text may still be sent to them. */
export const WHATSAPP_WINDOW_MS = 24 * 60 * 60 * 1000;

export function whatsappFailureOf(code: number | null): WhatsAppFailure {
  if (code !== null && NOT_A_WHATSAPP_RECIPIENT_CODES.has(code)) return 'not_on_whatsapp';
  if (code !== null && SENDER_MISCONFIGURED_CODES.has(code)) return 'sender_misconfigured';
  if (code !== null && WINDOW_SHUT_CODES.has(code)) return 'window_shut';
  return 'provider_error';
}

/**
 * Recipient rejection permits fallback; callers separately apply sender exceptions and SMS policy.
 */
const fallsBackToSms = (failure: WhatsAppFailure): boolean => failure === 'not_on_whatsapp';

/** An agent run's id as a send names it: a letter or digit, then up to 127 of those or `._:-`. */
const RUN_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const isRunId = (value: unknown): value is string => typeof value === 'string' && RUN_ID.test(value);

/** An approved template's quote link is in its button, filled from a bare token. */
const templateLinksToAQuote = (template: TemplateRef | undefined): boolean =>
  !!template &&
  !!PROPOSED_TEMPLATES[template.id]?.buttons?.some(
    (button) => 'url' in button && button.url.includes(quoteLinkPath('')),
  );

const carriesPriceOrQuoteLink = (message: OutboundMessage): boolean => {
  const templates = [message.template, message.closedWindowTemplate];
  const words = [message.body, ...templates.flatMap((t) => Object.values(t?.variables ?? {}))].join('\n');
  return (
    RE_FIGURE.test(words) ||
    [quoteLinkPath(''), quotePagePath('')].some((path) => words.includes(path)) ||
    templates.some(templateLinksToAQuote)
  );
};

async function isTenantOf(scope: BusinessScope, jobId: string, partyId: string): Promise<boolean> {
  const [job] = await scope.tx
    .select({ id: schema.jobs.id })
    .from(schema.jobs)
    .where(
      and(
        eq(schema.jobs.businessId, scope.businessId),
        eq(schema.jobs.id, jobId),
        eq(schema.jobs.tenantPartyId, partyId),
      ),
    );
  return Boolean(job);
}

/**
 * WhatsApp copy is written as short bursts split on a lone `---` line. On SMS each burst would be
 * billed and could arrive out of order, so they are joined into one message. Same words, one send.
 */
export function smsBody(body: string): string {
  return burstsOf(body).join('\n\n');
}

/** A body's bursts, in order: the words between its lone `---` lines. */
export function burstsOf(body: string): string[] {
  return body
    .split(/\n\s*---\s*\n/)
    .map((part) => part.trim())
    .filter(Boolean);
}

interface MessageContent {
  /** Who stands behind it. Must be who the registry row allows. */
  approver: Actor;
  toPartyId: string;
  /** Obeyed when given. Otherwise WhatsApp for a person with a phone number, else email. */
  channel?: MessageChannel;
  /** The words. For a template, its rendered text: what the record keeps and what an SMS would carry. */
  body: string;
  /** An email's subject; by default the thread's. */
  subject?: string;
  /** An approved registry purpose and numbered variables; the gate renders and resolves it. */
  template?: TemplateRef;
  /** Truthful operational copy to use only when the WhatsApp session is shut. */
  closedWindowTemplate?: TemplateRef;
  /**
   * The call bridge's free-text follow-up after an answered call, sent inside the customer's open
   * window in place of the post-call template: it keeps the template's rules (WhatsApp only, no SMS
   * fallback, vetoed only by the handyman holding that job).
   */
  postCallFollowup?: boolean;
  /**
   * The first quote check-in, a service message a refusal of quote reminders does not bar. Honoured
   * only for a sender the registry lets pass it (`passesReminderRefusal: 'first_check_in'`).
   */
  firstQuoteCheckIn?: boolean;
  /**
   * A reply that may carry the offer to refuse quote reminders (HAO-2015): the gate puts the offer on
   * the first reply to each channel and address, where it fits, and claims it there once. Read for the
   * desk and its router's fixed lines only (`SMS_ANSWERERS`).
   */
  reminderOffer?: boolean;
  /**
   * A quote reminder that needs the offer first (the second follow-up, the day-3 reminder), about the
   * quote version named: it goes only to a channel and address an offer was delivered to before that
   * quote went, whichever channel finally carries it, and is refused `reminder_not_offered` elsewhere.
   * `switchKey` names the business switch it goes under (the second follow-up's), which a text or an
   * email carrying it after a later WhatsApp failure reads again as it goes.
   */
  quoteReminder?: QuoteReminder;
  mediaReplyRequired?: boolean;
  /**
   * The business's fixed lines the words carry (the gas line, a call offer and its times). Kept
   * with the send and handed back on a retry; they are on the record, never on the wire apart from
   * the words themselves.
   */
  lines?: SendLine[];
  /** The same for the same send however often retried: local retries never re-enter transport. */
  idempotencyKey: string;
  /** The agent run that produced it. Required of an agent sender, which is refused without one. */
  runId?: string;
  contactRevision?: string;
  datePicker?: boolean;
  /**
   * The customer's WhatsApp message this desk reply answers. Between a reply's bubbles the gate asks
   * for the typing indicator against it again; a failure never delays a bubble.
   */
  typingFor?: string;
  /**
   * The words are the desk's own reply, held for a person and approved unchanged
   * (`sendProposedReply`): by SMS they answer as the desk's would. Read for `desk.human_reply` only.
   */
  heldDraft?: boolean;
  /**
   * Written in the desk's reply box: the message takes the chat for the person who wrote it, in the
   * transaction that records it and under the contact's lock, so no automated reply can land between.
   * Read for `desk.human_reply` only.
   */
  takesChat?: boolean;
  unansweredSince?: string;
  jobId?: string;
  quoteVersionId?: string;
  /** The complaint's first turn this handyman reply answers; kept on the send's own record, never added later. */
  answersComplaint?: string;
  /**
   * The customer message this send is the one fixed guarantee question for, on `jobId`. It rides on the send's own
   * record, so a sent or delivered turn is itself the proof the question went, even after an interruption.
   */
  claimQuestionFor?: string;
  /** The web form enquiry turn this send acknowledges, kept on its record for the reminder offer (HAO-1997). */
  answersEnquiry?: string;
}

export type PreparedThrough = number | string | readonly string[];
export type OutboundMessage = MessageContent &
  (
    | {
        // Not narrowed to the senders the second arm leaves out: TypeScript stops matching a value
        // typed `SenderKey` against a split union once the registry passes 25 senders.
        sender: SenderKey;
        preparedThrough: PreparedThrough;
      }
    | {
        sender:
          | 'desk.human_reply'
          | 'contractor.message'
          | 'system.handyman_notice'
          | 'system.handyman_invitation'
          | 'system.staff_notice'
          | 'system.credit_alarm'
          | 'system.service_balance_alarm'
          | 'system.masked_relay';
        preparedThrough?: PreparedThrough;
      }
  );

export interface SendAttempt {
  channel: MessageChannel;
  ok: boolean;
  deliveryId?: string;
  /** The provider's error code, when it gave one. */
  code?: number | null;
  error?: string;
  /** A transport error does not prove rejection or permit fallback. */
  unknown?: boolean;
  /** An SMS not sent because the number is not a mobile: what the lookup read it as. */
  notMobile?: LineType;
}

export type SendResult =
  | {
      outcome: 'sent';
      turnId: string;
      /** The channel that carried it. */
      channel: MessageChannel;
      deliveryId: string | null;
      /** True when WhatsApp was tried, failed, and SMS carried it. */
      fellBack: boolean;
      /** Why it did not go as WhatsApp, when it was meant to. */
      whatsappFailure?: WhatsAppFailure;
      attempts: SendAttempt[];
      /** The offer to refuse quote reminders, when the gate put it at the end of the words that went. */
      offer?: SendLine;
      duplicate?: undefined;
    }
  /** This send was already on the record; nothing was sent again. What went is handed back from the record. */
  | {
      outcome: 'sent';
      turnId: string;
      channel: MessageChannel;
      deliveryId: string | null;
      fellBack: false;
      attempts: [];
      duplicate: true;
      /** The words that went, with internal bubble separators rendered as paragraph breaks. */
      body: string;
      /** The fixed lines they carried. */
      lines: SendLine[];
    }
  | {
      outcome: 'refused';
      reason: SendRefusal;
      detail: string;
      duplicate?: true;
      turnId?: string;
      attempts?: SendAttempt[];
      whatsappFailure?: WhatsAppFailure;
    }
  | {
      outcome: 'failed';
      turnId: string;
      whatsappFailure?: WhatsAppFailure;
      attempts: SendAttempt[];
      duplicate?: true;
    }
  /** A retry that arrived while the first attempt was still with the provider. */
  | { outcome: 'pending'; turnId: string; duplicate: true }
  | { outcome: 'unknown'; turnId: string; attempts: SendAttempt[]; duplicate?: true };

export interface GateDeps {
  /** `own` names the turn this send reserved, which the check must not count as someone else's reply. */
  assertCurrent?: (scope: BusinessScope, own?: { turnId: string }) => Promise<void>;
  providers: Providers;
  now?: () => Date;
  /** One line about something that failed without stopping the send, such as a typing indicator. */
  log?: (line: string) => void;
}

/**
 * Who answers a customer by SMS on the conversation she wrote on by SMS (the founder's decision of 18 Nov 2026): the desk
 * and its router's fixed lines, and a person approving the desk's held reply unchanged (`heldDraft`).
 * Ben's own words and every other sender keep the approved-copy rule. The desk's and the router's
 * words go by email where WhatsApp refuses her number.
 */
const SMS_ANSWERERS: ReadonlySet<string> = new Set<SenderKey>(['agent.desk', 'system.case_router']);

type QuoteReminder = NonNullable<EventPayload<'turn.recorded'>['quoteReminder']>;

/**
 * Lines that make a reply about someone's safety, a call we are ringing them on now (an emergency's
 * included), or their own wish about contact (a stop, its one question, a preference confirmed),
 * which carries no offer about reminders.
 */
const NO_OFFER_LINE_KINDS: ReadonlySet<string> = new Set([
  'gas',
  'asbestos',
  'safety',
  'emergency',
  'call_offer_now',
  'communication_preference',
]);

/** Whether this number has written to us by SMS on this conversation: the desk's evidence to answer by SMS. */
async function wroteBySms(
  scope: BusinessScope,
  conversationId: string,
  identifierId: string,
): Promise<boolean> {
  const [inbound] = await scope.tx
    .select({ id: turns.id })
    .from(turns)
    .where(
      and(
        eq(turns.businessId, scope.businessId),
        eq(turns.conversationId, conversationId),
        eq(turns.partyIdentifierId, identifierId),
        eq(turns.direction, 'inbound'),
        eq(turns.channel, 'sms'),
      ),
    )
    .limit(1);
  return !!inbound;
}

async function hasInboundSms(scope: BusinessScope, identifierId: string): Promise<boolean> {
  const [inbound] = await scope.tx
    .select({ id: turns.id })
    .from(turns)
    .where(
      and(
        eq(turns.businessId, scope.businessId),
        eq(turns.partyIdentifierId, identifierId),
        eq(turns.direction, 'inbound'),
        eq(turns.channel, 'sms'),
      ),
    )
    .limit(1);
  return !!inbound;
}

/** Everything the wire needs, decided and recorded. */
interface Plan {
  inboundSequence?: number;
  superseded?: boolean;
  businessId: string;
  turnId: string;
  partyId: string;
  /** The first channel to try. */
  channel: MessageChannel;
  to: string;
  body: string;
  /** A desk reply's WhatsApp bubbles, each its own message in order; absent when the body goes as one. */
  bursts?: string[];
  subject: string | null;
  template: TemplateRef | null;
  postCallFollowup: boolean;
  smsFallbackAllowed: boolean;
  /** The sender's registry row: what decides whether a failed WhatsApp goes by SMS. */
  entry: SenderEntry;
  /** The sender key, so a notice to a handyman is not raised as a customer message that failed. */
  sender: string;
  from: { whatsapp?: string; sms?: string; email?: string };
  emailThread: EmailThread | null;
  jobId: string | null;
  /** What a card is about when the message did not arrive and there is no job yet. */
  conversationId: string;
  runId: string | null;
  approver: Actor;
  datePicker?: boolean;
  unansweredSince?: string;
  typingFor?: string;
  fallback?: boolean;
  /** WhatsApp has refused this number and nothing else may carry the words: no provider is asked. */
  refusedNumber?: true;
  /** The email that carries these words should WhatsApp refuse the number and no text may go. */
  emailInstead?: EmailStandIn;
  /**
   * The words carry the offer to refuse quote reminders, claimed for this channel and address only;
   * `without` is what a text or an email in their place carries.
   */
  offer?: { without: string };
  /**
   * The address record, and its revision (`addressRevision`), an offer was claimed for or a quote
   * reminder was decided for: at the hand-off to the provider the words go only while the record is at
   * that revision, so a change since, even one back to the same value, refuses them.
   */
  addressOf?: { identifierId: string; revision: number };
}

interface EmailStandIn {
  from: string;
  /** The address record it goes to. */
  identifierId: string;
  to: string;
  subject: string;
  thread: EmailThread | null;
}

interface Delivery {
  attempts: SendAttempt[];
  sent: { channel: MessageChannel; deliveryId: string } | null;
  whatsappFailure?: WhatsAppFailure;
  /** A later burst the provider did not take after the first went: the rest of the reply is missing. */
  burstFailed?: true;
}

type Decision = { go: true; plan: Plan } | { go: false; result: SendResult };

/**
 * The approved copy a sender may fall back to when the WhatsApp session is shut: a notice to a
 * handyman, his sign-in invitation, the customer's quote-ready message, a handyman's price
 * arriving, a booking's confirmation and day-before reminder, the ask about a change to a booked
 * job, and the team skill's ask for a paper and feedback to a handyman. Proposed copy goes only once
 * approved and configured. Any other sender's free text is refused
 * once it has shut.
 */
const CLOSED_WINDOW_TEMPLATES: Partial<Record<SenderKey, readonly string[]>> = {
  'system.handyman_notice': ['handy_handyman_notice', PICKS_JOB_ALERT_TEMPLATE],
  'system.handyman_invitation': [HANDYMAN_INVITATION_TEMPLATE],
  'system.tenant_welcome': [TENANT_WELCOME_TEMPLATE],
  'system.quote': [QUOTE_READY_TEMPLATE, LANDLORD_PRICE_TEMPLATE],
  'system.notification': [
    PRICE_ARRIVED_TEMPLATE,
    BOOKING_CONFIRMATION_TEMPLATE,
    BOOKING_REMINDER_TEMPLATE,
    EARLY_START_DOOR_TEMPLATE,
    VISIT_RUNNING_LATE_TEMPLATE,
    EXTRA_WORK_ASK_TEMPLATE,
  ],
  'system.team': [TEAM_PAPERWORK_ASK_TEMPLATE, TEAM_FEEDBACK_TEMPLATE],
};

/**
 * A landlord notice goes on WhatsApp to a number proven there: as its fixed words inside the window,
 * and outside it as its approved template, which is only ever the notice's own words. Without an
 * approved template a shut window leaves the notice as its sender chose, so a text still goes.
 */
async function landlordNoticeOnWhatsApp(
  scope: BusinessScope,
  message: OutboundMessage,
  phone: PartyIdentifier,
  body: string,
  now: Date,
): Promise<{ template?: TemplateRef } | null> {
  if (phone.provenOn !== 'whatsapp' || isUkNonMobile(phone.value)) return null;
  const words = body.trim();
  if (!isLandlordNotice(words) || message.sender === 'agent.desk') return null;
  if (await notOnWhatsApp(scope, phone.identifierId)) return null;
  if (await whatsappWindowOpen(scope, phone, now)) return {};
  const notice = landlordNoticeTemplate(words);
  if (!notice) return null;
  try {
    const approved = await resolveApprovedTemplate(scope, notice, message.toPartyId);
    return approved ? { template: approved.template } : null;
  } catch (error) {
    // A slot the words left empty cannot fill the template: the notice goes as its sender chose.
    if (error instanceof TypeError) return null;
    throw error;
  }
}

const recordedKey = (key: string) => `turn.recorded:send:${key}`;
const refusedKey = (key: string) => `send.refused:${key}`;

/**
 * Send a message to a party, or refuse it with the reason. Never throws for a refusal or a failed
 * delivery: the outcome is the return value, and it is already on the event record. It throws only
 * for a caller's mistake (no idempotency key, a party the business does not hold), a database
 * that could not be reached, or a supplied currentness guard rejection not settled as superseded.
 * An error after provider IO does not establish whether it was accepted.
 */
export async function sendMessage(
  db: Database,
  context: BusinessContext,
  message: OutboundMessage,
  deps: GateDeps,
): Promise<SendResult> {
  const now = (deps.now ?? (() => new Date()))();
  const decision = await withBusiness(db, context, (scope) =>
    decide(scope, message, now, deps.assertCurrent),
  );
  if (!decision.go) return decision.result;
  let guardRejected = false;
  const transportGuard = deps.assertCurrent
    ? async (scope: BusinessScope, own?: { turnId: string }) => {
        try {
          await deps.assertCurrent!(scope, own);
        } catch (error) {
          guardRejected = true;
          throw error;
        }
      }
    : undefined;
  const completed: SendAttempt[] = [];
  let delivery: Delivery;
  try {
    delivery = await guardedDelivery(
      db,
      context,
      decision.plan,
      deps.providers,
      deps.now ?? (() => new Date()),
      transportGuard,
      completed,
      deps.log,
    );
  } catch (error) {
    if (guardRejected) {
      if (
        error instanceof Error &&
        'code' in error &&
        error.code === 'stale_desk_input' &&
        decision.plan.inboundSequence !== undefined
      )
        decision.plan.superseded = await withBusiness(db, context, (scope) =>
          hasNewerInbound(scope, decision.plan.conversationId, decision.plan.inboundSequence!),
        );
      const whatsapp = completed.find((attempt) => attempt.channel === 'whatsapp' && !attempt.ok);
      const result = await withBusiness(db, context, (scope) =>
        settle(
          scope,
          decision.plan,
          {
            attempts: completed,
            sent: null,
            ...(whatsapp ? { whatsappFailure: whatsappFailureOf(whatsapp.code ?? null) } : {}),
          },
          now,
        ),
      );
      if (decision.plan.superseded) return result;
    }
    throw error;
  }
  return withBusiness(db, context, (scope) => settle(scope, decision.plan, delivery, now));
}

// ---------------------------------------------------------------- deciding

async function decide(
  scope: BusinessScope,
  message: OutboundMessage,
  now: Date,
  assertCurrent?: GateDeps['assertCurrent'],
): Promise<Decision> {
  if (typeof message.idempotencyKey !== 'string' || !message.idempotencyKey.trim())
    throw new TypeError('a send needs an idempotency key: the same for the same send, however often retried');
  if (!isUuid(message.toPartyId)) throw new TypeError('a send is to a party: toPartyId must be a uuid');
  const approver = Actor.safeParse(message.approver);
  if (!approver.success)
    throw new TypeError('a send needs an approver: party:<uuid>, agent:<name> or system:<name>');
  const who = approver.data as Actor;
  const key = message.idempotencyKey.trim();
  const lines = SendLine.array().safeParse(message.lines ?? []);
  if (!lines.success)
    throw new TypeError("a send's lines are fixed lines: a kind, the words, the row they came from");

  const prior = await sendResultOf(scope, key);
  if (prior) return { go: false, result: prior };
  let staleInput: unknown;
  try {
    await assertCurrent?.(scope);
  } catch (error) {
    if (!(error instanceof Error) || !('code' in error) || error.code !== 'stale_desk_input') throw error;
    staleInput = error;
  }
  const standing = await conversationOf(scope, message.toPartyId);
  const addressedJobId = message.jobId ?? standing?.jobId;
  const maskedCustomerHeld =
    message.sender === 'system.masked_handover' &&
    (!message.jobId || (await customerContactHeld(scope, message.jobId)));
  await lockContact(scope, message.toPartyId, addressedJobId);
  // A request that waited on the lock may have lost to one that reserved this key while it waited: the first
  // lookup was made before the lock, so it is made again under it.
  const raced = await sendResultOf(scope, key);
  if (raced) return { go: false, result: raced };

  const entry = senderEntry(message.sender);
  const refuse = async (
    reason: SendRefusal,
    detail: string,
    about: { channel?: MessageChannel; purpose?: OutboundPurpose } = {},
  ): Promise<Decision> => {
    await appendEvent(scope, {
      type: 'send.refused',
      actor: who,
      subjectId: message.toPartyId,
      payload: { sender: String(message.sender), reason, ...about },
      idempotencyKey: refusedKey(key),
      partyId: message.toPartyId,
      ...(about.channel ? { channel: about.channel } : {}),
      ...(message.jobId ? { jobId: message.jobId } : {}),
      ...(isRunId(message.runId) ? { runId: message.runId } : {}),
    });
    return { go: false, result: { outcome: 'refused', reason, detail } };
  };

  if (!entry)
    return refuse('not_registered', `${JSON.stringify(message.sender)} is not in the sender registry`);
  if (maskedCustomerHeld) return refuse('person_in_control', 'Ben has taken over customer contact');
  if (
    message.sender === 'system.preference_confirmation' &&
    (message.template || !Object.values(PREFERENCE_CONFIRMATIONS).some((text) => text === message.body))
  )
    return refuse('not_permitted', 'preference confirmation must use the fixed approved copy');
  // A stop lets through its one line and its one question, as written, and nothing else (rulings
  // 214 and 277): the sender that passes it may carry no other words.
  const stopConfirmation = message.sender === 'system.opt_out_confirmation';
  if (stopConfirmation && (message.template || !STOP_LINES.includes(message.body)))
    return refuse('not_permitted', "a stop's line must be its fixed confirmation or its one question");
  const safety =
    (message.lines?.length ?? 0) > 0 &&
    message.lines!.every(
      (line) =>
        (line.kind === 'gas' || line.kind === 'asbestos') && line.text === DEFAULT_FIXED_LINES[line.kind],
    ) &&
    smsBody(message.body) === smsBody(message.lines!.map((line) => line.text).join('\n\n'));
  const customerAutomated =
    entry.kind !== 'person' &&
    message.sender !== 'system.handyman_notice' &&
    message.sender !== 'system.handyman_invitation' &&
    message.sender !== 'system.staff_notice' &&
    message.sender !== 'system.credit_alarm' &&
    message.sender !== 'system.service_balance_alarm' &&
    message.sender !== 'system.masked_relay';
  if (customerAutomated && message.preparedThrough === undefined)
    return refuse('superseded', 'the preparation boundary is missing');
  let inboundSequence: number | undefined;
  if (customerAutomated && !safety && !stopConfirmation) {
    if (typeof message.preparedThrough === 'number') {
      if (!Number.isSafeInteger(message.preparedThrough) || message.preparedThrough < 0)
        return refuse('superseded', 'the preparation boundary is invalid');
      inboundSequence = message.preparedThrough;
    } else {
      if (!standing) return refuse('superseded', 'the prepared conversation is unavailable');
      const [source] = await scope.tx
        .select({ seq: events.seq })
        .from(events)
        .innerJoin(turns, and(eq(turns.businessId, events.businessId), eq(turns.id, events.subjectId)))
        .where(
          and(
            eq(events.businessId, scope.businessId),
            eq(events.type, 'turn.recorded'),
            eq(turns.conversationId, standing.conversationId),
            eq(turns.direction, 'inbound'),
            inArray(
              turns.id,
              typeof message.preparedThrough === 'string'
                ? [message.preparedThrough]
                : [...message.preparedThrough!],
            ),
          ),
        )
        .orderBy(desc(events.seq))
        .limit(1);
      if (!source) return refuse('superseded', 'the prepared source is unavailable');
      inboundSequence = source.seq;
    }
    if (standing && (await hasNewerInbound(scope, standing.conversationId, inboundSequence)))
      return refuse('superseded', 'new customer input superseded this reply');
  }
  if (staleInput) throw staleInput;
  const approved = message.template
    ? await resolveApprovedTemplate(scope, message.template, message.toPartyId)
    : null;
  let template = approved?.template ?? null;
  const postCallFollowup =
    (message.sender === 'system.call_bridge' && message.postCallFollowup === true) ||
    message.template?.id === 'post_call_followup_v1' ||
    (message.sender === 'system.call_bridge' &&
      [
        '1_contact_generic',
        'video_request',
        VIDEO_REQUEST_JOB_TEMPLATE,
        POST_CALL_QUOTE_TEMPLATE,
        POST_CALL_GENERAL_TEMPLATE,
        POST_CALL_BENS_ASK_TEMPLATE,
      ].includes(message.template?.id ?? ''));
  const purpose = approved?.category === 'marketing' ? 'marketing' : entry.purpose;
  if (!(await approverMaySend(scope, entry, who, message.toPartyId, message.jobId)))
    return refuse('not_permitted', `${who} may not send as ${message.sender}`, { purpose });
  if (entry.kind === 'agent' && !isRunId(message.runId))
    return refuse(
      'no_run_id',
      `an agent's send names the run that produced it; ${message.sender} gave none`,
      {
        purpose,
      },
    );
  if (isSwitchable(entry) && !(await switchedOn(scope, message.sender)))
    return refuse('switched_off', `${message.sender} is switched off (${senderSwitchKey(message.sender)})`, {
      purpose,
    });

  const conversation = await conversationOf(scope, message.toPartyId);
  if (conversation) {
    await scope.tx
      .select({ id: schema.conversations.id })
      .from(schema.conversations)
      .where(
        and(
          eq(schema.conversations.businessId, scope.businessId),
          eq(schema.conversations.id, conversation.conversationId),
        ),
      )
      .for('update');
    const contact = await conversationControl(scope, conversation.conversationId);
    conversation.control = contact.control;
    if (message.contactRevision && message.contactRevision !== contact.revision)
      return refuse('person_in_control', 'customer contact changed while this reply was being drafted', {
        purpose,
      });
  }
  if (conversation?.control === 'human' && entry.kind !== 'person' && !entry.passesPersonControl)
    return refuse('person_in_control', 'a person has taken this customer over; nothing automated is sent', {
      purpose,
    });
  // A person holds the thread (non-negotiable 7): the agent is muted until they release it.
  if (conversation?.humanHoldsThread && entry.kind !== 'person')
    return refuse(
      'person_in_control',
      'a person holds this thread; nothing automated is sent until they release it',
      {
        purpose,
      },
    );
  if (conversation?.control === 'human' && entry.actor.is === 'party' && entry.actor.assignedToCustomer)
    return refuse('person_in_control', 'Ben has taken over customer contact', { purpose });
  // Tenants never pay: whatever composed it, nothing automated tells one the price of their landlord's
  // repair or links them to the page that does.
  if (entry.kind !== 'person' && addressedJobId && carriesPriceOrQuoteLink(message)) {
    if (await isTenantOf(scope, addressedJobId, message.toPartyId))
      return refuse(
        'not_permitted',
        "a tenant is never sent the price or the link of their landlord's repair",
        {
          purpose,
        },
      );
    if (!(await repairLandlordStands(scope, addressedJobId)))
      return refuse('not_permitted', 'the tenant no longer rents this home from the landlord who would pay', {
        purpose,
      });
  }
  // A handyman holds the contact on his own jobs only: a follow-up about another case still goes
  // (WP2). Human takeover above is the whole conversation, whatever the job.
  if (
    postCallFollowup &&
    conversation?.control === 'handyman' &&
    (await handymanHolds(scope, message.toPartyId, message.jobId ?? null))
  )
    return refuse('person_in_control', 'the assigned handyman holds customer contact', { purpose });
  if (entry.kind === 'agent' && conversation?.control === 'handyman') {
    const [addressed] = message.jobId
      ? await scope.tx
          .select({ id: jobs.id, stage: jobs.stage })
          .from(jobs)
          .where(
            and(
              eq(jobs.businessId, scope.businessId),
              eq(jobs.id, message.jobId),
              jobInvolves(message.toPartyId),
            ),
          )
      : [];
    const assigned = await liveJobsOf(scope, message.toPartyId);
    // An explicit new enquiry can be scoped beside her existing visit. No unnamed automated reply
    // or reply on an assigned job competes with its handyman.
    if (
      !addressed ||
      (assigned.some((job) => job.jobId === addressed.id) &&
        !(
          message.sender === 'agent.desk' &&
          ((await leadOwnsQuote(scope, addressed.id)) ||
            (message.datePicker && ['scheduled', 'in_progress'].includes(addressed.stage)))
        ))
    )
      return refuse('person_in_control', 'the assigned handyman holds customer contact', { purpose });
  }

  let body = approved?.body ?? message.body.trim();
  let bursts: string[] | undefined;
  if (!body) return refuse('empty', 'there are no words to send', { purpose });
  // Personal numbers never cross between a handyman and a customer, whoever wrote the words (PRD NN6).
  if (await carriesSomeoneElsesContact(scope, body, message.toPartyId))
    return refuse('personal_contact', 'the words carry another person’s own number or email address', {
      purpose,
    });

  const addresses = await addressesOfParty(scope, message.toPartyId);
  const phone = addresses.find((a) => a.kind === 'phone_e164');
  const email = addresses.find((a) => a.kind === 'email');
  const upgrade =
    phone && message.channel !== 'email' && !message.template
      ? await landlordNoticeOnWhatsApp(scope, message, phone, body, now)
      : null;
  const asked: MessageChannel | null = upgrade
    ? 'whatsapp'
    : (message.channel ?? (phone ? 'whatsapp' : email ? 'email' : null));
  if (postCallFollowup && (asked !== 'whatsapp' || (phone && isUkNonMobile(phone.value))))
    return refuse('window_shut', 'post-call acknowledgement requires an approved WhatsApp template', {
      purpose,
    });
  if (message.mediaReplyRequired && asked === 'sms')
    return refuse('not_permitted', 'the customer cannot send photos by text', { purpose });
  const refused = asked === 'whatsapp' && !!phone && (await notOnWhatsApp(scope, phone.identifierId));
  const requested = refused
    ? await insteadOfWhatsApp(scope, message, {
        body,
        phone: phone!.value,
        conversationId: conversation?.conversationId,
        now,
      })
    : asked;
  const refusedNumber = refused && requested === 'whatsapp';
  if (refused && requested === 'email') body = letterOf(body);
  const target = requested === 'email' ? email : phone;
  if (!requested || !target)
    return refuse(
      'no_address',
      `the party has no ${requested === 'email' ? 'email address' : 'phone number'} on record`,
      {
        purpose,
        ...(requested ? { channel: requested } : {}),
      },
    );

  const firstQuoteCheckIn =
    message.firstQuoteCheckIn === true && entry.passesReminderRefusal === 'first_check_in';
  const barring = await optOutBarring(
    scope,
    message.toPartyId,
    purpose,
    optOutPolicy(entry, firstQuoteCheckIn),
  );
  if (barring)
    return refuse(
      'opted_out',
      barring.scope === 'all'
        ? 'this person asked not to be contacted at all; nothing may be sent to them'
        : 'this person opted out of marketing; a reply to their own enquiry may still go',
      { channel: requested, purpose },
    );
  if (
    purpose === 'marketing' &&
    (await marketingNeedsConsent(scope)) &&
    !(await hasMarketingConsent(scope, message.toPartyId))
  )
    return refuse(
      'no_marketing_consent',
      'this business sends marketing only with consent, and this person has not given it',
      { channel: requested, purpose },
    );
  // A quote reminder reaches only an address where the customer was offered the way to refuse it
  // (PECR reg 22's soft opt-in; HAO-2015): by the channel and to the address it goes to, never
  // another, and never one the record has since changed.
  const offeredAt = (reminder: { quoteVersionId: string }, channel: MessageChannel, identifierId: string) =>
    reminderOptOutOffered(scope, message.toPartyId, { channel, identifierId }, reminder.quoteVersionId);
  if (message.quoteReminder && !(await offeredAt(message.quoteReminder, requested, target.identifierId)))
    return refuse(
      'reminder_not_offered',
      'a quote reminder goes only to an address the offer to refuse reminders was delivered to',
      { channel: requested, purpose },
    );

  const from: Plan['from'] = {};
  const channel: MessageChannel = requested;
  // A handyman's own words never go by SMS from the business number: only from his masked number,
  // on the job's live session (PRD requirement 18), and with none not by SMS at all. The two lines
  // about his number go by SMS from it too: his reply to his own text, and her new handyman's line.
  const masked =
    requested === 'email'
      ? null
      : message.sender === 'contractor.message' || message.sender === 'system.masked_handover'
        ? ((await maskedSessionForJob(scope, message.jobId ?? '', now))?.poolNumber ?? null)
        : message.sender === 'system.masked_relay'
          ? await ownMaskedLine(scope, message.toPartyId)
          : null;
  if (message.sender === 'contractor.message' && requested === 'sms' && !masked)
    return refuse('not_permitted', 'Handyman SMS requires the job’s masked number', {
      channel,
      purpose,
    });
  if (
    (message.sender === 'system.masked_relay' || message.sender === 'system.masked_handover') &&
    (requested !== 'sms' ||
      !(await maskedLineAllowed(scope, message.sender, message.jobId, message.toPartyId, masked, now)))
  )
    return refuse(
      'not_permitted',
      'a masked-number line goes only by SMS from the handyman’s own masked number',
      {
        channel,
        purpose,
      },
    );
  let subject: string | null = null;
  if (requested === 'email') {
    const own = await senderIdentityFor(scope, 'email');
    if (!own)
      return refuse('no_sender_identity', 'the business has no mailbox to send from', { channel, purpose });
    from.email = mailboxOf(own);
    subject = message.subject?.trim() || replySubject(conversation?.emailThread?.subject) || own.label;
  } else {
    const sms = await senderIdentityFor(scope, 'sms');
    if (sms) from.sms = sms.address;
    if (masked) from.sms = masked;
    if (channel === 'sms' && !sms && !masked)
      return refuse('no_sender_identity', 'the business has no number to send SMS from', {
        channel,
        purpose,
      });
    if (channel === 'whatsapp') {
      const own = await senderIdentityFor(scope, 'whatsapp');
      if (!own)
        return refuse('no_sender_identity', 'the business has no WhatsApp number to send from', {
          channel,
          purpose,
        });
      from.whatsapp = own.address;
      // A shut window still refuses a person's own words to a refused number, so they are told at once.
      if (
        !template &&
        !(refusedNumber && entry.kind !== 'person') &&
        !(await whatsappWindowOpen(scope, target, now))
      ) {
        const fallback =
          message.closedWindowTemplate &&
          CLOSED_WINDOW_TEMPLATES[message.sender]?.includes(message.closedWindowTemplate.id)
            ? await resolveApprovedTemplate(scope, message.closedWindowTemplate, message.toPartyId)
            : null;
        if (fallback) {
          template = fallback.template;
          body = fallback.body ?? body;
        } else if (upgrade?.template) {
          // The record keeps the fixed words, which a text can carry word for word if WhatsApp fails.
          template = upgrade.template;
        } else
          return refuse(
            'window_shut',
            'more than 24 hours since their last WhatsApp message: only an approved template may be sent, and free text does not go by SMS instead',
            { channel, purpose },
          );
      }
    }
  }

  const needsSmsApproval =
    channel === 'sms' ||
    (channel === 'whatsapp' &&
      !message.mediaReplyRequired &&
      message.sender !== 'contractor.message' &&
      !!from.sms &&
      (systemSms(message.sender) || (await hasInboundSms(scope, target.identifierId))));
  const smsApproved =
    needsSmsApproval &&
    (await approvedSms(scope, body, message.sender, conversation?.conversationId, message.quoteVersionId));
  // A customer who writes to us by SMS is answered by SMS, in the desk's own words (the founder's decision of 18 Nov 2026).
  const answersSms =
    channel === 'sms' &&
    (SMS_ANSWERERS.has(message.sender) || (message.sender === 'desk.human_reply' && !!message.heldDraft)) &&
    !!conversation &&
    (await wroteBySms(scope, conversation.conversationId, target.identifierId));
  // An emergency's reply (ruling 279) goes to whoever has just written to us about it, by the form
  // or by SMS: its copy is its evidence.
  const emergency = channel === 'sms' && (await emergencySms(scope, body, message.sender));
  const emergencyFollowup =
    channel === 'sms' &&
    !!conversation?.conversationId &&
    (await emergencyFollowupSms(scope, body, message.sender, conversation.conversationId));
  const quoteLink =
    quoteLinkSms(body, message.sender, message.quoteVersionId) || quoteFollowUpSms(body, message.sender);
  if (
    channel === 'sms' &&
    !masked &&
    !answersSms &&
    (!smsApproved ||
      // The quote link and its follow-ups are WhatsApp's first: their text needs a refused number or
      // one that texts us.
      ((!systemSms(message.sender) || quoteLink) &&
        !emergency &&
        !emergencyFollowup &&
        !(quoteLink && (await hasInboundSms(scope, target.identifierId))) &&
        !(await notOnWhatsApp(scope, target.identifierId))))
  )
    return refuse(
      'not_permitted',
      'SMS requires approved copy from its registered sender, or a reply from the desk to someone who wrote to us by SMS; other desk sends also need WhatsApp rejection evidence',
      { channel, purpose },
    );

  if (
    !template &&
    (message.sender === 'agent.desk' || message.sender === 'system.call_bridge') &&
    (channel === 'whatsapp' || channel === 'sms')
  ) {
    const keep = lines.data.filter((line) => line.kbId !== null).map((line) => line.text);
    // Bubble separators are an internal format, never words to send to Twilio: on WhatsApp each
    // burst goes as its own message (ruling 2), and the turn keeps them as paragraphs.
    const split = burstsOf(body).map((burst) => withoutDashPunctuation(burst, keep));
    if (channel === 'whatsapp' && !refusedNumber && split.length > 1) bursts = split;
    body = withoutDashPunctuation(smsBody(body), keep);
    lines.data = lines.data.map((line) =>
      line.kbId !== null ? line : { ...line, text: withoutDashPunctuation(line.text, keep) },
    );
  }
  const opened = conversation ?? (await ensureConversation(scope, message.toPartyId, who));
  if (message.sender === 'desk.human_reply' && (opened.control === 'handyman' || message.takesChat))
    await takeThread(scope, {
      conversationId: opened.conversationId,
      by: who,
      at: now,
      via: 'staff_message',
      idempotencyKey: `human_reply:${message.idempotencyKey}`,
    });
  // Someone at the desk is writing to them: a call the router sent to Ben first is picked up.
  if (message.sender === 'desk.human_reply')
    await clearCallCardsOnPersonReply(scope, { conversationId: opened.conversationId, by: who, at: now });
  const standIn =
    channel === 'whatsapp' && !refusedNumber
      ? await emailStandIn(scope, message.sender, message.toPartyId, opened.emailThread)
      : null;
  const emailInstead =
    standIn &&
    (!message.quoteReminder || (await offeredAt(message.quoteReminder, 'email', standIn.identifierId)))
      ? standIn
      : null;
  const turnId = randomUUID();
  const offer =
    message.reminderOffer === true &&
    SMS_ANSWERERS.has(message.sender) &&
    !template &&
    !refusedNumber &&
    !masked &&
    !emergency &&
    !emergencyFollowup &&
    (channel !== 'sms' || answersSms) &&
    !lines.data.some((line) => NO_OFFER_LINE_KINDS.has(line.kind)) &&
    !(addressedJobId && (await isTenantOf(scope, addressedJobId, message.toPartyId))) &&
    !(await optOutBarring(scope, message.toPartyId, 'marketing'))
      ? await placeReminderOffer(
          scope,
          { partyId: message.toPartyId, channel, identifierId: target.identifierId, turnId, by: who },
          { body, ...(bursts ? { bursts } : {}) },
          smsBody,
        )
      : null;
  if (offer) {
    body = offer.body;
    bursts = offer.bursts;
    lines.data = [...lines.data, REMINDER_OFFER_LINE];
  }
  // With more than one live job (staff's own hold on the chat hides none), or once the conversation's job
  // has ended, that job is not hers to assume: the turn names none.
  const jobId =
    message.jobId ??
    ((await liveJobsOf(scope, message.toPartyId, true)).length > 1
      ? null
      : await unendedJob(scope, opened.jobId));
  const [work] = jobId
    ? await scope.tx
        .select({ scopeVersion: jobs.scopeVersion })
        .from(jobs)
        .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId)))
    : [];
  await scope.tx.insert(turns).values({
    id: turnId,
    businessId: scope.businessId,
    conversationId: opened.conversationId,
    direction: 'outbound',
    channel,
    partyIdentifierId: target.identifierId,
    status: 'pending',
    sendPendingAt: now,
    deliveryReceipts: bursts?.map((_, bubble) => ({
      channel: 'whatsapp' as const,
      deliveryId: `pending:${turnId}:${bubble}`,
      status: 'accepted' as const,
      bubble,
    })),
    subject,
    body,
    lines: lines.data,
    approver: who,
    runId: message.runId ?? null,
    templateId: template?.id ?? null,
    retentionClass: 'conversation',
    jobId,
    occurredAt: now,
  });
  await appendEvent(scope, {
    type: 'turn.recorded',
    actor: who,
    subjectId: turnId,
    payload: {
      conversationId: opened.conversationId,
      direction: 'outbound',
      channel,
      sender: message.sender,
      ...(message.datePicker ? { datePicker: true } : {}),
      ...(message.unansweredSince ? { unansweredSince: message.unansweredSince } : {}),
      ...(inboundSequence !== undefined ? { inboundSequence } : {}),
      ...(work ? { scopeVersion: work.scopeVersion } : {}),
      ...(message.quoteVersionId ? { quoteVersionId: message.quoteVersionId } : {}),
      ...(postCallFollowup ? { postCallFollowup: true } : {}),
      ...(firstQuoteCheckIn ? { firstQuoteCheckIn: true } : {}),
      ...(message.quoteReminder ? { quoteReminder: { ...message.quoteReminder } } : {}),
      ...(message.mediaReplyRequired ? { mediaReplyRequired: true } : {}),
      ...(message.answersComplaint ? { answersComplaint: message.answersComplaint } : {}),
      ...(message.claimQuestionFor ? { claimQuestionFor: message.claimQuestionFor } : {}),
      ...(message.answersEnquiry ? { answersEnquiry: message.answersEnquiry } : {}),
      ...(jobId ? { jobId } : {}),
    },
    idempotencyKey: recordedKey(key),
    partyId: message.toPartyId,
    channel,
    ...(jobId ? { jobId } : {}),
    ...(message.runId ? { runId: message.runId } : {}),
  });
  return {
    go: true,
    plan: {
      businessId: scope.businessId,
      turnId,
      partyId: message.toPartyId,
      channel,
      to: target.value,
      body,
      ...(bursts ? { bursts } : {}),
      subject,
      template,
      postCallFollowup,
      smsFallbackAllowed:
        !message.mediaReplyRequired &&
        (!!masked ||
          (message.sender !== 'contractor.message' &&
            smsApproved &&
            (systemSms(message.sender) || (await hasInboundSms(scope, target.identifierId))))) &&
        (!message.quoteReminder ||
          channel !== 'whatsapp' ||
          (await offeredAt(message.quoteReminder, 'sms', target.identifierId))),
      entry,
      sender: message.sender,
      from,
      emailThread: opened.emailThread,
      jobId,
      conversationId: opened.conversationId,
      runId: message.runId ?? null,
      approver: who,
      datePicker: message.datePicker,
      unansweredSince: message.unansweredSince,
      typingFor: message.sender === 'agent.desk' ? message.typingFor : undefined,
      inboundSequence,
      ...(refusedNumber ? { refusedNumber } : {}),
      ...(emailInstead ? { emailInstead } : {}),
      ...(offer ? { offer: { without: offer.without } } : {}),
      ...(offer || message.quoteReminder
        ? {
            addressOf: {
              identifierId: target.identifierId,
              revision: offer ? offer.revision : await addressRevision(scope, target.identifierId),
            },
          }
        : {}),
    },
  };
}

/**
 * Where a send asked of WhatsApp goes once WhatsApp has refused the number: approved copy by SMS to
 * a mobile, else the desk's own words (never those by SMS, ruling 34) by email. `whatsapp` means
 * neither may carry it.
 */
async function insteadOfWhatsApp(
  scope: BusinessScope,
  message: OutboundMessage,
  to: { body: string; phone: string; conversationId: string | undefined; now: Date },
): Promise<MessageChannel> {
  if (!message.mediaReplyRequired) {
    if (message.sender === 'contractor.message') {
      // His words go by SMS only from the job's masked number.
      if (await maskedSessionForJob(scope, message.jobId ?? '', to.now)) return 'sms';
    } else if (
      !isUkNonMobile(to.phone) &&
      (await senderIdentityFor(scope, 'sms')) &&
      (await approvedSms(scope, to.body, message.sender, to.conversationId, message.quoteVersionId))
    )
      return 'sms';
  }
  return (await emailStandIn(scope, message.sender, message.toPartyId, null)) ? 'email' : 'whatsapp';
}

/** The email that may carry the desk's own words to this party in WhatsApp's place, or null. */
async function emailStandIn(
  scope: BusinessScope,
  sender: string,
  partyId: string,
  thread: EmailThread | null,
): Promise<EmailStandIn | null> {
  if (!SMS_ANSWERERS.has(sender)) return null;
  const to = (await addressesOfParty(scope, partyId)).find((a) => a.kind === 'email');
  const own = to && (await senderIdentityFor(scope, 'email'));
  if (!to || !own) return null;
  return {
    from: mailboxOf(own),
    identifierId: to.identifierId,
    to: to.value,
    subject: replySubject(thread?.subject) || own.label,
    thread,
  };
}

const mailboxOf = (own: { label: string; address: string }) =>
  `${own.label.replace(/[<>"\r\n]/g, '').trim()} <${own.address}>`;

/** WhatsApp's words as a letter: no bubble separators and none of its bold marks. */
const letterOf = (body: string) => withoutBoldMarks(smsBody(body));

function supersededAttempts(
  turnId: string,
  failure: {
    channel: MessageChannel;
    providerCodes: number[];
    whatsappFailure?: WhatsAppFailure;
  },
) {
  return failure.channel === 'whatsapp' && failure.whatsappFailure
    ? {
        turnId,
        whatsappFailure: failure.whatsappFailure,
        attempts: [{ channel: 'whatsapp' as const, ok: false, code: failure.providerCodes[0] ?? null }],
      }
    : {};
}

/** What the record already says about a send with this key, or null when it is new. */
export async function sendResultOf(scope: BusinessScope, key: string): Promise<SendResult | null> {
  const [prior] = await scope.tx
    .select({ type: events.type, subjectId: events.subjectId, payload: events.payload })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        inArray(events.idempotencyKey, [recordedKey(key), refusedKey(key)]),
      ),
    )
    .orderBy(desc(events.seq))
    .limit(1);
  if (!prior) return null;
  if (prior.type === 'send.refused') {
    const reason = (prior.payload as { reason: SendRefusal }).reason;
    if (reason === 'superseded') {
      const [failed] = await scope.tx
        .select({ turnId: events.subjectId, payload: events.payload })
        .from(events)
        .where(
          and(
            eq(events.businessId, scope.businessId),
            eq(events.type, 'turn.send_failed'),
            inArray(
              events.subjectId,
              scope.tx
                .select({ id: events.subjectId })
                .from(events)
                .where(
                  and(eq(events.businessId, scope.businessId), eq(events.idempotencyKey, recordedKey(key))),
                ),
            ),
          ),
        )
        .orderBy(desc(events.seq))
        .limit(1);
      if (failed) {
        const receipt = supersededAttempts(
          failed.turnId,
          failed.payload as {
            channel: MessageChannel;
            providerCodes: number[];
            whatsappFailure?: WhatsAppFailure;
          },
        );
        if ('turnId' in receipt)
          return {
            outcome: 'refused',
            reason,
            detail: 'new customer input superseded this reply',
            ...receipt,
            duplicate: true,
          };
      }
    }
    return { outcome: 'refused', reason, detail: 'this send was already refused', duplicate: true };
  }
  const [turn] = await scope.tx
    .select({
      status: turns.status,
      channel: turns.channel,
      deliveryId: turns.deliveryId,
      body: turns.body,
      lines: turns.lines,
    })
    .from(turns)
    .where(and(eq(turns.businessId, scope.businessId), eq(turns.id, prior.subjectId)));
  if (!turn)
    throw new Error(`the turn of send ${JSON.stringify(key)} is on the event record and not in the table`);
  if (turn.status === 'unknown')
    return { outcome: 'unknown', turnId: prior.subjectId, attempts: [], duplicate: true };
  if (turn.status === 'pending') return { outcome: 'pending', turnId: prior.subjectId, duplicate: true };
  if (turn.status === 'failed')
    return { outcome: 'failed', turnId: prior.subjectId, attempts: [], duplicate: true };
  return {
    outcome: 'sent',
    turnId: prior.subjectId,
    channel: turn.channel as MessageChannel,
    deliveryId: turn.deliveryId,
    fellBack: false,
    attempts: [],
    duplicate: true,
    body: turn.body,
    lines: turn.lines,
  };
}

/**
 * The key a person's next try at a send goes under, for a send a person may try again once what
 * refused it is gone (approving a held reply). `sendMessage` answers every later send under a key
 * from its record, a refusal included, so a refused try passes to the next numbered key
 * (`<key>:try:2`, `<key>:try:3`, ...). A try that went, may have gone, failed at the provider or is
 * still going keeps its key, and the record answers it: nothing is ever sent twice. A refused try is
 * passed over only while every message recorded under its key failed with no delivery id, so no
 * provider took it (a reply new input superseded before it went is one). A recorded message that is
 * not failed, or has a delivery id, holds the try where it is, even with a refusal after it, as when
 * two sends race under one key. Bubble receipts are not read, so a caller's sends must never go as
 * bubbles: only the desk's own sender and the call bridge split a reply into them.
 */
export async function nextTryKey(
  scope: BusinessScope,
  key: string,
  /** Pass over a try the gate recorded as stopped before any provider was asked, as well as a refused one. */
  stoppedBefore = false,
): Promise<string> {
  const first = key.trim();
  for (let attempt = 1; ; attempt += 1) {
    const tryKey = attempt === 1 ? first : `${first}:try:${attempt}`;
    const prior = await sendResultOf(scope, tryKey);
    // A send stopped after it was put on the record (a reminder a handback overtook at transport) settles
    // as `failed`, not refused; the recorded-turn check below still keeps any a provider took.
    if (prior?.outcome !== 'refused' && !(stoppedBefore && prior?.outcome === 'failed')) return tryKey;
    const recorded = await scope.tx
      .select({ id: turns.id, status: turns.status, deliveryId: turns.deliveryId })
      .from(events)
      .innerJoin(turns, and(eq(turns.businessId, events.businessId), eq(turns.id, events.subjectId)))
      .where(
        and(
          eq(events.businessId, scope.businessId),
          eq(events.type, 'turn.recorded'),
          eq(events.idempotencyKey, recordedKey(tryKey)),
        ),
      );
    if (recorded.some((turn) => turn.status !== 'failed' || turn.deliveryId !== null)) return tryKey;
    if (prior?.outcome === 'failed') {
      // A failure is passed over only when the gate recorded it with no provider asked: a guard stop
      // writes `turn.send_failed:<turn>:0`, while a provider's rejection counts at least one attempt.
      for (const turn of recorded) {
        const [stopped] = await scope.tx
          .select({ id: events.id })
          .from(events)
          .where(
            and(
              eq(events.businessId, scope.businessId),
              eq(events.type, 'turn.send_failed'),
              eq(events.idempotencyKey, `turn.send_failed:${turn.id}:0`),
            ),
          );
        if (!stopped) return tryKey;
      }
    }
  }
}

/** Whether the approver is who the registry row allows. Access is asked of `can`, never of a role's name. */
async function approverMaySend(
  scope: BusinessScope,
  entry: SenderEntry,
  approver: Actor,
  toPartyId: string,
  jobId?: string,
): Promise<boolean> {
  const [kind, name] = [approver.slice(0, approver.indexOf(':')), approver.slice(approver.indexOf(':') + 1)];
  if (entry.actor.is !== 'party') return kind === entry.actor.is && name === entry.actor.name;
  if (kind !== 'party') return false;
  const principal = await loadPrincipal(scope, name);
  if (!principal || !can(principal, entry.actor.capability)) return false;
  if (!entry.actor.assignedToCustomer) return true;
  // The assigned handyman is the only contractor who may speak to that customer.
  const [assigned] = await scope.tx
    .select({ id: assignments.id })
    .from(assignments)
    .innerJoin(jobs, and(eq(jobs.businessId, assignments.businessId), eq(jobs.id, assignments.jobId)))
    .where(
      and(
        eq(assignments.businessId, scope.businessId),
        eq(assignments.contractorPartyId, name),
        isNull(assignments.releasedAt),
        eq(jobContactPartyId, toPartyId),
        eq(assignments.role, 'lead'),
        ...(jobId ? [eq(jobs.id, jobId)] : []),
      ),
    )
    .limit(1);
  return !!assigned;
}

/** A switchable sender is on unless its setting says `false`. A read that fails throws, and nothing is sent. */
export async function switchedOn(scope: BusinessScope, sender: SenderKey): Promise<boolean> {
  const [row] = await scope.tx
    .select({ value: settings.value })
    .from(settings)
    .where(and(eq(settings.businessId, scope.businessId), eq(settings.key, senderSwitchKey(sender))));
  return row?.value !== false;
}

/**
 * Whether free text may go to this person on WhatsApp now: they wrote from their phone number on
 * WhatsApp in the last 24 hours. A phone call does not open the window; only their own message does.
 */
export async function customerWhatsappWindowOpen(
  scope: BusinessScope,
  partyId: string,
  now: Date,
): Promise<boolean> {
  const phone = (await addressesOfParty(scope, partyId)).find((a) => a.kind === 'phone_e164');
  return !!phone && whatsappWindowOpen(scope, phone, now);
}

/**
 * When the window `customerWhatsappWindowOpen` reads shuts, or shut; null where the customer has
 * never written on WhatsApp.
 */
export async function customerWhatsappWindowEnds(
  scope: BusinessScope,
  partyId: string,
): Promise<Date | null> {
  const phone = (await addressesOfParty(scope, partyId)).find((a) => a.kind === 'phone_e164');
  if (!phone) return null;
  const [last] = await scope.tx
    .select({ at: turns.occurredAt })
    .from(turns)
    .where(
      and(
        eq(turns.businessId, scope.businessId),
        eq(turns.partyIdentifierId, phone.identifierId),
        eq(turns.channel, 'whatsapp'),
        eq(turns.direction, 'inbound'),
      ),
    )
    .orderBy(desc(turns.occurredAt))
    .limit(1);
  return last ? new Date(last.at.getTime() + WHATSAPP_WINDOW_MS) : null;
}

/**
 * Whether free text may go to this number on WhatsApp now: the person wrote from it on WhatsApp in
 * the last 24 hours. Kept per person and address, read from the turns themselves, so there is no
 * second copy of the window to fall out of step.
 */
async function whatsappWindowOpen(
  scope: BusinessScope,
  target: PartyIdentifier,
  now: Date,
): Promise<boolean> {
  const [last] = await scope.tx
    .select({ id: turns.id })
    .from(turns)
    .where(
      and(
        eq(turns.businessId, scope.businessId),
        eq(turns.partyIdentifierId, target.identifierId),
        eq(turns.channel, 'whatsapp'),
        eq(turns.direction, 'inbound'),
        gt(turns.occurredAt, new Date(now.getTime() - WHATSAPP_WINDOW_MS)),
      ),
    )
    .orderBy(desc(turns.occurredAt))
    .limit(1);
  return !!last;
}

const replySubject = (subject: string | null | undefined): string | null =>
  subject?.trim() ? (/^re:/i.test(subject.trim()) ? subject.trim() : `Re: ${subject.trim()}`) : null;

/** Whether the job a send is about is one a handyman holds; a send naming no job is taken to be. */
async function handymanHolds(scope: BusinessScope, partyId: string, jobId: string | null): Promise<boolean> {
  if (!jobId) return true;
  return (await liveJobsOf(scope, partyId)).some((job) => job.jobId === jobId);
}

// ---------------------------------------------------------------- the wire

async function attempt(channel: MessageChannel, send: () => Promise<{ id: string }>): Promise<SendAttempt> {
  try {
    return { channel, ok: true, deliveryId: (await send()).id };
  } catch (error) {
    return {
      channel,
      ok: false,
      unknown: !(error instanceof ProviderSendError) || error.outcome === 'unknown',
      code: error instanceof ProviderSendError ? error.code : null,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

const sentBy = (a: SendAttempt): Delivery['sent'] =>
  a.ok && a.deliveryId ? { channel: a.channel, deliveryId: a.deliveryId } : null;

async function remainsUnanswered(scope: BusinessScope, plan: Plan): Promise<boolean> {
  if (!plan.unansweredSince) return true;
  const [source] = await scope.tx
    .select({ seq: events.seq })
    .from(events)
    .innerJoin(turns, and(eq(turns.businessId, events.businessId), eq(turns.id, events.subjectId)))
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.type, 'turn.recorded'),
        eq(turns.id, plan.unansweredSince),
        eq(turns.conversationId, plan.conversationId),
        eq(turns.direction, 'outbound'),
      ),
    );
  if (!source) return false;
  const [inbound] = await scope.tx
    .select({ id: turns.id })
    .from(events)
    .innerJoin(turns, and(eq(turns.businessId, events.businessId), eq(turns.id, events.subjectId)))
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.type, 'turn.recorded'),
        eq(turns.conversationId, plan.conversationId),
        eq(turns.direction, 'inbound'),
        notLandlordJoin,
        gt(events.seq, source.seq),
      ),
    )
    .limit(1);
  return !inbound;
}

/** A handyman's masked number, while it still reaches him; else null. */
async function ownMaskedLine(scope: BusinessScope, partyId: string): Promise<string | null> {
  const number = await maskedNumberOf(scope, partyId);
  return number && (await handymanOnLine(scope, number)) === partyId ? number : null;
}

/**
 * Whether a line about a masked number may go, from that number. His reply goes only to the
 * handyman the number reaches. Her handover line goes only to the customer of the job's live
 * session, from its number, while its handyman still leads the job.
 */
async function maskedLineAllowed(
  scope: BusinessScope,
  sender: 'system.masked_relay' | 'system.masked_handover',
  jobId: string | null | undefined,
  toPartyId: string,
  from: string | null | undefined,
  now: Date,
): Promise<boolean> {
  if (!from) return false;
  if (sender === 'system.masked_relay') return (await ownMaskedLine(scope, toPartyId)) === from;
  if (!jobId) return false;
  const session = await maskedSessionForJob(scope, jobId, now);
  if (!session || session.customerPartyId !== toPartyId || session.poolNumber !== from) return false;
  const [lead] = await scope.tx
    .select({ id: assignments.id })
    .from(assignments)
    .where(
      and(
        eq(assignments.businessId, scope.businessId),
        eq(assignments.jobId, jobId),
        eq(assignments.contractorPartyId, session.contractorPartyId),
        eq(assignments.role, 'lead'),
        isNull(assignments.releasedAt),
      ),
    )
    .limit(1);
  return !!lead;
}

async function guardedDelivery(
  db: Database,
  context: BusinessContext,
  plan: Plan,
  providers: Providers,
  now: () => Date,
  assertCurrent?: GateDeps['assertCurrent'],
  completed: SendAttempt[] = [],
  log?: GateDeps['log'],
): Promise<Delivery> {
  const track = async (send: () => Promise<SendAttempt>, scope?: BusinessScope) => {
    const tried = await send();
    completed.push(tried);
    if (plan.bursts && scope && tried.channel === 'whatsapp' && tried.ok && tried.deliveryId) {
      const record = (scope: BusinessScope) =>
        noteReport(
          scope,
          {
            deliveryId: tried.deliveryId!,
            status: 'accepted',
            correlation: { turnId: plan.turnId, channel: tried.channel },
          },
          now(),
        );
      await record(scope);
    }
    return tried;
  };
  if (
    plan.sender === 'system.masked_relay' ||
    plan.sender === 'system.masked_handover' ||
    plan.bursts ||
    plan.addressOf ||
    assertCurrent ||
    plan.inboundSequence !== undefined ||
    plan.fallback ||
    plan.entry.kind === 'agent' ||
    (plan.entry.actor.is === 'party' && plan.entry.actor.assignedToCustomer)
  )
    return deliver(
      plan,
      providers,
      (send, channel) =>
        withBusiness(db, context, async (scope) =>
          (await contactMayDeliver(scope, plan, now, channel, assertCurrent)) ? track(send, scope) : null,
        ),
      log,
    );
  return deliver(
    plan,
    providers,
    async (send, channel) => ((await mayDeliver(db, context, plan, now, channel)) ? track(send) : null),
    log,
  );
}

async function mayDeliver(
  db: Database,
  context: BusinessContext,
  plan: Plan,
  now: () => Date,
  channel: MessageChannel,
): Promise<boolean> {
  if (!plan.postCallFollowup) {
    const authorized = await withBusiness(db, context, async (scope) => {
      await scope.tx
        .select({ id: schema.conversations.id })
        .from(schema.conversations)
        .where(
          and(
            eq(schema.conversations.businessId, scope.businessId),
            eq(schema.conversations.id, plan.conversationId),
          ),
        )
        .for('update');
      const contact = await conversationControl(scope, plan.conversationId);
      return (
        (await remainsUnanswered(scope, plan)) &&
        (plan.entry.kind === 'person' ||
          ((contact.control !== 'human' || !!plan.entry.passesPersonControl) && !contact.humanHoldsThread))
      );
    });
    return authorized;
  }
  return withBusiness(db, context, (scope) => contactMayDeliver(scope, plan, now, channel));
}

async function contactMayDeliver(
  scope: BusinessScope,
  plan: Plan,
  now: () => Date,
  channel: MessageChannel,
  assertCurrent?: GateDeps['assertCurrent'],
): Promise<boolean> {
  await assertCurrent?.(scope, { turnId: plan.turnId });
  if (plan.bursts && channel === 'whatsapp') {
    const [turn] = await scope.tx
      .select({ status: turns.status, channel: turns.channel })
      .from(turns)
      .where(and(eq(turns.businessId, scope.businessId), eq(turns.id, plan.turnId)));
    if (!turn || turn.status === 'failed' || turn.channel !== channel) return false;
  }
  const [work] = plan.jobId
    ? await scope.tx
        .select({ id: jobs.id, customerPartyId: jobContactPartyId })
        .from(jobs)
        .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, plan.jobId)))
        .for('no key update')
    : [];
  const people = [...new Set([plan.partyId, ...(plan.fallback && work ? [work.customerPartyId] : [])])];
  await scope.tx
    .select({ id: parties.id })
    .from(parties)
    .where(and(eq(parties.businessId, scope.businessId), inArray(parties.id, people)))
    .orderBy(asc(parties.id))
    .for('update');
  if (
    plan.sender === 'system.masked_handover' &&
    (!plan.jobId || (await customerContactHeld(scope, plan.jobId)))
  )
    return false;
  await lockContact(scope, plan.partyId, plan.jobId);
  // An offer, or a reminder an offer allows, was decided for the address at one revision: a change
  // since (`replaceIdentifier`, which waits on the lock held here until the provider has the words)
  // stops it. An email in a text's place goes to another record, which its own decision read.
  if (
    plan.addressOf &&
    (channel === 'email') === (plan.channel === 'email') &&
    (await addressRevision(scope, plan.addressOf.identifierId)) !== plan.addressOf.revision
  )
    return false;
  if (plan.sender === 'contractor.message' && channel === 'sms') {
    const session = plan.jobId ? await maskedSessionForJob(scope, plan.jobId, now()) : null;
    if (
      !session ||
      session.poolNumber !== plan.from.sms ||
      session.customerPartyId !== plan.partyId ||
      plan.approver !== `party:${session.contractorPartyId}`
    )
      return false;
  }
  if (
    (plan.sender === 'system.masked_relay' || plan.sender === 'system.masked_handover') &&
    !(await maskedLineAllowed(scope, plan.sender, plan.jobId, plan.partyId, plan.from.sms, now()))
  )
    return false;
  await scope.tx
    .select({ id: schema.conversations.id })
    .from(schema.conversations)
    .where(
      and(
        eq(schema.conversations.businessId, scope.businessId),
        or(
          eq(schema.conversations.id, plan.conversationId),
          plan.fallback ? inArray(schema.conversations.partyId, people) : sql<boolean>`false`,
        ),
      ),
    )
    .orderBy(asc(schema.conversations.id))
    .for('update');
  // Read again with the contact and conversation held: a Release that committed after the first read
  // is seen here, and none can commit between this read and the provider send.
  await assertCurrent?.(scope, { turnId: plan.turnId });
  if (
    plan.entry.actor.is === 'party' &&
    plan.entry.actor.assignedToCustomer &&
    !(await approverMaySend(scope, plan.entry, plan.approver, plan.partyId, plan.jobId ?? undefined))
  )
    return false;
  const contact = await conversationControl(scope, plan.conversationId);
  if (
    plan.inboundSequence !== undefined &&
    (await hasNewerInbound(scope, plan.conversationId, plan.inboundSequence))
  ) {
    plan.superseded = true;
    return false;
  }
  if (plan.fallback && !(await fallbackCurrent(scope, plan))) return false;
  if (contact.humanHoldsThread && plan.entry.kind !== 'person') return false;
  if (!(await remainsUnanswered(scope, plan))) return false;
  if (
    plan.postCallFollowup &&
    contact.control === 'handyman' &&
    (await handymanHolds(scope, plan.partyId, plan.jobId))
  )
    return false;
  if (
    contact.control === 'human' &&
    !plan.entry.passesPersonControl &&
    (plan.entry.kind !== 'person' || (plan.entry.actor.is === 'party' && plan.entry.actor.assignedToCustomer))
  )
    return false;
  if (plan.entry.kind === 'agent') {
    const [recorded] = await scope.tx
      .select({ seq: events.seq })
      .from(events)
      .where(
        and(
          eq(events.businessId, scope.businessId),
          eq(events.subjectId, plan.turnId),
          eq(events.type, 'turn.recorded'),
        ),
      );
    const [changed] = await scope.tx
      .select({ seq: events.seq })
      .from(events)
      .where(
        and(
          eq(events.businessId, scope.businessId),
          eq(events.subjectId, plan.conversationId),
          eq(events.type, 'conversation.control_changed'),
        ),
      )
      .orderBy(desc(events.seq))
      .limit(1);
    if (changed && recorded && changed.seq > recorded.seq) return false;
    if (contact.control === 'handyman') {
      const assigned = await liveJobsOf(scope, plan.partyId);
      const [job] = plan.jobId
        ? await scope.tx
            .select({ stage: jobs.stage })
            .from(jobs)
            .where(
              and(eq(jobs.businessId, scope.businessId), eq(jobs.id, plan.jobId), jobInvolves(plan.partyId)),
            )
        : [];
      if (
        !job ||
        (assigned.some((job) => job.jobId === plan.jobId) &&
          !(
            plan.sender === 'agent.desk' &&
            ((await leadOwnsQuote(scope, plan.jobId!)) ||
              (plan.datePicker && ['scheduled', 'in_progress'].includes(job.stage)))
          ))
      )
        return false;
    }
  }
  return true;
}

/**
 * Whether a number takes an SMS: the provider's lookup says it is a mobile (PRD requirement 4, "line
 * type checked first"). A failed lookup does not authorize SMS.
 */
async function takesSms(providers: Providers, to: string): Promise<{ ok: boolean; line: LineType }> {
  const line = await lineTypeOf(providers, to);
  return { ok: line === 'mobile', line };
}

/** The line type the provider reads, or unknown when the lookup fails. */
export async function lineTypeOf(providers: Providers, phone: string): Promise<LineType> {
  try {
    return await providers.messaging.lineType(phone);
  } catch {
    return 'unknown';
  }
}

/** Ask the providers, in the order the plan allows. The only code in the system that does. */
async function deliver(
  plan: Plan,
  providers: Providers,
  authorized: (send: () => Promise<SendAttempt>, channel: MessageChannel) => Promise<SendAttempt | null>,
  log?: GateDeps['log'],
): Promise<Delivery> {
  // The offer on the words was claimed for the first channel and address only: what goes in their
  // place carries the words without it.
  const instead = plan.offer?.without ?? plan.body;
  // Every SMS, sent first or as the fallback, is a mobile's: the line type is read before it goes.
  const sms = async (from: string, body: string): Promise<SendAttempt | null> => {
    const reach = await takesSms(providers, plan.to);
    if (!reach.ok)
      return {
        channel: 'sms',
        ok: false,
        unknown: false,
        code: null,
        notMobile: reach.line,
        error: `the number is not a mobile (${reach.line}), so no SMS was sent`,
      };
    return authorized(
      () =>
        attempt('sms', () =>
          providers.messaging.sendSms({ turnId: plan.turnId, from, to: plan.to, body: smsBody(body) }),
        ),
      'sms',
    );
  };

  const mail = (letter: Omit<EmailStandIn, 'identifierId'>, text: string) =>
    authorized(
      () =>
        attempt('email', () =>
          providers.email.sendEmail({
            turnId: plan.turnId,
            idempotencyKey: `handy:${plan.businessId}:${plan.turnId}:email`,
            from: letter.from,
            to: letter.to,
            subject: letter.subject,
            text,
            inReplyTo: letter.thread?.messageId ?? null,
            references: letter.thread?.references ?? [],
          }),
        ),
      'email',
    );
  // The email in WhatsApp's place, after the attempts that could not carry the words.
  const byEmail = async (letter: EmailStandIn, before: SendAttempt[]): Promise<Delivery> => {
    const tried = await mail(letter, letterOf(instead));
    return { attempts: tried ? [...before, tried] : before, sent: tried ? sentBy(tried) : null };
  };

  if (plan.refusedNumber) return { attempts: [], sent: null, whatsappFailure: 'not_on_whatsapp' };
  if (plan.channel === 'email') {
    const tried = await mail(
      {
        from: plan.from.email!,
        to: plan.to,
        subject: plan.subject ?? '',
        thread: plan.emailThread,
      },
      plan.body,
    );
    if (!tried) return { attempts: [], sent: null };
    return { attempts: [tried], sent: sentBy(tried) };
  }
  if (plan.channel === 'sms') {
    const tried = await sms(plan.from.sms!, plan.body);
    if (tried && !tried.ok && tried.notMobile && plan.emailInstead)
      return byEmail(plan.emailInstead, [tried]);
    return {
      attempts: tried ? [tried] : [],
      sent: tried ? sentBy(tried) : null,
    };
  }
  const [first, ...later] = plan.bursts ?? [plan.body];
  const whatsapp = await authorized(
    () =>
      attempt('whatsapp', () =>
        providers.messaging.sendWhatsApp({
          turnId: plan.turnId,
          from: plan.from.whatsapp!,
          to: plan.to,
          body: first!,
          ...(plan.template ? { template: plan.template } : {}),
        }),
      ),
    'whatsapp',
  );
  if (!whatsapp) return { attempts: [], sent: null };
  if (whatsapp.ok) {
    const attempts = [whatsapp];
    for (const burst of later) {
      if (plan.typingFor && providers.messaging.showTyping)
        void providers.messaging
          .showTyping({ to: plan.to, messageId: plan.typingFor })
          .catch((error) => log?.(`typing indicator failed: ${String(error?.message ?? error)}`));
      await (providers.messaging.pace
        ? providers.messaging.pace(typingGap(burst))
        : new Promise<void>((done) => setTimeout(done, typingGap(burst))));
      const tried = await authorized(
        () =>
          attempt('whatsapp', () =>
            providers.messaging.sendWhatsApp({
              turnId: plan.turnId,
              from: plan.from.whatsapp!,
              to: plan.to,
              body: burst,
            }),
          ),
        'whatsapp',
      );
      if (tried) attempts.push(tried);
      if (!tried?.ok) return { attempts, sent: sentBy(whatsapp), burstFailed: true };
    }
    return { attempts, sent: sentBy(whatsapp) };
  }
  const whatsappFailure = whatsappFailureOf(whatsapp.code ?? null);
  const emailInstead =
    !whatsapp.unknown && whatsappFailure === 'not_on_whatsapp' ? plan.emailInstead : undefined;
  if (
    whatsapp.unknown ||
    (!plan.entry.smsWhenWhatsAppFails && !isLandlordNotice(plan.body) && !fallsBackToSms(whatsappFailure)) ||
    !plan.from.sms ||
    !plan.smsFallbackAllowed
  )
    return emailInstead
      ? { ...(await byEmail(emailInstead, [whatsapp])), whatsappFailure }
      : { attempts: [whatsapp], sent: null, whatsappFailure };
  const fallback = await sms(plan.from.sms, instead);
  if (fallback && !fallback.ok && fallback.notMobile && emailInstead)
    return { ...(await byEmail(emailInstead, [whatsapp, fallback])), whatsappFailure };
  return {
    attempts: fallback ? [whatsapp, fallback] : [whatsapp],
    sent: fallback ? sentBy(fallback) : null,
    whatsappFailure,
  };
}

// ---------------------------------------------------------------- recording the outcome

/**
 * A message to a customer that the provider did not take. A guard refusal never reaches here: it is
 * returned before a turn is sent. A handyman's undelivered notice also needs Ben's attention.
 */
async function noteUndelivered(
  scope: BusinessScope,
  input: {
    jobId: string | null;
    conversationId: string;
    sender: string | null;
    turnId: string;
    refusal?: string;
    by: Actor;
  },
): Promise<void> {
  if (!input.sender) return;
  if (input.sender === 'system.handyman_notice') {
    const to = await recipientOf(scope, input.turnId);
    if (to && (await cardIfNotOnWhatsApp(scope, { ...to, by: input.by }))) return;
  }
  const refusal = input.refusal && EXCEPTION_REASON.test(input.refusal) ? input.refusal : 'delivery_failed';
  await raiseMessageUnsent(scope, {
    jobId: input.jobId,
    conversationId: input.conversationId,
    key: input.turnId,
    refusal: input.sender === 'system.handyman_notice' ? `${HANDYMAN_NOTICE_REFUSAL}${refusal}` : refusal,
    by: input.by,
  });
}

const codesOf = (attempts: SendAttempt[]): number[] =>
  attempts.flatMap((a) => (!a.ok && typeof a.code === 'number' ? [a.code] : []));

type Receipt = (typeof turns.$inferSelect)['deliveryReceipts'][number];

function receiptsOf(turn: typeof turns.$inferSelect): Receipt[] {
  const receipts = [...turn.deliveryReceipts];
  if (
    turn.deliveryId &&
    !receipts.some((r) => r.deliveryId === turn.deliveryId) &&
    ['whatsapp', 'sms', 'email'].includes(turn.channel)
  ) {
    receipts.push({
      channel: turn.channel as MessageChannel,
      deliveryId: turn.deliveryId,
      status: turn.status === 'delivered' ? 'delivered' : turn.status === 'failed' ? 'failed' : 'accepted',
    });
  }
  return receipts;
}

function mergeReceipt(receipts: Receipt[], receipt: Receipt): Receipt[] {
  const prior = receipts.find((r) => r.channel === receipt.channel && r.deliveryId === receipt.deliveryId);
  if (!prior) return [...receipts, receipt];
  const status =
    prior.status === 'delivered' || receipt.status === 'delivered'
      ? 'delivered'
      : prior.status === 'failed' || receipt.status === 'failed'
        ? 'failed'
        : 'accepted';
  return receipts.map((r) => (r === prior ? { ...r, status } : r));
}

/**
 * The offer to refuse reminders was claimed for the channel the turn was recorded on: every write that
 * moves the turn to another channel, whoever makes it (the send itself or a signed receipt that beat
 * it), takes the offer off the words and lines in the same statement, since what went there was the
 * words without it (`Plan.offer`).
 */
const offerLeaves = (turn: typeof turns.$inferSelect, channel: string) =>
  channel !== turn.channel ? (withoutReminderOffer(turn) ?? {}) : {};

/**
 * A reply's bubble receipts once its sending stopped short. The bubbles are handed over in order and
 * each one taken fills the first `pending:` slot, so the first still pending is the one the last
 * attempt was for: it stays on its way when that hand-off got no answer (its receipt may yet come, and
 * what it carried is neither counted nor sent again), and every other pending bubble failed.
 */
function stoppedBubbles(receipts: Receipt[], attempts: SendAttempt[]): Receipt[] {
  const last = attempts.at(-1);
  let open = last?.unknown === true && last.channel === 'whatsapp';
  return receipts.map((r) => {
    if (!r.deliveryId.startsWith('pending:')) return r;
    if (open) {
      open = false;
      return r;
    }
    return { ...r, status: 'failed' as const };
  });
}

async function unknownSend(
  scope: BusinessScope,
  turn: typeof turns.$inferSelect,
  channel: MessageChannel,
  reason: 'provider_outcome_unknown' | 'pending_aged',
  by: Actor,
  at: Date,
  receipts: Receipt[] = receiptsOf(turn),
) {
  await scope.tx
    .update(turns)
    .set({
      status: 'unknown',
      sendPendingAt: null,
      channel,
      ...offerLeaves(turn, channel),
      deliveryId: null,
      deliveryReceipts: receipts,
    })
    .where(and(eq(turns.businessId, scope.businessId), eq(turns.id, turn.id)));
  await appendEvent(scope, {
    type: 'turn.send_unknown',
    actor: by,
    subjectId: turn.id,
    payload: { channel, reason },
    idempotencyKey: `turn.send_unknown:${turn.id}:${channel}`,
    occurredAt: at,
    channel,
    ...(turn.jobId ? { jobId: turn.jobId } : {}),
  });
  // The receipt usually follows: Ben's card waits for it, and is raised only if the outcome is still
  // unknown then (the founder's decision of 18 Nov 2026, revisiting ruling 170).
  await enqueueJob(
    scope,
    {
      type: 'desk.delivery_unknown_due',
      payload: { turnId: turn.id },
      dedupeKey: `desk.delivery_unknown_due:${turn.id}`,
      runAt: new Date(at.getTime() + DELIVERY_UNKNOWN_WAIT_MS),
    },
    at,
  );
}

/** How long a send of unknown outcome waits for its delivery receipt before it is Ben's. */
export const DELIVERY_UNKNOWN_WAIT_MS = 30 * 60 * 1000;

/** The source a delivery-unknown recovery card is raised under, and so its key. */
const deliveryUnknownSource = (turnId: string) => `delivery:${turnId}`;
/** The key of Ben's card for a send of unknown outcome (`raiseCommunicationRecovery`'s, in @handy-os/desk). */
export const deliveryUnknownCardKey = (turnId: string) =>
  `held:communication:delivery_unknown:${deliveryUnknownSource(turnId)}`;

/**
 * A send of unknown outcome whose wait is over: Ben's recovery card, unless a receipt settled it
 * (delivered, or failed and carded as unsent) in the meantime. A delivery receipt that arrives after
 * the card closes it (`noteReport`): the receipt is the answer he was asked to find.
 */
export async function deliveryUnknownDue(
  scope: BusinessScope,
  turnId: string,
  by: Actor,
  at: Date,
): Promise<'raised' | 'settled'> {
  const [turn] = await scope.tx
    .select()
    .from(turns)
    .where(and(eq(turns.businessId, scope.businessId), eq(turns.id, turnId)));
  if (!turn || turn.status !== 'unknown') return 'settled';
  await raiseCommunicationRecovery(scope, {
    conversationId: turn.conversationId,
    jobId: turn.jobId,
    sourceId: deliveryUnknownSource(turn.id),
    failureKind: 'delivery_unknown',
    turnId: turn.id,
    by,
    at,
  });
  return 'raised';
}

/** Five minutes exceeds the adapters' 15-second timeout. Age is uncertainty, never failure. */
export const PENDING_SEND_MAX_AGE_MS = 5 * 60 * 1000;

/** Bounded reconciliation on the existing worker pass; no provider IO and no resend. */
export async function reconcilePendingSends(
  db: Database,
  context: BusinessContext,
  now: Date,
): Promise<number> {
  return withBusiness(db, context, async (scope) => {
    const pending = await scope.tx
      .select()
      .from(turns)
      .where(
        and(
          eq(turns.businessId, scope.businessId),
          eq(turns.direction, 'outbound'),
          eq(turns.status, 'pending'),
          inArray(turns.channel, ['whatsapp', 'sms', 'email']),
          lte(
            sql<Date>`coalesce(${turns.sendPendingAt}, ${turns.occurredAt})`,
            new Date(now.getTime() - PENDING_SEND_MAX_AGE_MS),
          ),
        ),
      )
      .orderBy(asc(turns.occurredAt), asc(turns.id))
      .limit(50)
      .for('update', { skipLocked: true });
    for (const turn of pending)
      await unknownSend(scope, turn, turn.channel as MessageChannel, 'pending_aged', systemGate, now);
    return pending.length;
  });
}

async function settle(
  scope: BusinessScope,
  plan: Plan,
  delivery: Delivery,
  now = new Date(),
): Promise<SendResult> {
  const about = {
    partyId: plan.partyId,
    ...(plan.jobId ? { jobId: plan.jobId } : {}),
    ...(plan.runId ? { runId: plan.runId } : {}),
  };
  const failure = delivery.whatsappFailure ? { whatsappFailure: delivery.whatsappFailure } : {};
  const mine = and(eq(turns.businessId, scope.businessId), eq(turns.id, plan.turnId));
  const [turn] = await scope.tx.select().from(turns).where(mine).for('update');
  if (!turn) throw new Error('send intent missing at settlement');
  // A signed callback may beat this transaction. Never regress its terminal evidence.
  if (
    turn.channel !== plan.channel ||
    (!plan.bursts && (turn.status === 'delivered' || turn.status === 'failed')) ||
    (turn.status === 'unknown' &&
      !delivery.sent &&
      delivery.attempts.at(-1)?.channel === turn.channel &&
      delivery.attempts.some((a) => a.unknown)) ||
    (!plan.bursts &&
      turn.status === 'sent' &&
      ((delivery.sent?.channel === turn.channel && delivery.sent.deliveryId === turn.deliveryId) ||
        (!delivery.sent && delivery.attempts.some((a) => a.unknown))))
  ) {
    const recorded = await recordedSend(scope, turn.id);
    if (!recorded.idempotencyKey) throw new Error('send intent missing its stable key');
    return (await sendResultOf(scope, recorded.idempotencyKey))!;
  }
  if (!delivery.sent) {
    const channel = delivery.attempts.at(-1)?.channel ?? plan.channel;
    const receipts = plan.bursts ? stoppedBubbles(receiptsOf(turn), delivery.attempts) : receiptsOf(turn);
    if (delivery.attempts.some((a) => a.unknown)) {
      await unknownSend(scope, turn, channel, 'provider_outcome_unknown', plan.approver, now, receipts);
      return { outcome: 'unknown', turnId: plan.turnId, attempts: delivery.attempts };
    }
    await scope.tx
      .update(turns)
      .set({
        status: 'failed',
        sendPendingAt: null,
        channel,
        ...offerLeaves(turn, channel),
        deliveryReceipts: receipts,
      })
      .where(mine);
    await appendEvent(scope, {
      type: 'turn.send_failed',
      actor: plan.approver,
      subjectId: plan.turnId,
      payload: { channel, ...failure, providerCodes: codesOf(delivery.attempts) },
      idempotencyKey: `turn.send_failed:${plan.turnId}:${delivery.attempts.length}`,
      channel,
      ...about,
    });
    if (plan.superseded) {
      const recorded = await recordedSend(scope, plan.turnId);
      if (!recorded.idempotencyKey) throw new Error('superseded intent has no send key');
      await appendEvent(scope, {
        type: 'send.refused',
        actor: plan.approver,
        subjectId: plan.partyId,
        payload: { sender: plan.sender, reason: 'superseded' },
        idempotencyKey: refusedKey(recorded.idempotencyKey),
        ...about,
      });
      return {
        outcome: 'refused',
        reason: 'superseded',
        detail: 'new customer input superseded this reply',
        ...supersededAttempts(plan.turnId, {
          channel,
          providerCodes: codesOf(delivery.attempts),
          ...failure,
        }),
      };
    }
    // A staff message that took the chat and did not go leaves it as it was: the desk tells them nothing
    // was sent, so the AI must not stay muted.
    if (plan.sender === 'desk.human_reply')
      await staffSendFailed(scope, { conversationId: plan.conversationId, turnId: plan.turnId, at: now });
    await noteUndelivered(scope, {
      jobId: plan.jobId,
      conversationId: plan.conversationId,
      sender: plan.sender,
      turnId: plan.turnId,
      refusal: delivery.attempts.some((a) => a.notMobile) ? 'sms_not_mobile' : delivery.whatsappFailure,
      by: plan.approver,
    });
    return { outcome: 'failed', turnId: plan.turnId, ...failure, attempts: delivery.attempts };
  }
  const { channel, deliveryId } = delivery.sent;
  // The reply went in part: a person finishes it.
  if (delivery.burstFailed)
    await noteUndelivered(scope, {
      jobId: plan.jobId,
      conversationId: plan.conversationId,
      sender: plan.sender,
      turnId: plan.turnId,
      by: plan.approver,
    });
  const movedFrom = plan.channel === 'whatsapp' && channel !== 'whatsapp';
  const fellBack = movedFrom && channel === 'sms';
  const offerWent = !!plan.offer && channel === plan.channel;
  const deliveryReceipts = mergeReceipt(receiptsOf(turn), { channel, deliveryId, status: 'accepted' });
  const incomplete =
    delivery.burstFailed ||
    (channel === 'whatsapp' && deliveryReceipts.some((r) => r.bubble !== undefined && r.status === 'failed'));
  await scope.tx
    .update(turns)
    .set({
      status: incomplete
        ? 'failed'
        : deliveryReceipts.filter((r) => r.channel === channel).every((r) => r.status === 'delivered')
          ? 'delivered'
          : 'sent',
      sendPendingAt: null,
      channel,
      deliveryId,
      ...(channel === 'email' && plan.emailInstead ? { subject: plan.emailInstead.subject } : {}),
      ...offerLeaves(turn, channel),
      deliveryReceipts: delivery.burstFailed
        ? stoppedBubbles(deliveryReceipts, delivery.attempts)
        : deliveryReceipts,
    })
    .where(mine);
  await appendEvent(scope, {
    type: 'turn.sent',
    actor: plan.approver,
    subjectId: plan.turnId,
    payload: {
      channel,
      ...(movedFrom ? { fellBackFrom: 'whatsapp' as const } : {}),
      ...failure,
      providerCodes: codesOf(delivery.attempts),
    },
    idempotencyKey: `turn.sent:${plan.turnId}:${deliveryId}${plan.bursts ? ':settled' : ''}`,
    channel,
    ...about,
  });
  if (incomplete) return { outcome: 'failed', turnId: plan.turnId, ...failure, attempts: delivery.attempts };
  return {
    outcome: 'sent',
    turnId: plan.turnId,
    channel,
    deliveryId,
    fellBack,
    ...failure,
    attempts: delivery.attempts,
    ...(offerWent ? { offer: REMINDER_OFFER_LINE } : {}),
  };
}

// ---------------------------------------------------------------- what the provider said later

export interface DeliveryReport {
  /** The provider's id for the message, as the gate recorded it on the turn. */
  deliveryId: string;
  status: 'accepted' | 'delivered' | 'failed';
  /** Only supplied by a verified provider callback; the signed URL identifies this intent/attempt. */
  correlation?: { turnId: string; channel: MessageChannel };
  /** The provider's error code on a failure. */
  code?: number | null;
}

export type DeliveryOutcome =
  /** No matching receipt or verified business-scoped intent. */
  | { outcome: 'unknown' }
  /** Nothing to do: the turn had already moved on. */
  | { outcome: 'unchanged'; turnId: string; idempotencyKey?: string | null }
  | { outcome: 'delivered'; turnId: string }
  | { outcome: 'accepted'; turnId: string }
  | { outcome: 'uncertain'; turnId: string }
  /** Failed for good. `idempotencyKey` is the send's own, from its record, for whoever must know. */
  | {
      outcome: 'failed';
      turnId: string;
      whatsappFailure?: WhatsAppFailure;
      idempotencyKey: string | null;
    }
  /** The WhatsApp failed after it was accepted, and SMS or email carried the same words. */
  | { outcome: 'fell_back'; turnId: string; deliveryId: string; whatsappFailure: WhatsAppFailure };

const systemGate: Actor = 'system:outbound_gate';

/**
 * What a provider reported about a message after accepting it. A delivery is recorded. A failure is
 * recorded, and a WhatsApp that failed because the recipient is not on WhatsApp (or, for a sender
 * whose row says so, for any reason) is sent again as SMS with the same words, or where those words
 * are the desk's and may not go by text, by email: this is where that failure usually surfaces,
 * after a 200.
 *
 * It is part of the gate because it can send. The SMS or email goes only if the first send's own rules still
 * hold: the opt-out ledger is asked again, under the purpose the turn left with.
 */
export async function deliveryReported(
  db: Database,
  context: BusinessContext,
  report: DeliveryReport,
  deps: GateDeps,
): Promise<DeliveryOutcome> {
  const step = await withBusiness(db, context, (scope) =>
    noteReport(scope, report, (deps.now ?? (() => new Date()))()),
  );
  if (!('plan' in step)) return step;
  const { plan, whatsappFailure, recorded } = step;
  const delivery = await guardedDelivery(db, context, plan, deps.providers, deps.now ?? (() => new Date()));
  const whatsapp: SendAttempt = { channel: 'whatsapp', ok: false, code: report.code ?? null };
  const result = await withBusiness(db, context, (scope) =>
    settle(
      scope,
      plan,
      { ...delivery, attempts: [whatsapp, ...delivery.attempts], whatsappFailure },
      deps.now?.(),
    ),
  );
  if (result.outcome === 'unknown' || result.outcome === 'pending')
    return { outcome: 'uncertain', turnId: plan.turnId };
  return result.outcome === 'sent'
    ? { outcome: 'fell_back', turnId: plan.turnId, deliveryId: result.deliveryId!, whatsappFailure }
    : { outcome: 'failed', turnId: plan.turnId, whatsappFailure, idempotencyKey: recorded.idempotencyKey };
}

/**
 * The status of every recorded send with one of these idempotency keys: how a caller that sent one
 * notice on several channels classifies the obligation. Retained actual delivery takes precedence
 * over current-attempt state; acceptance and uncertainty do not prove customer receipt.
 */
export async function sendStatuses(scope: BusinessScope, keys: readonly string[]): Promise<TurnStatus[]> {
  return [...(await sendStatusesByKey(scope, keys)).values()];
}

export async function sendStatusesByKey(
  scope: BusinessScope,
  keys: readonly string[],
): Promise<Map<string, TurnStatus>> {
  return new Map([...(await sendTurnsByKey(scope, keys))].map(([key, send]) => [key, send.status]));
}

/** `sendStatusesByKey` with the message each key was recorded on, when, and the provider's id for it. */
export async function sendTurnsByKey(
  scope: BusinessScope,
  keys: readonly string[],
): Promise<Map<string, { turnId: string; at: Date; status: TurnStatus; deliveryId: string | null }>> {
  if (keys.length === 0) return new Map();
  const rows = await scope.tx
    .select({
      key: events.idempotencyKey,
      turnId: turns.id,
      at: turns.occurredAt,
      status: turns.status,
      deliveryId: turns.deliveryId,
      receipts: turns.deliveryReceipts,
    })
    .from(events)
    .innerJoin(turns, and(eq(turns.businessId, events.businessId), eq(turns.id, events.subjectId)))
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.type, 'turn.recorded'),
        inArray(
          events.idempotencyKey,
          keys.map((key) => recordedKey(key.trim())),
        ),
      ),
    );
  return new Map(
    rows.map((row) => [
      row.key.slice(recordedKey('').length),
      {
        turnId: row.turnId,
        at: row.at,
        status: sendStatusOf(row.status, row.receipts),
        deliveryId: row.deliveryId,
      },
    ]),
  );
}

/** A send that arrived on an earlier attempt is delivered, whatever became of the attempt after it. */
function sendStatusOf(status: TurnStatus, receipts: readonly Receipt[]): TurnStatus {
  if (receipts.some((receipt) => receipt.bubble !== undefined)) return status;
  return receipts.some((receipt) => receipt.status === 'delivered') ? 'delivered' : status;
}

/** Why an outbound turn cannot be read as having gone; undefined when it went. */
export function undeliveredOf(
  status: TurnStatus,
  receipts: readonly Receipt[],
): ThreadUndelivered | undefined {
  const reached = sendStatusOf(status, receipts);
  if (reached === 'pending') return 'sending';
  if (reached === 'unknown') return 'unconfirmed';
  if (reached !== 'failed') return undefined;
  // One failed bubble fails the turn. A `pending:` bubble was never taken by the provider.
  const went = receipts.some(
    (receipt) =>
      receipt.bubble !== undefined &&
      receipt.status !== 'failed' &&
      !receipt.deliveryId.startsWith('pending:'),
  );
  return went ? 'part' : 'failed';
}

interface RecordedSend {
  inboundSequence?: number;
  seq?: number;
  scopeVersion?: number;
  quoteVersionId?: string;
  postCallFollowup?: boolean;
  firstQuoteCheckIn?: boolean;
  quoteReminder?: QuoteReminder;
  mediaReplyRequired?: boolean;
  datePicker?: boolean;
  unansweredSince?: string;
  sender: string | null;
  idempotencyKey: string | null;
}

/** The sender and idempotency key a turn left under, from its own record. */
async function recordedSend(scope: BusinessScope, turnId: string): Promise<RecordedSend> {
  const [recorded] = await scope.tx
    .select({ payload: events.payload, key: events.idempotencyKey, seq: events.seq })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.subjectTable, 'turns'),
        eq(events.subjectId, turnId),
        eq(events.type, 'turn.recorded'),
      ),
    );
  const payload = recorded?.payload as
    { sender?: string; scopeVersion?: number; quoteVersionId?: string } | undefined;
  const sender = payload?.sender;
  const prefix = recordedKey('');
  return {
    seq: recorded?.seq,
    inboundSequence: (recorded?.payload as { inboundSequence?: number } | undefined)?.inboundSequence,
    scopeVersion: payload?.scopeVersion,
    quoteVersionId: payload?.quoteVersionId,
    postCallFollowup: (recorded?.payload as { postCallFollowup?: boolean } | undefined)?.postCallFollowup,
    firstQuoteCheckIn: (recorded?.payload as { firstQuoteCheckIn?: boolean } | undefined)?.firstQuoteCheckIn,
    quoteReminder: (recorded?.payload as { quoteReminder?: QuoteReminder } | undefined)?.quoteReminder,
    mediaReplyRequired: (recorded?.payload as { mediaReplyRequired?: boolean } | undefined)
      ?.mediaReplyRequired,
    datePicker: (recorded?.payload as { datePicker?: boolean } | undefined)?.datePicker,
    unansweredSince: (recorded?.payload as { unansweredSince?: string } | undefined)?.unansweredSince,
    sender: sender ?? null,
    idempotencyKey: recorded?.key.startsWith(prefix) ? recorded.key.slice(prefix.length) : null,
  };
}

/**
 * A receipt for the part of a reply that carried the offer: its last WhatsApp bubble, or the one text
 * or email, on the channel the offer was claimed for. A delivery goes on the record once and stays
 * (`reminder.offer_delivered`): what arrived keeps counting, and keeps the offer from going again there,
 * whatever befalls the rest of the reply. A failure is recorded the same way (`reminder.offer_failed`)
 * when it comes after the rest of the reply moved to another channel, whose receipts the turn follows
 * instead. False when the receipt is not the offer's.
 */
async function offerReported(
  scope: BusinessScope,
  turnId: string,
  receipts: Receipt[],
  channel: MessageChannel,
  deliveryId: string,
  status: 'delivered' | 'failed',
): Promise<boolean> {
  const [claim] = await scope.tx
    .select({ payload: events.payload, partyId: events.partyId })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.type, 'reminder.offered'),
        eq(events.subjectId, turnId),
      ),
    );
  const offered = claim?.payload as EventPayload<'reminder.offered'> | undefined;
  if (!offered || offered.channel !== channel) return false;
  const bubbles = receipts.filter((r) => r.channel === channel && r.bubble !== undefined);
  const last = bubbles.reduce<Receipt | undefined>(
    (latest, r) => (latest === undefined || r.bubble! > latest.bubble! ? r : latest),
    undefined,
  );
  if (last && last.deliveryId !== deliveryId) return false;
  const type = status === 'delivered' ? 'reminder.offer_delivered' : 'reminder.offer_failed';
  const idempotencyKey = `${type}:${turnId}:${deliveryId}`;
  const [already] = await scope.tx
    .select({ id: events.id })
    .from(events)
    .where(and(eq(events.businessId, scope.businessId), eq(events.idempotencyKey, idempotencyKey)));
  if (already) return true;
  await appendEvent(scope, {
    type,
    actor: systemGate,
    subjectId: turnId,
    payload: { identifierId: offered.identifierId, channel, revision: offered.revision, deliveryId },
    idempotencyKey,
    ...(claim!.partyId ? { partyId: claim!.partyId } : {}),
    channel,
  });
  return true;
}

async function noteReport(
  scope: BusinessScope,
  report: DeliveryReport,
  now: Date,
): Promise<DeliveryOutcome | { plan: Plan; whatsappFailure: WhatsAppFailure; recorded: RecordedSend }> {
  const correlation = report.correlation;
  if (correlation && !isUuid(correlation.turnId)) return { outcome: 'unknown' };
  const [turn] = await scope.tx
    .select()
    .from(turns)
    .where(
      and(
        eq(turns.businessId, scope.businessId),
        eq(turns.direction, 'outbound'),
        inArray(turns.channel, ['whatsapp', 'sms', 'email']),
        correlation
          ? eq(turns.id, correlation.turnId)
          : or(
              eq(turns.deliveryId, report.deliveryId),
              sql<boolean>`${turns.deliveryReceipts} @> ${JSON.stringify([{ deliveryId: report.deliveryId }])}::jsonb`,
            ),
      ),
    )
    .for('update');
  if (!turn) return { outcome: 'unknown' };
  let receipts = receiptsOf(turn);
  let prior = receipts.find((r) => r.deliveryId === report.deliveryId);
  const multipart =
    receipts.some((r) => r.bubble !== undefined) &&
    (correlation?.channel ?? prior?.channel ?? turn.channel) === 'whatsapp';
  if (!prior && correlation && multipart) {
    const slot = receipts.find((r) => r.deliveryId.startsWith('pending:'));
    if (!slot) return { outcome: 'unknown' };
    receipts = receipts.map((r) => (r === slot ? { ...r, deliveryId: report.deliveryId } : r));
    prior = receipts.find((r) => r.deliveryId === report.deliveryId);
  }
  const channel = correlation?.channel ?? prior?.channel ?? (turn.channel as MessageChannel);
  if (prior && prior.channel !== channel) return { outcome: 'unknown' };
  // A late delivery receipt is evidence even after an earlier failure. Retain it for the original
  // attempt without settling the SMS that replaced it; the earlier failure remains on the event record.
  const correctedFailure = prior?.status === 'failed' && report.status === 'delivered';
  if (correctedFailure && prior && prior.channel !== turn.channel) {
    await scope.tx
      .update(turns)
      .set({
        deliveryReceipts: mergeReceipt(receipts, {
          channel,
          deliveryId: report.deliveryId,
          status: 'delivered',
        }),
      })
      .where(and(eq(turns.businessId, scope.businessId), eq(turns.id, turn.id)));
    await appendEvent(scope, {
      type: 'turn.delivery_receipt_reconciled',
      actor: systemGate,
      subjectId: turn.id,
      payload: { channel, deliveryId: report.deliveryId, status: 'delivered' },
      idempotencyKey: `turn.delivery_receipt_reconciled:${turn.id}:${channel}:${report.deliveryId}`,
      channel,
      occurredAt: now,
    });
    await offerReported(scope, turn.id, receipts, channel, report.deliveryId, 'delivered');
    await noticeReachedHandyman(scope, turn, systemGate, now);
    return { outcome: 'unchanged', turnId: turn.id };
  }
  if (prior?.status === 'failed' && report.status === 'failed') {
    const recorded = await recordedSend(scope, turn.id);
    return { outcome: 'unchanged', turnId: turn.id, idempotencyKey: recorded.idempotencyKey };
  }
  if (prior && (prior.status === 'delivered' || (prior.status === 'failed' && !correctedFailure)))
    return { outcome: 'unchanged', turnId: turn.id };
  if (
    !multipart &&
    (turn.status === 'delivered' || (turn.status === 'failed' && report.status !== 'delivered'))
  )
    return { outcome: 'unchanged', turnId: turn.id };
  if (!multipart && receipts.some((r) => r.channel === channel && r.deliveryId !== report.deliveryId))
    return { outcome: 'unknown' };
  // The offer's own bubble answers after the rest of the reply moved on: its word still decides
  // whether the offer counts or may go again there, and changes nothing else on the turn.
  if (
    prior &&
    channel !== turn.channel &&
    report.status !== 'accepted' &&
    (await offerReported(scope, turn.id, receipts, channel, report.deliveryId, report.status))
  )
    return { outcome: 'unchanged', turnId: turn.id };
  if (
    channel !== turn.channel &&
    !(
      correlation &&
      channel === 'sms' &&
      turn.channel === 'whatsapp' &&
      (turn.status === 'pending' || turn.status === 'unknown')
    )
  )
    return { outcome: 'unknown' };
  // Without the signed intent, only a receipt already on the record can be reconciled.
  if (!correlation && !prior) return { outcome: 'unknown' };
  if (!multipart && report.status === 'accepted' && turn.status === 'sent')
    return { outcome: 'unchanged', turnId: turn.id };
  // A part already on the record as sent (the gate notes each burst part as it goes, and Twilio
  // reports queued, sending and sent, all 'accepted' here) changes nothing: answer it, record nothing.
  if (report.status === 'accepted') {
    const [already] = await scope.tx
      .select({ id: events.id })
      .from(events)
      .where(
        and(
          eq(events.businessId, scope.businessId),
          eq(events.idempotencyKey, `turn.sent:${turn.id}:${report.deliveryId}`),
        ),
      );
    if (already) return { outcome: 'unchanged', turnId: turn.id };
  }
  const mine = and(eq(turns.businessId, scope.businessId), eq(turns.id, turn.id));
  const deliveryReceipts = mergeReceipt(receipts, {
    channel,
    deliveryId: report.deliveryId,
    status: report.status,
  });
  if (report.status === 'delivered' || report.status === 'accepted') {
    await scope.tx
      .update(turns)
      .set({
        status: multipart
          ? deliveryReceipts.some((r) => r.status === 'failed')
            ? 'failed'
            : deliveryReceipts.some((r) => r.deliveryId.startsWith('pending:'))
              ? 'pending'
              : deliveryReceipts.every((r) => r.status === 'delivered')
                ? 'delivered'
                : 'sent'
          : report.status === 'delivered'
            ? 'delivered'
            : 'sent',
        sendPendingAt:
          multipart && deliveryReceipts.some((r) => r.deliveryId.startsWith('pending:'))
            ? turn.sendPendingAt
            : null,
        channel,
        ...offerLeaves(turn, channel),
        deliveryId: multipart && prior?.bubble !== 0 ? turn.deliveryId : report.deliveryId,
        deliveryReceipts,
      })
      .where(mine);
    if (report.status === 'delivered')
      await offerReported(scope, turn.id, deliveryReceipts, channel, report.deliveryId, 'delivered');
    if (
      report.status === 'delivered' &&
      (!multipart || deliveryReceipts.every((r) => r.status === 'delivered'))
    ) {
      await appendEvent(scope, {
        type: 'turn.delivered',
        actor: systemGate,
        subjectId: turn.id,
        payload: { channel },
        idempotencyKey: `turn.delivered:${turn.id}:${report.deliveryId}`,
        channel,
      });
      // A late receipt answers the card Ben was given for this send's unknown outcome: it is closed
      // with the receipt, in this transaction (the founder's instruction of 23 Nov 2026). No card, no change.
      await resolveException(scope, {
        key: deliveryUnknownCardKey(turn.id),
        resolution: 'cleared',
        by: systemGate,
        at: now,
      });
      // And the card for this very message reported failed: the provider now says it reached them.
      await resolveException(scope, {
        key: exceptionKey.messageUnsent(turn.id),
        resolution: 'cleared',
        by: systemGate,
        at: now,
      });
      await noticeReachedHandyman(scope, turn, systemGate, now);
    } else if (report.status === 'delivered') {
      await appendEvent(scope, {
        type: 'turn.delivery_receipt_reconciled',
        actor: systemGate,
        subjectId: turn.id,
        payload: { channel, deliveryId: report.deliveryId, status: 'delivered' },
        idempotencyKey: `turn.delivery_receipt_reconciled:${turn.id}:${channel}:${report.deliveryId}`,
        channel,
      });
    } else {
      await appendEvent(scope, {
        type: 'turn.sent',
        actor: systemGate,
        subjectId: turn.id,
        payload: { channel, providerCodes: [] },
        idempotencyKey: `turn.sent:${turn.id}:${report.deliveryId}`,
        channel,
      });
    }
    return {
      outcome:
        multipart && !deliveryReceipts.every((r) => r.status === 'delivered') ? 'accepted' : report.status,
      turnId: turn.id,
    };
  }

  const whatsappFailure = channel === 'whatsapp' ? whatsappFailureOf(report.code ?? null) : undefined;
  const recorded = await recordedSend(scope, turn.id);
  // Only the normal accepted-send callback can launch policy fallback. Recovered uncertainty is
  // settled as evidence and owned for review; it never initiates a new external attempt.
  const plan =
    whatsappFailure &&
    (!multipart || prior?.bubble === 0) &&
    turn.status === 'sent' &&
    turn.deliveryId === report.deliveryId
      ? await fallbackPlan(scope, turn, whatsappFailure, recorded, now)
      : null;
  await scope.tx
    .update(turns)
    .set({
      status: plan ? 'pending' : 'failed',
      sendPendingAt: plan ? now : null,
      channel: plan ? plan.channel : channel,
      ...(plan?.channel === 'email' ? { subject: plan.subject } : {}),
      ...offerLeaves(turn, plan ? plan.channel : channel),
      deliveryId: plan ? null : report.deliveryId,
      deliveryReceipts,
    })
    .where(mine);
  await appendEvent(scope, {
    type: 'turn.send_failed',
    actor: systemGate,
    subjectId: turn.id,
    payload: {
      channel,
      ...(whatsappFailure ? { whatsappFailure } : {}),
      providerCodes: typeof report.code === 'number' ? [report.code] : [],
    },
    idempotencyKey: `turn.send_failed:${turn.id}:${report.deliveryId}`,
    channel,
  });
  if (plan && whatsappFailure) return { plan, whatsappFailure, recorded };
  // The provider's later word that it failed for good undoes a staff message's take as an immediate failure does.
  if (recorded.sender === 'desk.human_reply')
    await staffSendFailed(scope, { conversationId: turn.conversationId, turnId: turn.id, at: now });
  await noteUndelivered(scope, {
    jobId: turn.jobId,
    conversationId: turn.conversationId,
    sender: recorded.sender,
    turnId: turn.id,
    refusal: whatsappFailure,
    by: systemGate,
  });
  return {
    outcome: 'failed',
    turnId: turn.id,
    ...(whatsappFailure ? { whatsappFailure } : {}),
    idempotencyKey: recorded.idempotencyKey,
  };
}

async function fallbackCurrent(scope: BusinessScope, plan: Plan): Promise<boolean> {
  const recorded = await recordedSend(scope, plan.turnId);
  if (recorded.seq === undefined || !recorded.sender || !recorded.idempotencyKey) return false;
  if (recorded.quoteReminder?.switchKey && !(await switchSetOn(scope, recorded.quoteReminder.switchKey)))
    return false;
  const [job] = plan.jobId
    ? await scope.tx
        .select({
          scopeVersion: jobs.scopeVersion,
          customerPartyId: jobs.customerPartyId,
          tenantPartyId: jobs.tenantPartyId,
        })
        .from(jobs)
        .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, plan.jobId)))
    : [];
  if (
    plan.jobId &&
    (!job || recorded.scopeVersion === undefined || job.scopeVersion !== recorded.scopeVersion)
  )
    return false;
  if (recorded.sender === 'system.quote' && !recorded.quoteVersionId) return false;
  if (recorded.sender === 'system.handyman_notice' && !job) return false;
  if (recorded.quoteVersionId) {
    const [version] = await scope.tx
      .select({
        scopeVersion: schema.quoteVersions.scopeVersion,
        status: schema.quoteVersions.status,
        jobId: schema.quotes.jobId,
      })
      .from(schema.quoteVersions)
      .innerJoin(
        schema.quotes,
        and(
          eq(schema.quotes.businessId, schema.quoteVersions.businessId),
          eq(schema.quotes.id, schema.quoteVersions.quoteId),
        ),
      )
      .where(
        and(
          eq(schema.quoteVersions.businessId, scope.businessId),
          eq(schema.quoteVersions.id, recorded.quoteVersionId),
        ),
      );
    if (
      !job ||
      !version ||
      version.jobId !== plan.jobId ||
      version.scopeVersion !== job.scopeVersion ||
      version.status !==
        (recorded.sender === 'system.quote' ||
        quoteLinkSms(plan.body, recorded.sender, recorded.quoteVersionId)
          ? 'approved'
          : 'draft')
    )
      return false;
  }
  if (recorded.sender === 'system.handyman_notice' && recorded.quoteVersionId) {
    const [lead] = await scope.tx
      .select({ id: schema.assignments.id })
      .from(schema.assignments)
      .where(
        and(
          eq(schema.assignments.businessId, scope.businessId),
          eq(schema.assignments.jobId, plan.jobId!),
          eq(schema.assignments.contractorPartyId, plan.partyId),
          eq(schema.assignments.role, 'lead'),
          isNull(schema.assignments.releasedAt),
        ),
      );
    if (!lead) return false;
  }
  if (isSwitchable(plan.entry) && !(await switchedOn(scope, plan.sender as SenderKey))) return false;
  // A tenant's visit message does not wait on their landlord: the landlord is no party to it.
  const people = [
    ...new Set([plan.partyId, ...(job && job.tenantPartyId !== plan.partyId ? [job.customerPartyId] : [])]),
  ];
  const conversations: string[] = [];
  for (const person of people) {
    const contact = await conversationOf(scope, person);
    if (contact) conversations.push(contact.conversationId);
    if (contact?.control === 'human' && plan.entry.kind !== 'person' && !plan.entry.passesPersonControl)
      return false;
    if (
      await optOutBarring(
        scope,
        person,
        plan.entry.purpose,
        optOutPolicy(plan.entry, recorded.firstQuoteCheckIn),
      )
    )
      return false;
  }
  const [newer] = await scope.tx
    .select({ id: events.id })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        gt(events.seq, recorded.seq),
        or(
          and(
            sql<boolean>`${plan.entry.kind !== 'person' && !plan.entry.passesDoNotContact}`,
            inArray(events.partyId, people),
            eq(events.type, 'turn.recorded'),
            sql<boolean>`${events.payload}->>'direction' = 'inbound'`,
          ),
          and(
            sql<boolean>`${!plan.entry.passesPersonControl}`,
            inArray(events.subjectId, conversations),
            eq(events.type, 'conversation.control_changed'),
          ),
        ),
      ),
    )
    .limit(1);
  return !newer;
}

/**
 * Whether the business switch a quote reminder goes under is set on: only once set true, as the
 * owner's reader (`loadSecondFollowUpEnabled`, @handy-os/quoting) reads it. That package imports this
 * one, so the gate reads the setting's row itself; the follow-up job reads it through its owner before
 * the first send, and this read holds a text or an email that carries the reminder later to it too.
 */
async function switchSetOn(
  scope: BusinessScope,
  key: NonNullable<QuoteReminder['switchKey']>,
): Promise<boolean> {
  const [row] = await scope.tx
    .select({ value: settings.value })
    .from(settings)
    .where(and(eq(settings.businessId, scope.businessId), eq(settings.key, key)));
  return row?.value === true;
}

/** The SMS or email that may carry a failed WhatsApp turn's words, or null when neither may go. */
async function fallbackPlan(
  scope: BusinessScope,
  turn: typeof turns.$inferSelect,
  whatsappFailure: WhatsAppFailure,
  recorded: RecordedSend,
  now: Date,
): Promise<Plan | null> {
  const { sender } = recorded;
  const entry = senderEntry(sender ?? '');
  // The offer on the words was claimed for WhatsApp at this number: a text or an email goes without it.
  const words = withoutReminderOffer(turn)?.body ?? turn.body;
  if (!entry || (!entry.smsWhenWhatsAppFails && !isLandlordNotice(words) && !fallsBackToSms(whatsappFailure)))
    return null;
  if (!turn.partyIdentifierId || !turn.approver || !words.trim()) return null;
  // The number, its revision and what is judged at it come from one read: the hand-off then sends to
  // that number only while the record is still at that revision (`contactMayDeliver`).
  const to = await addressAt(scope, turn.partyIdentifierId);
  const masked =
    sender === 'contractor.message' && turn.jobId
      ? ((await maskedSessionForJob(scope, turn.jobId, now))?.poolNumber ?? null)
      : null;
  const sms = await senderIdentityFor(scope, 'sms');
  if (!to) return null;
  const text =
    !recorded.mediaReplyRequired &&
    (sender !== 'contractor.message' || !!masked) &&
    (!!sms || !!masked) &&
    (!!masked ||
      (await approvedSms(
        scope,
        words,
        sender as SenderKey,
        turn.conversationId ?? undefined,
        recorded.quoteVersionId,
      ))) &&
    (!!masked || systemSms(sender as SenderKey) || (await hasInboundSms(scope, turn.partyIdentifierId))) &&
    (!!entry.smsWhenWhatsAppFails ||
      isLandlordNotice(words) ||
      (await notOnWhatsApp(scope, turn.partyIdentifierId, turn.id))) &&
    (!recorded.quoteReminder ||
      (await reminderOptOutOffered(
        scope,
        to.partyId,
        { channel: 'sms', identifierId: turn.partyIdentifierId, revision: to.revision },
        recorded.quoteReminder.quoteVersionId,
      )));
  const standIn =
    whatsappFailure === 'not_on_whatsapp'
      ? await emailStandIn(
          scope,
          sender ?? '',
          to.partyId,
          (await conversationOf(scope, to.partyId))?.emailThread ?? null,
        )
      : null;
  const mailbox = standIn && (await addressAt(scope, standIn.identifierId));
  const letter =
    standIn &&
    mailbox &&
    (!recorded.quoteReminder ||
      (await reminderOptOutOffered(
        scope,
        to.partyId,
        { channel: 'email', identifierId: standIn.identifierId, revision: mailbox.revision },
        recorded.quoteReminder.quoteVersionId,
      )))
      ? { ...standIn, to: mailbox.value }
      : null;
  if (!text && !letter) return null;
  // The purpose the turn left with, from its own record: an opt-out since then still bars either.
  if (isSwitchable(entry) && !(await switchedOn(scope, sender as SenderKey))) return null;
  if (entry.kind !== 'person' && (await conversationOf(scope, to.partyId))?.control === 'human') return null;
  if (await optOutBarring(scope, to.partyId, entry.purpose, optOutPolicy(entry, recorded.firstQuoteCheckIn)))
    return null;
  const plan: Plan = {
    fallback: true,
    businessId: scope.businessId,
    turnId: turn.id,
    partyId: to.partyId,
    ...(text
      ? {
          channel: 'sms' as const,
          to: to.value,
          body: words,
          subject: null,
          from: { sms: masked ?? sms!.address },
          emailThread: null,
        }
      : {
          channel: 'email' as const,
          to: letter!.to,
          body: letterOf(words),
          subject: letter!.subject,
          from: { email: letter!.from },
          emailThread: letter!.thread,
        }),
    ...(letter ? { emailInstead: letter } : {}),
    ...(recorded.quoteReminder
      ? {
          addressOf: text
            ? { identifierId: turn.partyIdentifierId, revision: to.revision }
            : { identifierId: letter!.identifierId, revision: mailbox!.revision },
        }
      : {}),
    template: null,
    postCallFollowup: false,
    smsFallbackAllowed: true,
    entry,
    sender: sender ?? '',
    jobId: turn.jobId,
    conversationId: turn.conversationId,
    runId: turn.runId,
    approver: turn.approver as Actor,
    datePicker: recorded.datePicker,
    unansweredSince: recorded.unansweredSince,
    inboundSequence: recorded.inboundSequence,
  };
  return (await fallbackCurrent(scope, plan)) ? plan : null;
}

export async function leadOwnsQuote(scope: BusinessScope, jobId: string): Promise<boolean> {
  const versions = await scope.tx
    .select({ id: schema.quoteVersions.id, stage: jobs.stage })
    .from(jobs)
    .innerJoin(
      schema.quotes,
      and(eq(schema.quotes.businessId, jobs.businessId), eq(schema.quotes.jobId, jobs.id)),
    )
    .innerJoin(
      schema.quoteVersions,
      and(
        eq(schema.quoteVersions.businessId, schema.quotes.businessId),
        eq(schema.quoteVersions.quoteId, schema.quotes.id),
      ),
    )
    .where(
      and(
        eq(jobs.businessId, scope.businessId),
        eq(jobs.id, jobId),
        inArray(schema.quoteVersions.status, ['approved', 'superseded']),
        isNotNull(schema.quoteVersions.approvedAt),
        isNotNull(schema.quoteVersions.approvedBy),
      ),
    )
    .orderBy(desc(schema.quoteVersions.versionNo));
  if (!versions[0] || !['enquiry', 'scoping', 'chat_scoping', 'quoted'].includes(versions[0].stage))
    return false;
  for (const version of versions) {
    const statuses = await sendStatuses(scope, quoteLinkSendKeys(version.id));
    if (statuses.some((s) => s === 'sent' || s === 'delivered')) return true;
  }
  return false;
}
