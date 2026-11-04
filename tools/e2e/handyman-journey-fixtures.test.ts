import { expect, it } from 'vitest';
import { withBusiness } from '@handy-os/db';
import { createTestDatabase, seedTestBusinesses } from '@handy-os/db/testing';
import { loadPrincipal } from '@handy-os/identity';
import { respondToOffer } from '@handy-os/orchestration';
import { approveOrEditQuote, loadQuoteForJob } from '@handy-os/quoting';
import { seedHandymanJourney } from './handyman-journey-fixtures';

it('lets the journey handyman approve the offered quote within the contribution floor', async () => {
  const database = await createTestDatabase();
  try {
    const business = (await seedTestBusinesses(database.db)).first;
    const now = new Date('2026-10-07T10:00:00Z');
    const journey = await seedHandymanJourney(database.db, business, now);
    const versionId = await withBusiness(database.db, business, async (scope) => {
      await respondToOffer(
        scope,
        {
          offerId: journey.offerId,
          response: 'accepted',
          by: (await loadPrincipal(scope, journey.partyId))!,
        },
        now,
      );
      return (await loadQuoteForJob(scope, journey.jobId))!.current!.id;
    });
    expect(
      await approveOrEditQuote(database.db, business, {
        versionId,
        byPartyId: journey.partyId,
      }),
    ).toMatchObject({ status: 'approved' });
  } finally {
    await database.close();
  }
}, 120_000);
