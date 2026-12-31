/**
 * The checked setters for the comms settings that have no screen: the operator-supported call
 * settings, the app's public origin, the approved-template overrides and a sender's switch. Each
 * holds the value to what its reader accepts and writes it through the one settings writer, so the change is in the
 * setting's history. Setting a value to what it already is changes nothing and records nothing.
 *
 * Proved by settings.test.ts.
 */
import { isDeepStrictEqual } from 'node:util';
import {
  APPROVED_TEMPLATES,
  APPROVED_TEMPLATE_SETTING,
  CONTENT_SID,
  PROPOSED_TEMPLATES,
  type Actor,
} from '@handy-os/contracts';
import { readSettingHistory, schema, writeSetting, type BusinessScope } from '@handy-os/db';
import { parsePhone } from '@handy-os/identity';
import { and, eq, isNotNull } from 'drizzle-orm';
import {
  CALL_SETTING_KEYS,
  INBOUND_HOURS,
  parseInboundHours,
  parseOfficeSip,
  parsePushoverKeys,
  MAX_HEADS_UP_SECONDS,
  MAX_LINE_WAIT_MINUTES,
  MIN_LINE_WAIT_MINUTES,
  MAX_OFFICE_RING_SECONDS,
  MIN_HEADS_UP_SECONDS,
  MIN_OFFICE_RING_SECONDS,
} from './call-settings';
import { KNOWN_SUPPLIERS_SETTING, knownSupplierAddresses, supplierAddress } from './prefilter';
import { lockMasking } from './masked-sessions';
import { isSwitchable, senderEntry, senderSwitchKey, type SenderKey } from './sender-registry';

const { contractorProfiles, settings } = schema;

const PUBLIC_ORIGIN = 'app.public_origin';

/** A comms setting was given a value its reader would ignore or misread, so it is refused. */
export class CommsSettingError extends Error {
  constructor(
    readonly key: string,
    problem: string,
  ) {
    super(`setting ${key}: ${problem}`);
    this.name = 'CommsSettingError';
  }
}

/**
 * Set the app's public origin (`app.public_origin`): what a handyman's notice, his invitation and a
 * quote link are built on. An https origin exactly as a browser spells it: no path, no trailing
 * slash, lower case.
 */
export async function setPublicOrigin(
  scope: BusinessScope,
  origin: string,
  by: Actor,
): Promise<{ changed: boolean }> {
  const parsed = typeof origin === 'string' && URL.canParse(origin) ? new URL(origin) : null;
  if (parsed?.protocol !== 'https:' || parsed.origin !== origin)
    throw new CommsSettingError(PUBLIC_ORIGIN, 'an https origin with no path is needed, in lower case');
  const { changed } = await writeSetting(scope, { key: PUBLIC_ORIGIN, value: origin, by });
  return { changed };
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

const isContentSid = (value: unknown): value is string =>
  typeof value === 'string' && CONTENT_SID.test(value);

/**
 * Set the approved-template overrides (`comms.approved_templates`): the value given replaces every
 * purpose the code sends (`APPROVED_TEMPLATES` or `PROPOSED_TEMPLATES`) in the one held, and every id
 * is a ContentSid. An approved purpose takes its ContentSid, bare or as `{ "id" }`. A proposed purpose
 * takes only `{ "id", "approved": true }`: entering a SID alone does not attest that Meta approved
 * that copy, so it is refused here rather than stored and silently never sent.
 *
 * A stored purpose the code no longer sends, such as a template renamed for new words, is kept exactly
 * as stored whether or not it is given, so a rollback to code that sends it still finds its approval.
 * Given, it must be as stored; any other purpose the code does not send is refused.
 */
export async function setApprovedTemplates(
  scope: BusinessScope,
  value: unknown,
  by: Actor,
): Promise<{ changed: boolean }> {
  const refuse = (problem: string) => new CommsSettingError(APPROVED_TEMPLATE_SETTING, problem);
  if (!isRecord(value)) throw refuse('an object of purpose to template is needed');
  const [row] = await scope.tx
    .select({ value: settings.value })
    .from(settings)
    .where(and(eq(settings.businessId, scope.businessId), eq(settings.key, APPROVED_TEMPLATE_SETTING)))
    .for('update');
  const sent = (purpose: string) =>
    Object.hasOwn(PROPOSED_TEMPLATES, purpose) || Object.hasOwn(APPROVED_TEMPLATES, purpose);
  const held = row?.value;
  const kept = Object.entries(isRecord(held) ? held : {}).filter(([purpose]) => !sent(purpose));
  const checked: Record<string, unknown> = Object.fromEntries(kept);
  for (const [purpose, entry] of Object.entries(value)) {
    const proposed = Object.hasOwn(PROPOSED_TEMPLATES, purpose);
    if (!sent(purpose)) {
      if (!Object.hasOwn(checked, purpose))
        throw refuse(`${JSON.stringify(purpose)} is not a template purpose`);
      if (!isDeepStrictEqual(entry, checked[purpose]))
        throw refuse(
          `${JSON.stringify(purpose)} is stored but the code no longer sends it: it is kept as stored and cannot be changed`,
        );
      continue;
    }
    if (!proposed && isContentSid(entry)) {
      checked[purpose] = entry;
      continue;
    }
    const extra = isRecord(entry)
      ? Object.keys(entry).filter((name) => name !== 'id' && name !== 'approved')
      : [];
    if (!isRecord(entry) || !isContentSid(entry.id) || extra.length)
      throw refuse(
        proposed
          ? `${purpose} needs { "id": "<HX ContentSid>", "approved": true }`
          : `${purpose} needs its HX ContentSid, bare or as { "id" }`,
      );
    if (entry.approved !== undefined && entry.approved !== true)
      throw refuse(`${purpose}: "approved" can only be true; leave the purpose out until it is`);
    if (proposed && entry.approved !== true)
      throw refuse(`${purpose} is proposed copy: it needs "approved": true beside its id`);
    checked[purpose] = entry.approved ? { id: entry.id, approved: true } : { id: entry.id };
  }
  // jsonb holds keys in its own order and writeSetting compares text, so the same map in another key
  // order is caught here rather than recorded as a new version.
  if (row && isDeepStrictEqual(checked, held)) return { changed: false };
  const { changed } = await writeSetting(scope, { key: APPROVED_TEMPLATE_SETTING, value: checked, by });
  return { changed };
}

/**
 * Switch one sender on or off (`comms.senders.<sender>.enabled`). Only a sender the gate lets be
 * switched has a switch: a person's own words and what a job requires always send.
 */
export async function setSenderSwitch(
  scope: BusinessScope,
  sender: string,
  enabled: boolean,
  by: Actor,
): Promise<{ changed: boolean }> {
  const entry = senderEntry(sender);
  const key = `comms.senders.${sender}.enabled`;
  if (!entry) throw new CommsSettingError(key, 'no such sender');
  if (!isSwitchable(entry)) throw new CommsSettingError(key, 'this sender cannot be switched off');
  if (typeof enabled !== 'boolean') throw new CommsSettingError(key, 'true or false is needed');
  const { changed } = await writeSetting(scope, {
    key: senderSwitchKey(sender as SenderKey),
    value: enabled,
    by,
  });
  return { changed };
}

/** The numbers and addresses whose messages the pre-filter stops (`router.known_suppliers`). */
export async function knownSuppliersOf(scope: BusinessScope): Promise<Set<string>> {
  const [row] = await scope.tx
    .select({ value: settings.value })
    .from(settings)
    .where(and(eq(settings.businessId, scope.businessId), eq(settings.key, KNOWN_SUPPLIERS_SETTING)));
  return knownSupplierAddresses(row?.value);
}

/** Put one number or email address on the known-suppliers list, or take it off. */
export async function setSupplierListed(
  scope: BusinessScope,
  address: string,
  listed: boolean,
  by: Actor,
  at?: Date,
): Promise<{ changed: boolean }> {
  const checked = supplierAddress(address);
  if (!checked)
    throw new CommsSettingError(KNOWN_SUPPLIERS_SETTING, 'an E.164 number or an email address is needed');
  // The list is one value: locked before it is read, so two changes at once do not drop one another.
  const [row] = await scope.tx
    .select({ value: settings.value })
    .from(settings)
    .where(and(eq(settings.businessId, scope.businessId), eq(settings.key, KNOWN_SUPPLIERS_SETTING)))
    .for('update');
  const list = knownSupplierAddresses(row?.value);
  if (list.has(checked) === listed) return { changed: false };
  if (listed) list.add(checked);
  else list.delete(checked);
  const { changed } = await writeSetting(scope, {
    key: KNOWN_SUPPLIERS_SETTING,
    value: [...list],
    by,
    ...(at ? { at } : {}),
  });
  return { changed };
}

/** When a listed address last went on the list, from the setting's history; null when it is not on it. */
export async function supplierListedSince(scope: BusinessScope, address: string): Promise<Date | null> {
  let since: Date | null = null;
  for (const version of await readSettingHistory(scope, KNOWN_SUPPLIERS_SETTING)) {
    if (!knownSupplierAddresses(version.value).has(address)) break;
    since = version.changedAt;
  }
  return since;
}

const WRITABLE_CALL_SETTINGS = {
  benPhone: CALL_SETTING_KEYS.benPhone,
  businessFallback: CALL_SETTING_KEYS.businessFallback,
  officeSip: CALL_SETTING_KEYS.officeSip,
  inboundHours: CALL_SETTING_KEYS.inboundHours,
  ringbackMinutes: CALL_SETTING_KEYS.ringbackMinutes,
  minTalkSeconds: CALL_SETTING_KEYS.minTalkSeconds,
  alertPushoverKeys: CALL_SETTING_KEYS.alertPushoverKeys,
  officeRingSeconds: CALL_SETTING_KEYS.officeRingSeconds,
  headsUpSeconds: CALL_SETTING_KEYS.headsUpSeconds,
  lineWaitMinutes: CALL_SETTING_KEYS.lineWaitMinutes,
  poolNumbers: CALL_SETTING_KEYS.poolNumbers,
  recordingNotice: CALL_SETTING_KEYS.recordingNotice,
  callTaskOnNewLead: CALL_SETTING_KEYS.callTaskOnNewLead,
} as const;

export type CallSettingName = keyof typeof WRITABLE_CALL_SETTINGS;

/** A call setting was given a value its reader would ignore, so it is refused rather than stored. */
export class CallSettingError extends Error {
  constructor(
    readonly key: string,
    problem: string,
  ) {
    super(`setting ${key}: ${problem}`);
    this.name = 'CallSettingError';
  }
}

const UK_MOBILE = /^\+447\d{9}$/;

function words(key: string, value: unknown, max: number): string {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  if (!trimmed || trimmed.length > max)
    throw new CallSettingError(key, `text of 1 to ${max} characters is needed`);
  return trimmed;
}

function wholeNumber(key: string, value: unknown, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max)
    throw new CallSettingError(key, `a whole number from ${min} to ${max} is needed`);
  return value;
}

function handset(key: string, value: unknown): string {
  const phone = typeof value === 'string' ? parsePhone(value) : null;
  if (!phone) throw new CallSettingError(key, 'a phone number that parses to E.164 is needed');
  return phone;
}

/** The office's SIP address, exactly as typed: it is a dial target, so nothing is trimmed or repaired. */
function sipAddress(key: string, value: unknown): string {
  const address = parseOfficeSip(value);
  if (!address)
    throw new CallSettingError(
      key,
      'a SIP address on a Twilio SIP domain is needed, as sip:<user>@<domain>.sip.twilio.com in lower case, with no port or parameters',
    );
  return address;
}

/** The pool as it will be stored. A number a handyman holds as his masked number cannot be dropped. */
async function checkedPool(scope: BusinessScope, key: string, value: unknown): Promise<string[]> {
  if (!Array.isArray(value)) throw new CallSettingError(key, 'a list of UK mobile numbers is needed');
  const pool = value.map((entry) => {
    const phone = typeof entry === 'string' ? parsePhone(entry) : null;
    if (!phone || !UK_MOBILE.test(phone))
      throw new CallSettingError(key, 'every pool number must be a UK mobile in E.164 (+447...)');
    return phone;
  });
  if (new Set(pool).size !== pool.length) throw new CallSettingError(key, 'a pool number is listed twice');
  // The same lock as giving a handyman his number, so one is never given as it leaves the pool.
  await lockMasking(scope);
  const held = await scope.tx
    .select({ number: contractorProfiles.maskedNumber })
    .from(contractorProfiles)
    .where(
      and(eq(contractorProfiles.businessId, scope.businessId), isNotNull(contractorProfiles.maskedNumber)),
    );
  const dropped = held.filter((row) => row.number && !pool.includes(row.number)).length;
  if (dropped)
    throw new CallSettingError(
      key,
      `${dropped} masked number${dropped === 1 ? '' : 's'} held by a handyman would leave the pool; take ${dropped === 1 ? 'it' : 'them'} back on the desk first`,
    );
  return pool;
}

/**
 * Set one call setting. The value is held to what `loadCallSettings` accepts, so a row this writes is
 * never one the reader ignores, and it goes through the one settings writer with its history.
 * Setting it to what it already is changes nothing and records nothing.
 */
export async function setCallSetting(
  scope: BusinessScope,
  name: CallSettingName,
  value: unknown,
  by: Actor,
): Promise<{ changed: boolean }> {
  if (!Object.hasOwn(WRITABLE_CALL_SETTINGS, name))
    throw new CallSettingError(String(name), 'not a call setting');
  const key = WRITABLE_CALL_SETTINGS[name];
  let checked: unknown;
  switch (name) {
    case 'recordingNotice':
      // Empty is the silent default: a call is recorded and nothing is said (the founder, 23 Nov 2026).
      checked = typeof value === 'string' && !value.trim() ? '' : words(key, value, 240);
      break;
    case 'ringbackMinutes':
      checked = wholeNumber(key, value, 0, 120);
      break;
    case 'minTalkSeconds':
      checked = wholeNumber(key, value, 0, 600);
      break;
    case 'officeRingSeconds':
      checked = wholeNumber(key, value, MIN_OFFICE_RING_SECONDS, MAX_OFFICE_RING_SECONDS);
      break;
    case 'headsUpSeconds':
      checked = wholeNumber(key, value, MIN_HEADS_UP_SECONDS, MAX_HEADS_UP_SECONDS);
      break;
    case 'lineWaitMinutes':
      checked = wholeNumber(key, value, MIN_LINE_WAIT_MINUTES, MAX_LINE_WAIT_MINUTES);
      break;
    case 'alertPushoverKeys':
      checked = parsePushoverKeys(value);
      if (!checked)
        throw new CallSettingError(
          key,
          'a list of up to 10 Pushover user keys is needed, each 30 letters and digits',
        );
      break;
    case 'businessFallback':
    case 'benPhone':
      checked = handset(key, value);
      break;
    case 'officeSip':
      checked = sipAddress(key, value);
      break;
    case 'inboundHours':
      checked = parseInboundHours(value);
      if (!checked) throw new CallSettingError(key, `one of ${INBOUND_HOURS.join(', ')} is needed`);
      break;
    case 'poolNumbers':
      checked = await checkedPool(scope, key, value);
      break;
    case 'callTaskOnNewLead':
      if (typeof value !== 'boolean') throw new CallSettingError(key, 'true or false is needed');
      checked = value;
      break;
  }
  const { changed } = await writeSetting(scope, { key, value: checked, by });
  return { changed };
}
