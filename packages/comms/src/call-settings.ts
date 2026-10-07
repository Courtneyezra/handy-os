/**
 * The call bridge's settings. Each is one typed row in `settings` under `call.<name>`. A row that
 * does not hold a valid value is ignored and the default stands.
 *
 *   call.bridge_enabled           switch. Default on. Off, nothing is dialled.
 *   call.recording                switch. Default on, because a call is recorded. Read when the
 *                                 call starts, and that call keeps the decision.
 *   call.recording_notice         the sentence both legs hear before a recorded call is connected.
 *   call.business_fallback_e164   the office handset an inbound call rings after the assignee.
 *                                 Unset, that leg is skipped. The number the customer already
 *                                 dialled is never used here.
 *   call.missed_call_text         the one text when an inbound call does not connect.
 *   call.customer_missed_text     the one text when the customer does not answer a call the
 *                                 handyman placed.
 *   call.voice                    the text-to-speech voice for the notice and the whisper.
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
  missedCallText: string;
  customerMissedText: string;
  voice: string;
}

export const DEFAULT_CALL_SETTINGS: CallSettings = {
  enabled: true,
  recording: true,
  recordingNotice: DEFAULT_RECORDING_NOTICE,
  businessFallback: null,
  benPhone: null,
  missedCallText: DEFAULT_MISSED_CALL_TEXT,
  customerMissedText: DEFAULT_CUSTOMER_MISSED_TEXT,
  voice: DEFAULT_CALL_VOICE,
};

const KEYS = {
  enabled: 'call.bridge_enabled',
  recording: 'call.recording',
  recordingNotice: 'call.recording_notice',
  businessFallback: 'call.business_fallback_e164',
  benPhone: 'call.ben_e164',
  missedCallText: 'call.missed_call_text',
  customerMissedText: 'call.customer_missed_text',
  voice: 'call.voice',
} as const;

const VOICE = /^[A-Za-z0-9._-]{1,40}$/;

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
  const fallback = stored.get(KEYS.businessFallback);
  const voice = stored.get(KEYS.voice);
  const ben = stored.get(KEYS.benPhone);
  return {
    enabled: stored.get(KEYS.enabled) !== false,
    recording: stored.get(KEYS.recording) !== false,
    recordingNotice: text(stored.get(KEYS.recordingNotice), DEFAULT_RECORDING_NOTICE, 240),
    businessFallback: typeof fallback === 'string' ? parsePhone(fallback) : null,
    benPhone:
      (typeof ben === 'string' ? parsePhone(ben) : null) ??
      (typeof fallback === 'string' ? parsePhone(fallback) : null),
    missedCallText: text(stored.get(KEYS.missedCallText), DEFAULT_MISSED_CALL_TEXT, 480),
    customerMissedText: text(stored.get(KEYS.customerMissedText), DEFAULT_CUSTOMER_MISSED_TEXT, 480),
    voice: typeof voice === 'string' && VOICE.test(voice) ? voice : DEFAULT_CALL_VOICE,
  };
}
