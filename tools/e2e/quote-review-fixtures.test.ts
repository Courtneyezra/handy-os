import { afterAll, expect, it } from 'vitest';
import { seedDashboardFixtures } from '@handy-os/api/testing';
import { withBusiness } from '@handy-os/db';
import { createTestDatabase, seedTestBusinesses } from '@handy-os/db/testing';
import { loadPrincipal } from '@handy-os/identity';
import { respondToOffer } from '@handy-os/orchestration';
import { loadQuoteForJob } from '@handy-os/quoting';
import { seedOfferQuote } from './quote-review-fixtures';

let database: Awaited<ReturnType<typeof createTestDatabase>> | undefined;
afterAll(() => database?.close());

it('offers the prepared door quote and accepts it with a stable retry receipt', async () => {
  database = await createTestDatabase();
  const business = (await seedTestBusinesses(database.db)).first;
  const now = new Date('2026-10-07T10:00:00Z');
  const fixtures = await seedDashboardFixtures(database.db, business, now, (jobId) =>
    seedOfferQuote(database!.db, business, jobId),
  );
  await withBusiness(database.db, business, async (scope) => {
    const quote = await loadQuoteForJob(scope, fixtures.jobs.doors);
    expect(quote!.current!.lines.map((line) => line.description)).toEqual([
      'Hang three internal doors',
      'Fit handles and latches',
    ]);
    const input = {
      offerId: fixtures.openOfferId,
      response: 'accepted' as const,
      by: (await loadPrincipal(scope, business.parties.contractor))!,
    };
    const accepted = await respondToOffer(scope, input, now);
    expect(accepted).toMatchObject({ response: 'accepted', changed: true });
    expect(await respondToOffer(scope, input, now)).toEqual({ ...accepted, changed: false });
    expect((await loadQuoteForJob(scope, fixtures.jobs.doors))!.current!.id).toBe(quote!.current!.id);
  });
}, 180_000);
