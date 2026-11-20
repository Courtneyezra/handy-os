/**
 * The call bridge's settings. Each is one typed row in `settings` under `call.<name>`. A row that
 * does not hold a valid value is ignored and the default stands.
 *
 *   call.bridge_enabled           switch. Default on. Off, nothing is dialled.
 *   call.recording                switch. Default on, because a call is recorded. Read when the
 *                                 call starts, and that call keeps the decision.
 *   call.recording_notice         the sentence both legs hear before a recorded call is connected.
 *   call.business_fallback_e164   the office handset used when call.ben_e164 is unset.
 *                                 Unset, that leg is skipped. The number the customer already
 *                                 dialled is never used here.
 *   call.office_sip               a SIP address the office is rung on, on the business's own Twilio
 *                                 SIP domain (`sip:<user>@<domain>.sip.twilio.com`), for a softphone.
 *                                 Set, it is the office leg of every bridged call, ahead of
 *                                 call.ben_e164 and call.business_fallback_e164. Unset, they stand.
 *   call.inbound_hours            when an inbound call rings anyone: `office` (the default) or `always`.
 *   call.new_caller_screen        how the office takes a new caller's inbound call: `screen` (the
 *                                 default), the whisper and a press of 1; `direct`, joined as soon
 *                                 as the office leg answers. For a softphone with no voicemail.
 *   call.missed_call_text         read but not sent: a missed inbound call is told in Ben's words
 *                                 inside the WhatsApp window, else by the approved missed-call
 *                                 template (`missed_call_utility_v2`) once it is configured.
 *   call.customer_missed_text     the one text when the customer does not answer a call the
 *                                 handyman placed.
 *   call.voice                    the text-to-speech voice for the notice and the whisper.
 *   call.pool_numbers             the business's UK mobile numbers (E.164 list) for masking
 *                                 (TECHNICAL-DECISIONS 10). Ben gives each handyman one as his masked
 *                                 number; the rest are business lines Ben's calls go from. Empty
 *                                 until configured: Ben's calls and all handyman SMS are refused
 *                                 (including quick replies) (PRD 11: pool size is open).
 *   call.masked_grace_days        how many days a job's masked number keeps reaching its handyman
 *                                 after the job ends. Default 14 (PRD 11: session expiry is open).
 *   call.callback_target_minutes  how soon, in working minutes, Ben's call to a new lead is due.
 *                                 Default 15 (PRD requirement 5).
 *   call.keyterms                 the trade words the speech-to-text engine is told to listen for.
 */
import { schema, type BusinessScope } from '@handy-os/db';
import { parsePhone } from '@handy-os/identity';
import { and, eq, like } from 'drizzle-orm';

const { settings } = schema;

export const DEFAULT_RECORDING_NOTICE = 'This call is recorded so it can be kept on the job.';
/** The same words as the desk's missed-call line, until a row replaces them. */
export const DEFAULT_MISSED_CALL_TEXT =
  'Sorry we missed your call, this is Handy Services. We will call you back.';
/** The same words as the desk's line for a customer who missed a bridged call, until a row replaces them. */
export const DEFAULT_CUSTOMER_MISSED_TEXT =
  'Sorry we missed you, when suits for a call? Or you can send photos here.';
export const DEFAULT_CALL_VOICE = 'Polly.Amy-Neural';
/** PRD requirement 5: Ben calls a new lead within 15 minutes in working hours. */
export const DEFAULT_CALLBACK_TARGET_MINUTES = 15;
/** How long a job's masked number keeps reaching its handyman after the job ends, until a row says otherwise. */
export const DEFAULT_MASKED_GRACE_DAYS = 14;
/** The trade vocabulary a call transcript most often gets wrong (TECHNICAL-DECISIONS 12). */
export const DEFAULT_CALL_KEYTERMS: readonly string[] = [
  'handyman',
  'Handy Services',
  'mixer tap',
  'isolation valve',
  'silicone',
  'sealant',
  'grout',
  'plasterboard',
  'skirting board',
  'architrave',
  'fence panel',
  'concrete post',
  'gravel board',
  'decking',
  'hinge',
  'UPVC',
  'downpipe',
  'guttering',
  'radiator',
  'extractor fan',
  'flat-pack',
  'postcode',
];

/** When an inbound call rings anyone. */
export const INBOUND_HOURS = ['office', 'always'] as const;
export type InboundHours = (typeof INBOUND_HOURS)[number];

/** The inbound hours as stored, or null when the value is not one of them. */
export function parseInboundHours(value: unknown): InboundHours | null {
  return typeof value === 'string' && (INBOUND_HOURS as readonly string[]).includes(value)
    ? (value as InboundHours)
    : null;
}

/** How the office leg takes an inbound call from a caller with no job on record. */
export const NEW_CALLER_SCREEN = ['screen', 'direct'] as const;
export type NewCallerScreen = (typeof NEW_CALLER_SCREEN)[number];

/** The new-caller screen as stored, or null when the value is not one of them. */
export function parseNewCallerScreen(value: unknown): NewCallerScreen | null {
  return typeof value === 'string' && (NEW_CALLER_SCREEN as readonly string[]).includes(value)
    ? (value as NewCallerScreen)
    : null;
}

export interface CallSettings {
  /** Off, the bridge dials nobody. */
  enabled: boolean;
  /** Off, a call is not recorded and no notice is played. */
  recording: boolean;
  recordingNotice: string;
  /** The office handset, E.164, or null when that leg does not exist. */
  businessFallback: string | null;
  /** Ben’s handset, falling back to the office handset. */
  benPhone: string | null;
  /** The office's SIP address (`call.office_sip`), or null when it is rung on a handset. */
  officeSip: string | null;
  /**
   * What the office leg of a bridged call dials: the SIP address when one is set, else `benPhone`.
   * Null when that leg does not exist. The bridge dials this and nothing else for the office.
   */
  officeLeg: string | null;
  /**
   * When an inbound call rings anyone (`call.inbound_hours`): `office`, weekdays 08:00 to 18:00 and
   * not a bank holiday; `always`, every hour of every day. Outside them the caller goes straight to
   * the missed-call text and the voicemail.
   */
  inboundHours: InboundHours;
  /**
   * How the office leg takes an inbound call from a caller with no job on record
   * (`call.new_caller_screen`): `screen`, the whisper and a press of 1, as every other leg; `direct`,
   * joined to the caller as soon as the office leg answers, hearing only the recording notice. With
   * no key press an answering voicemail would be joined too, so `direct` is for an office softphone
   * that has none.
   */
  newCallerScreen: NewCallerScreen;
  missedCallText: string;
  customerMissedText: string;
  voice: string;
  /** The business's masked numbers, UK mobiles in E.164: handymen's and business lines; empty until configured. */
  poolNumbers: readonly string[];
  /** Days a job's masked number keeps reaching its handyman after the job ends. */
  maskedGraceDays: number;
  callbackTargetMinutes: number;
  keyterms: readonly string[];
  /**
   * Whether every routine new lead puts a call task on Ben's desk (`call.task_on_new_lead`). Off
   * unless the business switches it on (the founder’s decision of 18 Nov 2026): the desk offers a call only where it helps
   * (answer 270), a yes rings Ben through the bridge, and Ben is carded only when that call fails
   * to connect after its retry.
   */
  callTaskOnNewLead: boolean;
}

export const DEFAULT_CALL_SETTINGS: CallSettings = {
  enabled: true,
  recording: true,
  recordingNotice: DEFAULT_RECORDING_NOTICE,
  businessFallback: null,
  benPhone: null,
  officeSip: null,
  officeLeg: null,
  inboundHours: 'office',
  newCallerScreen: 'screen',
  missedCallText: DEFAULT_MISSED_CALL_TEXT,
  customerMissedText: DEFAULT_CUSTOMER_MISSED_TEXT,
  voice: DEFAULT_CALL_VOICE,
  poolNumbers: [],
  maskedGraceDays: DEFAULT_MASKED_GRACE_DAYS,
  callbackTargetMinutes: DEFAULT_CALLBACK_TARGET_MINUTES,
  keyterms: DEFAULT_CALL_KEYTERMS,
  callTaskOnNewLead: false,
};

/** The call settings' keys in `settings`, each in the settings registry. */
export const CALL_SETTING_KEYS = {
  enabled: 'call.bridge_enabled',
  recording: 'call.recording',
  recordingNotice: 'call.recording_notice',
  businessFallback: 'call.business_fallback_e164',
  benPhone: 'call.ben_e164',
  officeSip: 'call.office_sip',
  inboundHours: 'call.inbound_hours',
  newCallerScreen: 'call.new_caller_screen',
  missedCallText: 'call.missed_call_text',
  customerMissedText: 'call.customer_missed_text',
  voice: 'call.voice',
  poolNumbers: 'call.pool_numbers',
  maskedGraceDays: 'call.masked_grace_days',
  callbackTargetMinutes: 'call.callback_target_minutes',
  keyterms: 'call.keyterms',
  callTaskOnNewLead: 'call.task_on_new_lead',
} as const;

const VOICE = /^[A-Za-z0-9._-]{1,40}$/;
/**
 * The only SIP address the office leg may be: one user on one Twilio SIP domain, in lower case, with
 * no port, parameter, header or other scheme. The value becomes a dial target, so nothing looser is
 * read or written.
 */
const OFFICE_SIP = /^sip:[a-z0-9._-]{1,64}@[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?\.sip\.twilio\.com$/;

/** The office SIP address exactly as given when it is one the bridge may dial, else null. */
export function parseOfficeSip(value: unknown): string | null {
  return typeof value === 'string' && OFFICE_SIP.test(value) ? value : null;
}
const KEYTERM = /^[\p{L}\p{N}][\p{L}\p{N} '.&-]{0,39}$/u;

/** The pool as stored: UK mobiles only, each once. A row that is not a list leaves the pool empty. */
function poolOf(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const numbers = value.flatMap((entry) => {
    const phone = typeof entry === 'string' ? parsePhone(entry) : null;
    return phone?.startsWith('+447') ? [phone] : [];
  });
  return [...new Set(numbers)];
}

function keytermsOf(value: unknown): readonly string[] {
  if (!Array.isArray(value)) return DEFAULT_CALL_KEYTERMS;
  const terms = value.flatMap((entry) =>
    typeof entry === 'string' && KEYTERM.test(entry.trim()) ? [entry.trim()] : [],
  );
  return terms.length ? terms.slice(0, 100) : DEFAULT_CALL_KEYTERMS;
}

function text(value: unknown, fallback: string, max: number): string {
  if (typeof value !== 'string') return fallback;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > max) return fallback;
  return trimmed;
}

/** The call settings for this business. A bad row is ignored and its default stands. */
export async function loadCallSettings(scope: BusinessScope): Promise<CallSettings> {
  const rows = await scope.tx
    .select({ key: settings.key, value: settings.value })
    .from(settings)
    .where(and(eq(settings.businessId, scope.businessId), like(settings.key, 'call.%')));
  const stored = new Map(rows.map((row) => [row.key, row.value]));
  const fallback = stored.get(CALL_SETTING_KEYS.businessFallback);
  const voice = stored.get(CALL_SETTING_KEYS.voice);
  const ben = stored.get(CALL_SETTING_KEYS.benPhone);
  const benPhone =
    (typeof ben === 'string' ? parsePhone(ben) : null) ??
    (typeof fallback === 'string' ? parsePhone(fallback) : null);
  const officeSip = parseOfficeSip(stored.get(CALL_SETTING_KEYS.officeSip));
  return {
    enabled: stored.get(CALL_SETTING_KEYS.enabled) !== false,
    recording: stored.get(CALL_SETTING_KEYS.recording) !== false,
    recordingNotice: text(stored.get(CALL_SETTING_KEYS.recordingNotice), DEFAULT_RECORDING_NOTICE, 240),
    businessFallback: typeof fallback === 'string' ? parsePhone(fallback) : null,
    benPhone,
    officeSip,
    officeLeg: officeSip ?? benPhone,
    inboundHours: parseInboundHours(stored.get(CALL_SETTING_KEYS.inboundHours)) ?? 'office',
    newCallerScreen: parseNewCallerScreen(stored.get(CALL_SETTING_KEYS.newCallerScreen)) ?? 'screen',
    missedCallText: text(stored.get(CALL_SETTING_KEYS.missedCallText), DEFAULT_MISSED_CALL_TEXT, 480),
    customerMissedText: text(
      stored.get(CALL_SETTING_KEYS.customerMissedText),
      DEFAULT_CUSTOMER_MISSED_TEXT,
      480,
    ),
    voice: typeof voice === 'string' && VOICE.test(voice) ? voice : DEFAULT_CALL_VOICE,
    poolNumbers: poolOf(stored.get(CALL_SETTING_KEYS.poolNumbers)),
    maskedGraceDays: graceDays(stored.get(CALL_SETTING_KEYS.maskedGraceDays)),
    callbackTargetMinutes: target(stored.get(CALL_SETTING_KEYS.callbackTargetMinutes)),
    keyterms: keytermsOf(stored.get(CALL_SETTING_KEYS.keyterms)),
    callTaskOnNewLead: stored.get(CALL_SETTING_KEYS.callTaskOnNewLead) === true,
  };
}

function graceDays(value: unknown): number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 90
    ? value
    : DEFAULT_MASKED_GRACE_DAYS;
}

function target(value: unknown): number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 480
    ? value
    : DEFAULT_CALLBACK_TARGET_MINUTES;
}
