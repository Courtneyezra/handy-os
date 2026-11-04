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
import { loadV1Journeys, playJourney } from '@handy-os/evals';
import { createV1Door } from './v1-door';

const PLAYED = [
  'scoping-clear-photo',
  'scoping-one-useful-question',
  'scoping-bed-and-tap-next-question',
  'scoping-stalled-to-ben',
  'ben-call-facts-to-scoping',
  'ben-call-missing-transcript',
  'call-first-lead-reaches-chat-scoping',
  'fresh-enquiry-job-pack',
  'fresh-enquiry-attaches-and-opens-a-case',
  'greeting-then-enquiry-opens-one-case',
  'pre-quote-correction-gets-a-reply',
  'scoping-follow-ups-get-replies',
  'urgent-enquiry-to-ben-first',
  'fresh-enquiry-unplaced-location',
  'cold-window-handyman-notice',
  'cold-window-handyman-notice-held-for-ben',
  'accepted-offer-contact-and-review',
  'customer-photo-video-readable',
  'web-form-lead',
  'lead-to-handyman-approved-quote',
  'date-change',
  'handyman-calls-through-bridge',
  'inbound-call-routed-to-assignee-then-missed-call-text',
  'complaint',
  'handyman-declines-next-then-ben',
  'handyman-edits-outside-guardrails-ben-exception',
  'handyman-messages-through-business-number',
  'price-haggle',
  'ben-takes-thread-agent-muted-releases',
  'scoping-to-gate-pass',
  'customer-asks-about-a-sent-quote',
  'ben-takes-thread-agent-muted',
  'gate-reopens-on-quoter-questions',
  'sequential-offers-with-expiry',
  'third-expiry-reaches-ben',
  'handyman-edits-times-and-materials-only',
  'customer-reaches-handyman-on-his-number',
  'stop-and-opt-out',
  'old-stop-new-enquiry',
  'emergency-any-hour',
  'goes-quiet-then-returns',
  'ben-lifts-a-stop-messages-flow-again',
  'ben-marks-case-scoped',
  'two-small-jobs-one-visit',
];

let t: TestDatabase;
let business: SeededBusiness;
let door: ReturnType<typeof createV1Door>;

beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
  door = createV1Door(t.db, business, t.admin);
}, 120_000);
afterAll(() => t.close());

describe('the V1 journeys on the stub door', () => {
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

  it.each(['fresh-enquiry-job-pack', 'lead-to-handyman-approved-quote'])(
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

  it('answers a taxonomy-scoped sent quote with its link without another journey configuring the origin', async () => {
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
  });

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

<<<<<<< HEAD
  it('plays the journeys the desk can run and leaves the rest pending', async () => {
    const loaded = loadV1Journeys();
    expect(loaded.problems).toEqual([]);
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
    expect(workerJourneys.map((journey) => journey.id).sort()).toEqual([...PLAYED].sort());
  });

  it.each(
    loadV1Journeys()
      .journeys.filter((journey) => PLAYED.includes(journey.id))
      .map((journey) => journey.id),
  )(
    'plays the desk journey %s',
    async (id) => {
      const journey = loadV1Journeys().journeys.find((item) => item.id === id)!;
      const report = await playJourney(door, journey);
      expect(report.pending).toBeNull();
      expect(report.failures).toEqual([]);
    },
    60_000,
=======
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

  it('includes exactly the journeys the desk can run', () => {
    expect(loaded.problems).toEqual([]);
    expect(workerJourneys.map((journey) => journey.id).sort()).toEqual([...PLAYED].sort());
  });

  // Preserve the shared fixture and catalogue order, but give each journey its own deadline.
  describe(
    'plays the journeys the desk can run and leaves the rest pending',
    { concurrent: false },
    () => {
      let door: ReturnType<typeof createV1Door>;
      beforeAll(() => {
        door = createV1Door(t.db, business, t.admin);
      });

      it.each(workerJourneys)(
        '$id',
        async (journey) => {
          const report = await playJourney(door, journey);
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
        120_000,
      );
    },
>>>>>>> 6a0e3df2 (no-mistakes(test): Bound scripted journeys individually to prevent aggregate timeouts)
  );
});
