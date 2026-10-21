import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { withBusiness, type Database } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type TestDatabase,
  type SeededBusiness,
} from '@handy-os/db/testing';
import { customerInputSequence, receiveMessage } from '@handy-os/comms';
import { createFakeProviders } from '@handy-os/comms/testing';
import { sendBalanceNotices } from './balance-notice';
import type { BalanceNotice } from './balance';
let t: TestDatabase;
let business: SeededBusiness;
let at: Date;
beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
  const [latest] = await t.admin<{ at: string }>('select max(occurred_at) as at from turns');
  at = new Date(new Date(latest!.at).getTime() + 26 * 60 * 60_000);
});
afterAll(() => t.close());
it.each([false, true])(
  'retains the balance preparation boundary across fallback; already superseded=%s',
  async (already) => {
    const notice: BalanceNotice = {
      kind: 'invoice',
      invoiceId: business.invoiceId,
      jobId: business.jobId,
      toPartyId: business.parties.customer,
      sender: 'system.invoice',
      channel: 'whatsapp',
      body: 'Your invoice TEST-1 is ready. £10.00 has been paid and £20.00 is due by 20 October. The VAT inside the balance is £3.33.',
      subject: 'Your invoice',
      fields: { number: 'TEST-1', balance: '£20.00', due_on: '20 October', pay_url: '' },
      idempotencyKey: randomUUID(),
      preparedThrough: await withBusiness(t.db, business, (scope) =>
        customerInputSequence(scope, business.parties.customer),
      ),
    };
    const withdrawal = () =>
      receiveMessage(
        t.db,
        business,
        {
          channel: 'sms',
          from: business.customerPhone,
          to: business.businessPhone,
          body: 'Please do not contact me again.',
          providerMessageId: randomUUID(),
        },
        { now: () => at },
      );
    if (already) await withdrawal();
    let injected = false;
    const db = new Proxy(t.db, {
      get(target, key) {
        if (key === 'transaction')
          return async (...args: Parameters<Database['transaction']>) => {
            const result = await target.transaction(...args);
            if (
              !already &&
              !injected &&
              result &&
              typeof result === 'object' &&
              'result' in result &&
              result.result &&
              typeof result.result === 'object' &&
              'reason' in result.result &&
              result.result.reason === 'window_shut'
            ) {
              injected = true;
              await withdrawal();
            }
            return result;
          };
        const value: unknown = Reflect.get(target, key);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    const providers = createFakeProviders(randomUUID());
    await sendBalanceNotices(db, business, [notice], { providers, now: () => at });
    expect(providers.messaging.sent).toHaveLength(0);
    const refused = await t.admin<{ payload: { reason: string } }>(
      "select payload from events where type='send.refused' and idempotency_key=$1",
      [`send.refused:${notice.idempotencyKey}${already ? '' : ':sms'}`],
    );
    expect(refused).toEqual([{ payload: expect.objectContaining({ reason: 'superseded' }) }]);
    if (already) {
      const fallbacks = await t.admin('select id from events where idempotency_key=$1', [
        `send.refused:${notice.idempotencyKey}:sms`,
      ]);
      expect(fallbacks).toHaveLength(0);
    } else expect(injected).toBe(true);
  },
);
