/** One synthetic offer draft, written as the Handy agent writes one: words and dates, no gift. */
import { agentActor } from '@handy-os/contracts';
import { withBusiness, type Database } from '@handy-os/db';
import type { SeededBusiness } from '@handy-os/db/testing';
import { saveGrowthDraft } from '@handy-os/orchestration';

export const OFFER_DRAFT = {
  name: 'Autumn tidy-up',
  startDay: '2026-10-07',
  endDay: '2026-10-14',
} as const;

export async function seedOfferDraft(db: Database, business: SeededBusiness, now: Date) {
  await withBusiness(db, business, (scope) =>
    saveGrowthDraft(scope, {
      draft: {
        kind: 'offer',
        fields: {
          name: OFFER_DRAFT.name,
          pageWords: 'Book a job over {minimum} and get one small job on us.',
          whatsappWords: 'Hi Handy, I would like the Autumn tidy-up',
          startDay: OFFER_DRAFT.startDay,
          endDay: OFFER_DRAFT.endDay,
          snow: false,
        },
      },
      reason: {
        figures: [{ source: 'paid_jobs_by_offer', label: 'Paid jobs', value: 1, jobIds: [business.jobId] }],
      },
      by: agentActor('handy'),
      now,
      idempotencyKey: 'iphone-offer-draft',
    }),
  );
}
