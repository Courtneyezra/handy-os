/**
 * The founder's measure of quotes priced from the description alone: of the quotes that first went
 * to a customer in the week, how many went before the customer had sent any photo or video.
 *
 * Invented jobs on the embedded database; the quotes are approved as the handyman approves them, and
 * the week read is the one they fall in. No keys and no network.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { createFakeProviders } from '@handy-os/comms/testing';
import { deliverApprovedQuote, approveOrEditQuote } from '@handy-os/quoting';
import { seedFixtureHandyman, seedQuoteFixture } from '../quote-fixtures';
import { founderView } from './founder';

const WEEK = 7 * 24 * 60 * 60 * 1000;

let t: TestDatabase;
let seeded: SeededBusinesses;

beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
});
afterAll(() => t.close());

/** A photo of the job from its customer, recorded now. */
const photo = (jobId: string) =>
  withBusiness(t.db, seeded.first, async (scope) => {
    const id = randomUUID();
    await scope.tx.insert(schema.documents).values({
      id,
      businessId: scope.businessId,
      kind: 'customer_photo',
      storageKey: `test/customer-media/${id}`,
      durability: 'stored',
      retentionClass: 'job_record',
      jobId,
      partyId: seeded.first.parties.customer,
    });
    await appendEvent(scope, {
      type: 'document.recorded',
      actor: systemActor('test'),
      subjectId: id,
      payload: { kind: 'customer_photo' },
      idempotencyKey: `test:document.recorded:${id}`,
      jobId,
    });
  });

describe('quotes sent with no photos or video', () => {
  it('counts a job once, by its first quote, against what the customer had sent by then', async () => {
    const handyman = await seedFixtureHandyman(t.db, seeded.first, 'Sam Sample');
    // Priced from the words alone; the photo that came after does not change how it went out.
    const words = await seedQuoteFixture(t.db, seeded.first, { handyman, title: 'Fix the gate' });
    const providers = createFakeProviders();
    const deliver = (quote: { jobId: string; quoteId: string; versionId: string }) =>
      deliverApprovedQuote(t.db, seeded.first, {
        ...quote,
        providers,
        publicSiteOrigin: 'https://handy.example.invalid',
      });
    expect(await deliver(words)).toBe(true);
    await photo(words.jobId);
    // A photo first, then the quote.
    const shown = await seedQuoteFixture(t.db, seeded.first, {
      handyman,
      title: 'Hang the mirror',
      approve: false,
    });
    await photo(shown.jobId);
    await approveOrEditQuote(t.db, seeded.first, { versionId: shown.versionId, byPartyId: handyman });
    expect(await deliver(shown)).toBe(true);
    await seedQuoteFixture(t.db, seeded.first, { handyman, title: 'Approved but not sent' });
    // Still a draft: not sent, so not counted.
    await seedQuoteFixture(t.db, seeded.first, { handyman, title: 'Paint the fence', approve: false });

    const view = await withBusiness(t.db, seeded.first, (scope) =>
      founderView(scope, new Date(Date.now() + WEEK)),
    );
    expect(view.week.handymen.sentWithoutMedia).toEqual({
      rate: 0.5,
      numerator: 1,
      denominator: 2,
      jobs: [{ jobId: words.jobId, title: 'Fix the gate' }],
    });
    // The week before had none to divide by.
    expect(view.previousWeek.handymen.sentWithoutMedia).toEqual({
      rate: null,
      numerator: 0,
      denominator: 0,
      jobs: [],
    });
  });
});
