import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { ensureConversation, receiveMessage } from '@handy-os/comms';
import { createFakeProviders } from '@handy-os/comms/testing';
import { APPROVED_TEMPLATE_SETTING, PICKS_JOB_ALERT_TEMPLATE, partyActor } from '@handy-os/contracts';
import { withBusiness, writeSetting, type BusinessScope } from '@handy-os/db';
import { createTestDatabase, seedTestBusinesses, type TestDatabase } from '@handy-os/db/testing';
import { createCaseFile, demoteAction, listOpenExceptions, transitionJobStage } from '@handy-os/desk';
import { openConversation } from '@handy-os/desk/testing';
import { loadJourneys, playJourney } from '@handy-os/evals';
import { addIdentifier, createParty, loadPrincipal } from '@handy-os/identity';
import {
  createFakePaymentProvider,
  openCheckout,
  pricedLinesOfQuote,
  recordPaymentRequested,
  settleCheckout,
} from '@handy-os/money';
import {
  assignLead,
  attachClaimCheckout,
  dropClaim,
  instantBookingPaid,
  moveJobToAnotherHandyman,
  putBackOnFeed,
  startInstantBooking,
  vetHandyman,
} from '@handy-os/orchestration';
import { addTestHandyman, addTestJob } from '@handy-os/orchestration/testing';
import { approveForPicks, draftAgentQuote, judgeInstantPrice, loadQuoteVersion } from '@handy-os/quoting';
import {
  addDays,
  loadJobBooking,
  recordImportedBooking,
  releaseBooking,
  setTypedDay,
  ukDay,
} from '@handy-os/scheduling';
import { queueHandlers } from './handlers';
import { createWorker } from './queue';

const START = new Date('2026-11-23T10:00:00Z');
const SOLD_DAY = '2026-12-02';
const TEMPLATE = `HX${'7'.repeat(32)}`;
const TEAM = [
  { name: 'Joel', phone: '+447700900711', insuredUntil: '2027-11-01' },
  { name: 'Dev', phone: '+447700900712', insuredUntil: '2027-11-01' },
  { name: 'Tariq', phone: '+447700900713', insuredUntil: '2027-11-01' },
  { name: 'Sam', phone: '+447700900714', insuredUntil: '2026-11-01' },
] as const;

async function fixture(t: TestDatabase) {
  const business = (await seedTestBusinesses(t.db)).first;
  const by = partyActor(business.parties.operator);
  const inside = <T>(run: (scope: BusinessScope) => Promise<T>) => withBusiness(t.db, business, run);
  let time = +START;
  const now = () => new Date(time);
  const advance = (minutes: number) => (time += minutes * 60_000);
  const providers = createFakeProviders();
  const worker = createWorker({
    db: t.db,
    handlers: queueHandlers({ db: t.db, payments: createFakePaymentProvider(), providers }),
    clock: now,
  });
  const drain = async () => {
    const ran = await worker.runDue();
    expect(ran.dead).toBe(0);
  };
  const templates = (approved: boolean) =>
    inside((scope) =>
      writeSetting(scope, {
        key: APPROVED_TEMPLATE_SETTING,
        value: approved ? { [PICKS_JOB_ALERT_TEMPLATE]: { approved: true, id: TEMPLATE } } : {},
        by,
        at: now(),
      }),
    );
  await templates(true);
  await inside((scope) =>
    writeSetting(scope, {
      key: 'app.public_origin',
      value: 'https://quotes.example.invalid',
      by,
      at: now(),
    }),
  );

  const team: Array<(typeof TEAM)[number] & { id: string }> = [];
  for (const person of TEAM) {
    const id = await addTestHandyman(t.db, business, {
      displayName: `${person.name} Example`,
      skills: ['carpentry'],
      now: now(),
    });
    await inside((scope) =>
      addIdentifier(scope, {
        partyId: id,
        address: { kind: 'phone_e164', value: person.phone },
        source: 'staff',
        by,
      }),
    );
    team.push({ ...person, id });
  }
  const [joel, ...others] = team;
  if (!joel) throw new Error('The fixture needs a diary holder');
  const holder = joel.id;
  const vet = (person: (typeof team)[number], approved: boolean) =>
    inside((scope) =>
      vetHandyman(
        scope,
        {
          partyId: person.id,
          approved,
          insuredUntil: person.insuredUntil,
          by,
        },
        now(),
      ),
    );
  await vet(joel, true);

  const quote = async (name: string) => {
    const customer = await inside((scope) =>
      createParty(scope, { displayName: name, createdFrom: 'staff', by }),
    );
    const jobId = await addTestJob(t.db, business, {
      title: 'Ease a sticking door',
      customerPartyId: customer,
      skills: ['carpentry'],
      postcode: 'NG5 1AA',
    });
    const draft = await draftAgentQuote(t.db, business, {
      jobId,
      pricedForPartyId: holder,
      lines: [
        {
          lineKey: 'door',
          description: 'Ease the sticking door',
          category: 'door_fitting',
          minutes: 60,
          materials: [],
          confidence: 0.95,
          assumptions: [],
        },
      ],
      openQuestions: [],
      explanation: 'Ease one internal door.',
      flexDays: {},
      attemptKey: `dispatch:${jobId}`,
    });
    const version = await inside(async (scope) => {
      const built = (await loadQuoteVersion(scope, draft.versionId))!;
      await judgeInstantPrice(scope, {
        quoteId: built.quoteId,
        jobId,
        scopeVersion: 1,
        modelConfident: true,
        note: null,
        lineConfidences: [0.95],
        openQuestionImpacts: [],
        by,
        attemptKey: jobId,
        now: now(),
      });
      expect(await approveForPicks(scope, built.id, now())).toBe(true);
      const { conversationId } = await ensureConversation(scope, customer, by);
      const { file } = openConversation(
        { personId: customer, text: 'Can you ease a sticking internal door?' },
        {
          newId: (prefix) =>
            prefix === 'case' || prefix === 'turn' ? randomUUID() : `${prefix}_${randomUUID()}`,
        },
      );
      await createCaseFile(scope, { file, conversationId, partyId: customer, jobId, by });
      return built;
    });
    return { jobId, version, by: partyActor(customer) };
  };

  const book = async (job: Awaited<ReturnType<typeof quote>>, day: string, pay = true) => {
    const { jobId, version } = job;
    const reference = randomUUID();
    const checkout = await inside(async (scope) => {
      const { claimId } = await startInstantBooking(scope, { jobId, day, slot: 'am', by: job.by }, now());
      const { checkout } = await openCheckout(
        scope,
        {
          jobId,
          quoteVersionId: version.id,
          lines: pricedLinesOfQuote(version.lines),
          bookingId: null,
          paymentOption: 'deposit_then_balance',
          expiresAt: new Date(time + 20 * 60_000),
          by: job.by,
        },
        now(),
      );
      await attachClaimCheckout(scope, { claimId, checkoutId: checkout.id, by: job.by }, now());
      await recordPaymentRequested(
        scope,
        {
          checkoutId: checkout.id,
          provider: 'fake',
          providerReference: reference,
          payUrl: `https://pay.example.invalid/${reference}`,
          by: job.by,
        },
        now(),
      );
      return checkout;
    });
    if (!pay) return;
    await inside(async (scope) => {
      const receipt = await settleCheckout(scope, {
        provider: 'fake',
        providerReference: reference,
        amountPence: checkout.amountPence,
        receivedAt: now(),
        by,
      });
      if (!receipt || receipt.outcome !== 'paid' || !receipt.recorded)
        throw new Error('Deposit did not settle');
      await transitionJobStage(scope, {
        jobId,
        to: 'accepted',
        by,
        evidence: `payment.received:${receipt.paymentId}`,
        at: now(),
      });
      expect(await instantBookingPaid(scope, { jobId, checkoutId: checkout.id }, now())).toMatchObject({
        dated: true,
      });
    });
  };
  const drop = (jobId: string) =>
    inside((scope) => dropClaim(scope, { jobId, contractorPartyId: holder }, now()));
  const barHolder = async () => {
    const earlier = await quote('Priya Example');
    await book(earlier, '2026-11-24');
    advance(61);
    expect(await drop(earlier.jobId)).toMatchObject({ barredUntil: expect.any(Date) });
    await drain();
  };
  const vetOthers = async (approved: boolean) => {
    for (const person of others) await vet(person, approved);
  };
  const cards = (jobId: string) =>
    inside(async (scope) =>
      (await listOpenExceptions(scope))
        .filter((card) => card.jobId === jobId)
        .map((card) => card.kind)
        .sort(),
    );
  const decisions = (jobId: string) =>
    t.admin<{ tool: string }>(
      `select payload->>'tool' as tool from events where business_id = $1 and job_id = $2 and type = 'agent.decided' and payload->>'skill' = 'booking' order by seq`,
      [business.businessId, jobId],
    );
  const claims = (jobId: string) =>
    t.admin<{ status: string; urgent: boolean; day: string }>(
      `select status, urgent, day::text from job_claims where business_id = $1 and job_id = $2 order by created_at, id`,
      [business.businessId, jobId],
    );
  const alertsSince = (index: number) =>
    providers.messaging.sent
      .slice(index)
      .filter((send) => /paid job (is up to claim|needs a handyman)/.test(send.body))
      .map((send) => team.find((person) => send.to.endsWith(person.phone))?.name ?? send.to)
      .sort();
  const reopenDiary = (day: string) =>
    inside((scope) => setTypedDay(scope, { partyId: team[1]!.id, day, isAvailable: true, by }, now()));
  const noDiaries = (jobId: string, day: string) =>
    inside(async (scope) => {
      for (const person of team)
        await setTypedDay(scope, { partyId: person.id, day, isAvailable: false, by }, now());
      const hold = await loadJobBooking(scope, jobId);
      if (!hold || hold.status !== 'held') throw new Error('The fixture must close the paid hold');
      await releaseBooking(scope, hold, 'slot_taken', by, now());
    });
  return {
    business,
    by,
    holder,
    inside,
    now,
    advance,
    providers,
    templates,
    drain,
    quote,
    book,
    drop,
    barHolder,
    vetOthers,
    cards,
    decisions,
    claims,
    alertsSince,
    noDiaries,
    reopenDiary,
  };
}

// Intent: B16. Play both the successful round and a refused repost through the same payment and worker paths.
it('plays the signed B16 journey at 29, 30, 59 and 60 minutes and when a repost is refused', async () => {
  const t = await createTestDatabase();
  try {
    const f = await fixture(t);
    const journey = loadJourneys().journeys.find((item) => item.id === 'booking-unclaimed-offer-round')!;
    let job: Awaited<ReturnType<typeof f.quote>>;
    let day = SOLD_DAY;
    const result = await playJourney(
      {
        prepare: f.barHolder,
        async play(beat) {
          const before = f.providers.messaging.sent.length;
          switch (beat.do) {
            case 'open_quote':
              await f.vetOthers(false);
              job = await f.quote(journey.persona.name);
              break;
            case 'book':
              day = addDays(ukDay(f.now()), beat.daysAhead ?? 1);
              await f.book(job, day, beat.pay);
              if (beat.pay !== false) await f.vetOthers(true);
              await f.drain();
              break;
            case 'clock':
              f.advance(beat.minutes!);
              break;
            case 'diaries_shut':
              await f.noDiaries(job.jobId, day);
              break;
            case 'run':
              await f.drain();
              break;
            default:
              throw new Error(`Not a dispatch beat: ${beat.do}`);
          }
          const alerted = f.alertsSince(before);
          const checkpoints = beat.checkpoints ?? [];
          if (checkpoints.some((point) => point.alerted !== undefined))
            expect(alerted).toEqual(checkpoints.flatMap((point) => point.alerted ?? []).sort());
          const cards = await f.cards(job.jobId);
          const decisions = await f.decisions(job.jobId);
          const claims = await f.claims(job.jobId);
          if (checkpoints.some(({ id }) => id === 'card-at-refused-round'))
            expect(claims).toEqual([{ status: 'open', urgent: false, day }]);
          if (decisions.length) {
            expect(claims).toEqual([
              { status: 'cancelled', urgent: false, day: addDays(day, -1) },
              { status: 'cancelled', urgent: false, day },
              { status: 'open', urgent: true, day },
            ]);
          }
          return {
            received: [],
            elapsedMs: 0,
            channel: null,
            template: null,
            quote: 'none',
            booked: false,
            notices: [],
            quoteLines: [],
            quoteAmounts: [],
            hasQuoteLink: false,
            recordedOnJob: false,
            alerted,
            forBen: cards.includes('unassigned'),
            openCards: cards.join(',') || 'none',
            bookingActed: decisions.map(({ tool }) => tool).join(',') || 'none',
          };
        },
      },
      journey,
    );
    expect(result.failures).toEqual([]);
  } finally {
    await t.close();
  }
}, 180_000);

// Intent: B16. A send refusal must not lose the round's fallback; never must not delay it.
it.each(['gate refused', 'never'] as const)(
  'keeps Ben’s fallback when %s',
  async (mode) => {
    const t = await createTestDatabase();
    try {
      const f = await fixture(t);
      await f.barHolder();
      const job = await f.quote('Hannah Example');
      await f.book(job, SOLD_DAY);
      await f.vetOthers(true);
      await f.drain();
      const before = f.providers.messaging.sent.length;
      if (mode === 'gate refused') {
        expect(
          await receiveMessage(
            t.db,
            f.business,
            {
              channel: 'whatsapp',
              from: TEAM[2].phone,
              to: f.business.businessPhone,
              body: 'STOP',
              providerMessageId: `SM${randomUUID()}`,
            },
            { now: f.now },
          ),
        ).toMatchObject({ outcome: 'recorded', optOut: 'all' });
      } else
        await f.inside((scope) =>
          demoteAction(scope, { action: 'offer_job_round', segment: null, by: f.by, at: f.now() }),
        );
      f.advance(30);
      await f.drain();
      if (mode === 'gate refused') {
        expect(f.alertsSince(before)).toEqual(['Dev']);
        expect(await f.cards(job.jobId)).not.toContain('unassigned');
        expect(
          await t.admin(
            `select payload->>'reason' as reason from events where business_id = $1 and job_id = $2 and type = 'send.refused' and idempotency_key like '%handyman.picks_alert:%'`,
            [f.business.businessId, job.jobId],
          ),
        ).toEqual([{ reason: 'opted_out' }]);
        f.advance(30);
        await f.drain();
        expect(await f.decisions(job.jobId)).toEqual([{ tool: 'offer_job_round' }]);
      } else {
        expect(f.alertsSince(before)).toEqual([]);
        expect(await f.claims(job.jobId)).toEqual([{ status: 'open', urgent: false, day: SOLD_DAY }]);
        expect(await f.decisions(job.jobId)).toEqual([]);
      }
      expect(await f.cards(job.jobId)).toContain('unassigned');
    } finally {
      await t.close();
    }
  },
  180_000,
);

// Intent: B16 reoffers only the payment's first post, not Ben's own offer on the still-accepted job.
it('does not reoffer Ben’s manual round after a refused first round', async () => {
  const t = await createTestDatabase();
  try {
    const f = await fixture(t);
    await f.barHolder();
    const { jobId, ...job } = await f.quote('Aisha Example');
    await f.book({ jobId, ...job }, SOLD_DAY);
    await f.vetOthers(true);
    await f.noDiaries(jobId, SOLD_DAY);
    f.advance(30);
    await f.drain();
    expect(await f.cards(jobId)).toEqual(['unassigned']);
    expect(await f.decisions(jobId)).toEqual([]);

    await f.reopenDiary(SOLD_DAY);
    expect(await f.inside((scope) => putBackOnFeed(scope, { jobId, by: f.by }, f.now()))).toMatchObject({
      claimId: expect.any(String),
    });
    await f.drain();
    f.advance(30);
    await f.drain();
    expect(await f.decisions(jobId)).toEqual([]);
    expect(await f.claims(jobId)).toEqual([
      { status: 'cancelled', urgent: false, day: SOLD_DAY },
      { status: 'open', urgent: true, day: SOLD_DAY },
    ]);
    expect(await f.cards(jobId)).toEqual(['unassigned']);
  } finally {
    await t.close();
  }
}, 180_000);

// Intent: B16 leaves hand-back and desk moves as on main, even with booking autonomy at approve.
it.each(['hand-back', 'desk move'] as const)(
  'does not reoffer a scheduled %s',
  async (mode) => {
    const t = await createTestDatabase();
    try {
      const f = await fixture(t);
      const { jobId, ...job } = await f.quote('Nadia Example');
      if (mode === 'hand-back') {
        await f.book({ jobId, ...job }, SOLD_DAY);
        await f.drop(jobId);
      } else {
        await f.inside(async (scope) => {
          const visit = await recordImportedBooking(
            scope,
            {
              jobId,
              contractorPartyId: f.holder,
              days: [SOLD_DAY],
              slot: 'am',
              minutes: 60,
              by: f.by,
            },
            f.now(),
          );
          expect(visit.created).toBe(true);
          await transitionJobStage(scope, {
            jobId,
            to: 'accepted',
            by: f.by,
            evidence: `booking:${visit.bookingId}`,
            at: f.now(),
          });
          await transitionJobStage(scope, {
            jobId,
            to: 'scheduled',
            by: f.by,
            evidence: `booking:${visit.bookingId}`,
            at: f.now(),
          });
          await assignLead(scope, { jobId, contractorPartyId: f.holder, by: f.by }, f.now());
          const by = (await loadPrincipal(scope, f.business.parties.operator))!;
          expect(
            await moveJobToAnotherHandyman(scope, { jobId, reason: 'handyman_notice', by }, f.now()),
          ).toMatchObject({ claimId: expect.any(String) });
        });
      }
      const initialClaims = await f.claims(jobId);
      const early = mode === 'desk move' ? ['unassigned'] : [];
      expect(await f.cards(jobId)).toEqual(early);
      await f.drain();
      f.advance(29);
      await f.drain();
      expect(await f.cards(jobId)).toEqual(early);
      f.advance(1);
      await f.drain();
      expect(await f.cards(jobId)).toEqual(['unassigned']);
      expect(await f.claims(jobId)).toEqual(initialClaims);
      expect(await f.decisions(jobId)).toEqual([]);
    } finally {
      await t.close();
    }
  },
  180_000,
);
