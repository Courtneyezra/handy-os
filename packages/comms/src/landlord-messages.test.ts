/**
 * A new tenant's welcome. The intent is change 1 of the approved landlord plan (homes): each tenant
 * gets a welcome message, which says their landlord sees their repair messages, once Meta has
 * approved its words. An embedded Postgres and fake providers; everyone here is invented, on Ofcom's
 * drama numbers.
 */
import { systemActor } from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { addHome, addLandlord } from '@handy-os/identity';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sendTenantWelcomes } from './landlord-messages';
import { createFakeProviders } from './providers/fakes';
import { setTestSetting } from './test-settings';

const writing = { by: systemActor('test'), createdFrom: 'staff' as const };
const now = () => new Date('2026-10-20T10:00:00Z');

let t: TestDatabase;
let business: SeededBusiness;
beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
});
afterAll(() => t.close());

describe('a new tenant’s welcome', () => {
  it('waits for the approved template, then goes once, saying the landlord sees their messages', async () => {
    await withBusiness(t.db, business, async (scope) => {
      const { landlordId } = await addLandlord(scope, {
        ...writing,
        name: 'Robin Example',
        phone: '+447700900921',
        kind: 'landlord',
      });
      await addHome(scope, {
        ...writing,
        landlordId,
        address: '14 Test Road, Beeston, NG9 2AB',
        tenants: [{ name: 'Sam Example', phone: '+447700900922' }],
      });
    });
    const providers = createFakeProviders();
    const send = () => sendTenantWelcomes(t.db, business, { providers, now });

    expect(await send()).toBe(0);
    expect(providers.messaging.sent).toEqual([]);

    const id = `HX${'d'.repeat(32)}`;
    await setTestSetting(t.db, business, 'comms.approved_templates', {
      tenant_welcome_v1: { approved: true, id },
    });
    // The seed has a tenancy of its own, so only this tenant's number is read.
    await send();
    expect(await send()).toBe(0);
    expect(providers.messaging.sent.filter((wire) => wire.to.includes('+447700900922'))).toMatchObject([
      {
        template: {
          id,
          variables: { '1': 'Sam', '2': 'Robin Example', '3': '14 Test Road, Beeston, NG9 2AB' },
        },
      },
    ]);
  });
});
