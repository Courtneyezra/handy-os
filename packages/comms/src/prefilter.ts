/**
 * The deterministic pre-filters that run before the router's model (WORK-PACKAGES.md WP1; PRD.md
 * requirement 3: spam, system messages and known handyman numbers never reach the lead agent).
 *
 *   contact      a known handyman's, supplier's or staff member's number or address
 *   system SMS   a verification code, a carrier or voicemail notice, a delivery notice
 *   bounce       an email bounce, an auto-reply, bulk or list mail, a no-reply sender
 *   form bot     a web form whose hidden field was filled in, sent faster than a person types, or
 *                stuffed with links
 *
 * Bounces and form bots are refused at ingest (`inbound.ts`): they never become a turn. Contact and
 * system SMS are read where the turn meets the router (apps/worker `desk-intake.ts`) and in the eval
 * binding, so the router suite and the live path apply the same rule.
 *
 * Every function here is pure and returns a fixed label, never a value from the message.
 */
import type { ContactKind, PrefilterReason, RouterIntent } from '@handy-os/contracts';
import { parseEmail } from '@handy-os/identity';
import type { ReceivedEmail } from './providers/types';

/** A message the pre-filter stopped: why, and the intent it stands for in the router's taxonomy. */
export interface Prefiltered {
  reason: PrefilterReason;
  intent: Extract<RouterIntent, 'handyman_ops' | 'supplier_or_spam'>;
  /** A fixed label for what matched, for the record. */
  detail: string;
}

// ---------------------------------------------------------------- known contacts

/** A known handyman's, supplier's or staff member's number: their business, never the lead agent's. */
export function contactPrefilter(kind: ContactKind): Prefiltered | null {
  if (kind === 'handyman') return { reason: 'known_handyman', intent: 'handyman_ops', detail: 'handyman' };
  if (kind === 'staff') return { reason: 'known_staff', intent: 'handyman_ops', detail: 'staff' };
  if (kind === 'supplier')
    return { reason: 'known_supplier', intent: 'supplier_or_spam', detail: 'supplier' };
  return null;
}

/**
 * The setting that lists the business's known suppliers: an array of E.164 numbers and email
 * addresses. A supplier is not a role anybody holds in the system, so the list is configuration.
 */
export const KNOWN_SUPPLIERS_SETTING = 'router.known_suppliers';

/** An address in the form the list holds it in, or null when it is neither a number nor an email. */
export const supplierAddress = (value: string): string | null => {
  const trimmed = value.trim();
  return trimmed.includes('@') ? parseEmail(trimmed) : /^\+\d{8,15}$/.test(trimmed) ? trimmed : null;
};

/** The addresses in the known-suppliers setting, each in its canonical form; anything unreadable is left out. */
export function knownSupplierAddresses(value: unknown): Set<string> {
  if (!Array.isArray(value)) return new Set();
  return new Set(
    value
      .filter((v): v is string => typeof v === 'string')
      .map(supplierAddress)
      .filter((v): v is string => !!v),
  );
}

// ---------------------------------------------------------------- system SMS

/**
 * Words a machine sends and a customer does not: each label names what the message is. Read on SMS
 * alone, since a customer forwarding a code on WhatsApp is still writing to us.
 */
const SYSTEM_SMS: ReadonlyArray<readonly [string, RegExp]> = [
  [
    'verification_code',
    /\b(?:(?:verification|security|confirmation|login|sign[- ]in|one[- ]time|access|authori[sz]ation)\s+(?:code|pin|passcode)|OTP|passcode)\s*(?:is\s*)?[:=-]?\s*["'“‘]?\d{4,8}\b|\b\d{4,8}\b\s+is your (?:\w+\s+){0,3}(?:code|pin|passcode)\b/i,
  ],
  [
    'carrier_notice',
    /\byou(?:'ve| have) used \d{1,3}% of your (?:data|minutes|texts) allowance\b|\bwelcome to (?:EE|O2|Vodafone|Three|giffgaff|Tesco Mobile|Sky Mobile|Lebara|Lycamobile|Virgin Media)\b|\broaming charges? (?:apply|are|will|of)\b/i,
  ],
  ['voicemail_notice', /\byou have \d+ new voice ?mail(?: messages?)?\b/i],
  [
    'delivery_notice',
    /\byour (?:parcel|package|order|delivery) (?:could not be delivered|couldn't be delivered|has been (?:delivered|dispatched|delayed)|is (?:out for delivery|on its way)|was delivered|will be delivered)\b/i,
  ],
];

/** What a system SMS is, or null when the words could be a person's. */
export function systemSmsReason(text: string): string | null {
  if (/\?|\b(?:can you|could you|please|my|I|we)\b/i.test(text)) return null;
  for (const [label, re] of SYSTEM_SMS) if (re.test(text)) return label;
  return null;
}

// ---------------------------------------------------------------- email bounces and auto-replies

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
const IGNORED_PRECEDENCE = new Set(['bulk', 'list', 'junk', 'auto_reply']);
const BOUNCE_SUBJECT =
  /^\s*(?:undeliverable|undelivered mail|delivery status notification|mail delivery (?:failed|failure|subsystem)|returned mail|failure notice|delivery has failed)\b/i;
const AUTO_REPLY_SUBJECT =
  /^\s*(?:auto(?:matic)?[- ]?reply|out of (?:the )?office|away from (?:the|my) office)\b/i;

/**
 * Why a received email must not become a customer's turn, or null when it may: an `Auto-Submitted`
 * or `X-Autoreply` header, bulk or list `Precedence`, a delivery-status report, a bounce or
 * out-of-office subject, or a no-reply sender. The reason is a fixed label, never a value from the
 * email.
 */
export function ignoredReason(email: ReceivedEmail): string | null {
  const autoSubmitted = (header(email, 'auto-submitted') ?? '').split(';')[0]!.trim().toLowerCase();
  if (autoSubmitted && autoSubmitted !== 'no') return 'auto_submitted';
  if (header(email, 'x-autoreply') !== null || header(email, 'x-autorespond') !== null) return 'auto_reply';
  const precedence = (header(email, 'precedence') ?? '').trim().toLowerCase();
  if (IGNORED_PRECEDENCE.has(precedence)) return `precedence_${precedence}`;
  if (header(email, 'x-failed-recipients') !== null) return 'bounce';
  if (/report-type\s*=\s*"?delivery-status/i.test(header(email, 'content-type') ?? '')) return 'bounce';
  const subject = email.subject ?? '';
  if (BOUNCE_SUBJECT.test(subject)) return 'bounce';
  if (AUTO_REPLY_SUBJECT.test(subject)) return 'auto_reply';
  const { address } = parseMailbox(header(email, 'from') ?? email.from);
  if (!address) return null;
  const local = address.split('@')[0]!.split('+')[0]!;
  return AUTOMATED_SENDER.test(local) ? 'automated_sender' : null;
}

// ---------------------------------------------------------------- the web form's bot check

/** Faster than this from the form opening to its sending is not a person typing. */
export const FORM_MIN_FILL_MS = 3000;
/** More links than this in the job's words is link stuffing. */
export const FORM_MAX_LINKS = 2;

/** What the bot check reads off a submission. */
export interface FormBotSignals {
  /** The hidden field a person never sees and so never fills in. */
  honeypot?: string | null;
  /** How long the form was open before it was sent, as the page measured it. */
  elapsedMs?: number | null;
  message: string;
}

/** Why a web form is a bot's, or null when it may be a person's. */
export function formBotReason(form: FormBotSignals): string | null {
  if (form.honeypot?.trim()) return 'honeypot';
  if (typeof form.elapsedMs === 'number' && form.elapsedMs >= 0 && form.elapsedMs < FORM_MIN_FILL_MS)
    return 'too_fast';
  if ((form.message.match(/\bhttps?:\/\/|\bwww\./gi) ?? []).length > FORM_MAX_LINKS) return 'link_stuffing';
  return null;
}

// ---------------------------------------------------------------- the router's pre-filter

export interface PrefilterInput {
  channel: 'whatsapp' | 'sms' | 'email' | 'form' | 'call';
  text: string;
  contactKind: ContactKind;
}

/**
 * The pre-filter the router runs before its model: a known contact first, then a system SMS. Null
 * when the message goes on to the model.
 */
export function prefilter(input: PrefilterInput): Prefiltered | null {
  const contact = contactPrefilter(input.contactKind);
  if (contact) return contact;
  if (input.channel === 'sms') {
    const system = systemSmsReason(input.text);
    if (system) return { reason: 'system_message', intent: 'supplier_or_spam', detail: system };
  }
  return null;
}
