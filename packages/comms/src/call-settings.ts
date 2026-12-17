/**
 * The call bridge's settings. Each is one typed row in `settings` under `call.<name>`. A row that
 * does not hold a valid value is ignored and the default stands.
 *
 *   call.bridge_enabled           switch. Default on. Off, nothing is dialled.
 *   call.recording                switch. Default on, because a call is recorded. Read when the
 *                                 call starts, and that call keeps the decision.
 *   call.recording_notice         a sentence both legs hear before a recorded call is connected.
 *                                 Unset or empty, the default, nothing is said: a call is recorded
 *                                 without a spoken notice (the founder, 23 Nov 2026), and nothing is
 *                                 played before the phone rings.
 *   call.business_fallback_e164   the office handset used when call.ben_e164 is unset.
 *                                 Unset, that leg is skipped. The number the customer already
 *                                 dialled is never used here.
 *   call.office_sip               a SIP address the office is rung on, on the business's own Twilio
 *                                 SIP domain (`sip:<user>@<domain>.sip.twilio.com`), for a softphone.
 *                                 Set, it is the office leg of every bridged call, ahead of
 *                                 call.ben_e164 and call.business_fallback_e164. Unset, they stand.
 *   call.inbound_hours            when an inbound call rings anyone: `office` (the default) or `always`.
 *   call.ringback_minutes         how long after the office rang a customer their call back rings
 *                                 the office first, whoever holds their job. Default 10; 0, never.
 *   call.min_talk_seconds         how long a connected call must last to count as the conversation
 *                                 that closes Ben's call cards. Default 20.
 *   call.alert_pushover_keys      the Pushover user keys of the people sent a push alert about a
 *                                 call (Ben, the founder). Empty until configured: no alert is sent.
 *   call.office_ring_seconds      how long the office rings for a live caller, and for a call we place
 *                                 after Ready. Default 40; 15 to 60. A handset (not the softphone) may
 *                                 have a voicemail that answers first, so it rings 25 at most.
 *   call.heads_up_seconds         how long the office has to tap Ready on a call we place before it is a
 *                                 miss. Default 120; 30 to 150.
 *   call.missed_call_text         read but not sent: a missed inbound call is told in the business's
 *                                 "we" words inside the WhatsApp window, else by the approved
 *                                 missed-call template (`missed_call_utility_v3`, or v2 until v3 is
 *                                 approved) once it is configured.
 *   call.customer_missed_text     the one text when the customer does not answer a call the
 *                                 handyman placed.
 *   call.voice                    the text-to-speech voice for anything the bridge says.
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

/** No recording notice is spoken unless the business sets one (the founder, 23 Nov 2026). */
export const DEFAULT_RECORDING_NOTICE = '';
/** How long after the office rang a customer their call back rings the office first. */
export const DEFAULT_RINGBACK_MINUTES = 10;
/** Seconds the office rings, and the bounds a setting may take. */
export const DEFAULT_OFFICE_RING_SECONDS = 40;
export const MIN_OFFICE_RING_SECONDS = 15;
export const MAX_OFFICE_RING_SECONDS = 60;
/** A handset may have a voicemail that picks up soon after this, so its ring is capped here. */
export const HANDSET_RING_SECONDS = 25;
/** How long a call we place waits for Ready once its heads-up is sent. */
export const DEFAULT_HEADS_UP_SECONDS = 120;
export const MIN_HEADS_UP_SECONDS = 30;
export const MAX_HEADS_UP_SECONDS = 150;
/** How long calls we place wait in the office's one line, from the moment they are placed. */
export const DEFAULT_LINE_WAIT_MINUTES = 10;
export const MIN_LINE_WAIT_MINUTES = 3;
export const MAX_LINE_WAIT_MINUTES = 30;
/** A call still in line this long after it was placed tells the customer the office is finishing a call. */
export const LINE_NOTICE_SECONDS = 120;
/** How long a connected call must last to count as a conversation. */
export const DEFAULT_MIN_TALK_SECONDS = 20;
/** The same words as the desk's missed-call line, until a row replaces them. */
export const DEFAULT_MISSED_CALL_TEXT =
  "Handy Services here. Sorry we missed your call just now. Reply here with what needs doing and we'll take it from there.";
/** The same words as the desk's line for a customer who missed a bridged call, until a row replaces them. */
export const DEFAULT_CUSTOMER_MISSED_TEXT =
  "Handy Services here. We tried to give you a ring just now. Reply here with what needs doing, or send us a few photos or a quick video of the job and we'll get it priced up.";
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

export interface CallSettings {
  /** Off, the bridge dials nobody. */
  enabled: boolean;
  /** Off, a call is not recorded. */
  recording: boolean;
  /** Said to both legs before a recorded call is connected. Empty, the default, nothing is said. */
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
   * Minutes after the office rang a customer (a call the system placed for it, or one dialled by hand
   * from the softphone) in which their call back rings the office first, whoever holds their job.
   * Zero, a call back is routed like any other call.
   */
  ringbackMinutes: number;
  /** Seconds a connected call must last before it closes the call cards on its conversation. */
  minTalkSeconds: number;
  /** The Pushover user keys a call alert is pushed to. Empty, no alert is sent. */
  alertPushoverKeys: readonly string[];
  /** Seconds the office leg rings (`call.office_ring_seconds`), before the handset cap. */
  officeRingSeconds: number;
  /** Seconds the office has to tap Ready on a call we place. */
  headsUpSeconds: number;
  lineWaitMinutes: number;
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
  ringbackMinutes: DEFAULT_RINGBACK_MINUTES,
  minTalkSeconds: DEFAULT_MIN_TALK_SECONDS,
  alertPushoverKeys: [],
  officeRingSeconds: DEFAULT_OFFICE_RING_SECONDS,
  headsUpSeconds: DEFAULT_HEADS_UP_SECONDS,
  lineWaitMinutes: DEFAULT_LINE_WAIT_MINUTES,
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
  ringbackMinutes: 'call.ringback_minutes',
  minTalkSeconds: 'call.min_talk_seconds',
  alertPushoverKeys: 'call.alert_pushover_keys',
  officeRingSeconds: 'call.office_ring_seconds',
  headsUpSeconds: 'call.heads_up_seconds',
  lineWaitMinutes: 'call.line_wait_minutes',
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
/** A Pushover user or group key: thirty letters and digits. */
const PUSHOVER_KEY = /^[A-Za-z0-9]{30}$/;

/** The Pushover keys exactly as given when every one is a key, each once; else null. */
export function parsePushoverKeys(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.length > 10) return null;
  if (!value.every((entry): entry is string => typeof entry === 'string' && PUSHOVER_KEY.test(entry)))
    return null;
  return [...new Set(value)];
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
    ringbackMinutes: whole(stored.get(CALL_SETTING_KEYS.ringbackMinutes), 0, 120, DEFAULT_RINGBACK_MINUTES),
    minTalkSeconds: whole(stored.get(CALL_SETTING_KEYS.minTalkSeconds), 0, 600, DEFAULT_MIN_TALK_SECONDS),
    alertPushoverKeys: parsePushoverKeys(stored.get(CALL_SETTING_KEYS.alertPushoverKeys)) ?? [],
    officeRingSeconds: whole(
      stored.get(CALL_SETTING_KEYS.officeRingSeconds),
      MIN_OFFICE_RING_SECONDS,
      MAX_OFFICE_RING_SECONDS,
      DEFAULT_OFFICE_RING_SECONDS,
    ),
    headsUpSeconds: whole(
      stored.get(CALL_SETTING_KEYS.headsUpSeconds),
      MIN_HEADS_UP_SECONDS,
      MAX_HEADS_UP_SECONDS,
      DEFAULT_HEADS_UP_SECONDS,
    ),
    lineWaitMinutes: whole(
      stored.get(CALL_SETTING_KEYS.lineWaitMinutes),
      MIN_LINE_WAIT_MINUTES,
      MAX_LINE_WAIT_MINUTES,
      DEFAULT_LINE_WAIT_MINUTES,
    ),
    businessFallback: typeof fallback === 'string' ? parsePhone(fallback) : null,
    benPhone,
    officeSip,
    officeLeg: officeSip ?? benPhone,
    inboundHours: parseInboundHours(stored.get(CALL_SETTING_KEYS.inboundHours)) ?? 'office',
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

/** A whole number within its bounds as stored, else the default. */
function whole(value: unknown, min: number, max: number, fallback: number): number {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max
    ? value
    : fallback;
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
