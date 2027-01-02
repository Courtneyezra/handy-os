/**
 * The settings the operator program may write: the ones a first production deploy needs and no screen
 * sets (the go-live checklist's gap G2). A closed list. Each key names the owning package's checked
 * setter, which holds the value to its shape and calls the one settings writer, so every change is in
 * the setting's history. A key that is not here is refused: the founder's settings are changed on
 * their screen, with their preview and co-sign.
 */
import type { Actor, MoneySettingKey, MoneySettingValue } from '@handy-os/contracts';
import {
  CallSettingError,
  CommsSettingError,
  setApprovedTemplates,
  setCallSetting,
  setPublicOrigin,
  setSenderSwitch,
  setWaitingNoticeSetting,
  type CallSettingName,
} from '@handy-os/comms';
import {
  RETENTION_KINDS,
  RetentionSettingError,
  setPrivacyContact,
  setRetentionDays,
  setRetentionEnabled,
  type RetentionKind,
} from '@handy-os/compliance';
import type { BusinessScope } from '@handy-os/db';
import { setStaffHandbackMinutes, StaffHandbackError } from '@handy-os/desk';
import { MoneySettingError, setMoneySetting } from '@handy-os/money';
import {
  MatchingSettingError,
  setHandycamEnabled,
  setUpkeepScoreEnabled,
  setOutreachEnabled,
  QuoteWaitSettingError,
  setAllocationSetting,
  setHandBackMinutes,
  setGooglePlaceId,
  setReviewUrl,
  setOfferTimeoutMinutes,
  setQuoteWaitSetting,
} from '@handy-os/orchestration';
import {
  QuotingSettingError,
  setCostAssumptions,
  setQuotingSetting,
  type CostAssumptions,
  type QuoteSendWait,
} from '@handy-os/quoting';
import { AvailabilitySettingError, setAvailabilitySetting } from '@handy-os/scheduling';
import { ZodError } from 'zod';
import { OperatorRefusal } from './operator-refusal';

type Written = Promise<{ changed: boolean }>;

/** How `--value` is read for a key: as typed, as JSON, as true or false, or as a whole number. */
type ValueKind = 'text' | 'json' | 'switch' | 'integer';

interface SettingRule {
  /** The key, or for a family what to type in its place. */
  readonly key: string;
  readonly kind: ValueKind;
  readonly about: string;
  /** A family of keys made from a name: the name is the first group. */
  readonly family?: RegExp;
  /** A text key whose empty value is meaningful, so `--value ""` is taken and not refused. */
  readonly blank?: boolean;
  /** The owning package's setter. It checks the value; `name` is the key, or a family's name. */
  readonly write: (scope: BusinessScope, value: unknown, by: Actor, name: string) => Written;
  /** Said before the change when the value given has a consequence worth reading twice. */
  readonly warning?: (value: unknown) => string | null;
}

const call =
  (name: CallSettingName): SettingRule['write'] =>
  (scope, value, by) =>
    setCallSetting(scope, name, value, by);

const money =
  <K extends MoneySettingKey>(key: K): SettingRule['write'] =>
  (scope, value, by) =>
    setMoneySetting(scope, key, value as MoneySettingValue<K>, by);

/** A quote-wait setting: a count of working minutes, or one of the customer's fixed lines. */
const quoteWait = (key: string, kind: 'integer' | 'text', about: string): SettingRule => ({
  key,
  kind,
  about,
  write: (scope, value, by) => setQuoteWaitSetting(scope, key, value, by),
});

/** A waiting-notice setting: a count of working minutes, or the owner's handset. */
const waitingNotice = (key: string, kind: 'integer' | 'text', about: string): SettingRule => ({
  key,
  kind,
  about,
  write: (scope, value, by) => setWaitingNoticeSetting(scope, key, value, by),
});

/** A diary setting: the confirmed week and its weekly question, and the minutes kept in a day. */
const availability = (key: string, kind: 'integer' | 'text', about: string): SettingRule => ({
  key,
  kind,
  about,
  write: (scope, value, by) => setAvailabilitySetting(scope, key, value, by),
});

export const OPERATOR_SETTINGS: readonly SettingRule[] = [
  { key: 'call.ben_e164', kind: 'text', about: "Ben's handset, E.164", write: call('benPhone') },
  {
    key: 'call.business_fallback_e164',
    kind: 'text',
    about: "the office handset used when Ben's is unset, E.164",
    write: call('businessFallback'),
  },
  {
    key: 'call.office_sip',
    kind: 'text',
    about:
      "the office softphone's SIP address, sip:<user>@<domain>.sip.twilio.com; set, it is rung instead of either handset",
    write: call('officeSip'),
  },
  {
    key: 'call.inbound_hours',
    kind: 'text',
    about:
      'when an inbound call rings anyone: office (weekdays 08:00 to 18:00) or always; outside them the caller gets the missed-call text and the voicemail',
    write: call('inboundHours'),
  },
  {
    key: 'call.ringback_minutes',
    kind: 'integer',
    about:
      'minutes after the office rang a customer in which their call back rings the office first, whoever holds their job (10); 0 turns it off',
    write: call('ringbackMinutes'),
  },
  {
    key: 'call.min_talk_seconds',
    kind: 'integer',
    about: "seconds a connected call must last before it closes Ben's call cards (20)",
    write: call('minTalkSeconds'),
  },
  {
    key: 'call.office_ring_seconds',
    kind: 'integer',
    about:
      'seconds the office rings for a live caller or a call we place after Ready, 15 to 60 (40); a handset with a voicemail rings no longer than 25',
    write: call('officeRingSeconds'),
  },
  {
    key: 'call.heads_up_seconds',
    kind: 'integer',
    about:
      'seconds the office has to tap Ready on a call we place before it counts as a miss, 30 to 150 (120)',
    write: call('headsUpSeconds'),
  },
  {
    key: 'call.line_wait_minutes',
    kind: 'integer',
    about:
      'minutes a call we place waits in the office line, behind live callers and older calls, before it counts as a miss, 3 to 30 (10)',
    write: call('lineWaitMinutes'),
  },
  {
    key: 'call.alert_pushover_keys',
    kind: 'json',
    about:
      'who is sent a push alert about a call: a JSON list of Pushover user keys; an empty list sends none',
    write: call('alertPushoverKeys'),
  },
  {
    key: 'call.pool_numbers',
    kind: 'json',
    about: 'the masked-number pool: a JSON list of UK mobiles in E.164',
    write: call('poolNumbers'),
  },
  {
    key: 'call.recording_notice',
    kind: 'text',
    about:
      'a sentence both legs hear before a recorded call; an empty value (--value "") is the default and says nothing',
    blank: true,
    write: call('recordingNotice'),
  },
  {
    key: 'app.public_origin',
    kind: 'text',
    about: "the app's https origin, no path",
    write: (scope, value, by) => setPublicOrigin(scope, value as string, by),
  },
  {
    key: 'comms.approved_templates',
    kind: 'json',
    about:
      'the map of template purpose to approved ContentSid; it replaces every purpose the code sends and keeps a stored one it no longer sends as it is',
    write: setApprovedTemplates,
  },
  {
    key: 'comms.senders.<sender>.enabled',
    kind: 'switch',
    about: 'one sender on (true) or off (false)',
    family: /^comms\.senders\.(.+)\.enabled$/,
    write: (scope, value, by, sender) => setSenderSwitch(scope, sender, value as boolean, by),
    warning: (value) => (value === false ? 'Off, the gate refuses every send from this sender.' : null),
  },
  {
    key: 'invoice.whatsapp_template',
    kind: 'json',
    about: 'the approved invoice template: { "id": "HX...", "variables": { "1": "number" } }',
    write: money('invoice.whatsapp_template'),
  },
  {
    key: 'invoice.reminder_whatsapp_template',
    kind: 'json',
    about: 'the same, for the balance reminder',
    write: money('invoice.reminder_whatsapp_template'),
  },
  { key: 'vat.scheme', kind: 'text', about: 'standard or flat_rate', write: money('vat.scheme') },
  {
    key: 'vat.flat_rate_bps',
    kind: 'integer',
    about: 'the Flat Rate Scheme percentage in basis points (9.5% is 950)',
    write: money('vat.flat_rate_bps'),
  },
  {
    key: 'cis.employer_reference',
    kind: 'text',
    about: "the business's employer reference with HMRC",
    write: money('cis.employer_reference'),
  },
  {
    key: 'quoting.cost_assumptions',
    kind: 'json',
    about:
      'the cost assumptions: { "version", "providerFeeBps", "providerFixedPence", "additionalTravelPence", "reserveBps" } and optionally "unprofiledHandymanVat": "not_registered" or "registered"',
    write: async (scope, value, by) => {
      const { changed } = await setCostAssumptions(scope, value as CostAssumptions, by);
      return { changed };
    },
  },
  {
    key: 'quoting.send_wait',
    kind: 'json',
    about:
      'how long a price Handy approves itself waits before its link goes, drawn once for each quote version: { "minMinutes", "maxMinutes" }, 0 to 60 ({ 3, 8 }); 0 and 0 send it at once',
    write: (scope, value, by) => setQuotingSetting(scope, 'quoting.send_wait', value as QuoteSendWait, by),
  },
  {
    key: 'quoting.second_follow_up.enabled',
    kind: 'switch',
    about:
      'the second quote follow-up ("your quote\'s still there", 9 AM the next day) on (true) or off (false); the first follow-up is not changed',
    write: (scope, value, by) =>
      setQuotingSetting(scope, 'quoting.second_follow_up.enabled', value as boolean, by),
    warning: (value) =>
      value === true
        ? 'On, the second follow-up goes to a customer offered the way to refuse quote reminders on the number or address the quote went to, who has not refused. It reads as marketing: switch it on only once that offer is sent.'
        : null,
  },
  {
    key: 'compliance.retention_enabled',
    kind: 'switch',
    about: 'the retention sweep on (true) or off (false)',
    write: (scope, value, by) => setRetentionEnabled(scope, value as boolean, by),
    warning: (value) =>
      value === true
        ? 'On, the hourly sweep removes every record that has outlived its retention period. What it removes cannot be brought back.'
        : null,
  },
  {
    key: 'compliance.retention.<kind>_days',
    kind: 'integer',
    about: `how many days one kind of record is kept (${RETENTION_KINDS.join(', ')})`,
    family: /^compliance\.retention\.([a-z_]+)_days$/,
    write: (scope, value, by, kind) => setRetentionDays(scope, kind as RetentionKind, value as number, by),
  },
  {
    key: 'visits.upkeep_score_enabled',
    kind: 'switch',
    about:
      "the tenant's upkeep score, 1 to 5, on (true) or off (false): set on a visit and shown to the landlord",
    write: (scope, value, by) => setUpkeepScoreEnabled(scope, value, by),
    warning: (value) =>
      value === true
        ? 'On, each visit to a lived-in home is scored for how the tenant keeps it, and the landlord sees the score. Switch it on only after advice on scoring tenants.'
        : null,
  },
  {
    key: 'handyman.handycam',
    kind: 'switch',
    about:
      "HandyCam on (true) or off (false): the centre button in the handyman app, where Amend job films extra work on a booked job, and, for customers, the extra-work section of an open quote link drawn as the payer's approval page",
    write: (scope, value, by) => setHandycamEnabled(scope, value, by),
  },
  {
    key: 'compliance.privacy_contact',
    kind: 'json',
    about:
      'who the privacy notice says to write to: { "email": "...", "postalAddress": "..." }, either one null',
    write: setPrivacyContact,
  },
  waitingNotice(
    'desk.waiting_notice.approver_minutes',
    'integer',
    'working minutes a card that blocks a customer waits before Ben is sent a WhatsApp (5)',
  ),
  waitingNotice(
    'desk.waiting_notice.owner_minutes',
    'integer',
    'working minutes it waits before the owner is sent one (20)',
  ),
  waitingNotice(
    'desk.waiting_notice.owner_e164',
    'text',
    "the owner's handset for that notice, E.164; unset, the owner is not told",
  ),
  quoteWait(
    'quote_wait.promise_minutes',
    'integer',
    "the time the wait line promises a handyman's price in, in working minutes (60); change quote_wait.line with it",
  ),
  quoteWait(
    'quote_wait.update_minutes',
    'integer',
    'working minutes after the wait message before the one update goes (45)',
  ),
  quoteWait(
    'quote_wait.alert_minutes',
    'integer',
    'working minutes after the wait message before Ben is told the customer is still waiting (90)',
  ),
  quoteWait(
    'quote_wait.line',
    'text',
    'the wait message when a handyman has to price the job, in working hours',
  ),
  quoteWait('quote_wait.update_line', 'text', 'the one update when the price has still not gone'),
  quoteWait(
    'quote_wait.closed_line',
    'text',
    'the wait message when the promised time does not fit in working hours',
  ),
  quoteWait('quote_wait.no_handyman_line', 'text', 'the wait message when nobody can be offered the job'),
  quoteWait('quote_wait.review_line', 'text', 'what the customer is told while a person checks their price'),
  {
    key: 'aftercare.review_url',
    kind: 'text',
    about:
      'the https link the aftercare skill sends once to a customer whose job went well, to leave a review; empty clears it and the ask stands down',
    blank: true,
    write: (scope, value, by) => setReviewUrl(scope, value, by),
  },
  {
    key: 'aftercare.google_place_id',
    kind: 'text',
    about:
      'the business\u2019s Google place id (ChIJ...): the Review link setting then proposes its write-a-review address; empty clears it',
    blank: true,
    write: (scope, value, by) => setGooglePlaceId(scope, value, by),
  },
  {
    key: 'outreach.enabled',
    kind: 'switch',
    about:
      'the outreach skill on (true) or off (false): it emails past customers, partners and referred friends from its own clock',
    write: (scope, value, by) => setOutreachEnabled(scope, value, by),
    warning: (value) =>
      value === true
        ? 'On, the agent emails past customers whose last job ended long ago, and anyone a person adds as a partner or a referral, five new people a day at most. Each message goes through the marketing gate, which refuses anyone who stopped us or never agreed.'
        : null,
  },
  {
    key: 'matching.offer_timeout_minutes',
    kind: 'integer',
    about: 'working minutes a handyman has to answer an offer before it moves on (30)',
    write: (scope, value, by) => setOfferTimeoutMinutes(scope, value, by),
  },
  {
    key: 'picks.hand_back_minutes',
    kind: 'integer',
    about: 'minutes a handyman booked by a payment has to hand the job back with no bar (60)',
    write: (scope, value, by) => setHandBackMinutes(scope, value, by),
  },
  {
    key: 'desk.staff_handback_minutes',
    kind: 'integer',
    about:
      'working minutes (8am to 8pm) a customer waits on a chat a staff message took before the AI answers them, 0 to 240 (10); 0 keeps the chat with staff until they release it',
    write: (scope, value, by) => setStaffHandbackMinutes(scope, { minutes: value as number, by }),
  },
  {
    key: 'allocation.strategy',
    kind: 'text',
    about:
      "who a job goes to: as_built (today's rules, the way back), full_days, short_drives, soonest or fair_share (as_built)",
    write: (scope, value, by) => setAllocationSetting(scope, 'allocation.strategy', value, by),
  },
  {
    key: 'allocation.head_start_minutes',
    kind: 'integer',
    about: "minutes the packer's pick hears of a Feed job before the rest; 0 alerts everyone at once (10)",
    write: (scope, value, by) => setAllocationSetting(scope, 'allocation.head_start_minutes', value, by),
  },
  {
    key: 'allocation.late_handback',
    kind: 'text',
    about:
      'a hand-back inside 48 hours while the packer is on: last_in_line for 7 days, or bar (last_in_line)',
    write: (scope, value, by) => setAllocationSetting(scope, 'allocation.late_handback', value, by),
  },
  {
    key: 'allocation.team_days',
    kind: 'text',
    about:
      "two handymen on one day, only when no single handyman can do a job in the customer's time frame: off or only_when_needed (off); it stays off here until the partner is paid and told",
    // The partner's pay, notice and hand-back are not built: switching it on would pay the lead for the partner's work.
    write: (scope, value, by) => {
      if (value !== 'off')
        throw new MatchingSettingError(
          'allocation.team_days stays off until a partner is paid, told and can hand back their part',
        );
      return setAllocationSetting(scope, 'allocation.team_days', value, by);
    },
  },
  {
    key: 'allocation.two_visits',
    kind: 'text',
    about:
      'a job no team day can take booked as two visits on two days with two handymen: off or when_no_team_day (off); it stays off here until the partner is paid and told',
    // The same gaps as team days, and the customer's page does not yet name the second visit.
    write: (scope, value, by) => {
      if (value !== 'off')
        throw new MatchingSettingError(
          'allocation.two_visits stays off until a partner is paid, told and can hand back their part',
        );
      return setAllocationSetting(scope, 'allocation.two_visits', value, by);
    },
  },
  availability(
    'availability.vouch_days',
    'integer',
    "days a handyman's confirmed usual week stays open to customers (14)",
  ),
  availability(
    'availability.nudge_weekday',
    'integer',
    'the weekday each handyman is asked whether his usual week still stands, 0 Sunday to 6 Saturday (0)',
  ),
  availability('availability.nudge_uk_time', 'text', 'the UK time that question is sent, HH:MM (18:00)'),
  availability(
    'scheduling.between_jobs_minutes',
    'integer',
    'minutes of drive and spare time a half day keeps between two jobs (45)',
  ),
  availability(
    'scheduling.collection_minutes',
    'integer',
    'minutes a job with parts we supply books on top for a materials trip (30)',
  ),
];

function read(kind: ValueKind, key: string, raw: string, blank = false): unknown {
  const text = raw.trim();
  if (kind === 'text') {
    if (!text && !blank) throw new OperatorRefusal(`--value for ${key} must not be empty`);
    return text;
  }
  if (kind === 'switch') {
    if (text !== 'true' && text !== 'false')
      throw new OperatorRefusal(`--value for ${key} must be true or false`);
    return text === 'true';
  }
  if (kind === 'integer') {
    if (!/^\d{1,9}$/.test(text)) throw new OperatorRefusal(`--value for ${key} must be a whole number`);
    return Number(text);
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new OperatorRefusal(`--value for ${key} must be JSON`);
  }
}

/** A setter's refusal of the value, as this program's refusal; anything else is a failure and is rethrown. */
function refusalOf(key: string, error: unknown): unknown {
  if (error instanceof ZodError)
    return new OperatorRefusal(
      `setting ${key}: ${error.issues
        .map((issue) => `${issue.path.join('.') || 'value'}: ${issue.message}`)
        .join('; ')}`,
    );
  if (
    error instanceof CallSettingError ||
    error instanceof CommsSettingError ||
    error instanceof MoneySettingError ||
    error instanceof MatchingSettingError ||
    error instanceof QuoteWaitSettingError ||
    error instanceof AvailabilitySettingError ||
    error instanceof StaffHandbackError ||
    error instanceof RetentionSettingError ||
    error instanceof QuotingSettingError
  )
    return new OperatorRefusal(error.message);
  return error;
}

export interface SettingChange {
  key: string;
  warning: string | null;
  write(scope: BusinessScope, by: Actor): Written;
}

/** The change a key and its typed value ask for, or a refusal: an unlisted key, or a value that does not read. */
export function settingChange(key: string, raw: string): SettingChange {
  for (const entry of OPERATOR_SETTINGS) {
    const name = entry.family ? entry.family.exec(key)?.[1] : entry.key === key ? key : undefined;
    if (name === undefined) continue;
    const value = read(entry.kind, key, raw, entry.blank);
    return {
      key,
      warning: entry.warning?.(value) ?? null,
      write: async (scope, by) => {
        try {
          return await entry.write(scope, value, by, name);
        } catch (error) {
          throw refusalOf(key, error);
        }
      },
    };
  }
  throw new OperatorRefusal(
    `${JSON.stringify(key)} is not a setting this program writes. It writes:\n${OPERATOR_SETTINGS.map(
      (entry) => `  ${entry.key}`,
    ).join('\n')}`,
  );
}
