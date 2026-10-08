/** The production worker's composition, on the test database with a fake `fetch`: nothing leaves the process. */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FakeModelClient, composerWrites, routerReading, scopingReading } from '@handy-os/agents/testing';
import { receiveMessage } from '@handy-os/comms';
import { systemActor, type ProductionConfig } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { listOpenExceptions } from '@handy-os/desk';
import { bookCallback, nextCallbackSlots } from '@handy-os/scheduling';
import { workDeskQueue } from './desk-worker';
import { workerComposition } from './production';

const BEN = '+441632960813';
let t: TestDatabase;
let seeded: SeededBusinesses;
const requests: Array<{ url: string; body: URLSearchParams }> = [];
const fakeFetch: typeof fetch = async (input, init) => {
  const url = String(input);
  requests.push({ url, body: new URLSearchParams(String(init?.body ?? '')) });
  const sid = url.endsWith('/Calls.json') ? `CA${randomUUID()}` : `SM${randomUUID()}`;
  return new Response(JSON.stringify({ sid, id: sid }), { status: 201 });
};
const config = (businessId: string): ProductionConfig => ({
  databaseUrl: 'postgres://unused.invalid/handy',
  hostMarker: 'test',
  businessId,
  businessSlug: 'test',
  businessTradingName: 'Test Handy',
  siteAddress: 'https://handy.example.invalid',
  publicBaseUrl: 'https://api.handy.example.invalid',
  webBaseUrl: 'https://handy.example.invalid',
  clerkJwtKey: 'unused',
  clerkAuthorizedParties: [],
  clerkWebhookSigningSecret: 'unused',
  clerkPublishableKey: 'unused',
  stripeSecretKey: 'unused',
  stripeWebhookSecret: 'unused',
  twilioAccountSid: 'ACtest',
  twilioAuthToken: 'test-token',
  twilioFromNumber: '+441632960000',
  resendApiKey: 'test-key',
  resendWebhookSecret: 'unused',
  resendFromEmail: 'desk@handy.example.invalid',
  deepgramApiKey: 'unused',
  openRouterApiKey: 'unused',
  objectStorage: {
    endpoint: 'https://store.example.invalid',
    bucket: 'unused',
    region: 'unused',
    accessKeyId: 'unused',
    secretAccessKey: 'unused',
  },
  port: 0,
  workerPort: 0,
});

beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  const actor = systemActor('test');
  await withBusiness(t.db, seeded.first, async (scope) => {
    const id = randomUUID();
    await scope.tx.insert(schema.settings).values({
      id,
      businessId: scope.businessId,
      key: 'call.ben_e164',
      kind: 'value',
      value: BEN,
      changedBy: actor,
    });
    await appendEvent(scope, {
      type: 'setting.changed',
      subjectId: id,
      actor,
      payload: { key: 'call.ben_e164' },
      idempotencyKey: `test:${id}`,
    });
  });
});
afterAll(() => t.close());

const calls = () => requests.filter((r) => r.url.endsWith('/Calls.json'));

describe('the production worker composition', () => {
  it("hands the desk the voice bridge, so a call now is offered in Ben's hours", async () => {
    const at = new Date('2026-10-06T10:00:00Z');
    const now = () => at;
    const parts = workerComposition(t.db, config(seeded.first.businessId), fakeFetch);
    const phone = '+447700900960';
    const arrived = await receiveMessage(
      t.db,
      seeded.first,
      {
        channel: 'sms',
        from: phone,
        to: seeded.first.businessPhone,
        body: 'Are you a real person?',
        providerMessageId: randomUUID(),
      },
      { now },
    );
    expect(arrived.outcome).toBe('recorded');
    const client = new FakeModelClient({
      router: () => routerReading(),
      specialist: () =>
        scopingReading({ facts: [{ key: 'job_type', value: 'tap' }], answeredSubjects: ['job'] }),
      composer: () => composerWrites('Thanks.'),
    });
    await workDeskQueue(t.db, seeded.first, {
      providers: parts.providers,
      bridge: parts.bridge,
      now: () => new Date(at.getTime() + 10_000),
      desk: { client },
    });
    const sent = requests.filter((r) => r.url.endsWith('/Messages.json') && r.body.get('To') === phone);
    expect(sent.map((r) => r.body.get('Body'))).toEqual([
      expect.stringMatching(/^Want me to give you a call .+, or now if that suits/),
    ]);
  });

  it('rings Ben through the Twilio voice provider when a booked callback is due', async () => {
    const parts = workerComposition(t.db, config(seeded.first.businessId), fakeFetch);
    const at = new Date('2026-10-06T10:00:00Z');
    const lead = await receiveMessage(
      t.db,
      seeded.first,
      {
        channel: 'sms',
        from: '+447700900961',
        to: seeded.first.businessPhone,
        body: 'Need a shelf up.',
        providerMessageId: randomUUID(),
      },
      { now: () => at },
    );
    if (lead.outcome !== 'recorded') throw new Error(lead.outcome);
    const [slot] = await withBusiness(t.db, seeded.first, (scope) => nextCallbackSlots(scope, at));
    await withBusiness(t.db, seeded.first, (scope) => bookCallback(scope, lead.conversationId, slot!, at));
    const booked = (await withBusiness(t.db, seeded.first, (scope) => listOpenExceptions(scope))).find(
      (row) => row.reason === 'callback_booked' && row.conversationId === lead.conversationId,
    )!;
    const before = calls().length;
    await parts.handlers['call.remind'](
      {
        id: randomUUID(),
        businessId: seeded.first.businessId,
        type: 'call.remind',
        payload: { exceptionId: booked.id },
        attempt: 1,
      },
      new Date(slot!.startsAt),
    );
    expect(
      calls()
        .slice(before)
        .map((r) => [r.body.get('To'), r.body.get('From')]),
    ).toEqual([[BEN, seeded.first.businessPhone]]);
  });
});
