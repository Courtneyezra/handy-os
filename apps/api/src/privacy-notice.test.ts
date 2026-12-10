/**
 * The customer privacy notice's route: read with no session, for the one business the deployment
 * serves, with the contact the business set or the desk's route when it has set none.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setPrivacyContact, setRetentionEnabled } from '@handy-os/compliance';
import { PRIVACY_NOTICE_ROUTE, PrivacyNoticeView, systemActor } from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { DEFAULT_QUOTE_PAGE, editCustomerPrice, setQuotingSetting } from '@handy-os/quoting';
import { createApp } from './app';

const BY = systemActor('privacy_test');
const URL_OF = `http://localhost${PRIVACY_NOTICE_ROUTE}`;
// Invented: the mailbox is under `.invalid` and the address is nowhere.
const CONTACT = {
  email: 'privacy@first.example.invalid',
  postalAddress: '1 Invented Yard\nNottingham\nNG1 9ZZ',
};

let t: TestDatabase;
let seeded: SeededBusinesses;

beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
}, 120_000);
afterAll(() => t?.close());

const appFor = (business?: { businessId: string }) =>
  createApp({
    // No login provider at all: nobody can be signed in on this app.
    auth: { db: t.db, provider: null, clerkWebhookSigningSecret: null },
    ...(business ? { privacyNotice: { businessId: business.businessId } } : {}),
  });

async function read(business: { businessId: string }): Promise<PrivacyNoticeView> {
  const response = await appFor(business).request(URL_OF);
  expect(response.status).toBe(200);
  return PrivacyNoticeView.parse(await response.json());
}

describe('the privacy notice route', () => {
  it('answers with no session, while a signed-in route on the same app refuses', async () => {
    const app = appFor(seeded.first);
    expect((await app.request('http://localhost/v1/me')).status).toBe(401);
    const response = await app.request(URL_OF);
    expect(response.status).toBe(200);
    const view = PrivacyNoticeView.parse(await response.json());
    expect(view.business.name.length).toBeGreaterThan(0);
    expect(view.processors.map((processor) => processor.name)).toContain('Twilio');
  });

  it('falls back to the desk while no privacy contact is set, and makes no address up', async () => {
    const view = await read(seeded.first);
    expect(view.contact).toBeNull();
    expect(view.desk.whatsapp ?? view.desk.phone).toMatch(/^\+44/);
    expect(view.retention).toBeNull();
  });

  it('gives the contact from the setting, for the business the deployment serves and no other', async () => {
    await withBusiness(t.db, seeded.first, (scope) => setPrivacyContact(scope, CONTACT, BY));
    expect((await read(seeded.first)).contact).toEqual(CONTACT);
    // A deployment that serves the other business shows none of it.
    expect((await read(seeded.second)).contact).toBeNull();
  });

  it('states the retention periods once the sweep is switched on', async () => {
    await withBusiness(t.db, seeded.first, (scope) => setRetentionEnabled(scope, true, BY));
    expect((await read(seeded.first)).retention).toMatchObject({ callRecordingDays: 90 });
  });

  it('says prices follow the customer only while that setting is on', async () => {
    expect((await read(seeded.first)).customerPrice).toBe(false);
    await withBusiness(t.db, seeded.first, (scope) =>
      editCustomerPrice(scope, { action: 'mode', mode: 'apply', noticeLive: true }, BY),
    );
    expect((await read(seeded.first)).customerPrice).toBe(true);
    expect((await read(seeded.second)).customerPrice).toBe(false);
  });

  it('says the page has three ways only until the business switches to one Book', async () => {
    expect((await read(seeded.first)).threeWays).toBe(true);
    const oneBook = {
      ...DEFAULT_QUOTE_PAGE,
      checkout: { ...DEFAULT_QUOTE_PAGE.checkout, ways: 'one_book' as const },
    };
    await withBusiness(t.db, seeded.first, (scope) =>
      setQuotingSetting(scope, 'quoting.quote_page', oneBook, BY),
    );
    expect((await read(seeded.first)).threeWays).toBe(false);
    expect((await read(seeded.second)).threeWays).toBe(true);
  });

  it('is not served where no business is named, and refuses an unknown one', async () => {
    expect((await appFor().request(URL_OF)).status).toBe(404);
    const unknown = await appFor({ businessId: '018f6c2e-7b4a-7c3d-8e1f-9a0b1c2d3e4f' }).request(URL_OF);
    expect(unknown.status).toBe(404);
  });
});
