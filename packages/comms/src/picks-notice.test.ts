/**
 * What the customer hears of handymen's prices (customer picks; the founder, 23 Nov 2026): the
 * handyman by name with his rating, then how many have priced the job. No price and no handyman's
 * timing in either. Inside her WhatsApp window the free text goes; outside it, the proposed utility
 * template once it is approved, and until then the gate refuses it (held for Ben by the notice).
 * The cap of two such messages a job is proved end to end in `apps/api/src/picks-journeys.test.ts`.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  APPROVED_TEMPLATE_SETTING,
  PRICE_ARRIVED_TEMPLATE,
  PROPOSED_TEMPLATES,
  QUOTE_READY_TEMPLATE,
  systemActor,
} from '@handy-os/contracts';
import { withBusiness, writeSetting } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { sendMessage } from './gate';
import { receiveMessage } from './inbound';
import { customerInputSequence } from './inbound-currentness';
import { jobTopic } from './picks-notice';
import { createFakeProviders, type FakeProviders } from './providers/fakes';

describe('jobTopic', () => {
  it('names a job as a title, never as her message', () => {
    expect(jobTopic('Kitchen tap')).toBe('kitchen tap');
    expect(jobTopic('TV bracket')).toBe('TV bracket');
    expect(jobTopic('  ')).toBeNull();
    expect(jobTopic(null)).toBeNull();
    expect(jobTopic('My tap is dripping. Can you look?')).toBeNull();
  });
});

describe('the proposed templates', () => {
  it('are utility copy whose variables neither start nor end the body, with a URL button on the token', () => {
    for (const [id, button] of [
      [QUOTE_READY_TEMPLATE, 'See your quote'],
      [PRICE_ARRIVED_TEMPLATE, 'Compare prices'],
    ] as const) {
      const template = PROPOSED_TEMPLATES[id]!;
      expect(template.category).toBe('utility');
      expect(template.body).not.toMatch(/^\{\{|\}\}[.!]?$/);
      expect(template.body).not.toMatch(/£/);
      expect(template.buttons).toEqual([{ type: 'url', text: button, url: '{origin}/q/{{3}}' }]);
      expect(template.variables['3']).toBe('link');
    }
  });
});

describe('at the gate', () => {
  const NOW = new Date('2026-11-23T09:00:00Z');
  const LATER = new Date(NOW.getTime() + 25 * 3_600_000);
  const QUOTE_SID = `HX${'5'.repeat(32)}`;
  const TEST = systemActor('test');
  let t: TestDatabase;
  let business: SeededBusiness;
  let providers: FakeProviders;
  /**
   * A customer of this test's own, on a number the seed never wrote from. The seeded customer has
   * an inbound WhatsApp turn stamped when the database was seeded, on the wall clock, so her window
   * would be open or shut by the hour the test ran.
   */
  let customer: string;
  beforeAll(async () => {
    t = await createTestDatabase();
    business = (await seedTestBusinesses(t.db)).first;
    providers = createFakeProviders();
    // She wrote to us on WhatsApp at nine: her window is open for a day.
    const arrived = await receiveMessage(
      t.db,
      business,
      {
        channel: 'whatsapp',
        from: 'whatsapp:+447700900642',
        to: `whatsapp:${business.businessPhone}`,
        body: 'Thanks, I will wait for the prices.',
        providerMessageId: `SM${randomUUID().replaceAll('-', '')}`,
      },
      { now: () => NOW },
    );
    if (arrived.outcome !== 'recorded') throw new Error(`her message was ${arrived.outcome}`);
    customer = arrived.partyId;
  }, 300_000);
  afterAll(() => t?.close());

  const approve = (value: Record<string, unknown>) =>
    withBusiness(t.db, business, (scope) =>
      writeSetting(scope, { key: APPROVED_TEMPLATE_SETTING, value, by: TEST }),
    );

  it('lets only the quote sender use the quote-ready template once her window has shut', async () => {
    await approve({ [QUOTE_READY_TEMPLATE]: { approved: true, id: QUOTE_SID } });
    const send = async (sender: 'system.quote' | 'system.notification') =>
      sendMessage(
        t.db,
        business,
        {
          sender,
          preparedThrough: await withBusiness(t.db, business, (scope) =>
            customerInputSequence(scope, customer),
          ),
          approver: systemActor(sender === 'system.quote' ? 'quote' : 'notification'),
          toPartyId: customer,
          channel: 'whatsapp',
          body: 'free text',
          closedWindowTemplate: {
            id: QUOTE_READY_TEMPLATE,
            variables: { '1': 'Priya', '2': 'kitchen tap', '3': 'tok123' },
          },
          idempotencyKey: randomUUID(),
        },
        { providers, now: () => LATER },
      );
    expect(await send('system.notification')).toMatchObject({ outcome: 'refused', reason: 'window_shut' });
    expect(await send('system.quote')).toMatchObject({ outcome: 'sent' });
    expect(providers.messaging.sent.at(-1)).toMatchObject({
      template: { id: QUOTE_SID, variables: { '1': 'Priya', '2': 'kitchen tap', '3': 'tok123' } },
      body: 'Hi Priya, your quote for kitchen tap is ready. Everything is on the link, the itemised price and the booking. Any questions, just reply here.',
    });
    await approve({});
  });
});
