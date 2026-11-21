/** V1 C04: real scoped rows and offer chain, with a fake matcher and no model/provider calls. */
import { afterAll, beforeAll, expect, it } from 'vitest';
import { systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type TestDatabase,
  type SeededBusiness,
} from '@handy-os/db/testing';
import { openEnquiryJob } from '@handy-os/desk';
import { loadV1Journeys, playJourney, type JourneyDoor, type BeatObservation } from '@handy-os/evals';
import { loadPrincipal } from '@handy-os/identity';
import { startOfferChain, respondToOffer, type JobMatcher, type ChainStep } from '@handy-os/orchestration';
import { priceTestJob } from '@handy-os/quoting/testing';
import { eq } from 'drizzle-orm';
let t: TestDatabase;
let business: SeededBusiness;
const BY = systemActor('v1-rebooking');
const NOW = new Date('2026-10-07T09:00:00Z');
beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
});
afterAll(() => t.close());
// Pending under customer picks (21 Nov 2026): the journey is rewritten and this door does not play it yet.
it.skipIf(loadV1Journeys().journeys.some((j) => j.id === 'completed-job-rebooking' && !!j.pending))(
  'plays the completed-job rebooking journey',
  async () => {
    const loaded = loadV1Journeys();
    expect(loaded.problems).toEqual([]);
    const journey = loaded.journeys.find((j) => j.id === 'completed-job-rebooking')!;
    let newJobId = '';
    let offer: ChainStep;
    let preferredDeclined = false;
    const inBusiness = <T>(work: Parameters<typeof withBusiness<T>>[2]) => withBusiness(t.db, business, work);
    const match: JobMatcher = async (_scope, query) =>
      [business.parties.vatContractor, business.parties.contractor]
        .filter((id) => !query.exclude?.includes(id))
        .map((contractorPartyId) => ({
          contractorPartyId,
          skills: [],
          distanceMiles: 1,
          firstFreeDay: '2026-10-08',
          freeDays: 1,
        }));
    const observed = (): BeatObservation => ({
      received: [],
      channel: null,
      template: null,
      elapsedMs: 0,
      quote: 'none',
      booked: false,
      forBen: false,
      notices: [],
      quoteLines: [],
      quoteAmounts: [],
      hasQuoteLink: false,
      recordedOnJob: Boolean(newJobId),
    });
    const door: JourneyDoor = {
      async prepare() {
        await inBusiness(async (scope) => {
          await scope.tx
            .update(schema.jobs)
            .set({ stage: 'closed' })
            .where(eq(schema.jobs.id, business.jobId));
          await appendEvent(scope, {
            type: 'job.stage_changed',
            actor: BY,
            subjectId: business.jobId,
            payload: { from: 'scheduled', to: 'closed' },
            idempotencyKey: 'v1:repeat:closed',
            jobId: business.jobId,
          });
        });
      },
      async play(beat) {
        if (beat.do === 'customer') {
          const made = await inBusiness((scope) =>
            openEnquiryJob(scope, {
              customerPartyId: business.parties.customer,
              by: BY,
              repeatJobId: business.jobId,
            }),
          );
          newJobId = made.jobId;
          const [row] = await t.admin('select stage, property_id, scope from jobs where id = $1', [newJobId]);
          expect(row).toMatchObject({
            stage: 'enquiry',
            property_id: business.propertyId,
            scope: { repeatJobId: business.jobId },
          });
          expect(await t.admin('select id from quotes where job_id = $1', [newJobId])).toEqual([]);
          expect(await t.admin('select id from tasks where job_id = $1', [newJobId])).toEqual([]);
        } else if (beat.do === 'run') {
          await inBusiness((scope) => priceTestJob(scope, newJobId));
          offer = await inBusiness((scope) =>
            startOfferChain(scope, { jobId: newJobId, by: BY }, NOW, { match }),
          );
          expect(offer).toMatchObject({
            outcome: 'offered',
            contractorPartyId: preferredDeclined
              ? business.parties.vatContractor
              : business.parties.contractor,
          });
        } else if (beat.do === 'handyman_respond') {
          if (offer.outcome !== 'offered') throw new Error('No offer');
          const by = await inBusiness((scope) => loadPrincipal(scope, business.parties.contractor));
          const response = await inBusiness((scope) =>
            respondToOffer(
              scope,
              {
                offerId: (offer as Extract<ChainStep, { outcome: 'offered' }>).offerId,
                response: beat.response,
                by: by!,
              },
              NOW,
              { match },
            ),
          );
          preferredDeclined = true;
          expect(response).toMatchObject({
            response: 'declined',
            next: { outcome: 'offered', contractorPartyId: business.parties.vatContractor },
          });
        } else throw new Error(`Unsupported rebooking beat: ${beat.do}`);
        return observed();
      },
    };
    const report = await playJourney(door, journey);
    expect(report.pending).toBeNull();
    expect(report.failures).toEqual([]);
  },
);
