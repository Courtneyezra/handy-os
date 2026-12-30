/**
 * Revision 15's quote-draft and agreed-callback cases (Q01 to Q05), played as V1 journeys on the
 * stub door: scripted rounds, fakes only, no model call. `v1-journeys.test.ts` plays every journey
 * through its checkpoints; this file reads the door's own readings beat by beat, and proves a journey
 * fails where the fault or the follow-up it claims did not happen.
 */
import { describe, expect, it } from 'vitest';
import { createTestDatabase, seedTestBusinesses } from '@handy-os/db/testing';
import { loadV1Journeys, playJourney, type BeatObservation } from '@handy-os/evals';
import { createV1Door } from './v1-door';

const CASES = [
  'Q01-complete',
  'Q02-incomplete',
  'Q03-truncated',
  'Q04-harness-date',
  'Q05-race-customer-first',
  'Q05-race-call-first',
];

type Journey = ReturnType<typeof loadV1Journeys>['journeys'][number];

const journeyOf = (caseId: string) => {
  const journey = loadV1Journeys().journeys.find((item) => item.id === `r15-${caseId.toLowerCase()}`);
  if (!journey) throw new Error(`no journey for ${caseId}`);
  return journey;
};

/** Revision 15 steps s01 of Q01 and Q03: the draft's first model call fails, as a 503 and as a response cut at its length. */
const UNSEEDED_FAULTS = {
  'Q01-complete': { status: 503, error: 'the gateway answered 503: Service Unavailable', calls: 1 },
  'Q03-truncated': { status: null, error: 'no parseable output (finish_reason length)', calls: 1 },
};

/** Play a journey on a database of its own, keeping what the door observed after each beat. */
const playEach = async (
  journey: Journey,
  after?: (
    observed: BeatObservation,
    admin: Awaited<ReturnType<typeof createTestDatabase>>['admin'],
  ) => Promise<void>,
) => {
  const isolated = await createTestDatabase();
  try {
    const business = (await seedTestBusinesses(isolated.db)).first;
    const door = createV1Door(isolated.db, business, isolated.admin);
    await door.prepare?.(journey);
    const observations: BeatObservation[] = [];
    for (const beat of journey.stages.flatMap((stage) => stage.beats)) {
      const observed = await door.play(beat, journey);
      observations.push(observed);
      await after?.(observed, isolated.admin);
    }
    return observations;
  } finally {
    await isolated.close();
  }
};

/** Play a journey through its checkpoints on a database of its own, and return the player's failures. */
const failuresOf = async (journey: Journey) => {
  const isolated = await createTestDatabase();
  try {
    const business = (await seedTestBusinesses(isolated.db)).first;
    return (await playJourney(createV1Door(isolated.db, business, isolated.admin), journey)).failures.join(
      '\n',
    );
  } finally {
    await isolated.close();
  }
};

const withBeats = (journey: Journey, change: (beats: Journey['stages'][number]['beats']) => unknown[]) =>
  ({
    ...journey,
    stages: journey.stages.map((stage) => ({ ...stage, beats: change(stage.beats) })),
  }) as Journey;

describe('Revision 15 cases Q01 to Q05 on the stub door', { concurrent: false }, () => {
  it.each(CASES)('%s is a journey of its own, named by its Revision 15 id', (caseId) => {
    expect(journeyOf(caseId).title.startsWith(caseId)).toBe(true);
  });

  /**
   * The same cases begun before any quote stands: the fault lands on the first draft, and the draft
   * retry writes the one version.
   */
  it.each(['Q01-complete', 'Q03-truncated'])(
    '%s without its seed: the model fails the first draft once, and the retry rule writes the one version',
    async (caseId) => {
      const fault = UNSEEDED_FAULTS[caseId as keyof typeof UNSEEDED_FAULTS];
      const journey = {
        ...journeyOf(caseId),
        start: undefined,
        stages: [
          {
            id: 'play',
            title: 'the failed first draft and its retry',
            beats: [
              {
                do: 'customer',
                text: 'Our kitchen tap leaks at the base and I have no idea what kind it is. NG9 2AB.',
              },
              { do: 'book_callback' },
              {
                do: 'customer',
                text: 'It is the kitchen mixer tap, dripping even when closed. The job is at NG9 2AB. There is clear access under the sink.',
                modelFails: fault,
              },
              { do: 'clock', minutes: 2 },
              { do: 'run' },
              { do: 'ben_call', recording: 'call-first-lead' },
            ],
          },
        ],
      } as unknown as Journey;
      type Retry = { id: string; status: string; run_at: Date; payload: { caseFileId: string } };
      const retries: Retry[][] = [];
      const owners: (string | undefined)[] = [];
      const observations = await playEach(journey, async (_observed, admin) => {
        const queued = await admin<Retry>(
          `select id, status, run_at, payload from queue.jobs where type = 'case.draft_retry' order by created_at`,
        );
        retries.push(queued);
        // The queued retry works the customer Ben rings: its case file is the conversation of his call.
        const [owner] = queued[0]
          ? await admin<{ conversation_id: string }>(
              `select c.conversation_id from case_files c join bridge_calls b
                  on b.business_id = c.business_id and b.conversation_id = c.conversation_id
                where c.id = $1`,
              [queued[0].payload.caseFileId],
            )
          : [];
        owners.push(owner?.conversation_id);
      });
      // beats: first message, callback, the scope answer that fails, clock, the retry run, the call
      expect(observations.map((o) => o.modelCallsFailed)).toEqual([0, 0, 1, 1, 1, 1]);
      expect(observations.map((o) => o.quoteVersionsWritten)).toEqual([0, 0, 0, 0, 1, 1]);
      // the one retry job is queued by the failed draft, still waiting at the two minutes, and the run consumes that same job
      expect(retries.map((queued) => queued.length)).toEqual([0, 0, 1, 1, 1, 1]);
      const queued = retries[2]![0]!;
      expect(queued.status).toBe('pending');
      expect(retries[3]![0]).toMatchObject({ id: queued.id, status: 'pending' });
      expect(retries[4]![0]).toMatchObject({ id: queued.id, status: 'done' });
      expect(retries[4]![0]!.run_at.getTime()).toBe(queued.run_at.getTime());
      // the callback booked before the failure stays open at its agreed time until Ben's call closes it
      expect(observations.slice(1, 5).map((o) => [o.callback?.open, o.callback?.startsAt])).toEqual(
        Array(4).fill([true, observations[1]!.callback?.agreedAt]),
      );
      expect(observations[5]!.callback).toMatchObject({ open: false, closedBy: 'system:call_bridge' });
      expect(owners.at(-1)).toBeDefined();
    },
    120_000,
  );

  it.each(['Q01-complete', 'Q03-truncated'])(
    '%s accepted: the armed fault is taken on the desk’s reading of the change, and the one version written is Ben’s offered redraft',
    async (caseId) => {
      const journey = journeyOf(caseId);
      expect(journey.stages[0]!.beats[0]).toMatchObject({ do: 'customer', modelFails: { on: 'reading' } });
      const observations = await playEach(journey);
      // beats: the change, the callback, run, Ben's decision, redraft refused, previewed, offered, accepted, the call
      expect(observations.map((o) => o.modelCallsFailed)).toEqual([1, 1, 1, 1, 1, 1, 1, 1, 1]);
      expect(observations.map((o) => o.quoteVersionsWritten)).toEqual([0, 0, 0, 0, 0, 0, 1, 1, 1]);
      const seeded = observations[0]!.acceptedPrice;
      expect(seeded).toBeTruthy();
      expect(observations.slice(0, 7).map((o) => o.acceptedPrice)).toEqual(Array(7).fill(seeded));
      expect(observations[7]!.acceptedPrice).not.toEqual(seeded);
    },
    120_000,
  );

  it('fails Q01 when its fault is armed on a draft, which no change to an accepted quote asks for', async () => {
    const onDraft = withBeats(journeyOf('Q01-complete'), (beats) =>
      beats.map((beat) =>
        'modelFails' in beat && beat.modelFails
          ? { ...beat, modelFails: { ...beat.modelFails, on: 'draft' } }
          : beat,
      ),
    );
    expect(await failuresOf(onDraft)).toMatch(/0 armed model calls failed, wanted 1/);
  }, 120_000);

  it('Q05 call-first: the follow-up rings Ben within a minute of the missed call, and the connected follow-up closes the booking', async () => {
    const observations = await playEach(journeyOf('Q05-race-call-first'));
    const beats = journeyOf('Q05-race-call-first').stages[0]!.beats;
    const at = (kind: string, nth = 0) =>
      observations.filter((_, i) => beats[i]!.do === kind)[nth]!.callback!;
    const missed = at('ben_record_call');
    expect(missed).toMatchObject({ open: true, followUpDueSeconds: 60, followUpsQueued: 1, callsPlaced: 1 });
    const followUp = at('callback_follow_up_rings');
    expect(followUp.callsPlaced).toBe(2);
    // seconds after the missed call was placed: it rang once that call had ended, and within the minute
    expect(followUp.followUpRangSeconds).toBeGreaterThan(0);
    expect(followUp.followUpRangSeconds).toBeLessThanOrEqual(60);
    expect(at('customer', 1)).toMatchObject({ open: true, callsPlaced: 2 });
    const closed = at('ben_record_call', 2);
    expect(closed).toMatchObject({ open: false, closedBy: 'system:call_bridge', callsPlaced: 2 });
    expect(closed.closedAt).toBe(closed.lastCallEndedAt);
  }, 120_000);

  it('Q05 customer-first: the customer’s reply before the follow-up leaves it to Ben’s desk, and it never rings', async () => {
    const observations = await playEach(journeyOf('Q05-race-customer-first'));
    const beats = journeyOf('Q05-race-customer-first').stages[0]!.beats;
    const followUp =
      observations[beats.findIndex((beat) => beat.do === 'callback_follow_up_rings')]!.callback!;
    expect(followUp).toMatchObject({ open: false, followUpRangSeconds: null, callsPlaced: 1 });
    expect(followUp.closedBy).not.toBe('system:call_bridge');
  }, 120_000);

  it('fails Q05 call-first when the customer has written before the follow-up falls due', async () => {
    const early = withBeats(journeyOf('Q05-race-call-first'), (beats) => {
      const followUp = beats.findIndex((beat) => beat.do === 'callback_follow_up_rings');
      // The journey stops at the follow-up's checkpoint: with no follow-up call there is nothing to record.
      return [
        ...beats.slice(0, followUp),
        { do: 'customer', text: 'Sorry I missed you, there is a second drip under the sink too.' },
        beats[followUp]!,
      ];
    });
    expect(await failuresOf(early)).toMatch(/the follow-up never rang Ben/);
  }, 120_000);
});
