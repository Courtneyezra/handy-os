/** Synthetic proof: an engine-priced quote on a job that was offered. */
import type { Database } from '@handy-os/db';
import type { SeededBusiness } from '@handy-os/db/testing';
import { draftQuoteFromIntake } from '@handy-os/quoting';
import { createFakeModel, createFakeRunner } from '@handy-os/quoting/testing';

export async function seedOfferQuote(db: Database, business: SeededBusiness, jobId: string) {
  await draftQuoteFromIntake(
    db,
    business,
    {
      jobId,
      intakeLines: [
        {
          lineId: 'doors',
          title: 'Hang three internal doors',
          category: 'door_fitting',
          assumptions: ['The frames are sound.', 'The doors are supplied.', 'No changes to the openings.'],
          notIncluded: ['Painting the doors.'],
        },
        { lineId: 'handles', title: 'Fit handles and latches', category: 'carpentry' },
      ],
    },
    {
      llm: createFakeModel({ priceFor: (id) => (id === 'doors' ? 30_000 : 7_500) }),
      runner: createFakeRunner(async (call) => {
        await call('submit_build', {
          lines: [
            { lineIndex: 0, time: { minutes: 240, confidence: 'high' } },
            { lineIndex: 1, time: { minutes: 60, confidence: 'high' } },
          ],
        });
      }),
      retryDelayMs: 0,
    },
  );
}
