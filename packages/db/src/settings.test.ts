/**
 * The one settings writer: a registered key only, the value and its history in one change, nothing
 * recorded when nothing changes, and a history nobody can rewrite.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  APPROVED_TEMPLATE_SETTING,
  autonomySettingKey,
  isRegisteredSettingKey,
  JOB_CATEGORIES,
  LAUNCH_AUTONOMY,
  MONEY_SETTINGS,
  partyActor,
  ROUTER_LOW_CONFIDENCE_SETTING,
  systemActor,
} from '@handy-os/contracts';
import { and, asc, eq, sql } from 'drizzle-orm';
import { withBusiness, type BusinessScope } from './client';
import { appendEvent } from './events';
import * as schema from './schema';
import { readSettingHistory, UnknownSettingError, writeSetting } from './settings';
import {
  createTestDatabase,
  failure,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from './testing';

const TEST = systemActor('test');

let t: TestDatabase;
let seeded: SeededBusinesses;
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
});
afterAll(() => t.close());

const inFirst = <T>(work: (scope: BusinessScope) => Promise<T>) => withBusiness(t.db, seeded.first, work);
const inSecond = <T>(work: (scope: BusinessScope) => Promise<T>) => withBusiness(t.db, seeded.second, work);

const eventsFor = (scope: BusinessScope, subjectId: string) =>
  scope.tx
    .select({ type: schema.events.type, payload: schema.events.payload, actor: schema.events.actor })
    .from(schema.events)
    .where(and(eq(schema.events.businessId, scope.businessId), eq(schema.events.subjectId, subjectId)))
    .orderBy(asc(schema.events.seq));

describe('the settings registry', () => {
  it('names every key a business may hold, families included', () => {
    expect(isRegisteredSettingKey('pricing.deposit_percent')).toBe(true);
    expect(isRegisteredSettingKey('quoting.price_card')).toBe(true);
    expect(isRegisteredSettingKey('compliance.retention.call_recording_days')).toBe(true);
    expect(isRegisteredSettingKey('comms.senders.lead.reply.enabled')).toBe(true);
    expect(isRegisteredSettingKey('autonomy.level:transition.not_serviceable:*')).toBe(true);
    expect(isRegisteredSettingKey('autonomy.level:draft_quote:tv_mounting')).toBe(true);
    expect(isRegisteredSettingKey('pricing.not_a_setting')).toBe(false);
    expect(isRegisteredSettingKey('comms.senders..enabled')).toBe(false);
  });

  it('holds the keys contracts itself names', () => {
    const keys = [
      ...Object.keys(MONEY_SETTINGS),
      APPROVED_TEMPLATE_SETTING,
      ROUTER_LOW_CONFIDENCE_SETTING,
      ...Object.keys(LAUNCH_AUTONOMY).flatMap((action) => [
        autonomySettingKey(action, null),
        ...JOB_CATEGORIES.map((category) => autonomySettingKey(action, category)),
      ]),
    ];
    expect(keys.filter((key) => !isRegisteredSettingKey(key))).toEqual([]);
  });
});

describe('writeSetting', () => {
  it('refuses a key that is not in the registry, and writes nothing', async () => {
    expect(
      await failure(inFirst((scope) => writeSetting(scope, { key: 'pricing.mystery', value: 1, by: TEST }))),
    ).toMatch(/UnknownSettingError: "pricing.mystery" is not a registered setting/);
    expect(new UnknownSettingError('x').name).toBe('UnknownSettingError');
    const rows = await inFirst((scope) =>
      scope.tx.select().from(schema.settings).where(eq(schema.settings.key, 'pricing.mystery')),
    );
    expect(rows).toEqual([]);
  });

  it('sets a value, keeps it in the history with who, when and why, and records both events', async () => {
    const at = new Date('2026-10-20T09:00:00Z');
    const founder = partyActor(seeded.first.parties.operator);
    const written = await inFirst((scope) =>
      writeSetting(scope, {
        key: 'pricing.deposit_percent',
        value: 35,
        by: founder,
        reason: '  More of the labour up front  ',
        at,
      }),
    );
    expect(written).toMatchObject({ changed: true, version: 1 });

    await inFirst(async (scope) => {
      const [row] = await scope.tx
        .select()
        .from(schema.settings)
        .where(eq(schema.settings.key, 'pricing.deposit_percent'));
      expect(row).toMatchObject({
        id: written.settingId,
        value: 35,
        kind: 'value',
        changedBy: founder,
        changedAt: at,
      });
      expect(await readSettingHistory(scope, 'pricing.deposit_percent')).toEqual([
        {
          version: 1,
          value: 35,
          reason: 'More of the labour up front',
          changedBy: founder,
          cosignedBy: null,
          changedAt: at,
        },
      ]);
      expect(await eventsFor(scope, written.settingId)).toEqual([
        { type: 'setting.changed', payload: { key: 'pricing.deposit_percent', version: 1 }, actor: founder },
      ]);
      const [version] = await scope.tx
        .select({ id: schema.settingVersions.id })
        .from(schema.settingVersions)
        .where(eq(schema.settingVersions.settingId, written.settingId));
      expect(await eventsFor(scope, version!.id)).toEqual([
        {
          type: 'setting.version_recorded',
          payload: { key: 'pricing.deposit_percent', version: 1 },
          actor: founder,
        },
      ]);
    });
    // The other business has not set it.
    expect(await inSecond((scope) => readSettingHistory(scope, 'pricing.deposit_percent'))).toEqual([]);
  });

  it('records nothing when the value is the one already set, and numbers each change that follows', async () => {
    const key = 'routing.max_drive_minutes';
    const first = await inFirst((scope) => writeSetting(scope, { key, value: 30, by: TEST }));
    const again = await inFirst((scope) => writeSetting(scope, { key, value: 30, by: TEST }));
    expect(again).toEqual({ changed: false, settingId: first.settingId, version: 1 });
    const next = await inFirst((scope) => writeSetting(scope, { key, value: 20, by: TEST }));
    expect(next).toEqual({ changed: true, settingId: first.settingId, version: 2 });
    const history = await inFirst((scope) => readSettingHistory(scope, key));
    expect(history.map((v) => [v.version, v.value, v.reason])).toEqual([
      [2, 20, null],
      [1, 30, null],
    ]);
  });

  it('marks a switch as a switch', async () => {
    const { settingId } = await inFirst((scope) =>
      writeSetting(scope, { key: 'call.first_enabled', value: false, by: TEST }),
    );
    const [row] = await inFirst((scope) =>
      scope.tx
        .select({ kind: schema.settings.kind })
        .from(schema.settings)
        .where(eq(schema.settings.id, settingId)),
    );
    expect(row?.kind).toBe('switch');
  });

  it('keeps the value a row held before its history began as the first entry, as it stood', async () => {
    const key = 'call.voice';
    const id = randomUUID();
    const then = new Date('2026-09-01T08:00:00Z');
    await inFirst(async (scope) => {
      // A row written before the one writer kept history.
      await scope.tx.execute(
        sql`insert into settings (id, business_id, key, kind, value, changed_by, changed_at)
            values (${id}, ${scope.businessId}, ${key}, 'value', '"Polly.Brian-Neural"'::jsonb, 'system:seed', ${then})`,
      );
      await appendEvent(scope, {
        type: 'setting.changed',
        actor: systemActor('seed'),
        subjectId: id,
        payload: { key },
        idempotencyKey: `test:old-row:${id}`,
      });
    });
    const written = await inFirst((scope) =>
      writeSetting(scope, { key, value: 'Polly.Amy-Neural', by: TEST }),
    );
    expect(written).toEqual({ changed: true, settingId: id, version: 2 });
    const history = await inFirst((scope) => readSettingHistory(scope, key));
    expect(history.map((v) => [v.version, v.value, v.changedBy, v.changedAt.toISOString()])).toEqual([
      [2, 'Polly.Amy-Neural', TEST, history[0]!.changedAt.toISOString()],
      [1, 'Polly.Brian-Neural', 'system:seed', then.toISOString()],
    ]);
  });

  it('cannot have its history rewritten', async () => {
    const key = 'routing.day_aim_pence';
    await inFirst((scope) => writeSetting(scope, { key, value: 25_000, by: TEST }));
    expect(
      await failure(
        inFirst((scope) =>
          scope.tx.execute(sql`update setting_versions set value = '1'::jsonb where key = ${key}`),
        ),
      ),
    ).toMatch(/permission denied|append-only/);
  });
});
