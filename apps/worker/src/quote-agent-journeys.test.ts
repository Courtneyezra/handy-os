import { jobFieldKey, replayPriceFactors, type PriceFactorBasis } from '@handy-os/domain';
/**
 * The WP5 journeys on a quote agent door: `draft-quote-flex-dates-reach-handyman` and
 * `handyman-clarifies-and-redraft` (packages/evals/v1, fixture `scoped-job`). Scripted beats, fakes
 * only: the quote agent's answers are a scripted model, the routing sidecar answers from recorded
 * vroom-express answers (`fixtures/vroom-quote-journeys.json`), messages go to fake providers.
 * Everything else is the production path: the desk's quoting lane (`draftScopedQuote`) with the
 * business switched to the quote agent, the queue's offer chain and redraft, the price writer, the
 * offer answer and the quote link through the outbound gate.
 */
import { createCaseFile, recordFact } from '@handy-os/desk';
import { openConversation } from '@handy-os/desk/testing';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { FakeModelClient, type QuoteAgentOutput } from '@handy-os/agents';
import { createFakeProviders } from '@handy-os/comms/testing';
import { loadPrincipal } from '@handy-os/identity';
import { createFakePaymentProvider } from '@handy-os/money';
import { partyActor, systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import {
  loadV1Journeys,
  playJourney,
  type Beat,
  type BeatObservation,
  type Journey,
  type JourneyDoor,
} from '@handy-os/evals';
import { respondToOffer, vroomRouting, type VroomFetch } from '@handy-os/orchestration';
import {
  addTestHandyman as createTestHandyman,
  addTestJob,
  createFakeNotifier,
  milesNorth,
} from '@handy-os/orchestration/testing';
import {
  approveOrEditQuote,
  draftAgentQuote,
  reviewQuoteScope,
  decideHeldQuote,
  deliverApprovedQuote,
  loadQuoteVersion,
  loadPriceFactors,
  quoteLinkWasSent,
  recordQuoteClarification,
  sendQuoteBack,
  setHandymanRateCard,
  setQuotingSetting,
  type FlexOptions,
} from '@handy-os/quoting';
import { createFakeModel, createFakeRunner } from '@handy-os/quoting/testing';
import recorded from './fixtures/vroom-quote-journeys.json' with { type: 'json' };
import { queueHandlers } from './handlers';
import { draftWithQuoteAgent, quoteAgentTools } from './quote-agent-lane';
import { holdSlot, confirmBooking } from '@handy-os/scheduling';
import { draftScopedQuote } from './quote-draft';
import { createWorker, type QueueWork } from './queue';

// These journeys exercise routing and diary changes with viable synthetic contractor costs.
const addTestHandyman: typeof createTestHandyman = async (db, business, input) => {
  const partyId = await createTestHandyman(db, business, input);
  await withBusiness(db, business, (scope) =>
    setHandymanRateCard(scope, {
      partyId,
      hourlyPence: 1200,
      minimumChargePence: 1200,
      materialsMarkupBps: 1500,
      by: systemActor('test'),
    }),
  );
  return partyId;
};

const PLAYED = ['draft-quote-flex-dates-reach-handyman', 'handyman-clarifies-and-redraft'];
const ORIGIN = 'https://quotes.example.invalid';
/** A Wednesday morning: the windows open on Thursday 5 November 2026. */
const NOW = new Date('2026-11-04T10:00:00Z');

/** The quote agent's first draft for the dripping mixer tap: time and catalogue items only. */
const FIRST: QuoteAgentOutput = {
  lines: [
    {
      line_key: null,
      description: 'Replace the kitchen mixer tap cartridge',
      hours: 1.5,
      materials: [{ ref: 'sku:MAT-TAP-CART-35', quantity: 1 }],
      confidence: 0.8,
      category: 'plumbing_minor',
      not_included: [],
      assumptions: ['The isolation valve under the sink works'],
    },
  ],
  open_questions: [
    {
      question: 'Is there a working isolation valve under the sink?',
      impact: 'high',
      field: 'isolation_valve',
    },
  ],
  no_catalogue_match: [],
  explanation: 'We will replace the worn cartridge in your kitchen mixer tap so it stops dripping.',
};

/** The redraft after his answer: the same line, kept by its key, and the valve he says is needed. */
const REDRAFT: QuoteAgentOutput = {
  lines: [
    { ...FIRST.lines[0]!, line_key: 'line-1', hours: 1.75 },
    {
      line_key: null,
      description: 'Fit an isolation valve under the sink',
      hours: 0.5,
      materials: [{ ref: 'sku:MAT-PTFE', quantity: 1 }],
      confidence: 0.9,
      category: 'plumbing_minor',
      not_included: [],
      assumptions: [],
    },
  ],
  open_questions: [],
  no_catalogue_match: [],
  explanation: 'We will fit an isolation valve, then replace the worn cartridge in your kitchen mixer tap.',
};

/** The stored diff names a line added, removed or changed, or a new total. */
function changesAnything(diff: unknown): boolean {
  if (!diff || typeof diff !== 'object') return false;
  const d = diff as {
    added?: unknown[];
    removed?: unknown[];
    changed?: unknown[];
    totalPence?: { from: number; to: number };
  };
  return !!(
    d.added?.length ||
    d.removed?.length ||
    d.changed?.length ||
    (d.totalPence && d.totalPence.from !== d.totalPence.to)
  );
}

/** The sidecar, answering only a problem it was recorded answering. */
function recordedVroom() {
  const asked: Array<{ vehicles: number; jobs: number }> = [];
  const fetch: VroomFetch = async (_url, init) => {
    const problem = JSON.parse(String(init?.body)) as { vehicles: unknown[]; jobs: unknown[] };
    asked.push({ vehicles: problem.vehicles.length, jobs: problem.jobs.length });
    const exchange = recorded.exchanges.find((e) => isDeepStrictEqual(e.request, problem));
    if (!exchange) throw new Error(`no recorded vroom-express answer for ${String(init?.body)}`);
    return new Response(JSON.stringify(exchange.response), { status: 200 });
  };
  return { vroom: vroomRouting('http://vroom.railway.internal:3000', fetch), asked };
}

function createQuoteAgentDoor(t: TestDatabase, business: SeededBusiness) {
  const providers = createFakeProviders('quote-agent-');
  const notifier = createFakeNotifier();
  const { vroom, asked } = recordedVroom();
  const client = new FakeModelClient({
    specialist: ({ user }) => (user.includes("The handyman's clarification") ? REDRAFT : FIRST),
  });
  const quoteAgent = { client, vroom, now: () => NOW };
  const worker = createWorker({
    db: t.db,
    handlers: {
      ...queueHandlers({
        db: t.db,
        notifier,
        providers,
        payments: createFakePaymentProvider(),
        quoteAgent,
      }),
      // This door observes quote delivery; assignment notices have their own comms journeys.
      'customer.handyman_assigned': async () => {},
    },
    clock: () => NOW,
  });
  const play: { jobId: string | null; handyman: string | null; sentAt: number } = {
    jobId: null,
    handyman: null,
    sentAt: 0,
  };

  const current = async () => {
    const [row] = await t.admin<{ id: string; status: string }>(
      `select v.id, v.status from quote_versions v join quotes q on q.business_id = v.business_id and q.id = v.quote_id
       where v.business_id = $1 and q.job_id = $2 and v.status in ('draft', 'approved')`,
      [business.businessId, play.jobId],
    );
    return row ? withBusiness(t.db, business, (scope) => loadQuoteVersion(scope, row.id)) : null;
  };
  const whoHasIt = async () => {
    const [lead] = await t.admin<{ contractor_party_id: string }>(
      `select contractor_party_id from assignments where business_id = $1 and job_id = $2 and role = 'lead' and released_at is null`,
      [business.businessId, play.jobId],
    );
    const [offer] = await t.admin<{ contractor_party_id: string }>(
      `select contractor_party_id from offers where business_id = $1 and job_id = $2 and response is null order by rank`,
      [business.businessId, play.jobId],
    );
    return lead?.contractor_party_id ?? offer?.contractor_party_id ?? null;
  };

  const door: JourneyDoor & { asked: typeof asked } = {
    asked,
    async prepare(journey: Journey) {
      if (journey.fixture !== 'scoped-job')
        throw new Error(`this door plays scoped-job journeys, not ${journey.id}`);
      // Every journey gets its own handyman, the only one with the trade, so the offer goes to him.
      const trade = `tap-repair-${journey.id.length}`;
      play.handyman = await addTestHandyman(t.db, business, {
        skills: [trade],
        days: [1, 3],
        radiusMiles: 15,
        now: NOW,
      });
      await withBusiness(t.db, business, async (scope) => {
        // The first draft precedes matching, so its pay forecast uses the business card.
        await setQuotingSetting(
          scope,
          'quoting.rate_card',
          { hourlyPence: 1200, minimumChargePence: 1200 },
          systemActor('test'),
        );
        await setQuotingSetting(scope, 'quoting.drafter', 'quote_agent', systemActor('test'));
      });
      play.jobId = await addTestJob(t.db, business, {
        customerPartyId: business.parties.customer,
        postcode: 'NG9 1AA',
        skills: [trade],
        location: milesNorth(3),
        priced: false,
      });
      play.sentAt = providers.messaging.sent.length;
    },
    async play(beat: Beat): Promise<BeatObservation> {
      const started = Date.now();
      const before = providers.messaging.sent.length;
      await this.act(beat);
      const version = await current();
      const holder = await whoHasIt();
      const link = version
        ? await withBusiness(t.db, business, (scope) => quoteLinkWasSent(scope, version.id))
        : false;
      const flex = version?.flexOptions as FlexOptions | null | undefined;
      // Only the customer has a number here: the door's handymen are reached through the fake notifier.
      const toCustomer = providers.messaging.sent.slice(before);
      return {
        received: toCustomer.map((m) => m.body),
        channel: toCustomer.length ? 'whatsapp' : null,
        template: toCustomer.length
          ? toCustomer[0]!.channel === 'whatsapp'
            ? (toCustomer[0]!.template?.id ?? false)
            : false
          : null,
        elapsedMs: Date.now() - started,
        quote: !version ? 'none' : version.status === 'approved' && link ? 'sent' : 'draft',
        booked: false,
        forBen: false,
        notices: [],
        quoteLines: (version?.lines ?? []).map((l) => ({ label: l.description, amountPence: l.linePence })),
        quoteAmounts: version
          ? [version.totalPence, version.depositPence, version.totalPence - version.depositPence]
          : [],
        hasQuoteLink: false,
        recordedOnJob: false,
        handymanQuote: version
          ? {
              draft: version.status === 'draft' && holder !== null && holder === play.handyman,
              versionNo: version.versionNo,
              diff: changesAnything(version.diff),
              dateOptions: (flex?.tiers ?? []).map((o) => ({
                tier: o.tier,
                daysWithReason: o.days.filter((d) => d.routeReason.trim().length > 0).length,
              })),
            }
          : undefined,
      };
    },
    async act(beat: Beat) {
      if (!play.jobId || !play.handyman) throw new Error('the door was not prepared');
      switch (beat.do) {
        case 'run': {
          // The desk's quoting step for a scoped job, as the worker runs it on the turn the gate passes.
          if (!(await current()))
            await draftScopedQuote(
              t.db,
              business,
              {
                jobId: play.jobId,
                lines: [
                  {
                    lineId: 'intake-1',
                    title: 'Fix the dripping kitchen mixer tap',
                    category: 'plumbing_minor',
                  },
                ],
              },
              { llm: createFakeModel(), runner: createFakeRunner(async () => {}), quoteAgent },
            );
          const ran = await worker.runDue();
          if (ran.dead) throw new Error(`the worker left ${ran.dead} jobs dead`);
          return;
        }
        case 'handyman_respond': {
          const [offer] = await t.admin<{ id: string; contractor_party_id: string }>(
            `select id, contractor_party_id from offers where business_id = $1 and job_id = $2 and response is null`,
            [business.businessId, play.jobId],
          );
          if (!offer) throw new Error('there is no open offer to answer');
          const by = await withBusiness(t.db, business, (scope) =>
            loadPrincipal(scope, offer.contractor_party_id),
          );
          if (!by) throw new Error('the handyman has no principal');
          await withBusiness(t.db, business, (scope) =>
            respondToOffer(scope, { offerId: offer.id, response: beat.response, by }, NOW),
          );
          return;
        }
        case 'handyman_clarify': {
          const version = await current();
          if (!version) throw new Error('there is no draft to answer');
          await recordQuoteClarification(t.db, business, {
            versionId: version.id,
            byPartyId: play.handyman,
            text: beat.text,
          });
          return;
        }
        case 'handyman_approve': {
          const version = await current();
          if (!version) throw new Error('there is no quote to approve');
          const decision = await approveOrEditQuote(
            t.db,
            business,
            { versionId: version.id, byPartyId: play.handyman },
            NOW,
          );
          if (decision.status !== 'approved') throw new Error(`the quote was ${decision.status}`);
          const delivered = await deliverApprovedQuote(t.db, business, {
            publicSiteOrigin: ORIGIN,
            providers,
            now: NOW,
            quoteId: decision.quoteId,
            versionId: decision.versionId,
            jobId: decision.jobId,
          });
          if (!delivered) throw new Error('the approved quote was not delivered');
          return;
        }
        default:
          throw new Error(`the quote agent door does not play ${beat.do}`);
      }
    },
  } as JourneyDoor & { asked: typeof asked; act(beat: Beat): Promise<void> };
  return door;
}

let t: TestDatabase;
let business: SeededBusiness;
beforeAll(async () => {
  // The seed's WhatsApp history is outside the worker's 24-hour window, on every run date.
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(NOW.getTime() - 2 * 24 * 60 * 60_000));
  try {
    t = await createTestDatabase();
    business = (await seedTestBusinesses(t.db)).first;
  } finally {
    vi.useRealTimers();
  }
  // Fixture writes and queue defaults must share the quote agent and worker's clock.
  // Otherwise work queued after wall time passes NOW is never due in this door.
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
}, 120_000);
afterAll(async () => {
  try {
    await t.close();
  } finally {
    vi.useRealTimers();
  }
});

describe('the WP5 journeys on the quote agent door', () => {
  it('recovers an infeasible bundle discount before storing a queued redraft and approving it', async () => {
    const proofDb = await createTestDatabase();
    try {
      const proofBusiness = (await seedTestBusinesses(proofDb.db)).first;
      const by = systemActor('test');
      const contractor = proofBusiness.parties.contractor;
      const factors = await withBusiness(proofDb.db, proofBusiness, loadPriceFactors);
      const setBundle = (enabled: boolean) =>
        withBusiness(proofDb.db, proofBusiness, (scope) =>
          setQuotingSetting(
            scope,
            'quoting.price_factors',
            {
              ...factors,
              time_block: { enabled, version: 1, maxPercent: 15, blocks: [{ minMinutes: 1, percent: 15 }] },
            },
            by,
          ),
        );
      await setBundle(false);
      const jobId = await addTestJob(proofDb.db, proofBusiness, {
        customerPartyId: proofBusiness.parties.customer,
        postcode: 'NG9 1AA',
        skills: ['general'],
        priced: false,
      });
      await withBusiness(proofDb.db, proofBusiness, async (scope) => {
        // His pay clears the floor at the standard price and not at 15% off.
        await setHandymanRateCard(scope, {
          partyId: contractor,
          hourlyPence: 3800,
          minimumChargePence: 6000,
          materialsMarkupBps: 2700,
          by,
        });
        const id = randomUUID();
        await scope.tx.insert(schema.assignments).values({
          id,
          businessId: scope.businessId,
          jobId,
          contractorPartyId: contractor,
          role: 'lead',
        });
        await appendEvent(scope, {
          type: 'assignment.made',
          actor: by,
          subjectId: id,
          payload: { jobId, contractorPartyId: contractor, role: 'lead' },
          idempotencyKey: `test:assignment:${id}`,
          jobId,
        });
      });
      const client = new FakeModelClient({
        specialist: () => ({
          lines: [
            {
              line_key: null,
              description: 'Invented two-hour fixing job',
              hours: 2,
              category: 'other',
              materials: [],
              confidence: 0.95,
              assumptions: [],
              not_included: [],
            },
          ],
          open_questions: [],
          no_catalogue_match: [],
          explanation: 'Complete the invented fixing work.',
        }),
      });
      const initial = await draftWithQuoteAgent(
        proofDb.db,
        proofBusiness,
        { jobId },
        { client, vroom: null, now: () => NOW },
      );
      const sourceId = initial.drafted!.versionId;
      const load = (id: string) =>
        withBusiness(proofDb.db, proofBusiness, (scope) => loadQuoteVersion(scope, id));
      // Two hours of 'other' at Handy's £67.
      expect((await load(sourceId))!.totalPence).toBe(13_400);
      await setBundle(true);
      await sendQuoteBack(proofDb.db, proofBusiness, {
        versionId: sourceId,
        byPartyId: contractor,
        reason: 'other',
        note: 'Please redraft this same invented two-hour scope.',
      });
      const queued = await proofDb.admin<{ id: string; payload: { jobId: string; versionId: string } }>(
        "select id,payload from queue.jobs where type='quote.redraft' and payload->>'versionId'=$1",
        [sourceId],
      );
      expect(queued).toHaveLength(1);
      const handler = queueHandlers({
        db: proofDb.db,
        notifier: createFakeNotifier(),
        payments: createFakePaymentProvider(),
        quoteAgent: { client, vroom: null },
      })['quote.redraft'];
      const result = (await handler(
        {
          id: queued[0]!.id,
          businessId: proofBusiness.businessId,
          type: 'quote.redraft',
          payload: queued[0]!.payload,
          attempt: 1,
        },
        NOW,
      )) as { versionId: string };
      const redraft = (await load(result.versionId))!;
      // The configured 15% discount rounds to £20 off, and £114 does not clear the floor at his pay:
      // the discount is withdrawn and the redraft stands at the standard £134.
      expect(redraft.totalPence).toBe(13_400);
      expect(redraft.pricing).toMatchObject({ marginCheckPassed: true, payRateCard: { hourlyPence: 3800 } });
      const basis = (redraft.pricing as { factorBasis: PriceFactorBasis }).factorBasis;
      expect(basis.adjustments).toContainEqual(
        expect.objectContaining({
          name: 'economics_discount_limit',
          amountPence: 2000,
        }),
      );
      expect(replayPriceFactors(basis).totalPence).toBe(redraft.totalPence);
      expect(await load(sourceId)).toMatchObject({ status: 'superseded', totalPence: 13_400 });
      await expect(
        approveOrEditQuote(
          proofDb.db,
          proofBusiness,
          {
            versionId: redraft.id,
            byPartyId: contractor,
          },
          NOW,
        ),
      ).resolves.toMatchObject({ status: 'approved' });
    } finally {
      await proofDb.close();
    }
  });

  // Retired with the offer chain (customer picks, 21 Nov 2026): both scoped-job journeys are deleted.
  // This test goes with the chain's code.
  it.skip('plays the scoped-job journeys green against recorded vroom-express answers', async () => {
    // Queue work defaults to Date; keep it on the same clock as this scripted door.
    vi.useFakeTimers({ toFake: ['Date'], now: NOW });
    try {
      const loaded = loadV1Journeys();
      expect(loaded.problems).toEqual([]);
      const journeys = loaded.journeys.filter((j) => j.fixture === 'scoped-job');
      expect(journeys.map((j) => j.id).sort()).toEqual([...PLAYED].sort());
      const door = createQuoteAgentDoor(t, business);
      const failures: string[] = [];
      for (const journey of journeys) failures.push(...(await playJourney(door, journey)).failures);
      expect(failures).toEqual([]);
      // Every tier's days came from the recorded sidecar, never the estimate.
      expect(door.asked.length).toBeGreaterThanOrEqual(6);
      const stored = await t.admin<{ flex_options: FlexOptions | null }>(
        'select flex_options from quote_versions where business_id = $1 and flex_options is not null',
        [business.businessId],
      );
      const days = stored.flatMap((row) => row.flex_options!.tiers.flatMap((tier) => tier.days));
      expect(days.length).toBeGreaterThan(0);
      expect(days.every((day) => day.source === 'vroom')).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  }, 180_000);
  it.each([true, false])('uses stored questions on a replayed gate draft (held: %s)', async (held) => {
    const jobId = await addTestJob(t.db, business, {
      customerPartyId: business.parties.customer,
      postcode: 'NG9 1AA',
      skills: ['mixed-repair'],
      location: milesNorth(2),
      priced: false,
    });
    await withBusiness(t.db, business, (scope) =>
      setQuotingSetting(scope, 'quoting.drafter', 'quote_agent', systemActor('test')),
    );
    let replay = false;
    const questions = held ? FIRST.open_questions : [];
    const client = new FakeModelClient({
      specialist: () => ({
        ...FIRST,
        open_questions: replay ? (held ? [] : FIRST.open_questions) : questions,
      }),
    });
    const input = {
      jobId,
      lines: [{ lineId: 'tap', title: 'Repair the tap', category: 'plumbing_minor' as const }],
      gate: { redraftOf: null, answers: [] },
    };
    const deps = {
      llm: createFakeModel(),
      runner: createFakeRunner(async () => {}),
      quoteAgent: { client, now: () => NOW },
    };
    const first = await draftScopedQuote(t.db, business, input, deps);
    replay = true;
    const second = await draftScopedQuote(t.db, business, input, deps);
    expect(second.created).toBe(false);
    expect(second.versionId).toBe(first.versionId);
    expect(second.openQuestions).toEqual(first.openQuestions);
    expect(second.awaitingAnswers).toBe(held);
    expect(second.openQuestions?.some((q) => q.impact === 'high')).toBe(held);
    const stored = await withBusiness(t.db, business, (scope) => loadQuoteVersion(scope, second.versionId));
    expect(stored?.openQuestions).toEqual(first.openQuestions);
  });

  // The golden conversation's live run (23 Oct 2026): each redraft asked one more high-impact question
  // (a fire door, then solid or hollow), so the draft never reached a handyman. Once the case has had
  // its reopen, the draft's questions are its assumptions and it goes to the offer.
  it('writes a high-impact question as an assumption once the reopen is spent, and offers the draft', async () => {
    const jobId = await addTestJob(t.db, business, {
      customerPartyId: business.parties.customer,
      postcode: 'NG9 1AA',
      skills: ['mixed-repair'],
      location: milesNorth(2),
      priced: false,
    });
    await withBusiness(t.db, business, (scope) =>
      setQuotingSetting(scope, 'quoting.drafter', 'quote_agent', systemActor('test')),
    );
    const drafted = await draftScopedQuote(
      t.db,
      business,
      {
        jobId,
        lines: [{ lineId: 'tap', title: 'Repair the tap', category: 'plumbing_minor' as const }],
        gate: { redraftOf: null, answers: [], reopenSpent: true },
      },
      {
        llm: createFakeModel(),
        runner: createFakeRunner(async () => {}),
        quoteAgent: { client: new FakeModelClient({ specialist: () => FIRST }), now: () => NOW },
      },
    );
    expect(drafted.awaitingAnswers).toBe(false);
    expect(drafted.openQuestions).toEqual([
      {
        question: 'Is there a working isolation valve under the sink?',
        impact: 'medium',
        field: 'isolation_valve',
      },
    ]);
    const stored = await withBusiness(t.db, business, (scope) => loadQuoteVersion(scope, drafted.versionId));
    expect(stored!.lines[0]!.assumptions).toContain(
      'Still to confirm: Is there a working isolation valve under the sink? The handyman checks this on arrival.',
    );
    expect(
      await t.admin<{ type: string }>(
        "select type from queue.jobs where business_id = $1 and type = 'offer.start' and payload->>'versionId' = $2",
        [business.businessId, drafted.versionId],
      ),
    ).toEqual([{ type: 'offer.start' }]);
  });

  it.each([
    ['not_known', false],
    ['other', false],
    ['not_known', true],
    ['other', true],
  ] as const)(
    'offers a draft with an open wall type (%s, two jobs: %s) as an assumption',
    async (value, multiple) => {
      const wallKey = multiple ? jobFieldKey('wall_type', 'fit shelves') : 'wall_type';
      const jobId = await addTestJob(t.db, business, {
        customerPartyId: business.parties.customer,
        postcode: 'NG9 1AA',
        skills: ['mixed-repair'],
        location: milesNorth(2),
        priced: false,
      });
      const { file, turn } = openConversation(
        {
          personId: business.parties.customer,
          text: 'Please put up shelves, I cannot tell the wall type',
          at: NOW.toISOString(),
        },
        { newId: () => randomUUID() },
      );
      for (const [key, factValue] of [
        ['category', multiple ? 'odd_jobs' : 'shelving'],
        ...(multiple ? [['job_type', 'fit shelves; fit door']] : []),
        [wallKey, value],
      ])
        expect(
          recordFact(file, {
            key: key!,
            value: factValue!,
            source: { kind: 'thread', turnId: turn.id },
            by: 'agent:lead',
            confidence: 0.95,
          }).ok,
        ).toBe(true);
      await withBusiness(t.db, business, (scope) =>
        createCaseFile(scope, {
          file,
          conversationId: business.conversationId,
          partyId: business.parties.customer,
          jobId,
          by: systemActor('test'),
        }),
      );
      await withBusiness(t.db, business, (scope) =>
        setQuotingSetting(scope, 'quoting.drafter', 'quote_agent', systemActor('test')),
      );
      const drafted = await draftScopedQuote(
        t.db,
        business,
        {
          jobId,
          caseFile: file,
          lines: [
            { lineId: 'shelves', title: 'Put up shelves', category: 'shelving' },
            ...(multiple ? [{ lineId: 'door', title: 'Fit door', category: 'door_fitting' as const }] : []),
          ],
          gate: { redraftOf: null, answers: [] },
        },
        {
          llm: createFakeModel(),
          runner: createFakeRunner(async () => {}),
          quoteAgent: {
            client: new FakeModelClient({
              specialist: () => ({
                ...FIRST,
                open_questions: [{ question: 'What is the wall type?', impact: 'high', field: 'wall_type' }],
              }),
            }),
            now: () => NOW,
          },
        },
      );
      expect(drafted.awaitingAnswers).toBe(false);
      const versionId = drafted.versionId;
      const stored = await withBusiness(t.db, business, (scope) => loadQuoteVersion(scope, versionId));
      expect(stored!.openQuestions).toEqual([expect.objectContaining({ impact: 'medium' })]);
      expect(stored!.lines[0]!.assumptions).toContain(
        'Still to confirm: What is the wall type? The handyman checks this on arrival.',
      );
      expect(
        await t.admin<{ type: string }>(
          "select type from queue.jobs where business_id = $1 and type = 'offer.start' and payload->>'versionId' = $2",
          [business.businessId, versionId],
        ),
      ).toEqual([{ type: 'offer.start' }]);
    },
  );

  // The local messaging bench, 5 Nov 2026 (the captain: "why was 2x quotes created?"): a curtain pole
  // case passed the gate, the quote agent's draft asked at high impact what the walls above the
  // windows were, filed under `assumptions`, so the draft waited, the customer was asked, and their
  // answer drafted a second version. The wall above a window is the quote's assumption (taxonomy
  // version 8): the first draft is offered, and it is the only version.
  it('offers a curtain pole draft that asks about the wall as it is: one version, the assumption stated', async () => {
    const jobId = await addTestJob(t.db, business, {
      customerPartyId: business.parties.customer,
      postcode: 'NG9 1AA',
      skills: ['mixed-repair'],
      location: milesNorth(2),
      priced: false,
    });
    const { file, turn } = openConversation(
      {
        personId: business.parties.customer,
        text: 'I have moved into a new house and have 3 large windows I want curtain poles fitting on',
        at: NOW.toISOString(),
      },
      { newId: () => randomUUID() },
    );
    for (const [key, value] of [
      ['category', 'curtain_poles'],
      ['job_type', 'fit curtain poles'],
      ['pole_count', '3'],
      ['customer_supplies_poles', 'true'],
    ])
      expect(
        recordFact(file, {
          key: key!,
          value: value!,
          source: { kind: 'thread', turnId: turn.id },
          by: 'agent:lead',
          confidence: 0.95,
        }).ok,
      ).toBe(true);
    await withBusiness(t.db, business, (scope) =>
      createCaseFile(scope, {
        file,
        conversationId: business.conversationId,
        partyId: business.parties.customer,
        jobId,
        by: systemActor('test'),
      }),
    );
    await withBusiness(t.db, business, (scope) =>
      setQuotingSetting(scope, 'quoting.drafter', 'quote_agent', systemActor('test')),
    );
    const wallQuestion = 'What are the walls above the windows made of?';
    const drafted = await draftScopedQuote(
      t.db,
      business,
      {
        jobId,
        caseFile: file,
        lines: [{ lineId: 'poles', title: 'Fit three curtain poles', category: 'curtain_blinds' }],
        gate: { redraftOf: null, answers: [] },
      },
      {
        llm: createFakeModel(),
        runner: createFakeRunner(async () => {}),
        quoteAgent: {
          client: new FakeModelClient({
            specialist: () => ({
              ...FIRST,
              lines: [
                {
                  ...FIRST.lines[0]!,
                  description: 'Fit three customer-supplied curtain poles',
                  category: 'curtain_blinds',
                  materials: [],
                  assumptions: ['Poles come with their brackets and fixings'],
                },
              ],
              open_questions: [{ question: wallQuestion, impact: 'high', field: 'assumptions' }],
            }),
          }),
          now: () => NOW,
        },
      },
    );
    // Not held for the customer's answer: it goes to the handyman.
    expect(drafted.awaitingAnswers).toBe(false);
    const versionId = drafted.versionId;
    const stored = await withBusiness(t.db, business, (scope) => loadQuoteVersion(scope, versionId));
    expect(stored!.openQuestions).toEqual([
      expect.objectContaining({ question: wallQuestion, impact: 'medium' }),
    ]);
    expect(stored!.lines[0]!.assumptions).toContain('Assumes solid brick or block wall');
    expect(stored!.lines[0]!.assumptions).not.toContain(
      `Still to confirm: ${wallQuestion} The handyman checks this on arrival.`,
    );
    expect(
      await t.admin<{ type: string }>(
        "select type from queue.jobs where business_id = $1 and type = 'offer.start' and payload->>'versionId' = $2",
        [business.businessId, versionId],
      ),
    ).toEqual([{ type: 'offer.start' }]);
    expect(
      await t.admin<{ n: number }>(
        'select count(*)::int as n from quote_versions where business_id = $1 and quote_id = $2',
        [business.businessId, drafted.quoteId],
      ),
    ).toEqual([{ n: 1 }]);
  });

  it('keeps stored gate questions when a failed replay falls back to the engine', async () => {
    const jobId = await addTestJob(t.db, business, {
      customerPartyId: business.parties.customer,
      postcode: 'NG9 1AA',
      skills: ['mixed-repair'],
      location: milesNorth(2),
      priced: false,
    });
    await withBusiness(t.db, business, (scope) =>
      setQuotingSetting(scope, 'quoting.drafter', 'quote_agent', systemActor('test')),
    );
    let replay = false;
    const client = new FakeModelClient({
      specialist: () => {
        if (replay) throw new Error('quote agent unavailable');
        return FIRST;
      },
    });
    const input = {
      jobId,
      lines: [{ lineId: 'tap', title: 'Repair the tap', category: 'plumbing_minor' as const }],
      gate: { redraftOf: null, answers: [] },
    };
    const deps = {
      llm: createFakeModel(),
      runner: createFakeRunner(async () => {}),
      quoteAgent: { client, now: () => NOW },
    };
    const first = await draftScopedQuote(t.db, business, input, deps);
    expect(first.awaitingAnswers).toBe(true);
    replay = true;
    const second = await draftScopedQuote(t.db, business, input, deps);
    expect(second.created).toBe(false);
    expect(second.versionId).toBe(first.versionId);
    expect(second.openQuestions).toEqual(first.openQuestions);
    expect(second.awaitingAnswers).toBe(true);
  });

  it.each(['withdrawal', 'pending', 'retry'] as const)(
    'fences queued redraft currentness while preserving receipts: %s',
    async (mode) => {
      const jobId = await addTestJob(t.db, business, {
        customerPartyId: business.parties.customer,
        postcode: 'NG9 1AA',
        skills: ['plumbing_minor'],
        location: milesNorth(2),
        priced: false,
      });
      const first = await draftAgentQuote(
        t.db,
        business,
        {
          jobId,
          pricedForPartyId: null,
          lines: [
            {
              lineKey: 'tap',
              description: 'Repair the tap',
              category: 'plumbing_minor',
              minutes: 90,
              materials: [],
              confidence: 0.9,
              assumptions: [],
            },
          ],
          openQuestions: [],
          explanation: 'Repair the tap',
          flexDays: {},
          attemptKey: randomUUID(),
        },
        NOW,
      );
      await recordQuoteClarification(t.db, business, {
        versionId: first.versionId,
        byPartyId: business.parties.operator,
        text: 'Valve confirmed.',
      });
      const before = await withBusiness(t.db, business, (scope) => loadQuoteVersion(scope, first.versionId));
      const newerInput = async () =>
        withBusiness(t.db, business, async (scope) => {
          const conversationId = randomUUID();
          await scope.tx.insert(schema.conversations).values({
            id: conversationId,
            businessId: scope.businessId,
            partyId: business.parties.customer,
            jobId,
          });
          await appendEvent(scope, {
            type: 'conversation.opened',
            actor: systemActor('test'),
            subjectId: conversationId,
            payload: { partyId: business.parties.customer },
            idempotencyKey: conversationId,
            jobId,
          });
          const turnId = randomUUID();
          await scope.tx.insert(schema.turns).values({
            id: turnId,
            businessId: scope.businessId,
            conversationId,
            direction: 'inbound',
            channel: 'whatsapp',
            partyIdentifierId: business.customerPhoneIdentifierId,
            status: 'received',
            body: 'Cancel all the work.',
            retentionClass: 'conversation',
            jobId,
          });
          await appendEvent(scope, {
            type: 'turn.recorded',
            actor: systemActor('test'),
            subjectId: turnId,
            payload: { conversationId, direction: 'inbound', channel: 'whatsapp', jobId },
            idempotencyKey: turnId,
            jobId,
          });
          if (mode !== 'pending') await reviewQuoteScope(scope, { jobId, turnId, by: systemActor('test') });
        });
      const captured: string[] = [];
      const client = new FakeModelClient({
        specialist: async ({ user }) => {
          captured.push(user);
          if (mode !== 'retry') await newerInput();
          return REDRAFT;
        },
      });
      const handler = queueHandlers({
        db: t.db,
        notifier: createFakeNotifier(),
        payments: createFakePaymentProvider(),
        quoteAgent: { client },
      })['quote.redraft'];
      const work: QueueWork<'quote.redraft'> = {
        id: randomUUID(),
        type: 'quote.redraft',
        businessId: business.businessId,
        payload: { jobId, versionId: first.versionId },
        attempt: 1,
      };
      if (mode === 'retry') {
        const result = await handler(work, NOW);
        await newerInput();
        expect(await handler({ ...work, attempt: 2 }, NOW)).toEqual({
          ...(result as object),
          created: false,
        });
      } else {
        await expect(handler(work, NOW)).rejects.toMatchObject({ name: 'StaleQuoteScopeError' });
        expect(
          await withBusiness(t.db, business, (scope) => loadQuoteVersion(scope, first.versionId)),
        ).toEqual(before);
      }
      expect(captured[0]).toContain('Valve confirmed.');
      const versions = await t.admin<{ scope_version: number }>(
        'select v.scope_version from quote_versions v join quotes q on q.business_id=v.business_id and q.id=v.quote_id where q.business_id=$1 and q.job_id=$2',
        [business.businessId, jobId],
      );
      expect(versions).toHaveLength(mode === 'retry' ? 2 : 1);
      expect(versions.every((v) => v.scope_version === before!.scopeVersion)).toBe(true);
      const jobs = await t.admin<{ scope_version: number }>(
        'select scope_version from jobs where business_id=$1 and id=$2',
        [business.businessId, jobId],
      );
      expect(jobs[0]!.scope_version).toBe(before!.scopeVersion + (mode === 'pending' ? 0 : 1));
    },
  );
  it('replays a queued redraft once and preserves each scoped line’s metadata', async () => {
    const jobId = await addTestJob(t.db, business, {
      customerPartyId: business.parties.customer,
      postcode: 'NG9 1AA',
      skills: ['mixed-repair'],
      location: milesNorth(2),
      priced: false,
    });
    await withBusiness(t.db, business, (scope) =>
      setQuotingSetting(scope, 'quoting.drafter', 'quote_agent', systemActor('test')),
    );
    const output: QuoteAgentOutput = {
      lines: [
        { ...FIRST.lines[0]!, line_key: 'tap', assumptions: [] },
        {
          ...FIRST.lines[0]!,
          line_key: 'shelf',
          description: 'Fit a customer-supplied shelf',
          materials: [],
          assumptions: [],
        },
      ],
      open_questions: [],
      no_catalogue_match: [],
      explanation: 'Repair the tap and fit the shelf.',
    };
    const client = new FakeModelClient({
      specialist: ({ user }) =>
        user.includes('Prior attempt')
          ? {
              ...output,
              lines: [
                {
                  ...output.lines[0]!,
                  assumptions: ['Isolation valve works'],
                  not_included: ['Pipe replacement'],
                },
                {
                  ...output.lines[1]!,
                  assumptions: ['Customer supplies the shelf'],
                  not_included: ['Painting'],
                },
              ],
            }
          : output,
    });
    const first = await draftScopedQuote(
      t.db,
      business,
      {
        jobId,
        lines: [
          {
            lineId: 'tap',
            title: 'Repair the tap',
            category: 'plumbing_minor',
            assumptions: ['Isolation valve works'],
            notIncluded: ['Pipe replacement'],
          },
          {
            lineId: 'shelf',
            title: 'Fit a shelf',
            category: 'carpentry',
            assumptions: ['Customer supplies the shelf'],
            notIncluded: ['Painting'],
          },
        ],
      },
      {
        llm: createFakeModel(),
        runner: createFakeRunner(async () => {}),
        quoteAgent: { client, now: () => NOW },
      },
    );
    await recordQuoteClarification(t.db, business, {
      versionId: first.versionId,
      byPartyId: business.parties.operator,
      text: 'Both tasks are confirmed.',
    });
    const handlers = queueHandlers({
      db: t.db,
      notifier: createFakeNotifier(),
      payments: createFakePaymentProvider(),
      quoteAgent: { client },
    });
    const work: QueueWork<'quote.redraft'> = {
      id: 'redraft-retry',
      type: 'quote.redraft',
      businessId: business.businessId,
      payload: { jobId, versionId: first.versionId },
      attempt: 1,
    };
    const second = await handlers['quote.redraft'](work, NOW);
    expect(second).toMatchObject({ created: true });
    expect(await handlers['quote.redraft']({ ...work, attempt: 2 }, NOW)).toEqual({
      ...(second as object),
      created: false,
    });
    const versions = await t.admin<{ id: string }>(
      'select v.id from quote_versions v join quotes q on q.business_id = v.business_id and q.id = v.quote_id where v.business_id = $1 and q.job_id = $2 order by v.version_no',
      [business.businessId, jobId],
    );
    expect(versions).toHaveLength(2);
    for (const row of versions) {
      const version = (await withBusiness(t.db, business, (scope) => loadQuoteVersion(scope, row.id)))!;
      expect(version.lines).toMatchObject([
        {
          lineKey: 'tap',
          category: 'plumbing_minor',
          assumptions: ['Isolation valve works'],
          notIncluded: ['Pipe replacement'],
        },
        {
          lineKey: 'shelf',
          category: 'carpentry',
          assumptions: ['Customer supplies the shelf'],
          notIncluded: ['Painting'],
        },
      ]);
    }
    expect(client.calls[0]!.user).toContain('Customer supplies the shelf');
    for (const call of client.calls.slice(1)) {
      expect(call.user).toContain('Both tasks are confirmed.');
      expect(call.user).toContain('Pipe replacement');
    }
  });
  const refreshFixture = async (days: number[], inherited: FlexOptions['tiers'][number]['days']) => {
    const handyman = await addTestHandyman(t.db, business, { skills: ['retain-flex'], days, now: NOW });
    const jobId = await addTestJob(t.db, business, {
      customerPartyId: business.parties.customer,
      skills: ['retain-flex'],
      minutes: 60,
      postcode: 'NG9 1AA',
      location: milesNorth(1),
    });
    await withBusiness(t.db, business, async (scope) => {
      const id = randomUUID();
      await scope.tx.insert(schema.assignments).values({
        id,
        businessId: scope.businessId,
        jobId,
        contractorPartyId: handyman,
        role: 'lead',
      });
      await appendEvent(scope, {
        type: 'assignment.made',
        actor: systemActor('test'),
        subjectId: id,
        payload: { jobId, contractorPartyId: handyman, role: 'lead' },
        idempotencyKey: `test:assignment:${id}`,
        jobId,
      });
    });
    const draft = await draftAgentQuote(
      t.db,
      business,
      {
        jobId,
        pricedForPartyId: handyman,
        lines: [
          {
            lineKey: 'tap',
            description: 'Repair tap',
            category: 'plumbing_minor',
            minutes: 60,
            materials: [],
            assumptions: [],
            confidence: 0.9,
          },
        ],
        openQuestions: [],
        explanation: 'Repair tap',
        flexDays: { flex: inherited },
        attemptKey: `retain:${jobId}`,
      },
      NOW,
    );
    return {
      handyman,
      async refresh() {
        const edited = await approveOrEditQuote(
          t.db,
          business,
          {
            versionId: draft.versionId,
            byPartyId: handyman,
            edit: { lines: [{ lineKey: 'tap', minutes: 75 }] },
          },
          NOW,
        );
        const handler = queueHandlers({
          db: t.db,
          notifier: createFakeNotifier(),
          payments: createFakePaymentProvider(),
        })['quote.flex_refresh'];
        expect(
          await handler(
            {
              id: randomUUID(),
              businessId: business.businessId,
              type: 'quote.flex_refresh',
              payload: { versionId: edited.versionId },
              attempt: 1,
            },
            NOW,
          ),
        ).toBe(true);
        const version = (await withBusiness(t.db, business, (scope) =>
          loadQuoteVersion(scope, edited.versionId),
        ))!;
        return (version.flexOptions as FlexOptions).tiers.find((tier) => tier.tier === 'flex')!.days;
      },
    };
  };

  it('retains feasible inherited days beyond the first three ranked suggestions', async () => {
    const inherited = [
      { date: '2026-11-10', slot: 'am', routeReason: 'Keep Tuesday first' },
      { date: '2026-11-09', slot: 'am', routeReason: 'Keep Monday second' },
    ];
    const fixture = await refreshFixture([1, 2, 3, 4, 5], inherited);
    expect(await fixture.refresh()).toEqual(inherited);
  });

  it('keeps the planner-verified half when an inherited morning becomes occupied', async () => {
    // Monday 9th: Thursday 5th and Friday 6th are Priority's, so the page shows no Flex day in them.
    const inherited = [{ date: '2026-11-09', slot: 'am', routeReason: 'Keep the inherited reason' }];
    const fixture = await refreshFixture([1, 2, 3, 4, 5], inherited);
    const bookedJob = await addTestJob(t.db, business, {
      customerPartyId: business.parties.customer,
      skills: ['retain-flex'],
      minutes: 60,
      postcode: 'NG9 1AA',
      location: milesNorth(1),
    });
    await withBusiness(t.db, business, async (scope) => {
      const id = randomUUID();
      await scope.tx.insert(schema.assignments).values({
        id,
        businessId: scope.businessId,
        jobId: bookedJob,
        contractorPartyId: fixture.handyman,
        role: 'lead',
      });
      await appendEvent(scope, {
        type: 'assignment.made',
        actor: systemActor('test'),
        subjectId: id,
        payload: { jobId: bookedJob, contractorPartyId: fixture.handyman, role: 'lead' },
        idempotencyKey: `test:assignment:${id}`,
        jobId: bookedJob,
      });
      const held = await holdSlot(
        scope,
        {
          jobId: bookedJob,
          contractorPartyId: fixture.handyman,
          day: '2026-11-09',
          slot: 'am',
          minutes: 60,
          by: systemActor('test'),
        },
        NOW,
      );
      await confirmBooking(scope, { bookingId: held.bookingId, by: systemActor('test') }, NOW);
    });
    expect(await fixture.refresh()).toEqual([{ ...inherited[0], slot: 'pm' }]);
  });

  const checkPackedRefresh = async (minutes: number) => {
    // Monday to Wednesday: Monday 9th is his next working day, so Priority's; Flex starts on Tuesday.
    const handyman = await addTestHandyman(t.db, business, {
      skills: ['packed-flex'],
      days: [1, 2, 3],
      now: NOW,
    });
    const addLead = async (minutes: number, booked = false) => {
      const jobId = await addTestJob(t.db, business, {
        customerPartyId: business.parties.customer,
        skills: ['packed-flex'],
        minutes,
        postcode: 'NG9 1AA',
        location: milesNorth(1),
      });
      await withBusiness(t.db, business, async (scope) => {
        const id = randomUUID();
        await scope.tx.insert(schema.assignments).values({
          id,
          businessId: scope.businessId,
          jobId,
          contractorPartyId: handyman,
          role: 'lead',
        });
        await appendEvent(scope, {
          type: 'assignment.made',
          actor: systemActor('test'),
          subjectId: id,
          payload: { jobId, contractorPartyId: handyman, role: 'lead' },
          idempotencyKey: `test:assignment:${id}`,
          jobId,
        });
        if (booked) {
          const held = await holdSlot(
            scope,
            {
              jobId,
              contractorPartyId: handyman,
              day: '2026-11-10',
              slot: 'am',
              minutes,
              by: systemActor('test'),
            },
            NOW,
          );
          await confirmBooking(scope, { bookingId: held.bookingId, by: systemActor('test') }, NOW);
        }
      });
      return jobId;
    };
    await addLead(60, true);
    await addLead(180);
    const jobId = await addLead(60);
    const ranked = [
      { date: '2026-11-11', slot: 'am', routeReason: 'Keep this route reason' },
      { date: '2026-11-10', slot: 'pm', routeReason: 'Only sixty minutes remain' },
    ];
    const tools = quoteAgentTools(
      t.db,
      business,
      {
        jobId,
        postcode: 'NG9 1AA',
        ...milesNorth(1),
      },
      { now: NOW },
    );
    expect((await tools.suggest_slots(handyman, 'NG9 1AA', 'flex', 60)).days).toContainEqual(
      expect.objectContaining({ date: '2026-11-10', slot: 'pm' }),
    );
    const draft = await draftAgentQuote(
      t.db,
      business,
      {
        jobId,
        pricedForPartyId: handyman,
        lines: [
          {
            lineKey: 'tap',
            description: 'Repair tap',
            category: 'plumbing_minor',
            minutes: 60,
            materials: [],
            assumptions: [],
            confidence: 0.9,
          },
        ],
        openQuestions: [],
        explanation: 'Repair tap',
        flexDays: { pick_a_day: ranked, flex: ranked, relax: ranked },
        attemptKey: `packed:${jobId}`,
      },
      NOW,
    );
    let edited = await approveOrEditQuote(
      t.db,
      business,
      {
        versionId: draft.versionId,
        byPartyId: handyman,
        edit: { lines: [{ lineKey: 'tap', minutes }] },
        // The longer edit he passes to Ben; the time alone would leave it his.
        ...(minutes === 180 ? { sentToOperator: ['tap'] } : {}),
      },
      NOW,
    );
    if (minutes === 180) {
      expect(edited.status).toBe('held');
      const handler = queueHandlers({
        db: t.db,
        notifier: createFakeNotifier(),
        payments: createFakePaymentProvider(),
      })['quote.flex_refresh'];
      expect(
        await handler(
          {
            id: randomUUID(),
            businessId: business.businessId,
            type: 'quote.flex_refresh',
            payload: { versionId: edited.versionId },
            attempt: 1,
          },
          NOW,
        ),
      ).toBe(false);
      await t.admin("update queue.jobs set status = 'done' where business_id = $1 and dedupe_key = $2", [
        business.businessId,
        `quote.flex_refresh:${edited.versionId}`,
      ]);
      await decideHeldQuote(t.db, business, {
        versionId: edited.versionId,
        byPartyId: business.parties.operator,
        decision: 'approve',
      });
      const approvalVersionId = edited.versionId;
      const pendingApproval = await t.admin<{ status: string }>(
        'select status from queue.jobs where business_id = $1 and dedupe_key = $2',
        [business.businessId, `quote.flex_refresh:${approvalVersionId}:approved`],
      );
      expect(pendingApproval).toEqual([{ status: 'pending' }]);
      edited = await approveOrEditQuote(
        t.db,
        business,
        {
          versionId: approvalVersionId,
          byPartyId: business.parties.operator,
          edit: { lines: [{ lineKey: 'tap', materials: [{ skuCode: 'MAT-PTFE', quantity: 1 }] }] },
        },
        NOW,
      );
      expect(edited.status).toBe('approved');
      expect(edited.versionId).not.toBe(approvalVersionId);
      expect(
        await handler(
          {
            id: randomUUID(),
            businessId: business.businessId,
            type: 'quote.flex_refresh',
            payload: { versionId: approvalVersionId },
            attempt: 1,
          },
          NOW,
        ),
      ).toBe(false);
    }
    const queued = await t.admin<{ id: string; payload: { versionId: string } }>(
      "select id, payload from queue.jobs where business_id = $1 and type = 'quote.flex_refresh' and payload->>'versionId' = $2",
      [business.businessId, edited.versionId],
    );
    expect(queued).toHaveLength(1);
    const handler = queueHandlers({
      db: t.db,
      notifier: createFakeNotifier(),
      payments: createFakePaymentProvider(),
    })['quote.flex_refresh'];
    const work: QueueWork<'quote.flex_refresh'> = {
      id: queued[0]!.id,
      businessId: business.businessId,
      type: 'quote.flex_refresh',
      payload: queued[0]!.payload,
      attempt: 1,
    };
    expect(await handler(work, NOW)).toBe(true);
    expect(await handler({ ...work, attempt: 2 }, NOW)).toBe(false);
    expect(await handler({ ...work, payload: { versionId: draft.versionId } }, NOW)).toBe(false);
    const version = (await withBusiness(t.db, business, (scope) =>
      loadQuoteVersion(scope, edited.versionId),
    ))!;
    // Priority's days are the diary's when the customer looks: the route offers none.
    expect((version.flexOptions as FlexOptions).tiers.map((tier) => tier.days)).toEqual([
      [],
      [ranked[0]],
      [ranked[0]],
      [ranked[0]],
    ]);
    const events = await t.admin<{ type: string }>(
      'select type from events where business_id = $1 and subject_id = $2 and idempotency_key = $3',
      [business.businessId, edited.versionId, `quote.flex_refresh:${edited.versionId}`],
    );
    expect(events).toHaveLength(1);
  };
  it('filters inherited Flex days against packed work after a duration edit', async () => {
    await checkPackedRefresh(75);
  });
  it('passes a pending approval refresh to a material-only successor', async () => {
    await checkPackedRefresh(180);
  });
  it('regenerates an assignee’s Flex days through the worker routing tool once', async () => {
    const selected = await addTestHandyman(t.db, business, {
      skills: ['refresh-flex'],
      days: [2, 4],
      radiusMiles: 15,
      now: NOW,
    });
    const assigned = await addTestHandyman(t.db, business, {
      skills: ['refresh-flex'],
      days: [1, 3],
      radiusMiles: 15,
      now: NOW,
    });
    const jobId = await addTestJob(t.db, business, {
      customerPartyId: business.parties.customer,
      postcode: 'NG9 1AA',
      skills: ['refresh-flex'],
      priced: false,
      location: milesNorth(3),
    });
    await withBusiness(t.db, business, async (scope) => {
      const id = randomUUID();
      await scope.tx
        .insert(schema.assignments)
        .values({ id, businessId: scope.businessId, jobId, contractorPartyId: assigned, role: 'lead' });
      await appendEvent(scope, {
        type: 'assignment.made',
        actor: systemActor('test'),
        subjectId: id,
        payload: { jobId, contractorPartyId: assigned, role: 'lead' },
        idempotencyKey: `test:assignment:${id}`,
        jobId,
      });
    });
    const draft = await draftAgentQuote(
      t.db,
      business,
      {
        jobId,
        pricedForPartyId: selected,
        lines: [
          {
            lineKey: 'tap',
            description: 'Repair the kitchen tap',
            category: 'plumbing_minor',
            minutes: 90,
            materials: [],
            assumptions: [],
            confidence: 0.9,
          },
        ],
        openQuestions: [],
        explanation: 'Repair the tap.',
        flexDays: { flex: [{ date: '2026-11-05', routeReason: 'The first handyman’s route' }] },
        attemptKey: `refresh:${jobId}`,
      },
      NOW,
    );
    const decision = await approveOrEditQuote(
      t.db,
      business,
      { versionId: draft.versionId, byPartyId: assigned },
      NOW,
    );
    const queued = await t.admin<{ id: string; payload: { versionId: string } }>(
      "select id, payload from queue.jobs where business_id = $1 and type = 'quote.refresh_flex' and payload->>'versionId' = $2",
      [business.businessId, decision.versionId],
    );
    expect(queued).toHaveLength(1);
    const { vroom, asked } = recordedVroom();
    const client = new FakeModelClient({});
    const handler = queueHandlers({
      db: t.db,
      notifier: createFakeNotifier(),
      payments: createFakePaymentProvider(),
      quoteAgent: { client, vroom },
    })['quote.refresh_flex'];
    const work: QueueWork<'quote.refresh_flex'> = {
      id: queued[0]!.id,
      businessId: business.businessId,
      type: 'quote.refresh_flex',
      payload: queued[0]!.payload,
      attempt: 1,
    };
    expect(await handler(work, NOW)).toBe(true);
    expect(await handler({ ...work, attempt: 2 }, NOW)).toBe(false);
    expect(await handler({ ...work, payload: { versionId: draft.versionId } }, NOW)).toBe(false);
    const version = (await withBusiness(t.db, business, (scope) =>
      loadQuoteVersion(scope, decision.versionId),
    ))!;
    expect(version.pricedFor).toBe(partyActor(assigned));
    const days = (version.flexOptions as FlexOptions).tiers.find((o) => o.tier === 'flex')!.days;
    // From Wednesday 4th, Priority's 48 hours are Thursday 5th and Friday 6th, a working day of the
    // week, so his Monday 9th is his next day at the ordinary price, not Priority's (date-tiers.ts).
    // Flex offers it first, then his Wednesday 11th and the next Monday.
    expect(days.map((d) => d.date)).toEqual(['2026-11-09', '2026-11-11', '2026-11-16']);
    expect(
      days.every(
        (d) =>
          (d.source === 'vroom' && d.routeReason.includes('drive')) ||
          (d.source === 'vroom' && d.routeReason.includes('base')),
      ),
    ).toBe(true);
    expect(asked.length).toBeGreaterThanOrEqual(3);
    expect(client.calls).toEqual([]);
    const events = await t.admin<{ type: string }>(
      "select type from events where business_id = $1 and subject_id = $2 and type = 'quote.flex_options_set'",
      [business.businessId, decision.versionId],
    );
    expect(events).toHaveLength(1);
  });
});
