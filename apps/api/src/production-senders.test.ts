import { afterAll, beforeAll, expect, it } from 'vitest';
import { originOf, senderIdentityFor, setPublicOrigin } from '@handy-os/comms';
import { systemActor } from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import { ensureBusiness } from '@handy-os/db/production';
import { createTestDatabase, type TestDatabase } from '@handy-os/db/testing';
import { ensureProductionSenders, ensurePublicOrigin } from './production-senders';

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

it('sets the app origin from the host when none is set, and never replaces one a person set', async () => {
  const host = { businessId: config.businessId, webBaseUrl: 'https://app.example.invalid' };
  const scoped = { businessId: config.businessId };
  expect(await withBusiness(t.db, scoped, originOf)).toBeNull();
  expect(await ensurePublicOrigin(t.db, host)).toBe('set');
  expect(await withBusiness(t.db, scoped, originOf)).toBe('https://app.example.invalid');
  expect(await ensurePublicOrigin(t.db, host)).toBe('already_set');
  await withBusiness(t.db, scoped, (scope) =>
    setPublicOrigin(scope, 'https://jobs.example.invalid', systemActor('operator-tool')),
  );
  expect(await ensurePublicOrigin(t.db, host)).toBe('already_set');
  expect(await withBusiness(t.db, scoped, originOf)).toBe('https://jobs.example.invalid');
});
