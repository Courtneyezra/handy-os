/**
 * THE SENDER REGISTRY: everything that may message a customer, and what each may send.
 *
 * The outbound gate consults it on every send, so a sender with no row here cannot send. A row
 * says who may use it, what the send is for (which decides what an opt-out bars), and whether it
 * can be switched off. The shape and its rules are handyservices-app's `server/sender-registry.ts`;
 * the rows are the senders this system has so far, and a new one is a row added here.
 *
 *   person         a person's own words: a reply typed at the desk, a handyman's message to his
 *                  customer. Who may is the role table's question (`can`), never a role's name.
 *   transactional  the job requires it. Never switchable: turning it off silently breaks a paid job.
 *   operational    a deterministic rule or a system call site. Switchable.
 *   agent          an AI agent releasing its own words. Switchable.
 *
 * Every send leaves from the business's own address (its sender identity), whoever stands behind
 * it: a handyman's message goes through the business number and his own is never shown.
 */
import type { Capability, OutboundPurpose } from '@handy-os/contracts';

export type SenderKind = 'person' | 'transactional' | 'operational' | 'agent';

export type SenderActor =
  /** A party holding a capability; `assignedToCustomer` also needs a live assignment to one of the customer's jobs. */
  | { is: 'party'; capability: Capability; assignedToCustomer?: true }
  /** One named agent or one named part of the system, and no other. */
  | { is: 'agent' | 'system'; name: string };

export interface SenderEntry {
  /** One line: what this sender sends. */
  what: string;
  actor: SenderActor;
  /** What the send is for at the opt-out ledger. The caller cannot widen it. */
  purpose: OutboundPurpose;
  kind: SenderKind;
  /** Passes a do-not-contact. The captain's ruling 214 names the invoice alone. */
  passesDoNotContact?: true;
  /** Balance notices retain SMS delivery after any definite WhatsApp failure. */
  smsWhenWhatsAppFails?: true;
  /** Never contacts a customer with a live opt-out of any message: marketing-only counts too. */
  respectsEveryOptOut?: true;
  /**
   * Which of its sends a refusal of quote reminders does not bar (HAO-1956): `always`, every one, for
   * a sender of nothing but money owed; `first_check_in`, only a send marked as the first quote
   * check-in (`OutboundMessage.firstQuoteCheckIn`), so the same sender's second follow-up and a
   * landlord's price reminders honour the refusal.
   */
  passesReminderRefusal?: 'always' | 'first_check_in';
  /**
   * Goes while a stop has handed the conversation to a person (`control: human`); never past a
   * person holding the thread. Only the stop's own one-line confirmation has it.
   */
  passesPersonControl?: true;
}

export const SENDER_REGISTRY = {
  'desk.human_reply': {
    what: 'a person replying to a customer by hand from the desk',
    actor: { is: 'party', capability: 'desk.reply' },
    purpose: 'service_reply',
    kind: 'person',
  },
  'contractor.message': {
    what: 'a handyman messaging the customer of a job he is assigned to, through the business number',
    actor: { is: 'party', capability: 'customers.contact_assigned', assignedToCustomer: true },
    purpose: 'service_reply',
    kind: 'person',
  },
  /**
   * The one line a handyman gets back, from his own masked number, when he texts it from his phone:
   * texts reach customers only from the app, with a link to it.
   */
  'system.masked_relay': {
    what: 'the fixed line telling a handyman who texted his own masked number to message customers from the app',
    actor: { is: 'system', name: 'masked_relay' },
    purpose: 'service_reply',
    kind: 'transactional',
  },
  /**
   * The one line telling a customer her job has a new handyman who will be in touch, sent by SMS from
   * his masked number, so her next text or call about it reaches him.
   */
  'system.masked_handover': {
    what: "the fixed line naming a job's new handyman to its customer, from his masked number",
    actor: { is: 'system', name: 'masked_handover' },
    purpose: 'service_reply',
    kind: 'transactional',
  },
  'agent.desk': {
    what: 'the comms desk releasing its own words',
    actor: { is: 'agent', name: 'desk' },
    purpose: 'service_reply',
    kind: 'agent',
  },
  'system.preference_confirmation': {
    what: 'the fixed confirmation of a recorded channel preference',
    actor: { is: 'system', name: 'preference_confirmation' },
    purpose: 'service_reply',
    kind: 'transactional',
  },
  /**
   * The one line confirming a stop, once, to the address that asked: "No problem, you won't hear
   * from me again." (the captain, 23 Oct 2026, Q15, superseding answer 179's silence for that one
   * reply). It passes the stop it confirms; nothing else follows it but, when the customer writes
   * again, one fixed question whether they want to keep hearing from us (ruling 277). The gate lets
   * it carry those two lines and no other words.
   */
  'system.opt_out_confirmation': {
    what: "the one fixed line confirming a stop, and the stop's one question when the customer writes again",
    actor: { is: 'system', name: 'opt_out_confirmation' },
    purpose: 'service_reply',
    kind: 'transactional',
    passesDoNotContact: true,
    passesPersonControl: true,
  },
  'system.quote': {
    what: 'the link to a quote the handyman has approved, sent to the customer',
    actor: { is: 'system', name: 'quote' },
    purpose: 'service_reply',
    kind: 'transactional',
  },
  'system.notification': {
    what: 'what a booked job requires: the booking confirmation, the day-before reminder and the job-lifecycle notices',
    actor: { is: 'system', name: 'notification' },
    purpose: 'service_reply',
    kind: 'transactional',
  },
  'system.handyman_notice': {
    what: "a notice to a handyman: an offer, a quote to approve, a change to his job or the weekly question about his usual days, never the customer's price",
    actor: { is: 'system', name: 'handyman_notice' },
    purpose: 'service_reply',
    kind: 'transactional',
  },
  /**
   * A notice to the business's own staff that a customer is waiting on the desk: Ben first, then
   * the owner (./waiting-notice.ts). An approved template with a first name and a link, and nothing
   * of the customer's.
   */
  'system.staff_notice': {
    what: "a notice to Ben or the owner that a customer is waiting on the desk, with a link and never the customer's words",
    actor: { is: 'system', name: 'staff_notice' },
    purpose: 'service_reply',
    kind: 'operational',
  },
  /**
   * A WhatsApp to the owner and Ben that the model account is nearly out of credit (./credit-alarm.ts),
   * never a text message. Transactional, so no switch silences it: ruling 198 asks for an
   * unconditional alarm.
   */
  'system.credit_alarm': {
    what: 'a WhatsApp to the owner and Ben that the OpenRouter account is nearly out of credit',
    actor: { is: 'system', name: 'credit_alarm' },
    purpose: 'service_reply',
    kind: 'transactional',
  },
  /**
   * A WhatsApp to the owner and Ben that the Twilio or Deepgram balance is low
   * (./service-balance.ts), never a text message. Unconditional, like the credit alarm.
   */
  'system.service_balance_alarm': {
    what: 'a WhatsApp to the owner and Ben that the Twilio or Deepgram balance is low',
    actor: { is: 'system', name: 'service_balance_alarm' },
    purpose: 'service_reply',
    kind: 'transactional',
  },
  /**
   * A new handyman's sign-in invitation, sent when Ben adds him or sends it again: a fixed line and
   * the link (`HANDYMAN_INVITATION_TEMPLATE`).
   */
  'system.handyman_invitation': {
    what: "a handyman's link to sign in to the app, sent when Ben invites him",
    actor: { is: 'system', name: 'handyman_invitation' },
    purpose: 'service_reply',
    kind: 'transactional',
  },
  /** A landlord's sign-in invitation to their own page, sent when Ben invites them. */
  'system.landlord_invitation': {
    what: "a landlord's link to sign in to their homes page, sent when Ben invites them",
    actor: { is: 'system', name: 'landlord_invitation' },
    purpose: 'service_reply',
    kind: 'transactional',
  },
  /** A new tenant's welcome (`TENANT_WELCOME_TEMPLATE`): who Handy is, and that their landlord sees. */
  'system.tenant_welcome': {
    what: "a new tenant's welcome message, saying that their landlord sees their repair messages",
    actor: { is: 'system', name: 'tenant_welcome' },
    smsWhenWhatsAppFails: true,
    purpose: 'service_reply',
    kind: 'transactional',
  },
  /** A landlord's private link: when Ben sends it, from the website's offer form, or when they ask. */
  'system.landlord_link': {
    what: "a landlord's private link to their homes, sent when Ben sends it, when they ask for it or when they confirm their number, with the reply to a join code that no longer works",
    actor: { is: 'system', name: 'landlord_link' },
    smsWhenWhatsAppFails: true,
    purpose: 'service_reply',
    kind: 'transactional',
  },
  /** A home visit's written notice to a tenant, its day to the landlord and its report. */
  'system.home_visit': {
    what: "the texts about a home visit: the tenant's notice, the landlord's day and the report",
    actor: { is: 'system', name: 'home_visit' },
    purpose: 'service_reply',
    kind: 'transactional',
  },
  /**
   * The balance invoice. A do-not-contact does not bar it (ruling 214(b)): the bill for work done
   * still goes. The delivery plan, not this flag, keeps it to one channel after a stop (ruling 227).
   */
  'system.invoice': {
    what: 'the balance invoice for work the customer contracted',
    actor: { is: 'system', name: 'invoice' },
    smsWhenWhatsAppFails: true,
    purpose: 'service_reply',
    kind: 'transactional',
    passesDoNotContact: true,
  },
  /**
   * One of the three balance reminders. All-contact withdrawal bars it (ruling 214(b)); stored
   * marketing-only withdrawal does not (ruling 213). The money package owns the channel plan.
   */
  'system.invoice_reminder': {
    what: 'a reminder that the balance of an invoice is still outstanding',
    actor: { is: 'system', name: 'invoice_reminder' },
    smsWhenWhatsAppFails: true,
    purpose: 'service_reply',
    kind: 'operational',
  },
  'system.opening_invoice': {
    what: 'payment links and reminders for opening invoices imported at cutover',
    actor: { is: 'system', name: 'opening_invoice' },
    purpose: 'service_reply',
    kind: 'operational',
    respectsEveryOptOut: true,
    // Money owed is a service message: a refusal of quote reminders never bars it, a broader stop does.
    passesReminderRefusal: 'always',
  },
  'system.lead_followup': {
    what: 'follow-ups the business chooses to start on an enquiry that went quiet',
    actor: { is: 'system', name: 'lead_followup' },
    purpose: 'marketing',
    kind: 'operational',
  },
  'system.call_bridge': {
    what: 'missed-call texts and the approved acknowledgement after a completed Ben call fits',
    actor: { is: 'system', name: 'call_bridge' },
    purpose: 'service_reply',
    kind: 'operational',
  },
  /** Its fixed lines go on the channel the customer wrote on, SMS and email included (the founder's decision of 18 Nov 2026). */
  'system.case_router': {
    what: 'ask which open case a message belongs to, acknowledge an escalation, answer a greeting alone, or ask the one fixed guarantee question on a finished job',
    actor: { is: 'system', name: 'case_router' },
    purpose: 'service_reply',
    kind: 'operational',
  },
  /**
   * The one follow-up to a bare hello that went quiet (ruling 281): a reply to the customer's own
   * message, on WhatsApp inside its window, so a service reply rather than marketing.
   */
  'system.greeting_followup': {
    what: 'the one follow-up two hours after the greeting line, when a bare hello has had no word since',
    actor: { is: 'system', name: 'greeting_followup' },
    purpose: 'service_reply',
    kind: 'operational',
  },
  /**
   * The two follow-ups to a customer who has a quote link and has not booked, in fixed words, inside
   * WhatsApp's window or by email: part of answering their own enquiry, so a service reply. Any stop
   * ends them, a marketing-only one included, but a refusal of reminders does not end the first,
   * which is marked as the first check-in when sent. The second reads as a reminder, so the follow-up
   * job holds it to the reminder rules before it goes (its own switch on, offer shown, no refusal,
   * consent where asked). The day-3 reminder is marketing and goes as `system.lead_followup`. A
   * landlord's price reminders go as this sender too, unmarked, so a refusal bars them.
   */
  'system.quote_followup': {
    what: 'up to two follow-ups, in the desk’s words or the approved fixed ones, to a customer who has a quote link and has not booked',
    actor: { is: 'system', name: 'quote_followup' },
    purpose: 'service_reply',
    kind: 'operational',
    respectsEveryOptOut: true,
    passesReminderRefusal: 'first_check_in',
  },
  /**
   * The one update to a customer who was told a handyman's price was on its way and has not had it
   * yet: a fixed line about their own enquiry, so a service reply rather than marketing.
   */
  'system.quote_wait': {
    what: 'fixed lines to a customer waiting for their price, or for a handyman or day to book',
    actor: { is: 'system', name: 'quote_wait' },
    purpose: 'service_reply',
    kind: 'operational',
  },
  /**
   * The aftercare skill's check, a day or more after a job is done, that it went well: a message about
   * the customer's own job, inside the window they opened by writing, so a service reply.
   */
  'system.aftercare_check_in': {
    what: 'one friendly check after a job is done that the work went well, inside the customer’s open window',
    actor: { is: 'system', name: 'aftercare_check_in' },
    purpose: 'service_reply',
    kind: 'operational',
    respectsEveryOptOut: true,
  },
  /** The aftercare skill's one ask for a review, to a customer who answered the check kindly. Marketing, so consent and opt-outs bar it. */
  'system.aftercare_review': {
    what: 'one ask for a review, to a customer whose job went well, inside their open window',
    actor: { is: 'system', name: 'aftercare_review' },
    purpose: 'marketing',
    kind: 'operational',
    respectsEveryOptOut: true,
  },
  /**
   * The outreach skill's message to a prospect: a past customer, a partner or a friend a customer
   * asked us to contact. Marketing by email, so consent and every opt-out bar it; it never goes
   * outside a window because email has none, and a prospect with no email gets nothing.
   */
  'system.outreach': {
    what: 'one fixed outreach message, and at most one follow-up, to a prospect by email',
    actor: { is: 'system', name: 'outreach' },
    purpose: 'marketing',
    kind: 'operational',
    respectsEveryOptOut: true,
  },
  /**
   * The team skill's line to a handyman: the ask for a paper that has ended or is about to, and the
   * feedback on his last jobs. Fixed words: free text inside his open WhatsApp window, and outside it
   * only as their approved template. Never a price, pay or a promise of work.
   */
  'system.team': {
    what: 'a fixed line to a handyman asking for a paper that is ending, answering the photo he sent back of it, or giving feedback on his last jobs, never pay or a promise of work',
    actor: { is: 'system', name: 'team' },
    purpose: 'service_reply',
    kind: 'transactional',
  },
} as const satisfies Record<string, SenderEntry>;

export type SenderKey = keyof typeof SENDER_REGISTRY;
export const SENDER_KEYS = Object.keys(SENDER_REGISTRY) as SenderKey[];

/** The registry row for a key, or null: an unknown sender is no sender. */
export function senderEntry(key: string): SenderEntry | null {
  return Object.hasOwn(SENDER_REGISTRY, key) ? SENDER_REGISTRY[key as SenderKey] : null;
}

/**
 * The sender policy an opt-out is read against for one send: a refusal of quote reminders is passed
 * only by the sends the registry names, the first quote check-in by its mark.
 */
export const optOutPolicy = (entry: SenderEntry, firstQuoteCheckIn?: boolean) => ({
  ...entry,
  passesReminderRefusal:
    entry.passesReminderRefusal === 'always' ||
    (entry.passesReminderRefusal === 'first_check_in' && firstQuoteCheckIn === true),
});

/** A sender that can be switched off: everything but a person's own words and what a job requires. */
export const isSwitchable = (entry: SenderEntry): boolean =>
  entry.kind === 'operational' || entry.kind === 'agent';

/** The settings key of a sender's switch. A missing row is on; the stored value `false` is off. */
export const senderSwitchKey = (key: SenderKey): string => `comms.senders.${key}.enabled`;
