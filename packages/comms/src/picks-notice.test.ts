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
import { jobTopic, offerArrivedWords, offersRoundupWords, picksNoticeKey, ratingWords } from './picks-notice';
import { createFakeProviders, type FakeProviders } from './providers/fakes';

const LINK = 'https://app.example.invalid/q/tok123';

describe('offerArrivedWords', () => {
  it('names the handyman with his rating and asks her to compare it with the instant price', () => {
    expect(
      offerArrivedWords({
        firstName: 'Priya',
        handyman: 'Joel',
        rating: 4.8,
        job: 'kitchen tap',
        instant: true,
        link: LINK,
      }),
    ).toBe(
      [
        'Good news, Priya. *Joel* has looked at your photos and sent his price for your kitchen tap. ⭐ 4.8',
        `Compare it with your instant price and book whichever suits you:\n👉 ${LINK}`,
        'Handy Services',
      ].join('\n\n'),
    );
  });

  it('says New for a handyman nobody has rated yet', () => {
    const words = offerArrivedWords({
      firstName: 'Priya',
      handyman: 'Joel',
      rating: null,
      job: 'kitchen tap',
      instant: true,
      link: LINK,
    });
    expect(words).toContain('sent his price for your kitchen tap. ⭐ New\n\n');
  });

  it('claims no instant price on a job without one, and reads without a name or a job', () => {
    expect(
      offerArrivedWords({
        firstName: null,
        handyman: 'Joel',
        rating: 5,
        job: null,
        instant: false,
        link: LINK,
      }),
    ).toBe(
      [
        'Good news. *Joel* has looked at your photos and sent his price for your job. ⭐ 5.0',
        `See it on your quote and book it if it suits you:\n👉 ${LINK}`,
        'Handy Services',
      ].join('\n\n'),
    );
  });
});

describe('offersRoundupWords', () => {
  it('says how many of our handymen have priced the job, against the instant price', () => {
    expect(offersRoundupWords({ firstName: 'Priya', count: 2, instant: true, link: LINK })).toBe(
      [
        'Good news, Priya. *2 of our handymen* have now priced your job.',
        `Compare their prices with your instant price and book whichever suits you:\n👉 ${LINK}`,
        'Handy Services',
      ].join('\n\n'),
    );
  });

  it('claims no instant price on a job without one', () => {
    expect(offersRoundupWords({ firstName: null, count: 3, instant: false, link: LINK })).toBe(
      [
        'Good news. *3 of our handymen* have now priced your job.',
        `Compare their prices and book whichever suits you:\n👉 ${LINK}`,
        'Handy Services',
      ].join('\n\n'),
    );
  });

  it('carries no price, no day and no promise of a time', () => {
    const all = [
      offersRoundupWords({ firstName: 'Priya', count: 2, instant: true, link: LINK }),
      offerArrivedWords({
        firstName: 'Priya',
        handyman: 'Joel',
        rating: 4.2,
        job: 'kitchen tap',
        instant: true,
        link: LINK,
      }),
    ];
    for (const words of all) {
      expect(words).not.toMatch(/£|\d+p\b/);
      expect(words).not.toMatch(/\b(Mon|Tue|Wed|Thu|Fri|Sat|Sun)\b|minutes?|today|tomorrow|soon/i);
      expect(words).not.toContain('—');
    }
  });
});

describe('the cap of two price messages a job', () => {
  it('keys the handyman message and the roundup each once a job, whichever offer', () => {
    const jobId = randomUUID();
    const first = picksNoticeKey({ jobId, kind: 'offer_arrived', subjectId: randomUUID() });
    expect(picksNoticeKey({ jobId, kind: 'offer_arrived', subjectId: randomUUID() })).toBe(first);
    const roundup = picksNoticeKey({ jobId, kind: 'offers_roundup', subjectId: jobId });
    expect(roundup).not.toBe(first);
    expect(new Set([first, roundup]).size).toBe(2);
  });
});

describe('jobTopic and ratingWords', () => {
  it('names a job as a title, never as her message', () => {
    expect(jobTopic('Kitchen tap')).toBe('kitchen tap');
    expect(jobTopic('TV bracket')).toBe('TV bracket');
    expect(jobTopic('  ')).toBeNull();
    expect(jobTopic(null)).toBeNull();
    expect(jobTopic('My tap is dripping. Can you look?')).toBeNull();
  });

  it('reads a rating to one place, or New', () => {
    expect(ratingWords(4.75)).toBe('4.8');
    expect(ratingWords(null)).toBe('New');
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
  const SID = `HX${'6'.repeat(32)}`;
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

  const offerBody = (rating: number | null) =>
    offerArrivedWords({
      firstName: 'Priya',
      handyman: 'Joel',
      rating,
      job: 'kitchen tap',
      instant: true,
      link: LINK,
    });

  const sendOffer = async (at: Date, rating: number | null) =>
    sendMessage(
      t.db,
      business,
      {
        sender: 'system.notification',
        preparedThrough: await withBusiness(t.db, business, (scope) =>
          customerInputSequence(scope, customer),
        ),
        approver: systemActor('notification'),
        toPartyId: customer,
        channel: 'whatsapp',
        body: offerBody(rating),
        closedWindowTemplate: {
          id: PRICE_ARRIVED_TEMPLATE,
          variables: { '1': 'Priya', '2': 'Joel', '3': 'tok123' },
        },
        idempotencyKey: randomUUID(),
      },
      { providers, now: () => at },
    );

  it.each([4.8, null])('sends the free text inside her window (rating %j)', async (rating) => {
    expect(await sendOffer(NOW, rating)).toMatchObject({ outcome: 'sent', channel: 'whatsapp' });
    const wire = providers.messaging.sent.at(-1)! as { body: string; template?: unknown };
    expect(wire.template).toBeUndefined();
    expect(wire.body).toBe(offerBody(rating));
  });

  it('is refused outside her window while the template waits on Meta, and sends nothing', async () => {
    const before = providers.messaging.sent.length;
    expect(await sendOffer(LATER, 4.8)).toMatchObject({ outcome: 'refused', reason: 'window_shut' });
    expect(providers.messaging.sent).toHaveLength(before);
  });

  it('sends the approved template outside her window, naming the handyman, with the link token', async () => {
    await approve({ [PRICE_ARRIVED_TEMPLATE]: { approved: true, id: SID } });
    expect(await sendOffer(LATER, 4.8)).toMatchObject({ outcome: 'sent', channel: 'whatsapp' });
    expect(providers.messaging.sent.at(-1)).toMatchObject({
      template: { id: SID, variables: { '1': 'Priya', '2': 'Joel', '3': 'tok123' } },
      body: 'Hi Priya, Joel has sent his price for your job.',
    });
    await approve({});
  });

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
      body: "Hi Priya, your quote for kitchen tap is ready. It's a fixed price you can book now, with no visit needed. Our handymen may also send their own price, and we'll message you if they do.",
    });
    await approve({});
  });
});
