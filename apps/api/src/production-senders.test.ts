import { afterAll, beforeAll, expect, it } from 'vitest';
import { senderIdentityFor } from '@handy-os/comms';
import { withBusiness } from '@handy-os/db';
import { ensureBusiness } from '@handy-os/db/production';
import { createTestDatabase, type TestDatabase } from '@handy-os/db/testing';
import { ensureProductionSenders } from './production-senders';

let t: TestDatabase;
const config = {
  businessId: '018f6c2e-7b4a-7c3d-8e1f-9a0b1c2d3e4f',
  businessTradingName: 'Invented Services',
  twilioFromNumber: '+441632960000',
  resendFromEmail: 'desk@example.invalid',
};
beforeAll(async () => {
  t = await createTestDatabase();
  await ensureBusiness(t.db, {
    id: config.businessId,
    slug: 'invented-services',
    tradingName: config.businessTradingName,
  });
}, 30_000);
afterAll(() => t?.close());

it('registers each channel once and refuses an unrecorded address change', async () => {
  await ensureProductionSenders(t.db, config);
  await ensureProductionSenders(t.db, config);
  await withBusiness(t.db, { businessId: config.businessId }, async (scope) => {
    for (const channel of ['email', 'whatsapp', 'sms', 'call'] as const) {
      expect((await senderIdentityFor(scope, channel))?.address).toBe(
        channel === 'email' ? config.resendFromEmail : config.twilioFromNumber,
      );
    }
  });
  await expect(
    ensureProductionSenders(t.db, { ...config, twilioFromNumber: '+441632960001' }),
  ).rejects.toThrow(/retire/);
});
