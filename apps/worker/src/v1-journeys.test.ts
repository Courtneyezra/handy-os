/**
 * The phase 1 journeys on the stub door. Scripted beats, fakes only: no live provider and no
 * model call. A journey marked pending is reported and not played. Removing that mark from a
 * beat this door cannot play makes the beat throw.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { loadV1Journeys, playJourney, scoreCheckpoint } from '@handy-os/evals';
import { createV1Door } from './v1-door';

/**
 * The end-to-end journeys: each input type to a booked day in the handyman's diary. Each adds its
 * own handymen and live jobs, so each plays on a database of its own and never shifts the others.
 */
const ISOLATED = [
  'e2e-call-answered-by-ben-to-diary',
  'e2e-whatsapp-photo-only-to-diary',
  'e2e-whatsapp-text-to-diary',
  'e2e-whatsapp-photo-to-diary',
  'e2e-web-form-to-diary',
  'e2e-sms-to-diary',
];

const PLAYED = [
  'scoping-clear-photo',
  'scoping-one-useful-question',
  'scoping-bed-and-tap-next-question',
  'scoping-stalled-to-ben',
  'ben-call-facts-to-scoping',
  'ben-call-missing-transcript',
  'call-first-lead-reaches-chat-scoping',
  'fresh-enquiry-attaches-and-opens-a-case',
  'greeting-then-enquiry-opens-one-case',
  'pre-quote-correction-gets-a-reply',
  'scoping-follow-ups-get-replies',
  'urgent-enquiry-to-ben-first',
  'fresh-enquiry-unplaced-location',
  'customer-photo-video-readable',
  'web-form-lead',
  'date-change',
  'handyman-calls-through-bridge',
  'inbound-call-routed-to-assignee-then-missed-call-text',
  'complaint',
  'handyman-messages-through-business-number',
  'price-haggle',
  'ben-takes-thread-agent-muted-releases',
  'scoping-to-gate-pass',
  'ben-takes-thread-agent-muted',
  'gate-reopens-on-quoter-questions',
  'customer-reaches-handyman-on-his-number',
  'stop-and-opt-out',
  'emergency-any-hour',
  'goes-quiet-then-returns',
  'ben-lifts-a-stop-messages-flow-again',
  'ben-marks-case-scoped',
  'two-small-jobs-one-visit',
];

let t: TestDatabase;
let business: SeededBusiness;
let journeyDoor: ReturnType<typeof createV1Door>;

beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
  journeyDoor = createV1Door(t.db, business, t.admin);
}, 120_000);
afterAll(() => t.close());

describe('the V1 journeys on the stub door', { concurrent: false }, () => {
  // Pending under customer picks (21 Nov 2026): the journey is rewritten and this door does not play it yet.
  it.skipIf(!!loadV1Journeys().journeys.find((j) => j.id === 'customer-asks-about-a-sent-quote')?.pending)(
    'observes the quote balance for the fixed payment sentence without allowing unrelated figures',
    async () => {
      const isolated = await createTestDatabase();
      try {
        const seeded = (await seedTestBusinesses(isolated.db)).first;
        const journey = loadV1Journeys().journeys.find(
          (item) => item.id === 'customer-asks-about-a-sent-quote',
        )!;
        const door = createV1Door(isolated.db, seeded, isolated.admin);
        await door.prepare(journey);
        for (const beat of journey.stages[0]!.beats.slice(0, 6)) await door.play(beat, journey);
        const observed = await door.play({ do: 'run' }, journey);
        const [quote] = await isolated.admin<{ total_pence: number; deposit_pence: number }>(
          `select total_pence, deposit_pence from quote_versions
         where business_id = $1 and quote_id <> $2 order by version_no desc limit 1`,
          [seeded.businessId, seeded.quoteId],
        );
        expect(quote).toBeDefined();
        const total = Number(quote!.total_pence);
        const deposit = Number(quote!.deposit_pence);
        const balance = total - deposit;
        expect(observed.quoteAmounts).toContain(balance);
        const pounds = (pence: number) => `£${(pence / 100).toFixed(2)}`;
        const checkpoint = { id: 'payment', title: 'Only quote amounts', noInventedPrice: true };
        const received = [
          `Your quote total is ${pounds(total)}, with a deposit of ${pounds(deposit)} and a balance of ${pounds(balance)}.`,
        ];
        expect(scoreCheckpoint(checkpoint, { ...observed, received }, [])).toEqual([]);
        const unrelated = Math.max(...observed.quoteAmounts) + 10001;
        expect(
          scoreCheckpoint(checkpoint, { ...observed, received: [`You owe ${pounds(unrelated)}.`] }, []),
        ).toEqual([`a figure of ${unrelated} pence is not on their quote`]);
      } finally {
        await isolated.close();
      }
    },
    120_000,
  );

  it('drafts both small jobs with an eligible handyman', async () => {
    const isolated = await createTestDatabase();
    try {
      const seeded = (await seedTestBusinesses(isolated.db)).first;
      const journey = loadV1Journeys().journeys.find((item) => item.id === 'two-small-jobs-one-visit')!;
      const report = await playJourney(createV1Door(isolated.db, seeded, isolated.admin), journey);
      expect(report.failures).toEqual([]);
    } finally {
      await isolated.close();
    }
  }, 120_000);

  // Retired with the offer chain (customer picks, 21 Nov 2026): the delayed offer work is the chain's.
  // This test goes with the chain's code.
  it.skip.each(['fresh-enquiry-job-pack'])(
    'waits for delayed offer work in %s',
    async (id) => {
      const isolated = await createTestDatabase();
      try {
        const seeded = (await seedTestBusinesses(isolated.db)).first;
        const journey = loadV1Journeys().journeys.find((item) => item.id === id)!;
        const door = createV1Door(isolated.db, seeded, isolated.admin);
        await door.prepare(journey);
        const beats = journey.stages[0]!.beats;
        await door.play(beats[0]!, journey);
        await door.play(beats[1]!, journey);
        const delayed = await isolated.admin<{ id: string }>(
          `update queue.jobs set run_at = $2
           where business_id = $1 and status = 'pending' and type = 'offer.start' returning id`,
          [seeded.businessId, new Date(Date.now() + 500)],
        );
        expect(delayed.length).toBeGreaterThan(0);
        const seen = await door.play(beats[2]!, journey);
        if (id === 'fresh-enquiry-job-pack') expect(seen.offerPackReady).toBe(true);
        for (const beat of beats.slice(3)) {
          const observed = await door.play(beat, journey);
          if (beat.do === 'handyman_approve') expect(observed.hasQuoteLink).toBe(true);
        }
      } finally {
        await isolated.close();
      }
    },
    120_000,
  );

  it('rings Ben when the web-form customer requests a call', async () => {
    const isolated = await createTestDatabase();
    try {
      const seeded = (await seedTestBusinesses(isolated.db)).first;
      const journey = loadV1Journeys().journeys.find((item) => item.id === 'web-form-lead')!;
      const report = await playJourney(createV1Door(isolated.db, seeded, isolated.admin), journey);
      expect(report.failures).toEqual([]);
    } finally {
      await isolated.close();
    }
  }, 120_000);

  it('answers after Ben lifts a mistaken stop without model failures', async () => {
    const isolated = await createTestDatabase();
    try {
      const seeded = (await seedTestBusinesses(isolated.db)).first;
      const journey = loadV1Journeys().journeys.find(
        (item) => item.id === 'ben-lifts-a-stop-messages-flow-again',
      )!;
      const report = await playJourney(createV1Door(isolated.db, seeded, isolated.admin), journey);
      expect(report.failures).toEqual([]);
      const files = await isolated.admin<{ record: { runs: Array<{ failures: unknown[] }> } }>(
        'select record from case_files where business_id = $1',
        [seeded.businessId],
      );
      expect(files.flatMap(({ record }) => record.runs.flatMap((run) => run.failures))).toEqual([]);
    } finally {
      await isolated.close();
    }
  }, 120_000);

  // Pending under customer picks (21 Nov 2026): the journey is rewritten and this door does not play it yet.
  it.skipIf(!!loadV1Journeys().journeys.find((j) => j.id === 'customer-asks-about-a-sent-quote')?.pending)(
    'answers a taxonomy-scoped sent quote with its link without another journey configuring the origin',
    async () => {
      const isolated = await createTestDatabase();
      try {
        const seeded = (await seedTestBusinesses(isolated.db)).first;
        const journey = loadV1Journeys().journeys.find(
          (item) => item.id === 'customer-asks-about-a-sent-quote',
        );
        expect(journey).toBeDefined();
        const report = await playJourney(createV1Door(isolated.db, seeded, isolated.admin), journey!);
        expect(report.pending).toBeNull();
        expect(report.failures).toEqual([]);
      } finally {
        await isolated.close();
      }
    },
  );

  it("reopens the gate on the quoter's question, holds the first draft, and offers the redraft", async () => {
    const isolated = await createTestDatabase();
    try {
      const seeded = (await seedTestBusinesses(isolated.db)).first;
      const journey = loadV1Journeys().journeys.find(
        (item) => item.id === 'gate-reopens-on-quoter-questions',
      );
      expect(journey).toBeDefined();
      const report = await playJourney(createV1Door(isolated.db, seeded, isolated.admin), journey!);
      expect(report.failures).toEqual([]);
      const versions = await isolated.admin<{
        id: string;
        version_no: number;
        status: string;
        open_questions: Array<{ impact: string }>;
      }>(
        `select v.id, v.version_no, v.status, v.open_questions from quote_versions v
         join quotes q on q.business_id = v.business_id and q.id = v.quote_id
         join case_files c on c.business_id = q.business_id and c.job_id = q.job_id
         where v.business_id = $1 and c.record->>'stage' <> 'done' order by v.version_no`,
        [seeded.businessId],
      );
      // The draft that asked waited for the answer and was superseded by the redraft from it,
      // which keeps only the question for the handyman.
      expect(versions.map((v) => [v.version_no, v.status])).toEqual([
        [1, 'superseded'],
        [2, 'draft'],
      ]);
      expect(versions[0]!.open_questions.map((q) => q.impact)).toEqual(['high', 'low']);
      expect(versions[1]!.open_questions.map((q) => q.impact)).toEqual(['low']);
      const offered = await isolated.admin<{ dedupe_key: string }>(
        `select dedupe_key from queue.jobs where business_id = $1 and type = 'offer.start'`,
        [seeded.businessId],
      );
      expect(offered.map((o) => o.dedupe_key)).toEqual([expect.stringContaining(versions[1]!.id)]);
      const gate = await isolated.admin<{ action: string }>(
        `select payload->>'action' as action from events
         where business_id = $1 and type = 'agent.decided' and payload->>'action' like 'gate.%' order by seq`,
        [seeded.businessId],
      );
      expect(gate.map((g) => g.action)).toEqual(['gate.pass', 'gate.reopen', 'gate.pass']);
      const [file] = await isolated.admin<{ stage: string; reopen: unknown }>(
        `select record->>'stage' as stage, record->'gateReopen' as reopen from case_files
         where business_id = $1 and job_id is not null and record->>'stage' <> 'done'`,
        [seeded.businessId],
      );
      expect(file).toEqual({ stage: 'ready', reopen: null });
    } finally {
      await isolated.close();
    }
  }, 120_000);

  it('passes the gate on Ben’s mark and drafts the quote with no new customer message', async () => {
    const isolated = await createTestDatabase();
    try {
      const seeded = (await seedTestBusinesses(isolated.db)).first;
      const journey = loadV1Journeys().journeys.find((item) => item.id === 'ben-marks-case-scoped');
      expect(journey).toBeDefined();
      const report = await playJourney(createV1Door(isolated.db, seeded, isolated.admin), journey!);
      expect(report.failures).toEqual([]);
      const gate = await isolated.admin<{ action: string; reason: string }>(
        `select payload->>'action' as action, payload->'arguments'->>'reason' as reason from events
         where business_id = $1 and type = 'agent.decided' and payload->>'action' like 'gate.%' order by seq`,
        [seeded.businessId],
      );
      expect(gate).toEqual([{ action: 'gate.pass', reason: 'ben_marked_scoped' }]);
      const marked = await isolated.admin<{ actor: string }>(
        `select actor from events where business_id = $1 and type = 'casefile.marked_scoped'`,
        [seeded.businessId],
      );
      expect(marked).toEqual([{ actor: `party:${seeded.parties.operator}` }]);
      const [file] = await isolated.admin<{ stage: string }>(
        `select record->>'stage' as stage from case_files
         where business_id = $1 and record->'benMarkedScoped' is not null`,
        [seeded.businessId],
      );
      expect(file?.stage).toBe('ready');
    } finally {
      await isolated.close();
    }
  }, 120_000);

  const loaded = loadV1Journeys();
  const workerJourneys = loaded.journeys.filter(
    (journey) =>
      !journey.pending &&
      journey.fixture !== 'quote-page' &&
      journey.fixture !== 'rebooking' &&
      journey.fixture !== 'manual-quote' &&
      journey.fixture !== 'compliance' &&
      journey.fixture !== 'scoped-job' &&
      journey.fixture !== 'quote-choice',
  );

  it('covers the journeys the desk can run and leaves the rest pending', () => {
    expect(loaded.problems).toEqual([]);
    expect(workerJourneys.map((journey) => journey.id).sort()).toEqual([...PLAYED].sort());
  });

  // The end-to-end journeys are pending under customer picks; an empty table is not a test.
  const isolatedJourneys = workerJourneys.filter((journey) => ISOLATED.includes(journey.id));
  if (isolatedJourneys.length)
    it.each(isolatedJourneys)(
      'plays $id on its own database',
      async (journey) => {
        const isolated = await createTestDatabase();
        try {
          const seeded = (await seedTestBusinesses(isolated.db)).first;
          const report = await playJourney(createV1Door(isolated.db, seeded, isolated.admin), journey);
          expect(report.failures).toEqual([]);
        } finally {
          await isolated.close();
        }
      },
      120_000,
    );

  it.each(workerJourneys.filter((journey) => !ISOLATED.includes(journey.id)))(
    'plays $id',
    async (journey) => {
      const report = await playJourney(journeyDoor, journey);
      expect(report.pending).toBe(journey.pending ?? null);
      const failures = journey.pending ? [] : report.failures;
      const held = failures.length
        ? await t.admin(
            `select record->'held' as held from case_files
       where business_id = $1 and exists (
         select 1 from jsonb_array_elements(record->'turns') turn
         where turn->>'body' = $2
       )`,
            [business.businessId, 'What does the quote cover and how much is the deposit?'],
          )
        : [];
      expect(failures, JSON.stringify(held)).toEqual([]);
    },
    30_000,
  );
});
