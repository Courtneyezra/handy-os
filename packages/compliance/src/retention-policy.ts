/**
 * How long each kind of personal record is kept, as configuration.
 *
 * The periods are not fixed by the PRD (section 11 leaves the DPIA open), so each is a setting with a
 * conservative default: short for what is most sensitive and least needed (a call's audio), longer
 * for what the job may still need (photos of the work, the words of the conversation). A business
 * overrides a period with a `compliance.retention.<kind>_days` row in `settings`; a row that is not a
 * whole number of days from 1 to 3650 is ignored and the default stands.
 *
 * Job and financial records (`job_record`, `financial_record` turns and documents, invoices, quotes,
 * the ledger) are not swept here: HMRC and the limitation period keep them for six years, which is a
 * question for the tax adviser before anything is deleted from them.
 *
 * The sweep itself is off until `compliance.retention_enabled` is set to true, so deploying this
 * deletes nothing until the DPIA has been reviewed and someone switches it on.
 */
import { GOOGLE_REVIEW_RETENTION_DAYS, type Actor } from '@handy-os/contracts';
import { schema, writeSetting, type BusinessScope } from '@handy-os/db';
import { and, eq, like } from 'drizzle-orm';

const { settings } = schema;

/** What a period is set for. */
export const RETENTION_KINDS = [
  /** The audio of a bridged or inbound call. */
  'call_recording',
  /** A call's transcript: the transcript document and the words on the call's turn. */
  'transcript',
  /** Photos and videos a customer sent. */
  'customer_media',
  /** The words of messages either way, and the desk's record of a closed conversation. */
  'conversation',
  /** Anything recorded as transient. */
  'transient',
  /** A handyman's clip of a room on a home visit. */
  'visit_video',
  /** An eval fixture made from a production conversation, from the day it was admitted. */
  'fixture',
  /** A Google reviewer's name and words, and our reply, from the day the reply posted or was declined (HAO-2130). */
  'google_review',
] as const;
export type RetentionKind = (typeof RETENTION_KINDS)[number];

/** The defaults, in days. Conservative until the DPIA sets them. */
export const DEFAULT_RETENTION_DAYS: Readonly<Record<RetentionKind, number>> = {
  call_recording: 90,
  transcript: 365,
  customer_media: 730,
  conversation: 730,
  transient: 30,
  visit_video: 365,
  fixture: 365,
  google_review: GOOGLE_REVIEW_RETENTION_DAYS,
};

export const RETENTION_ENABLED_SETTING = 'compliance.retention_enabled';
export const retentionSetting = (kind: RetentionKind): string => `compliance.retention.${kind}_days`;

const MAX_DAYS = 3650;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface RetentionPolicy {
  /** Off, the sweep removes nothing. */
  enabled: boolean;
  days: Record<RetentionKind, number>;
}

/** The policy from settings rows, as plain data. A bad value is ignored and its default stands. */
export function retentionPolicyFrom(stored: ReadonlyMap<string, unknown>): RetentionPolicy {
  const days = { ...DEFAULT_RETENTION_DAYS };
  for (const kind of RETENTION_KINDS) {
    const value = stored.get(retentionSetting(kind));
    if (typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= MAX_DAYS)
      days[kind] = value;
  }
  return { enabled: stored.get(RETENTION_ENABLED_SETTING) === true, days };
}

/** This business's retention policy. */
export async function loadRetentionPolicy(scope: BusinessScope): Promise<RetentionPolicy> {
  const rows = await scope.tx
    .select({ key: settings.key, value: settings.value })
    .from(settings)
    .where(and(eq(settings.businessId, scope.businessId), like(settings.key, 'compliance.%')));
  return retentionPolicyFrom(new Map(rows.map((row) => [row.key, row.value])));
}

/** A retention setting was given a value its reader would ignore, so it is refused rather than stored. */
export class RetentionSettingError extends Error {
  constructor(
    readonly key: string,
    problem: string,
  ) {
    super(`setting ${key}: ${problem}`);
    this.name = 'RetentionSettingError';
  }
}

/**
 * Switch the retention sweep on or off (`compliance.retention_enabled`). On, the hourly sweep removes
 * every record that has outlived its period, and what it removes cannot be brought back.
 */
export async function setRetentionEnabled(
  scope: BusinessScope,
  enabled: boolean,
  by: Actor,
): Promise<{ changed: boolean }> {
  if (typeof enabled !== 'boolean')
    throw new RetentionSettingError(RETENTION_ENABLED_SETTING, 'true or false is needed');
  const { changed } = await writeSetting(scope, { key: RETENTION_ENABLED_SETTING, value: enabled, by });
  return { changed };
}

/** Set how long one kind of record is kept: a whole number of days the reader accepts, 1 to 3650. */
export async function setRetentionDays(
  scope: BusinessScope,
  kind: RetentionKind,
  days: number,
  by: Actor,
): Promise<{ changed: boolean }> {
  const key = retentionSetting(kind);
  if (!RETENTION_KINDS.includes(kind))
    throw new RetentionSettingError(key, `the kinds are ${RETENTION_KINDS.join(', ')}`);
  if (typeof days !== 'number' || !Number.isInteger(days) || days < 1 || days > MAX_DAYS)
    throw new RetentionSettingError(key, `a whole number of days from 1 to ${MAX_DAYS} is needed`);
  const { changed } = await writeSetting(scope, { key, value: days, by });
  return { changed };
}

/** The instant before which a record of this kind has outlived its period. */
export function retentionCutoff(policy: RetentionPolicy, kind: RetentionKind, now: Date): Date {
  return new Date(now.getTime() - policy.days[kind] * DAY_MS);
}
