/**
 * THE ONE SETTINGS WRITER. A business setting changes only here: the current value in `settings`,
 * the value added to its history in `setting_versions`, and the events for both, in the caller's
 * `withBusiness` transaction. The lint refuses a write to either table anywhere else.
 *
 * The key must be in the registry (`settingEntry` in @handy-os/contracts), and the owning package
 * checks the value's shape before it calls this. Writing the value a setting already has changes
 * nothing and records nothing.
 */
import { randomUUID } from 'node:crypto';
import { settingEntry, type Actor } from '@handy-os/contracts';
import { and, desc, eq } from 'drizzle-orm';
import type { BusinessScope } from './client';
import { CAPACITY_SETTING_KEYS, lockBusinessCapacity } from './capacity-lock';
import { appendEvent } from './events';
import { settings, settingVersions } from './schema';

/** A key that is not in the settings registry: nothing would read it. */
export class UnknownSettingError extends Error {
  constructor(readonly key: string) {
    super(`${JSON.stringify(key)} is not a registered setting`);
    this.name = 'UnknownSettingError';
  }
}

export interface SettingWrite {
  key: string;
  /** Already checked by the package that owns the key. */
  value: unknown;
  by: Actor;
  /** Why, in the words of whoever changed it; kept in the history beside the value. */
  reason?: string | null;
  /** When the change happened, for a clock that is not the wall clock. */
  at?: Date;
  /** Who co-signed it, where the change needed a co-sign: a person other than `by`. */
  cosignedBy?: Actor | null;
}

export interface SettingWritten {
  changed: boolean;
  settingId: string;
  /** The number of the value now in force, in the key's history. */
  version: number;
}

export interface SettingVersion {
  version: number;
  value: unknown;
  reason: string | null;
  changedBy: string;
  cosignedBy: string | null;
  changedAt: Date;
}

const sameValue = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

async function latestVersion(scope: BusinessScope, settingId: string): Promise<number> {
  const [last] = await scope.tx
    .select({ version: settingVersions.version })
    .from(settingVersions)
    .where(and(eq(settingVersions.businessId, scope.businessId), eq(settingVersions.settingId, settingId)))
    .orderBy(desc(settingVersions.version))
    .limit(1);
  return last?.version ?? 0;
}

async function recordVersion(
  scope: BusinessScope,
  row: { settingId: string; key: string; version: number; value: unknown; reason: string | null },
  changedBy: string,
  changedAt: Date,
  by: Actor,
  cosignedBy: string | null = null,
): Promise<void> {
  const id = randomUUID();
  await scope.tx.insert(settingVersions).values({
    id,
    businessId: scope.businessId,
    settingId: row.settingId,
    key: row.key,
    version: row.version,
    value: row.value,
    reason: row.reason,
    changedBy,
    cosignedBy,
    changedAt,
  });
  await appendEvent(scope, {
    type: 'setting.version_recorded',
    actor: by,
    subjectId: id,
    payload: { key: row.key, version: row.version },
    idempotencyKey: `setting.version_recorded:${row.settingId}:${row.version}`,
    occurredAt: changedAt,
  });
}

/** Set one business setting, keeping its history. */
export async function writeSetting(scope: BusinessScope, write: SettingWrite): Promise<SettingWritten> {
  const entry = settingEntry(write.key);
  if (!entry) throw new UnknownSettingError(write.key);
  if (write.value === undefined) throw new TypeError(`setting ${write.key}: a value is required`);
  const reason = write.reason?.trim() || null;
  const at = write.at ?? new Date();
  if (CAPACITY_SETTING_KEYS.includes(write.key)) await lockBusinessCapacity(scope);

  const [found] = await scope.tx
    .select({
      id: settings.id,
      value: settings.value,
      changedBy: settings.changedBy,
      changedAt: settings.changedAt,
    })
    .from(settings)
    .where(and(eq(settings.businessId, scope.businessId), eq(settings.key, write.key)))
    .for('update');

  const settingId = found?.id ?? randomUUID();
  let version = found ? await latestVersion(scope, settingId) : 0;
  if (found && sameValue(found.value, write.value)) return { changed: false, settingId, version };

  if (found) {
    await scope.tx
      .update(settings)
      .set({ value: write.value, kind: entry.kind, changedBy: write.by, changedAt: at })
      .where(and(eq(settings.businessId, scope.businessId), eq(settings.id, settingId)));
  } else {
    await scope.tx.insert(settings).values({
      id: settingId,
      businessId: scope.businessId,
      key: write.key,
      kind: entry.kind,
      value: write.value,
      changedBy: write.by,
      changedAt: at,
    });
  }

  // A row set before its history was kept: the value it held becomes the first entry, as it stood.
  if (found && version === 0) {
    version = 1;
    await recordVersion(
      scope,
      { settingId, key: write.key, version, value: found.value, reason: null },
      found.changedBy,
      found.changedAt,
      write.by,
    );
  }
  version += 1;
  await recordVersion(
    scope,
    { settingId, key: write.key, version, value: write.value, reason },
    write.by,
    at,
    write.by,
    write.cosignedBy ?? null,
  );
  await appendEvent(scope, {
    type: 'setting.changed',
    actor: write.by,
    subjectId: settingId,
    payload: { key: write.key, version },
    idempotencyKey: `setting.changed:${settingId}:${version}`,
    occurredAt: at,
  });
  return { changed: true, settingId, version };
}

/** A setting's history, newest first. Empty when the business has never set it. */
export async function readSettingHistory(scope: BusinessScope, key: string): Promise<SettingVersion[]> {
  return scope.tx
    .select({
      version: settingVersions.version,
      value: settingVersions.value,
      reason: settingVersions.reason,
      changedBy: settingVersions.changedBy,
      cosignedBy: settingVersions.cosignedBy,
      changedAt: settingVersions.changedAt,
    })
    .from(settingVersions)
    .where(and(eq(settingVersions.businessId, scope.businessId), eq(settingVersions.key, key)))
    .orderBy(desc(settingVersions.version));
}
