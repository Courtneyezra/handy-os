import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type TestDatabase,
  type SeededBusinesses,
} from '@handy-os/db/testing';
import { systemActor } from '@handy-os/contracts';
import { placeAssignedCall, placeBenCall, benBusy, onAssigneeStatus } from './call-bridge';
import { setTestSetting } from './test-settings';
import { createFakeVoiceProvider } from './providers/voice-fakes';

let t: TestDatabase;
let seeded: SeededBusinesses;
beforeEach(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  await setTestSetting(t.db, seeded.first, 'call.pool_numbers', ['+447700900996']);
  await withBusiness(t.db, seeded.first, async (scope) => {
    const id = randomUUID();
    await scope.tx.insert(schema.settings).values({
      id,
      businessId: scope.businessId,
      key: 'call.ben_e164',
      kind: 'value',
      value: '+441632960811',
      changedBy: systemActor('test'),
    });
    await appendEvent(scope, {
      type: 'setting.changed',
      subjectId: id,
      actor: systemActor('test'),
      payload: { key: 'call.ben_e164' },
      idempotencyKey: `test:${id}`,
    });
  });
});
afterEach(() => t.close());
it.each(['assigned', 'ben'] as const)(
  'settles an unattempted %s bridge and refuses false-success retries',
  async (kind) => {
    const business = seeded.first;
    const voice = createFakeVoiceProvider();
    const now = () => new Date('2026-10-06T10:00:00Z');
    const base = { voice, now, publicBaseUrl: 'https://api.example.invalid' };
    const obsolete = Object.assign(new Error('obsolete input'), { code: 'stale_desk_input' });
    const runId = randomUUID();
    let checks = 0;
    const deps = {
      ...base,
      assertCurrent: async () => {
        checks++;
        if (kind === 'assigned' || checks === 2) throw obsolete;
      },
    };
    const place = (key: string, guarded: boolean) =>
      kind === 'ben'
        ? placeBenCall(
            t.db,
            business,
            { conversationId: business.conversationId, runId: key },
            guarded ? deps : base,
          )
        : placeAssignedCall(
            t.db,
            { businessId: business.businessId, partyId: business.parties.operator, roles: ['operator'] },
            { jobId: business.jobId, runId: key },
            guarded ? deps : base,
          );
    await expect(place(runId, true)).rejects.toBe(obsolete);
    expect(voice.placed).toHaveLength(0);
    const rows = await t.admin<{ status: string; parent_call_sid: string | null }>(
      'select status,parent_call_sid from bridge_calls where business_id=$1 and run_id=$2',
      [business.businessId, kind === 'ben' ? `ben:${runId}` : runId],
    );
    expect(rows).toEqual([{ status: 'failed', parent_call_sid: null }]);
    expect(await withBusiness(t.db, business, (scope) => benBusy(scope, now()))).toBe(false);
    expect(await place(runId, false)).toEqual({ ok: false, reason: 'dial_failed' });
    expect(voice.placed).toHaveLength(0);
    const fresh = await place(randomUUID(), false);
    expect(fresh.ok).toBe(true);
    expect(voice.placed).toHaveLength(1);
    if (fresh.ok)
      await onAssigneeStatus(
        t.db,
        business,
        fresh.bridgeId,
        { callStatus: 'no-answer', callSid: null, durationSeconds: null },
        base,
      );
  },
);

it('preserves an attempted call outcome when the provider returns an obsolete-work error', async () => {
  const business = seeded.first;
  const voice = createFakeVoiceProvider();
  const accepted = voice.placeCall.bind(voice);
  const obsolete = Object.assign(new Error('provider accepted before response loss'), {
    code: 'stale_desk_input',
  });
  voice.placeCall = async (request) => {
    await accepted(request);
    throw obsolete;
  };
  const runId = randomUUID();
  const deps = {
    voice,
    now: () => new Date('2026-10-06T10:00:00Z'),
    publicBaseUrl: 'https://api.example.invalid',
  };
  await expect(
    placeBenCall(t.db, business, { conversationId: business.conversationId, runId }, deps),
  ).rejects.toBe(obsolete);
  expect(voice.placed).toHaveLength(1);
  const rows = await t.admin(
    'select status,parent_call_sid from bridge_calls where business_id=$1 and run_id=$2',
    [business.businessId, `ben:${runId}`],
  );
  expect(rows).toEqual([{ status: 'ringing_assignee', parent_call_sid: null }]);
  expect(
    await placeBenCall(t.db, business, { conversationId: business.conversationId, runId }, deps),
  ).toMatchObject({ ok: true, duplicate: true, status: 'ringing_assignee' });
  expect(voice.placed).toHaveLength(1);
});
