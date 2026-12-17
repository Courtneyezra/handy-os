import { unresolvedJobHolds } from './live-jobs';
import {
  APPROVED_TEMPLATES,
  BEN_MISSED_YOU_TEMPLATE,
  BOOKING_CONFIRMATION_TEMPLATE,
  BOOKING_REMINDER_TEMPLATE,
  EARLY_START_DOOR_TEMPLATE,
  HANDYMAN_INVITATION_TEMPLATE,
  HOME_VISIT_BOOKED_WORDS,
  HOME_VISIT_LATE_NO_FIT_WORDS,
  HOME_VISIT_LATE_WORDS,
  HOME_WISH_DONE_WORDS,
  HOME_WISH_PLANNED_WORDS,
  HOME_VISIT_NOTICE_WORDS,
  HOME_VISIT_OFF_WORDS,
  HOME_VISIT_REPORT_WORDS,
  JOB_CANCELLED_WORDS,
  LANDLORD_BOOKED_WORDS,
  NIGHT_VISIT_LANDLORD_WORDS,
  NIGHT_VISIT_SAFE_LANDLORD_WORDS,
  NIGHT_VISIT_SAFE_TENANT_WORDS,
  NIGHT_VISIT_TENANT_WORDS,
  LANDLORD_EMERGENCY_WORDS,
  LANDLORD_FINISHED_WORDS,
  LANDLORD_INVITATION_WORDS,
  LANDLORD_LINK_WORDS,
  HOME_PAPER_WORDS,
  LANDLORD_PLAN_WORDS,
  LANDLORD_PLAN_RECAP_WORDS,
  LANDLORD_REMINDER_WORDS,
  LANDLORD_VISIT_WORDS,
  TENANT_BOOKED_WORDS,
  TENANT_PICK_WORDS,
  TENANT_WELCOME_TEMPLATE,
  HANDYMAN_MISSED_CALL_TEMPLATE,
  PROPOSED_TEMPLATES,
  QUOTE_READY_SMS_BODY,
  VIDEO_REQUEST_JOB_TEMPLATE,
  POST_CALL_BENS_ASK_TEMPLATE,
  VISIT_RUNNING_LATE_TEMPLATE,
  PREFERENCE_CONFIRMATIONS,
  QUOTE_DAY_OPEN_WORDS,
  QUOTE_NO_DAY_NOTICE_WORDS,
  QUOTE_NO_HANDYMAN_NOTICE_WORDS,
  STOP_LINES,
  QUOTE_FOLLOW_UP_LINES,
  TENANT_DAYS_ASK_LINE,
  inboundHoldingBody,
} from '@handy-os/contracts';
import { schema, type BusinessScope } from '@handy-os/db';
import {
  EMERGENCY_ADVICE,
  SAFETY_LINES,
  emergencyDelivery,
  whichJobLine,
  CALL_IN_CHAT_LINE,
  CALL_LINE_WAIT_LINE,
  CALL_UNCONNECTED_LINE,
  CALL_HOLDING_LINE,
  EMERGENCY_HOLDING_LINE,
  EMERGENCY_UNBRIDGED_LINE,
  quoteFollowUpWords,
} from '@handy-os/desk';
import { addressesOfParty, isUkNonMobile } from '@handy-os/identity';
import { and, desc, eq, inArray } from 'drizzle-orm';
import { DEFAULT_CUSTOMER_MISSED_TEXT, DEFAULT_MISSED_CALL_TEXT } from './call-settings';
import type { SenderKey } from './sender-registry';
import { senderIdentityFor } from './sender-identities';

/** The most characters one filled slot of approved copy may take. */
export const SMS_SLOT_MAX = 120;

/** Whether `body` is `template` with each `{{n}}` slot filled by some short value. */
function renderedFrom(template: string, body: string): boolean {
  const pattern = template
    .split(/\{\{\d+\}\}/)
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join(`[^\\n]{1,${SMS_SLOT_MAX}}`);
  return new RegExp(`^${pattern}$`).test(body);
}

const fixedSms = (sender: SenderKey, pattern: RegExp) => ({
  sender,
  matches: (body: string) => pattern.test(body),
});

/**
 * The fixed line pointing to the business's WhatsApp number (`INBOUND_HOLDING_COPY`). Nothing sends
 * it automatically since the founder's decision of 18 Nov 2026, when the desk began answering SMS and email itself; it stays
 * approved copy any sender may use by SMS once WhatsApp has refused the number.
 */
function whatsappPointer(body: string, address: string): boolean {
  return inboundHoldingBody(address) === body;
}

/** Fixed system copy, with slots only where the existing notice supplies job data. */
export const APPROVED_SMS_TEMPLATES = {
  preference_confirmation: {
    sender: 'system.preference_confirmation',
    matches: (body: string) => Object.values(PREFERENCE_CONFIRMATIONS).some((text) => text === body),
  },
  opt_out_confirmation: {
    sender: 'system.opt_out_confirmation',
    matches: (body: string) => STOP_LINES.includes(body),
  },
  /** A booking's confirmation and its day-before reminder, in the words their WhatsApp templates carry. */
  booking_confirmation: {
    sender: 'system.notification',
    matches: (body: string) => renderedFrom(PROPOSED_TEMPLATES[BOOKING_CONFIRMATION_TEMPLATE]!.body, body),
  },
  booking_reminder: {
    sender: 'system.notification',
    matches: (body: string) => renderedFrom(PROPOSED_TEMPLATES[BOOKING_REMINDER_TEMPLATE]!.body, body),
  },
  /** The ask at the door for the early-start yes, in the words its WhatsApp template carries. */
  early_start_door: {
    sender: 'system.notification',
    matches: (body: string) => renderedFrom(PROPOSED_TEMPLATES[EARLY_START_DOOR_TEMPLATE]!.body, body),
  },
  on_the_way: fixedSms('system.notification', /^.+ is on the way\.$/),
  arrived: fixedSms('system.notification', /^.+ has arrived\.$/),
  finished: fixedSms('system.notification', /^.+ has finished the work\.$/),
  extra_work_link: fixedSms(
    'system.notification',
    /^.+ (?:has found extra work: .+, £[\d,.]+|suggests a change to the agreed work: .+; the price (?:stays the same|goes (?:up|down) by £[\d,.]+))(?:, and the other work has been updated)?; new job total £[\d,.]+\. It waits for you to accept it before he starts\.(?: It does not fit the visit already booked, so only the extra work would be done on [^\n]+\.| There is no free day for it in the next four weeks yet\.)? Accept or decline it here: https?:\/\/\S+$/,
  ),
  extra_work_approved: fixedSms(
    'system.notification',
    /^(?:.+ will do the (?:extra|changed) work \(.+\)(?: on a later visit, [^\n]+\. The visit already booked stays as it is)?|Your change to the agreed work is made: .+)\.$/,
  ),
  extra_visit_reminder: fixedSms(
    'system.notification',
    /^.+ will be back tomorrow, [^\n]+, to do the extra work you accepted\.$/,
  ),
  running_late: {
    sender: 'system.notification',
    matches: (body: string) => renderedFrom(PROPOSED_TEMPLATES[VISIT_RUNNING_LATE_TEMPLATE]!.body, body),
  },
  /** The two things a late handyman's customer is texted when the visit no longer fits his day. */
  running_late_move: fixedSms(
    'system.notification',
    /^.+ is running about .+ late today and your visit no longer fits the rest of the day\. Please choose another day here: https?:\/\/\S+\n\nYour price and your deposit stay the same, and there is no fee\. Your booking stays as it is until you choose\.$/,
  ),
  running_late_no_day: fixedSms(
    'system.notification',
    /^.+ is running about .+ late today and may not be able to fit your visit in\. Handy will be in touch about it\.$/,
  ),
  /** An earlier time a handyman has free, asked of a flexible booking's customer. */
  earlier_time_ask: fixedSms(
    'system.notification',
    /^.+ is free earlier and can do your job on [^\n]+, arriving [^\n]+\. To take that time, say yes here by [\d.]+[ap]m today: https?:\/\/\S+\n\nIf you do not, nothing changes\. Your price stays the same\.$/,
  ),
  /** A job Handy cancelled before its work started, and what the payer is refunded. */
  job_cancelled: {
    sender: 'system.notification',
    matches: (body: string) => Object.values(JOB_CANCELLED_WORDS).some((words) => renderedFrom(words, body)),
  },
  /** A tenant's repair: its booking, the question once it is done, and what its landlord is told. */
  tenant_booked: {
    sender: 'system.notification',
    matches: (body: string) => renderedFrom(TENANT_BOOKED_WORDS, body),
  },
  /** The tenant's link to pick their day, once their landlord has paid and left it to them. */
  tenant_pick_link: {
    sender: 'system.notification',
    matches: (body: string) => renderedFrom(TENANT_PICK_WORDS, body),
  },
  tenant_finished: fixedSms(
    'system.notification',
    /^.+ has finished\. Is everything working properly now\?$/,
  ),
  landlord_visit: {
    sender: 'system.notification',
    matches: (body: string) => renderedFrom(LANDLORD_VISIT_WORDS, body),
  },
  landlord_emergency: {
    sender: 'system.notification',
    matches: (body: string) => renderedFrom(LANDLORD_EMERGENCY_WORDS, body),
  },
  landlord_finished: {
    sender: 'system.notification',
    matches: (body: string) => renderedFrom(LANDLORD_FINISHED_WORDS, body),
  },
  /** The landlord plan: money taken or not, and leaving, must reach a landlord who is not on WhatsApp. */
  landlord_plan: {
    sender: 'system.notification',
    matches: (body: string) =>
      [...Object.values(LANDLORD_PLAN_WORDS), LANDLORD_PLAN_RECAP_WORDS].some((words) =>
        renderedFrom(words, body),
      ),
  },
  /** A paper kept for a plan home runs out, or its rental-database entry needs updating. */
  landlord_paper: {
    sender: 'system.notification',
    matches: (body: string) => Object.values(HOME_PAPER_WORDS).some((words) => renderedFrom(words, body)),
  },
  /** A night make-safe visit: who is coming and when, then that the home is safe. */
  night_visit: {
    sender: 'system.notification',
    matches: (body: string) =>
      [
        NIGHT_VISIT_TENANT_WORDS,
        NIGHT_VISIT_LANDLORD_WORDS,
        NIGHT_VISIT_SAFE_TENANT_WORDS,
        NIGHT_VISIT_SAFE_LANDLORD_WORDS,
      ].some((words) => renderedFrom(words, body)),
  },
  landlord_booked: {
    sender: 'system.notification',
    matches: (body: string) => renderedFrom(LANDLORD_BOOKED_WORDS, body),
  },
  landlord_price_reminder: {
    sender: 'system.quote_followup',
    matches: (body: string) => renderedFrom(LANDLORD_REMINDER_WORDS, body),
  },
  /** A quote link's follow-ups, in their text layout, to a customer whose link went by text. */
  quote_follow_up: {
    sender: 'system.quote_followup',
    matches: (body: string) => quoteFollowUpText(body),
  },
  /**
   * The customer's quote link as a text: the quote-ready templates' own words, each with the link in
   * them. The gate also asks a reason to text (a refused number, or one that has texted us).
   */
  quote_ready: {
    sender: 'system.quote',
    matches: (body: string) =>
      [APPROVED_TEMPLATES.quote_ready_link!.body, QUOTE_READY_SMS_BODY].some((words) =>
        renderedFrom(words, body),
      ),
  },
  extra_work_declined: fixedSms(
    'system.notification',
    /^(?:The extra work was not added|The change to the agreed work was not made)\. Your booking with .+ still stands\.$/,
  ),
  balance_invoice: fixedSms(
    'system.invoice',
    /^Your invoice .+ is ready\. £[\d,.]+ has been paid and £[\d,.]+ is due by .+\. The VAT inside the balance is £[\d,.]+\.(?:\n\nPay here: https?:\/\/\S+)?(?:\n\nYour invoice: https?:\/\/\S+)?$/,
  ),
  balance_reminder: fixedSms(
    'system.invoice_reminder',
    /^(?:Friendly reminder|Due today|Overdue)(?:\. Final notice)?\. Invoice .+: £[\d,.]+ is still outstanding, due by .+\.(?:\n\nPay here: https?:\/\/\S+)?$/,
  ),
  paid_invoice: fixedSms(
    'system.invoice',
    /^Your invoice .+ for £[\d,.]+ is paid\. Thank you\.(?:\n\nYour invoice: https?:\/\/\S+)?$/,
  ),
  missed_call: {
    sender: 'system.call_bridge',
    matches: (body: string) => [DEFAULT_MISSED_CALL_TEXT, DEFAULT_CUSTOMER_MISSED_TEXT].includes(body),
  },
  /**
   * The call-first lines (WP2) as the SMS a failed WhatsApp falls back to when the number is not on
   * WhatsApp: the same rendered copy, from the call bridge, only after the line type reads mobile.
   */
  missed_call_utility: {
    sender: 'system.call_bridge',
    matches: (body: string) =>
      renderedFrom(PROPOSED_TEMPLATES.missed_call_utility_v3!.body, body) ||
      renderedFrom(PROPOSED_TEMPLATES.missed_call_utility_v2!.body, body),
  },
  /** Her call did not reach her handyman: the same rendered copy, when her number is not on WhatsApp. */
  handyman_missed_call: {
    sender: 'system.call_bridge',
    matches: (body: string) => renderedFrom(PROPOSED_TEMPLATES[HANDYMAN_MISSED_CALL_TEMPLATE]!.body, body),
  },
  handyman_invitation: {
    sender: 'system.handyman_invitation',
    matches: (body: string) => renderedFrom(PROPOSED_TEMPLATES[HANDYMAN_INVITATION_TEMPLATE]!.body, body),
  },
  landlord_invitation: {
    sender: 'system.landlord_invitation',
    matches: (body: string) => renderedFrom(LANDLORD_INVITATION_WORDS, body),
  },
  /** A tenant's welcome, in the words its WhatsApp template carries, when WhatsApp refuses the number. */
  tenant_welcome: {
    sender: 'system.tenant_welcome',
    matches: (body: string) => renderedFrom(PROPOSED_TEMPLATES[TENANT_WELCOME_TEMPLATE]!.body, body),
  },
  landlord_link: {
    sender: 'system.landlord_link',
    matches: (body: string) => renderedFrom(LANDLORD_LINK_WORDS, body),
  },
  home_visit: {
    sender: 'system.home_visit',
    matches: (body: string) =>
      [
        HOME_VISIT_NOTICE_WORDS,
        HOME_VISIT_OFF_WORDS,
        HOME_VISIT_BOOKED_WORDS,
        HOME_VISIT_REPORT_WORDS,
        HOME_VISIT_LATE_WORDS,
        HOME_VISIT_LATE_NO_FIT_WORDS,
        HOME_WISH_PLANNED_WORDS,
        HOME_WISH_DONE_WORDS,
      ].some((words) => renderedFrom(words, body)),
  },
  ben_missed_you: {
    sender: 'system.call_bridge',
    matches: (body: string) => renderedFrom(PROPOSED_TEMPLATES[BEN_MISSED_YOU_TEMPLATE]!.body, body),
  },
  /**
   * The approved follow-up after an answered call, as the SMS it falls back to when a UK mobile is
   * not on WhatsApp (the captain, 26 Oct 2026): the same rendered copy, from the call bridge.
   */
  post_call_followup: {
    sender: 'system.call_bridge',
    matches: (body: string) =>
      ['post_call_followup_v1', '1_contact_generic', 'video_request'].some((id) =>
        renderedFrom(APPROVED_TEMPLATES[id]!.body, body),
      ) ||
      renderedFrom(PROPOSED_TEMPLATES[VIDEO_REQUEST_JOB_TEMPLATE]!.body, body) ||
      renderedFrom(PROPOSED_TEMPLATES[POST_CALL_BENS_ASK_TEMPLATE]!.body, body),
  },
  post_call_freeform: {
    sender: 'system.call_bridge',
    matches: (body: string) =>
      [
        "Hi{{1}}good to speak just now. As we said, could you send us a quick video of {{2}}? It helps us see exactly what's needed to price it.",
        "Hi{{1}}good to speak just now about {{2}}. Whenever you get a chance, send us the photos we talked about and we'll get your price over.",
        "Hi{{1}}thanks for getting in touch. If you can send us a quick video of the job, showing the area and what needs doing, we'll get it priced up.",
        'Hi{{1}}good to speak just now about {{2}}. Whenever you can, send us the photos we talked about and we will take a look.',
        'Hi{{1}}good to speak just now about {{2}}. Whenever you can, send us the video we talked about and we will take a look.',
        'Hi{{1}}thanks for calling. To price your *{{2}}* without a visit, could you send us a quick video of it? Show us the area and talk us through what needs doing.',
      ].some((template) => renderedFrom(template, body)),
  },
  missed_call_ack: {
    sender: 'system.call_bridge',
    matches: (body: string) => {
      const [before, after] = APPROVED_TEMPLATES.missed_call_ack!.body.split('{{1}}');
      return (
        body.startsWith(before!) && body.endsWith(after!) && body.length > before!.length + after!.length
      );
    },
  },
} as const;

/**
 * An emergency's reply by SMS (ruling 279): the fixed safety line or ruling 256's advice for it, and
 * the push to ring us on the business's own number for calls, in that order. Each part is fixed copy
 * and nothing else may ride with it. It goes from the desk or the case router to a web form or an
 * SMS with no other evidence: the person has just written to us about an emergency.
 */
export async function emergencySms(scope: BusinessScope, body: string, sender?: SenderKey): Promise<boolean> {
  if (sender !== 'agent.desk' && sender !== 'system.case_router') return false;
  return (await emergencyCopy(scope))(body);
}

const oneLine = (text: string) =>
  text
    .replace(/\n\s*---\s*\n/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/** Whether words are an emergency's reply as this business sends it. */
async function emergencyCopy(scope: BusinessScope): Promise<(body: string) => boolean> {
  const call = await senderIdentityFor(scope, 'call');
  const advice = [...Object.values(SAFETY_LINES), ...Object.values(EMERGENCY_ADVICE)];
  const copies = new Set(
    [null, ...advice]
      .filter((first) => !!first || !!call)
      .map((first) =>
        oneLine(emergencyDelivery({ channel: 'sms', advice: first ?? '', number: call?.address }).body),
      ),
  );
  return (body) => copies.has(oneLine(body));
}

/** Whether an emergency's reply has gone to this conversation. */
async function toldOfEmergency(scope: BusinessScope, conversationId: string): Promise<boolean> {
  const sent = await scope.tx
    .select({ body: schema.turns.body })
    .from(schema.turns)
    .where(
      and(
        eq(schema.turns.businessId, scope.businessId),
        eq(schema.turns.conversationId, conversationId),
        eq(schema.turns.direction, 'outbound'),
        inArray(schema.turns.status, ['sent', 'delivered']),
      ),
    );
  const isCopy = await emergencyCopy(scope);
  return sent.some((turn) => isCopy(turn.body ?? ''));
}

export async function emergencyFollowupSms(
  scope: BusinessScope,
  body: string,
  sender?: SenderKey,
  conversationId?: string,
): Promise<boolean> {
  if (!conversationId || (sender !== 'agent.desk' && sender !== 'system.case_router')) return false;
  const cards = await scope.tx
    .select({ reason: schema.exceptions.reason, context: schema.exceptions.context })
    .from(schema.exceptions)
    .where(
      and(
        eq(schema.exceptions.businessId, scope.businessId),
        eq(schema.exceptions.conversationId, conversationId),
        inArray(schema.exceptions.reason, ['urgent', 'safety']),
      ),
    );
  const said = oneLine(body);
  // The reply itself is the evidence: an emergency is a note, and cards of these two reasons are older ones.
  const emergency =
    cards.some((card) => card.reason === 'urgent' || card.reason === 'safety') ||
    (await toldOfEmergency(scope, conversationId));
  if (!emergency) return false;
  if (sender === 'system.case_router') {
    const holds = [];
    for (const channel of ['form', 'sms', 'whatsapp'] as const)
      holds.push(...(await unresolvedJobHolds(scope, conversationId, channel)));
    for (const hold of holds) {
      const rows = await scope.tx
        .select({ id: schema.jobs.id, title: schema.objectives.title })
        .from(schema.jobs)
        .innerJoin(
          schema.objectives,
          and(
            eq(schema.objectives.businessId, schema.jobs.businessId),
            eq(schema.objectives.id, schema.jobs.objectiveId),
          ),
        )
        .where(and(eq(schema.jobs.businessId, scope.businessId), inArray(schema.jobs.id, hold.jobIds)));
      if (
        oneLine(
          whichJobLine(hold.jobIds.map((jobId) => rows.find((row) => row.id === jobId)?.title ?? null)),
        ) === said
      )
        return true;
    }
  }

  return [
    CALL_HOLDING_LINE,
    EMERGENCY_HOLDING_LINE,
    EMERGENCY_UNBRIDGED_LINE,
    CALL_IN_CHAT_LINE,
    CALL_UNCONNECTED_LINE,
    CALL_LINE_WAIT_LINE,
  ].some((line) => oneLine(line) === said);
}

/**
 * The reminder after a call as a text, in its approved words, from the desk or from Ben approving the
 * one it held. Not an `APPROVED_SMS_TEMPLATES` entry: `systemSms` would then let every desk text of
 * approved copy go without the WhatsApp refusal the gate asks of it.
 */
function callReminderSms(body: string, sender?: SenderKey): boolean {
  return (
    (sender === 'agent.desk' || sender === 'desk.human_reply') &&
    renderedFrom(APPROVED_TEMPLATES.call_request!.body, body)
  );
}

/**
 * Whether the body is a quote link's follow-up as a text: any line, opening "Morning" or "Hi", with the
 * name and the link filled. Built when called, never at load: @handy-os/desk, which owns the words,
 * imports this package, so either can load first.
 */
function quoteFollowUpText(body: string): boolean {
  return QUOTE_FOLLOW_UP_LINES.some(
    (line) =>
      line !== 'day_three' &&
      [true, false].some((morning) =>
        renderedFrom(
          quoteFollowUpWords(line, { firstName: '{{1}}', link: '{{2}}', morning, byText: true }),
          body,
        ),
      ),
  );
}

/** A customer's quote follow-up as a text: like the link it follows, it needs a reason to text. */
export function quoteFollowUpSms(body: string, sender?: string): boolean {
  return sender === 'system.quote_followup' && quoteFollowUpText(body);
}

/**
 * The quote link's approved text: the system's, or the operator's own where he sends the quote in a
 * conversation he holds. His is told by the quote version it carries; no other words of a person's
 * go by it. The gate asks the same reason to text of both.
 */
export function quoteLinkSms(body: string, sender?: string, quoteVersionId?: string): boolean {
  const own = sender === 'desk.human_reply' && !!quoteVersionId;
  return (sender === 'system.quote' || own) && APPROVED_SMS_TEMPLATES.quote_ready.matches(body);
}

/**
 * The lines a customer waiting for a handyman or a day, or a tenant whose days a price waits on, is
 * texted: fixed copy, from that sender only.
 */
function quoteNoticeSms(body: string, sender?: SenderKey): boolean {
  return (
    sender === 'system.quote_wait' &&
    [
      QUOTE_DAY_OPEN_WORDS,
      QUOTE_NO_DAY_NOTICE_WORDS,
      QUOTE_NO_HANDYMAN_NOTICE_WORDS,
      TENANT_DAYS_ASK_LINE,
    ].some((words) => renderedFrom(words, body))
  );
}

export async function approvedSms(
  scope: BusinessScope,
  body: string,
  sender?: SenderKey,
  conversationId?: string,
  quoteVersionId?: string,
): Promise<boolean> {
  const own = await senderIdentityFor(scope, 'whatsapp');
  return (
    (!!own && whatsappPointer(body, own.address)) ||
    (await emergencySms(scope, body, sender)) ||
    (await emergencyFollowupSms(scope, body, sender, conversationId)) ||
    callReminderSms(body, sender) ||
    quoteLinkSms(body, sender, quoteVersionId) ||
    quoteNoticeSms(body, sender) ||
    Object.values(APPROVED_SMS_TEMPLATES).some(
      (template) => template.sender === sender && template.matches(body),
    )
  );
}

/**
 * These existing system notices retain their delivery path. A handyman's own words are not one of
 * them: they go by SMS only from the job's masked pool number (the gate's `masked`).
 */
export function systemSms(sender: SenderKey): boolean {
  return (
    sender === 'system.quote_wait' ||
    Object.values(APPROVED_SMS_TEMPLATES).some((template) => template.sender === sender)
  );
}

/**
 * Whether WhatsApp has refused this number as not its recipient, with nothing since to show it can
 * be reached there: no WhatsApp from it and none delivered to it. With `rejectedTurnId`, whether
 * that turn's refusal still stands.
 */
export async function notOnWhatsApp(
  scope: BusinessScope,
  identifierId: string,
  rejectedTurnId?: string,
): Promise<boolean> {
  const rows = await scope.tx
    .select({
      payload: schema.events.payload,
      type: schema.events.type,
      subjectId: schema.events.subjectId,
      seq: schema.events.seq,
    })
    .from(schema.events)
    .innerJoin(
      schema.turns,
      and(
        eq(schema.turns.businessId, schema.events.businessId),
        eq(schema.turns.id, schema.events.subjectId),
      ),
    )
    .where(
      and(
        eq(schema.events.businessId, scope.businessId),
        // The events index runs business, subject table, subject: without this the whole record is read.
        eq(schema.events.subjectTable, 'turns'),
        eq(schema.turns.partyIdentifierId, identifierId),
      ),
    )
    .orderBy(desc(schema.events.seq));
  const positive = rows.find((row) => {
    const payload = row.payload as Record<string, unknown>;
    return (
      (row.type === 'turn.recorded' && payload.direction === 'inbound' && payload.channel === 'whatsapp') ||
      // A late receipt, after the refusal was recorded, is a delivery all the same.
      ((row.type === 'turn.delivered' || row.type === 'turn.delivery_receipt_reconciled') &&
        payload.channel === 'whatsapp')
    );
  });
  // A refusal that fell back to SMS at once is recorded on the send that went, not as a failure.
  const rejected = rejectedTurnId
    ? [rejectedTurnId]
    : rows
        .filter(
          (row) =>
            (row.type === 'turn.send_failed' || row.type === 'turn.sent') &&
            (row.payload as Record<string, unknown>).whatsappFailure === 'not_on_whatsapp',
        )
        .map((row) => row.subjectId);
  return rejected.some((id) => {
    const sent = rows.find((row) => row.subjectId === id && row.type === 'turn.recorded');
    return !!sent && (!positive || sent.seq > positive.seq);
  });
}

/** Whether the number `sendMessage` would use for this party is a mobile WhatsApp has refused. */
export async function refusedMobile(scope: BusinessScope, partyId: string): Promise<boolean> {
  const phone = (await addressesOfParty(scope, partyId)).find((a) => a.kind === 'phone_e164');
  return !!phone && !isUkNonMobile(phone.value) && (await notOnWhatsApp(scope, phone.identifierId));
}
