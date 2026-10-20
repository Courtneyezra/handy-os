import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { partyActor, systemActor } from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import { realPostgres, seedTestBusinesses, type RealPostgres } from '@handy-os/db/testing';
import {
  createCaseFile,
  holdItem,
  listOpenExceptions,
  missingFor,
  openException,
  resolveCommunicationRecovery,
  saveCaseFile,
} from '@handy-os/desk';
import { openConversation } from '@handy-os/desk/testing';
import { createFakeProviders } from './providers/fakes';
import { sendProposedReply } from './proposed-send';

let t: RealPostgres;
beforeAll(async () => {
  t = await realPostgres('handy_proposed_send');
}, 120_000);
afterAll(async () => {
  await t?.close();
});

it('does not send a stale approval when a concurrent decline wins the card lock', async () => {
  const business = (await seedTestBusinesses(t.db)).first;
  const at = new Date('2026-10-20T10:00:00Z');
  const by = partyActor(business.parties.operator);
  const { file } = openConversation(
    { personId: business.parties.customer, text: 'My kitchen tap drips.' },
    { newId: () => randomUUID() },
  );
  const row = await withBusiness(t.db, business, async (scope) => {
    const stored = await createCaseFile(scope, {
      file,
      conversationId: business.conversationId,
      partyId: business.parties.customer,
      jobId: null,
      by: systemActor('test'),
    });
    const held = holdItem(file, {
      approver: { kind: 'human', id: 'ben' },
      asked: 'My kitchen tap drips.',
      reason: 'send_proposed: approval required',
      missing: missingFor('send_proposed'),
      proposal: {
        channel: 'whatsapp',
        body: 'Is it a mixer tap?',
        template: null,
        runId: randomUUID(),
        key: randomUUID(),
      },
    });
    if (!held.ok) throw new Error(held.reason);
    await saveCaseFile(scope, stored, { by: systemActor('test') });
    const card = (await listOpenExceptions(scope)).find(
      (c) => c.kind === 'held' && c.context.recovery?.itemId === held.value.id,
    );
    if (!card || card.kind !== 'held') throw new Error('no approval card');
    return card;
  });
  const providers = createFakeProviders();
  let declineReady!: () => void;
  const ready = new Promise<void>((resolve) => {
    declineReady = resolve;
  });
  let commitDecline!: () => void;
  const commit = new Promise<void>((resolve) => {
    commitDecline = resolve;
  });
  const decline = withBusiness(t.db, business, async (scope) => {
    expect(
      await resolveCommunicationRecovery(scope, {
        row,
        by,
        at,
        note: 'I will ring instead',
        resolution: 'declined',
      }),
    ).toBe(true);
    declineReady();
    await commit;
  });
  await ready;
  const approval = sendProposedReply(
    t.db,
    business,
    { row, by, at, note: 'Send it' },
    { providers, now: () => at },
  );
  try {
    await expect
      .poll(
        async () => {
          const [state] = await t.admin<{ waiting: number }>(
            'select count(*)::integer waiting from pg_stat_activity where datname=current_database() and cardinality(pg_blocking_pids(pid))>0',
          );
          return state!.waiting;
        },
        { timeout: 10_000, interval: 25 },
      )
      .toBeGreaterThan(0);
  } finally {
    commitDecline();
    await decline;
  }
  expect(await approval).toMatchObject({ outcome: 'not_sent' });
  expect(providers.messaging.sent).toEqual([]);
  expect(providers.email.sent).toEqual([]);
  expect(await withBusiness(t.db, business, (scope) => openException(scope, row.key))).toBeNull();
  const [closed] = await t.admin<{ resolution: string }>('select resolution from exceptions where id = $1', [
    row.id,
  ]);
  expect(closed!.resolution).toBe('declined');
}, 30_000);
