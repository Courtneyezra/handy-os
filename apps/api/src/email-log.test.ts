/**
 * The email page's routes (the HAO-849 plan, Part 2): Ben reads the kept staff mail newest first with
 * how many are unread, opening one marks it read once and shows its attachment and the customer it
 * came from, and nobody without the email capability reads any of it.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { API_ROUTES, BUSINESS_HEADER, systemActor } from '@handy-os/contracts';
import { keepStaffEmail, type ReceivedEmail } from '@handy-os/comms';
import { createFakeProviders } from '@handy-os/comms/testing';
import { randomUUID } from 'node:crypto';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { createStubAuthProvider, linkLogin, type AuthIdentity } from '@handy-os/identity';
import { memoryObjectStore } from '@handy-os/money';
import { createApp } from './app';
import type { Auth } from './auth';

const NOW = new Date('2026-12-09T10:00:00Z');
const ORIGIN = 'https://api.handy-os.example.invalid';
let t: TestDatabase;
let seeded: SeededBusinesses;
let auth: Auth;
let store: ReturnType<typeof memoryObjectStore>;
const ids: { older: string; newer: string } = { older: '', newer: '' };

const identity = (subject: string): AuthIdentity => ({
  provider: 'clerk',
  subject,
  expiresAt: new Date(NOW.getTime() + 3_600_000),
});

const email = (id: string, over: Partial<ReceivedEmail>): ReceivedEmail => ({
  id,
  from: 'Sam Supplier <sam@supplier.example.invalid>',
  to: ['maintenance@handyservices.app'],
  subject: id,
  text: `Words of ${id}`,
  html: null,
  headers: {},
  messageId: null,
  attachments: [],
  ...over,
});

beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  store = memoryObjectStore({ durability: 'stored' });
  const by = systemActor('test');
  await withBusiness(t.db, seeded.first, async (scope) => {
    await linkLogin(scope, {
      partyId: seeded.first.parties.operator,
      provider: 'clerk',
      subject: 'user_ben',
      by,
    });
    await linkLogin(scope, {
      partyId: seeded.first.parties.contractor,
      provider: 'clerk',
      subject: 'user_handy',
      by,
    });
  });
  auth = {
    db: t.db,
    provider: createStubAuthProvider({ operator: identity('user_ben'), handyman: identity('user_handy') }),
    clerkWebhookSigningSecret: null,
    now: () => NOW,
  };
  const provider = createFakeProviders().email;
  provider.attachments.set('older/a1', { bytes: new Uint8Array([1, 2, 3]), contentType: 'application/pdf' });
  const keep = (e: ReceivedEmail) =>
    keepStaffEmail(t.db, seeded.first, e, 'webhook', { email: provider, store });
  await keep(
    email('older', {
      receivedAt: '2026-12-07T09:00:00.000Z',
      attachments: [
        { id: 'a1', filename: 'quote.pdf', contentType: 'application/pdf', size: 3, inline: false },
      ],
    }),
  );
  await keep(
    email('newer', {
      from: `Pat <${seeded.first.customerEmail}>`,
      receivedAt: '2026-12-08T09:00:00.000Z',
    }),
  );
  // Another business's mail is never in this one's list.
  await keepStaffEmail(
    t.db,
    seeded.second,
    email('other-business', { receivedAt: '2026-12-08T10:00:00.000Z' }),
    'webhook',
    {
      email: provider,
      store,
    },
  );
  for (const [key, subject] of [
    ['older', 'older'],
    ['newer', 'newer'],
  ] as const) {
    const [row] = await t.admin<{ id: string }>(
      'select id from email_log where business_id=$1 and provider_email_id=$2',
      [seeded.first.businessId, subject],
    );
    ids[key] = row!.id;
  }
}, 180_000);
afterAll(() => t.close());

const call = (path: string, as: string | null, method = 'GET', body?: unknown) =>
  createApp({ auth, photos: store }).request(`${ORIGIN}${path}`, {
    method,
    headers: {
      ...(as ? { authorization: `Bearer ${as}` } : {}),
      [BUSINESS_HEADER]: seeded.first.businessId,
      ...(body ? { 'content-type': 'application/json' } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });

describe('the email page routes', () => {
  it('lists the newest first with the unread count, in the contract shape', async () => {
    const response = await call(API_ROUTES.deskEmail.path, 'operator');
    expect(response.status).toBe(200);
    const view = API_ROUTES.deskEmail.response.parse(await response.json());
    // The seed's own already-read row is there too; only the two just kept are unread.
    expect(view.emails.slice(0, 2).map((e) => e.subject)).toEqual(['newer', 'older']);
    expect(view.unread).toBe(2);
    expect(view.emails[0]).toMatchObject({
      from: seeded.first.customerEmail,
      unread: true,
      attachmentCount: 0,
    });
    expect(view.emails[1]).toMatchObject({ attachmentCount: 1 });
  });

  it('opens one with its words, a readable attachment and the customer, and marks it read once', async () => {
    const path = API_ROUTES.deskEmailOne.path.replace(':emailId', ids.newer);
    const opened = API_ROUTES.deskEmailOne.response.parse(await (await call(path, 'operator')).json());
    expect(opened.text).toBe('Words of newer');
    expect(opened.customer).toMatchObject({ partyId: seeded.first.parties.customer });
    const read = API_ROUTES.deskEmailRead.path.replace(':emailId', ids.newer);
    for (let i = 0; i < 2; i += 1) expect((await call(read, 'operator', 'POST', {})).status).toBe(200);
    const events = await t.admin<{ n: string }>(
      "select count(*) as n from events where type='email_log.read' and subject_id=$1",
      [ids.newer],
    );
    expect(Number(events[0]!.n)).toBe(1);
    const view = API_ROUTES.deskEmail.response.parse(
      await (await call(API_ROUTES.deskEmail.path, 'operator')).json(),
    );
    expect(view.unread).toBe(1);

    const withFile = API_ROUTES.deskEmailOne.response.parse(
      await (await call(API_ROUTES.deskEmailOne.path.replace(':emailId', ids.older), 'operator')).json(),
    );
    expect(withFile.attachments).toHaveLength(1);
    const url = withFile.attachments[0]!.url;
    expect(url).toMatch(/^https?:\/\//);
    expect(withFile.attachments[0]).toMatchObject({ filename: 'quote.pdf' });
  });

  it('does not call a handyman or staff member a customer', async () => {
    const provider = createFakeProviders().email;
    const handymanAddress = 'handyman@email-log-test.example.invalid';
    await withBusiness(t.db, seeded.first, async (scope) => {
      const id = randomUUID();
      await scope.tx.insert(schema.partyIdentifiers).values({
        id,
        businessId: scope.businessId,
        partyId: seeded.first.parties.contractor,
        kind: 'email',
        value: handymanAddress,
        source: 'seed',
        isPrimary: true,
      });
      await appendEvent(scope, {
        type: 'party.identifier_added',
        actor: systemActor('test'),
        subjectId: id,
        payload: { partyId: seeded.first.parties.contractor, kind: 'email' },
        idempotencyKey: `party.identifier_added:${id}`,
        partyId: seeded.first.parties.contractor,
      });
    });
    await keepStaffEmail(
      t.db,
      seeded.first,
      email('from-handyman', { from: handymanAddress, receivedAt: '2026-12-08T11:00:00.000Z' }),
      'webhook',
      { email: provider, store },
    );
    const [row] = await t.admin<{ id: string }>(
      "select id from email_log where business_id = $1 and provider_email_id = 'from-handyman'",
      [seeded.first.businessId],
    );
    const opened = API_ROUTES.deskEmailOne.response.parse(
      await (await call(API_ROUTES.deskEmailOne.path.replace(':emailId', row!.id), 'operator')).json(),
    );
    expect(opened.customer).toBeNull();
  });

  it('refuses whoever lacks the email capability, and answers 404 for an unknown email', async () => {
    expect((await call(API_ROUTES.deskEmail.path, 'handyman')).status).toBe(403);
    expect((await call(API_ROUTES.deskEmail.path, null)).status).toBe(401);
    const path = API_ROUTES.deskEmailOne.path.replace(':emailId', ids.older);
    expect((await call(path, 'handyman')).status).toBe(403);
    expect(
      (
        await call(
          API_ROUTES.deskEmailOne.path.replace(':emailId', '00000000-0000-4000-8000-000000000000'),
          'operator',
        )
      ).status,
    ).toBe(404);
    expect(
      (await call(API_ROUTES.deskEmailRead.path.replace(':emailId', ids.older), 'handyman', 'POST', {}))
        .status,
    ).toBe(403);
  });
});
