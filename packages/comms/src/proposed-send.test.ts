import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { partyActor, systemActor } from '@handy-os/contracts';
import { withBusiness, type Database } from '@handy-os/db';
import {
  realPostgres,
  seedTestBusinesses,
  type RealPostgres,
  type SeededBusiness,
} from '@handy-os/db/testing';
import {
  createCaseFile,
  holdItem,
  listOpenExceptions,
  missingFor,
  openException,
  resolveCommunicationRecovery,
  resolveException,
  saveCaseFile,
} from '@handy-os/desk';
import { openConversation } from '@handy-os/desk/testing';
import { createFakeProviders } from './providers/fakes';
import { receiveMessage } from './inbound';
import { sendProposedReply, proposedSendKey } from './proposed-send';

let t: RealPostgres;
let business: SeededBusiness;
beforeAll(async () => {
  t = await realPostgres('handy_proposed_send');
  business = (await seedTestBusinesses(t.db)).first;
}, 120_000);
afterAll(async () => {
  await t?.close();
});

async function fixture(channel: 'whatsapp' | 'sms' = 'whatsapp') {
  const at = new Date('2026-10-20T10:00:00Z');
  const by = partyActor(business.parties.operator);
  await receiveMessage(
    t.db,
    business,
    {
      channel: 'whatsapp',
      from: `whatsapp:${business.customerPhone}`,
      to: `whatsapp:${business.businessPhone}`,
      body: 'My kitchen tap drips.',
      providerMessageId: randomUUID(),
    },
    { now: () => at },
  );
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
        channel,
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
  return { row, at, by };
}

it('does not send a stale approval when a concurrent decline wins the card lock', async () => {
  const { row, at, by } = await fixture();
  const providers = createFakeProviders(randomUUID());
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

it('refuses a decline during a committed approval and exposes the gate intent before provider IO', async () => {
  const { row, at, by } = await fixture();
  const providers = createFakeProviders(randomUUID());
  const send = providers.messaging.sendWhatsApp.bind(providers.messaging);
  providers.messaging.sendWhatsApp = async (message) => {
    const [intent] = await t.admin<{ status: string }>(
      'select t.status from turns t join events e on e.business_id = t.business_id and e.subject_id = t.id where e.business_id = $1 and e.idempotency_key = $2',
      [business.businessId, `turn.recorded:send:${proposedSendKey(row.context.recovery!.itemId!)}`],
    );
    expect(intent?.status).toBe('pending');
    expect(
      await sendProposedReply(
        t.db,
        business,
        { row, by, at, note: 'Retry while sending' },
        { providers, now: () => at },
      ),
    ).toMatchObject({ outcome: 'not_sent', result: { outcome: 'pending' } });
    expect(
      await withBusiness(t.db, business, (scope) =>
        resolveException(scope, {
          key: row.key,
          by,
          at,
          note: 'Decline directly',
          resolution: 'declined',
        }),
      ),
    ).toBeNull();
    expect(
      await withBusiness(t.db, business, (scope) =>
        resolveCommunicationRecovery(scope, {
          row,
          by,
          at,
          note: 'Changed my mind',
          resolution: 'declined',
        }),
      ),
    ).toBe(false);
    return send(message);
  };
  expect(
    await sendProposedReply(t.db, business, { row, by, at, note: 'Send it' }, { providers, now: () => at }),
  ).toMatchObject({ outcome: 'sent' });
  expect(providers.messaging.sent).toHaveLength(1);
  const [closed] = await t.admin<{ resolution: string }>('select resolution from exceptions where id = $1', [
    row.id,
  ]);
  expect(closed?.resolution).toBe('approved');
}, 30_000);

it('keeps the committed delivery when recovery recording fails and retries without resending', async () => {
  const { row, at, by } = await fixture();
  const providers = createFakeProviders(randomUUID());
  const send = providers.messaging.sendWhatsApp.bind(providers.messaging);
  let accepted = false;
  providers.messaging.sendWhatsApp = async (message) => {
    const result = await send(message);
    accepted = true;
    return result;
  };
  let failRecovery = true;
  const db = new Proxy(t.db, {
    get(target, key) {
      if (key !== 'transaction') {
        const value: unknown = Reflect.get(target, key);
        return typeof value === 'function' ? value.bind(target) : value;
      }
      return async (work: Parameters<Database['transaction']>[0]) => {
        if (accepted && failRecovery) {
          const [sent] = await t.admin<{ status: string }>(
            'select t.status from turns t join events e on e.business_id = t.business_id and e.subject_id = t.id where e.business_id = $1 and e.idempotency_key = $2',
            [business.businessId, `turn.recorded:send:${proposedSendKey(row.context.recovery!.itemId!)}`],
          );
          if (sent?.status === 'sent') {
            failRecovery = false;
            throw new Error('Recovery recording unavailable');
          }
        }
        return target.transaction(work);
      };
    },
  });
  await expect(
    sendProposedReply(db, business, { row, by, at, note: 'Send it' }, { providers, now: () => at }),
  ).rejects.toThrow('Recovery recording unavailable');
  expect(await withBusiness(t.db, business, (scope) => openException(scope, row.key))).not.toBeNull();
  expect(
    await sendProposedReply(
      t.db,
      business,
      { row, by, at, note: 'Retry approval' },
      { providers, now: () => at },
    ),
  ).toMatchObject({ outcome: 'sent' });
  expect(providers.messaging.sent).toHaveLength(1);
}, 30_000);

it('clears the claim after a definite refusal so the held reply can be declined', async () => {
  const { row, at, by } = await fixture('sms');
  expect(
    await sendProposedReply(
      t.db,
      business,
      { row, by, at, note: 'Send it' },
      {
        providers: createFakeProviders(randomUUID()),
        now: () => at,
      },
    ),
  ).toMatchObject({ outcome: 'not_sent' });
  const open = await withBusiness(t.db, business, (scope) => openException(scope, row.key));
  expect(open?.kind === 'held' && open.context.recovery?.approvalInProgress).toBeUndefined();
  expect(
    await withBusiness(t.db, business, (scope) =>
      resolveCommunicationRecovery(scope, {
        row,
        by,
        at,
        note: 'I will call instead',
        resolution: 'declined',
      }),
    ),
  ).toBe(true);
}, 30_000);

// HAO-373: approving again after a refusal is a fresh try, but a send that may have gone is never
// tried again.
it('does not try again after a send the provider may have taken', async () => {
  const { row, at, by } = await fixture();
  const providers = createFakeProviders(randomUUID());
  let tries = 0;
  providers.messaging.sendWhatsApp = async () => {
    tries += 1;
    throw new Error('connection reset while sending');
  };
  const approve = () =>
    sendProposedReply(t.db, business, { row, by, at, note: 'Send it' }, { providers, now: () => at });
  expect(await approve()).toMatchObject({ outcome: 'not_sent', why: 'unconfirmed' });
  expect(await approve()).toMatchObject({ outcome: 'not_sent', why: 'unconfirmed' });
  expect(tries).toBe(1);
}, 30_000);
