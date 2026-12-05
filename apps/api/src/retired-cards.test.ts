/**
 * Intent (the owner's approved change to Ben's cards): each card the system closes because today's
 * rules would not raise it is listed in Activity, and the one card for a handyman whose number is not
 * on WhatsApp names them. An embedded Postgres and the real app; every person here is invented.
 */
import {
  API_ROUTES,
  APPROVED_TEMPLATE_SETTING,
  BUSINESS_HEADER,
  DeskHomeView,
  ExceptionsView,
  systemActor,
} from '@handy-os/contracts';
import { withBusiness, writeSetting } from '@handy-os/db';
import { createTestDatabase, seedTestBusinesses } from '@handy-os/db/testing';
import { notifyHandyman } from '@handy-os/comms';
import { createFakeProviders } from '@handy-os/comms/testing';
import { raiseMessageUnsent, raiseUnassigned } from '@handy-os/desk';
import { createStubAuthProvider, linkLogin } from '@handy-os/identity';
import { memoryObjectStore } from '@handy-os/money';
import { closeRetiredCards } from '@handy-os/orchestration';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createApp } from './app';

const NOW = new Date('2026-10-08T12:00:00Z');
const TEST = systemActor('test');

let t: Awaited<ReturnType<typeof createTestDatabase>>;
let seeded: Awaited<ReturnType<typeof seedTestBusinesses>>;

beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  await withBusiness(t.db, seeded.first, async (scope) => {
    await linkLogin(scope, {
      partyId: seeded.first.parties.operator,
      provider: 'clerk',
      subject: 'user_ben',
      by: TEST,
    });
    await writeSetting(scope, { key: 'app.public_origin', value: 'https://app.example.invalid', by: TEST });
    await writeSetting(scope, {
      key: APPROVED_TEMPLATE_SETTING,
      value: { handy_handyman_notice: { approved: true, id: `HX${'a'.repeat(32)}` } },
      by: TEST,
    });
  });
});
afterAll(() => t.close());

async function read(path: string) {
  const app = createApp({
    photos: memoryObjectStore(),
    auth: {
      db: t.db,
      now: () => NOW,
      clerkWebhookSigningSecret: null,
      provider: createStubAuthProvider({
        ben: { provider: 'clerk', subject: 'user_ben', expiresAt: new Date('2026-12-31T00:00:00Z') },
      }),
    },
  });
  const response = await app.request(`https://api.handy-os.example.invalid${path}`, {
    headers: { authorization: 'Bearer ben', [BUSINESS_HEADER]: seeded.first.businessId },
  });
  expect(response.status).toBe(200);
  return response.json();
}

it('lists a closed offer card in Activity, and names the handyman on their one card', async () => {
  const business = seeded.first;
  const handyman = business.parties.contractor;
  const providers = createFakeProviders();
  providers.messaging.failNext('whatsapp', business.contractorPhone, 63003);
  const refused = await notifyHandyman(
    t.db,
    business,
    { jobId: business.jobId, contractorPartyId: handyman, kind: 'offer', idempotencyKey: 'test:view' },
    { providers, now: () => NOW },
  );
  if (refused.outcome !== 'failed') throw new Error(refused.outcome);
  const [turn] = await t.admin<{ conversation_id: string }>(
    'select conversation_id from turns where id = $1',
    [refused.turnId],
  );
  // The card an earlier version raised for this one notice.
  await withBusiness(t.db, business, (scope) =>
    raiseMessageUnsent(scope, {
      jobId: business.jobId,
      conversationId: turn!.conversation_id,
      key: refused.turnId,
      refusal: 'handyman_notice_not_on_whatsapp',
      by: TEST,
      at: NOW,
    }),
  );
  await withBusiness(t.db, business, (scope) =>
    raiseUnassigned(scope, { jobId: business.jobId, reason: 'offers_ran_out', by: TEST, at: NOW }),
  );
  await closeRetiredCards(t.db, business, { now: NOW });

  const [{ name }] = await t.admin<{ name: string }>(
    'select display_name as name from parties where id = $1',
    [handyman],
  );
  const queue = ExceptionsView.parse(await read(API_ROUTES.deskExceptions.path));
  expect(queue.items.filter((item) => item.kind === 'message_unsent')).toMatchObject([
    { handymanPartyId: handyman, customerName: name, job: null },
  ]);
  const view = DeskHomeView.parse(await read(API_ROUTES.deskHome.path));
  expect(
    view.done
      .filter((item) => item.kind === 'offer_card_closed' || item.kind === 'notice_card_closed')
      .map((item) => [item.kind, item.jobId])
      .sort(),
  ).toEqual([
    ['notice_card_closed', business.jobId],
    ['offer_card_closed', business.jobId],
  ]);
});
