/** V1 C04: a completed job's customer books again: real scoped rows, no model or provider calls. */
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
import { eq } from 'drizzle-orm';
let t: TestDatabase;
let business: SeededBusiness;
const BY = systemActor('v1-rebooking');
beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
});
afterAll(() => t.close());
it('plays the completed-job rebooking journey: new work starts fresh, with no chain to the previous handyman', async () => {
  const loaded = loadV1Journeys();
  expect(loaded.problems).toEqual([]);
  const journey = loaded.journeys.find((j) => j.id === 'completed-job-rebooking')!;
  let newJobId = '';
  const inBusiness = <T>(work: Parameters<typeof withBusiness<T>>[2]) => withBusiness(t.db, business, work);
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
        await scope.tx.update(schema.jobs).set({ stage: 'closed' }).where(eq(schema.jobs.id, business.jobId));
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
        // The worker's turn: nothing is offered to anyone. The new job has no handyman and no offer.
        expect(
          await t.admin(
            `select id from assignments where job_id = $1 and released_at is null
               union all select id from offers where job_id = $1
               union all select id from job_offers where job_id = $1`,
            [newJobId],
          ),
        ).toEqual([]);
      } else throw new Error(`Unsupported rebooking beat: ${beat.do}`);
      return observed();
    },
  };
  const report = await playJourney(door, journey);
  expect(report.pending).toBeNull();
  expect(report.failures).toEqual([]);
});
