/**
 * Ben's ring list (HAO-544, part 2; the captain chose a ring line of £1,000 and that Ben rings
 * customers who already spoke to us): a customer who opened a quote of the ring line or more and has not
 * booked is to be rung once, from the next working morning after opening, or an hour after tapping
 * Book without paying, inside call hours (Monday to Friday, 8 AM to 6 PM). The list shows on Ben's home
 * and in the 8am brief, holds nothing, and records each moment once.
 *
 * Each link is delivered by the real quoting delivery; no worker runs. Times are typed: December UK time
 * is UTC. Everyone is invented, on Ofcom's drama numbers.
 */
import { randomUUID } from 'node:crypto';
import { createFakeProviders, type FakeProviders } from '@handy-os/comms/testing';
import {
  API_ROUTES,
  BUSINESS_HEADER,
  DeskHomeView,
  partyActor,
  QUOTE_PAGE_BASELINE,
  systemActor,
  type QuotePageInteractionDetail,
  type QuotePageInteractionName,
} from '@handy-os/contracts';
import { setHouseRule } from '@handy-os/desk';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import {
  approveForPicks,
  closeRingItem,
  deliverQuoteNow,
  loadQuoteForJob,
  raiseRingItems,
  recordQuotePageInteraction,
  ringList,
  ringWeek,
} from '@handy-os/quoting';
import { priceTestJob } from '@handy-os/quoting/testing';
import { and, eq } from 'drizzle-orm';
import { conversationOf, receiveMessage } from '@handy-os/comms';
import { addressesOfParty, createStubAuthProvider, linkLogin, recordOptOut } from '@handy-os/identity';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from './app';
import { deskBrief } from './views/brief';
import { exceptionsQueue } from './views/desk';
import { deskHome } from './views/home';

const BY = systemActor('ring-list-test');

let t: TestDatabase;
let business: SeededBusiness;
let providers: FakeProviders;
let serial = 800;

/** A customer who asked five minutes before, quoted at `sentAt`. */
async function quoted(title: string, sentAt: string, minutes = 300) {
  const at = new Date(sentAt);
  const asked = new Date(at.getTime() - 5 * 60_000);
  const phone = `+447700900${serial++}`;
  const writes = async (body: string, when: Date) => {
    const arrived = await receiveMessage(
      t.db,
      business,
      {
        channel: 'whatsapp',
        from: `whatsapp:${phone}`,
        to: `whatsapp:${business.businessPhone}`,
        body,
        profileName: 'Alex Example',
        providerMessageId: `SM${randomUUID().replaceAll('-', '')}`,
      },
      { now: () => when },
    );
    if (arrived.outcome !== 'recorded') throw new Error(`the message was ${arrived.outcome}`);
    return arrived;
  };
  const { partyId } = await writes(`Can you help? ${title}.`, asked);
  const jobId: string = randomUUID();
  const quote = await withBusiness(t.db, business, async (scope) => {
    const objectiveId = randomUUID();
    await scope.tx.insert(schema.objectives).values({
      id: objectiveId,
      businessId: scope.businessId,
      title,
      requestedByPartyId: partyId,
    });
    await appendEvent(scope, {
      type: 'objective.created',
      actor: BY,
      subjectId: objectiveId,
      payload: {},
      idempotencyKey: `ring:objective:${objectiveId}`,
    });
    await scope.tx.insert(schema.jobs).values({
      id: jobId,
      businessId: scope.businessId,
      objectiveId,
      propertyId: business.propertyId,
      customerPartyId: partyId,
      stage: 'scoping',
      createdAt: asked,
    });
    await appendEvent(scope, {
      type: 'job.created',
      actor: BY,
      subjectId: jobId,
      payload: { objectiveId, stage: 'scoping' },
      idempotencyKey: `ring:job:${jobId}`,
      jobId,
    });
    await priceTestJob(scope, jobId, minutes);
    const priced = (await loadQuoteForJob(scope, jobId))!;
    const versionId = priced.current!.id;
    if (!(await approveForPicks(scope, versionId, at))) throw new Error('the quote was not approved');
    return { jobId, versionId, quoteId: priced.quoteId };
  });
  const delivered = await deliverQuoteNow(t.db, business, {
    ...quote,
    providers,
    publicSiteOrigin: 'https://quotes.example.invalid',
    now: at,
  });
  if (delivered.outcome !== 'sent') throw new Error(`the quote link was ${delivered.outcome}`);
  return {
    jobId,
    partyId,
    writes,
    /** Prices the job again and approves the new version at the same line: a changed quote. */
    requote: (when: string, minutes = 320) =>
      withBusiness(t.db, business, async (scope) => {
        // The work changed, so the price is a new version rather than the one on record.
        await scope.tx
          .update(schema.jobs)
          .set({ scopeVersion: 2 })
          .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)));
        await appendEvent(scope, {
          type: 'job.enquiry_projected',
          actor: BY,
          subjectId: jobId,
          payload: { scopeVersion: 2 },
          idempotencyKey: `ring:scope:${jobId}`,
          jobId,
        });
        await priceTestJob(scope, jobId, minutes);
        const version = (await loadQuoteForJob(scope, jobId))!.current!.id;
        if (!(await approveForPicks(scope, version, new Date(when)))) throw new Error('not approved');
        return version;
      }),
    onThePage: (name: QuotePageInteractionName, when: string, detail: QuotePageInteractionDetail = {}) =>
      withBusiness(t.db, business, (scope) =>
        recordQuotePageInteraction(
          scope,
          {
            versionId: quote.versionId,
            name,
            detail,
            variation: QUOTE_PAGE_BASELINE,
            by: partyActor(partyId),
          },
          new Date(when),
        ),
      ),
  };
}

type Quoted = Awaited<ReturnType<typeof quoted>>;

let wall: Quoted;
let loft: Quoted;
let patio: Quoted;
let fence: Quoted;
let tiling: Quoted;
let line = 0;

const home = (now: string) =>
  withBusiness(t.db, business, async (scope) => DeskHomeView.parse(await deskHome(scope, new Date(now))));
const ringsAt = async (now: string) => (await home(now)).rings.map((ring) => ring.title);
const briefAt = async (now: string) =>
  (await withBusiness(t.db, business, (scope) => deskBrief(scope, new Date(now), business.parties.operator)))
    .lines;
const eventsOf = (type: 'quote.ring_due' | 'quote.ring_closed') =>
  withBusiness(t.db, business, (scope) =>
    scope.tx
      .select({ subjectId: schema.events.subjectId, payload: schema.events.payload })
      .from(schema.events)
      .where(and(eq(schema.events.businessId, scope.businessId), eq(schema.events.type, type))),
  );

beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
  providers = createFakeProviders();
  // Monday 7 December 2026. A quote over £500 waits for review before it can go out (HAO-514 lifts that),
  // so the ring line is set to what these small quotes cost, not the standing £1,000 (`settings.test.ts`).
  // Opened, then tapped Book at 10:00 and left.
  wall = await quoted('Garden wall repair', '2026-12-07T09:00:00Z');
  await wall.onThePage('quote_opened', '2026-12-07T09:05:00Z');
  await wall.onThePage('book_tapped', '2026-12-07T10:00:00Z');
  // Opened at 09:05 and left.
  loft = await quoted('Loft boarding', '2026-12-07T09:00:00Z');
  await loft.onThePage('quote_opened', '2026-12-07T09:05:00Z');
  // A small job: under the line, however far the customer got.
  patio = await quoted('Patio sealing', '2026-12-07T09:00:00Z', 10);
  await patio.onThePage('quote_opened', '2026-12-07T09:05:00Z');
  await patio.onThePage('book_tapped', '2026-12-07T10:00:00Z');
  // Opened and paid.
  fence = await quoted('Fence run', '2026-12-07T09:00:00Z');
  await fence.onThePage('quote_opened', '2026-12-07T09:05:00Z');
  await fence.onThePage('paid', '2026-12-07T09:30:00Z', { amountPence: 3_000, mode: 'deposit' });
  // Never opened.
  await quoted('Shed roof', '2026-12-07T09:00:00Z');
  // The following Monday, opened at 08:05.
  tiling = await quoted('Bathroom tiling', '2026-12-14T08:00:00Z');
  await tiling.onThePage('quote_opened', '2026-12-14T08:05:00Z');
  const totals = await withBusiness(t.db, business, (scope) =>
    scope.tx
      .select({ total: schema.quoteVersions.totalPence })
      .from(schema.quoteVersions)
      .where(eq(schema.quoteVersions.businessId, scope.businessId)),
  );
  const sorted = totals.map((row) => row.total).sort((a, b) => a - b);
  // Five quotes of the same size, and one of 10 minutes under them.
  line = Math.floor(sorted[1]! / 5_000) * 5_000;
  expect(sorted[0]!).toBeLessThan(line);
  await withBusiness(t.db, business, (scope) =>
    setHouseRule(scope, 'calls.ring_line_pence', line, { by: BY, reason: 'test' }),
  );
}, 300_000);
afterAll(() => t?.close());

describe("who Ben is to ring (a ring line, in Ben's call hours)", () => {
  it('rings an hour after Book is tapped without paying, and the next working morning after opening', async () => {
    expect(await ringsAt('2026-12-07T10:59:00Z')).toEqual([]);
    expect(await ringsAt('2026-12-07T11:00:00Z')).toEqual(['Garden wall repair']);
    // Opened Monday 09:05: due Tuesday 08:00.
    expect(await ringsAt('2026-12-08T07:59:00Z')).toEqual(['Garden wall repair']);
    expect(await ringsAt('2026-12-08T08:00:00Z')).toEqual(['Garden wall repair', 'Loft boarding']);
  });

  it('leaves out the small quote, the one that paid and the one never opened', async () => {
    // The wall's customer tapped Book on Monday and is still due: a ring holds to the end of the next call-hours day.
    expect(await ringsAt('2026-12-08T08:30:00Z')).toEqual(['Garden wall repair', 'Loft boarding']);
  });

  it('shows the price, how far they got and when it fell due, and asks nothing of Ben', async () => {
    const view = await home('2026-12-08T08:30:00Z');
    expect(view.rings).toHaveLength(2);
    const loftRing = view.rings.find((ring) => ring.jobId === loft.jobId)!;
    expect(loftRing).toMatchObject({
      jobId: loft.jobId,
      title: 'Loft boarding',
      reach: 'opened',
      quotedAt: '2026-12-07T09:00:00.000Z',
      dueAt: '2026-12-08T08:00:00.000Z',
      spoke: false,
    });
    expect(loftRing.totalPence).toBeGreaterThanOrEqual(line);
    // Ben picks up where the customer left off: what the quote prices, and the chat and calls so far.
    expect(loftRing.lines.length).toBeGreaterThan(0);
    expect(loftRing.chat.at(-1)?.from).toBe('us');
    expect(loftRing.call).toBeNull();
    const queue = await withBusiness(t.db, business, (scope) =>
      exceptionsQueue(scope, new Date('2026-12-08T08:30:00Z')),
    );
    expect(queue.items.map((item) => item.job?.jobId)).not.toContain(loft.jobId);
  });

  it('names them in the 8am brief and says nothing when there is nobody', async () => {
    expect(await briefAt('2026-12-08T08:30:00Z')).toContainEqual(
      expect.stringMatching(
        /^2 customers to ring about a big quote, the largest £[\d,]+ for (Garden wall repair|Loft boarding)\./,
      ),
    );
    expect((await briefAt('2026-12-07T08:30:00Z')).some((line) => line.includes('to ring'))).toBe(false);
  });

  it('holds the ring to the end of that call-hours day, then it lapses to the desk follow-up', async () => {
    expect(await ringsAt('2026-12-08T17:59:00Z')).toEqual(['Garden wall repair', 'Loft boarding']);
    expect(await ringsAt('2026-12-08T18:00:00Z')).toEqual([]);
  });
});

describe('what goes on the record', () => {
  it('records each ring falling due once, however often the clock runs', async () => {
    const run = (now: string) =>
      withBusiness(t.db, business, (scope) => raiseRingItems(scope, new Date(now)));
    await run('2026-12-07T11:05:00Z');
    await run('2026-12-07T11:06:00Z');
    expect((await eventsOf('quote.ring_due')).map((row) => row.payload)).toEqual([
      expect.objectContaining({ jobId: wall.jobId }),
    ]);
  });

  it('records a ring left unrung to the end of its day as lapsed, once', async () => {
    const run = (now: string) =>
      withBusiness(t.db, business, (scope) => raiseRingItems(scope, new Date(now)));
    // The loft fell due on Tuesday morning and the clock saw it; the tiling's day has not come yet.
    await run('2026-12-08T08:05:00Z');
    await run('2026-12-08T18:01:00Z');
    await run('2026-12-08T18:02:00Z');
    const closed = (await eventsOf('quote.ring_closed')).map((row) => row.payload);
    expect(closed).toHaveLength(2);
    expect(closed).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ jobId: wall.jobId, outcome: 'lapsed' }),
        expect.objectContaining({ jobId: loft.jobId, outcome: 'lapsed' }),
      ]),
    );
  });

  it('never lapses a ring the record did not see fall due', async () => {
    await withBusiness(t.db, business, (scope) => raiseRingItems(scope, new Date('2026-12-15T18:01:00Z')));
    expect(
      (await eventsOf('quote.ring_closed')).some(
        (row) => (row.payload as { jobId: string }).jobId === tiling.jobId,
      ),
    ).toBe(false);
  });
});

describe('who stays on the list, and who comes off it', () => {
  const sevenDays = '2026-12-21T09:00:00Z';
  const tuesday = (time: string) => `2026-12-22T${time}:00Z`;
  let spoke: Quoted;
  let refused: Quoted;
  let prefersText: Quoted;
  let letItPass: Quoted;
  let paidLater: Quoted;
  let tenants: Quoted;
  let stoppedCalls: Quoted;
  let stoppedAll: Quoted;
  let lateOpen: Quoted;
  let askedLater: Quoted;

  /** The desk's record of the customer, as it leaves their call offer and what they said about calls. */
  const fileOf = (
    customer: Quoted,
    over: { callOffer?: object; party?: object; turns?: object[]; callAskedAt?: string },
  ) =>
    withBusiness(t.db, business, async (scope) => {
      const conversationId = (await conversationOf(scope, customer.partyId))!.conversationId;
      const caseFileId = randomUUID();
      await scope.tx.insert(schema.caseFiles).values({
        id: caseFileId,
        businessId: scope.businessId,
        conversationId,
        partyId: customer.partyId,
        jobId: customer.jobId,
        stage: 'scoping',
        openedAt: new Date(sevenDays),
        record: {
          id: caseFileId,
          parties: [
            {
              personId: customer.partyId,
              role: 'customer',
              prefersText: false,
              alreadyRung: false,
              callOffered: true,
              ...over.party,
            },
          ],
          turns: over.turns ?? [],
          callOffer: over.callOffer,
          callAskedAt: over.callAskedAt,
        },
      });
      await appendEvent(scope, {
        type: 'casefile.opened',
        actor: BY,
        subjectId: caseFileId,
        payload: { conversationId, partyId: customer.partyId },
        idempotencyKey: `ring:casefile:${caseFileId}`,
        jobId: customer.jobId,
      });
    });
  const offer = (state: 'declined', detail: string, refusedByThem = false) => ({
    state,
    offeredAt: sevenDays,
    offeredTurnId: null,
    nowOffered: false,
    nudgedAt: null,
    nudgeNotSent: null,
    takenAs: null,
    bridgeId: null,
    slotStartsAt: null,
    ...(refusedByThem ? { refused: true } : {}),
    history: [{ at: sevenDays, event: 'declined', detail, turnId: null }],
  });
  const listed = async (now: string) =>
    withBusiness(t.db, business, async (scope) =>
      (await ringList(scope, new Date(now))).map((item) => item.title),
    );

  beforeAll(async () => {
    const open = async (title: string) => {
      const customer = await quoted(title, sevenDays);
      await customer.onThePage('quote_opened', '2026-12-21T09:05:00Z');
      return customer;
    };
    spoke = await open('Spoke job');
    refused = await open('Refused job');
    prefersText = await open('Texting job');
    letItPass = await open('Let it pass job');
    paidLater = await open('Paid later job');
    tenants = await open('Tenant repair');
    stoppedCalls = await open('Call stop job');
    stoppedAll = await open('All stop job');
    // The quote went out before the job was found to be a tenant's repair.
    await withBusiness(t.db, business, async (scope) => {
      await scope.tx
        .update(schema.jobs)
        .set({ tenantPartyId: business.parties.operator })
        .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, tenants.jobId)));
      await appendEvent(scope, {
        type: 'job.enquiry_projected',
        actor: BY,
        subjectId: tenants.jobId,
        payload: { scopeVersion: 1 },
        idempotencyKey: `ring:tenant:${tenants.jobId}`,
        jobId: tenants.jobId,
      });
    });
    // Sent eight days before the customer first opens it, still inside its price hold.
    lateOpen = await quoted('Late open job', '2026-12-16T09:00:00Z');
    await lateOpen.onThePage('quote_opened', '2026-12-24T09:05:00Z');
    for (const [customer, scope] of [
      [stoppedCalls, 'call'],
      [stoppedAll, 'all'],
    ] as const) {
      await withBusiness(t.db, business, async (tx) => {
        const [address] = await addressesOfParty(tx, customer.partyId);
        await recordOptOut(tx, {
          identifierId: address!.identifierId,
          partyId: customer.partyId,
          scope,
          by: partyActor(customer.partyId),
        });
      });
    }
    // Never opened; asked at 7 PM on Monday, after call hours, to be rung later.
    askedLater = await quoted('Asked later job', sevenDays);
    await fileOf(askedLater, {
      callAskedAt: '2026-12-21T19:00:00Z',
      callOffer: offer('declined', 'carried on in the chat: the call was asked for at another time'),
    });
    await fileOf(spoke, { party: { alreadyRung: true } });
    await fileOf(refused, { callOffer: offer('declined', 'they said no to the call', true) });
    await fileOf(prefersText, {
      party: { prefersText: true },
      callOffer: offer('declined', 'explicit text preference'),
    });
    await fileOf(letItPass, {
      callOffer: offer('declined', 'left: the customer replied without taking the call'),
    });
  }, 300_000);

  it('keeps a customer who already spoke to us, marked so Ben picks up from that call', async () => {
    const view = await home(tuesday('08:30'));
    expect(view.rings.find((ring) => ring.jobId === spoke.jobId)?.spoke).toBe(true);
  });

  it('leaves off a customer who said no to a call or prefers text, not one who let the offer pass', async () => {
    const titles = await listed(tuesday('08:30'));
    expect(titles).toContain('Let it pass job');
    expect(titles).not.toContain('Refused job');
    expect(titles).not.toContain('Texting job');
  });

  it("leaves off a customer who stopped calls or all contact, as Ben's Ring would refuse them", async () => {
    const titles = await listed(tuesday('08:30'));
    expect(titles).not.toContain('Call stop job');
    expect(titles).not.toContain('All stop job');
    expect(titles).toContain('Let it pass job');
  });

  it('leaves off a tenant repair, whose landlord Ben already keeps in touch with', async () => {
    expect(await listed(tuesday('08:30'))).not.toContain('Tenant repair');
  });

  it('rings a customer who first opens the quote more than a week after it was sent', async () => {
    const run = (now: string) =>
      withBusiness(t.db, business, (scope) => raiseRingItems(scope, new Date(now)));
    expect(await listed('2026-12-25T07:59:00Z')).not.toContain('Late open job');
    await run('2026-12-25T08:30:00Z');
    expect(await listed('2026-12-25T08:30:00Z')).toContain('Late open job');
    expect(
      (await eventsOf('quote.ring_due')).some(
        (row) => (row.payload as { jobId: string }).jobId === lateOpen.jobId,
      ),
    ).toBe(true);
  });

  it('rings a customer who asked out of hours for a call later, from the next opening to the end of that day', async () => {
    expect(await listed(tuesday('07:59'))).not.toContain('Asked later job');
    expect(await listed(tuesday('08:00'))).toContain('Asked later job');
    expect(await listed(tuesday('17:59'))).toContain('Asked later job');
    expect(await listed(tuesday('18:00'))).not.toContain('Asked later job');
  });

  it('takes a due customer off the list when they pay after the ring fell due', async () => {
    expect(await listed(tuesday('08:30'))).toContain('Paid later job');
    await paidLater.onThePage('paid', tuesday('08:45'), { amountPence: 3_000, mode: 'deposit' });
    expect(await listed(tuesday('09:00'))).not.toContain('Paid later job');
  });

  it("is Ben's to answer and nobody else's", async () => {
    const identity = (subject: string) => ({
      provider: 'clerk' as const,
      subject,
      expiresAt: new Date('2027-01-01T00:00:00Z'),
    });
    await withBusiness(t.db, business, async (scope) => {
      await linkLogin(scope, {
        partyId: business.parties.operator,
        provider: 'clerk',
        subject: 'user_ben',
        by: BY,
      });
      await linkLogin(scope, {
        partyId: business.parties.contractor,
        provider: 'clerk',
        subject: 'user_handy',
        by: BY,
      });
    });
    const auth = {
      db: t.db,
      provider: createStubAuthProvider({
        operator: identity('user_ben'),
        handyman: identity('user_handy'),
      }),
      clerkWebhookSigningSecret: null,
      now: () => new Date(tuesday('08:30')),
    };
    const versionId = randomUUID();
    const answerAs = (as: string) =>
      createApp({ auth }).request(
        `https://api.handy-os.example.invalid${API_ROUTES.deskRingResolve.path.replace(':versionId', versionId)}`,
        {
          method: 'POST',
          headers: {
            authorization: `Bearer ${as}`,
            [BUSINESS_HEADER]: business.businessId,
            'content-type': 'application/json',
          },
          body: JSON.stringify({ outcome: 'no_need' }),
        },
      );
    expect((await answerAs('handyman')).status).toBe(403);
    expect((await answerAs('operator')).status).toBe(404);
  });
});

describe("Ben's answer on a ring", () => {
  it('takes the customer off the list, once, whether he rang or there is no need', async () => {
    const versionOf = async (jobId: string) =>
      (await withBusiness(
        t.db,
        business,
        async (scope) => (await loadQuoteForJob(scope, jobId))?.current?.id,
      ))!;
    const day = new Date('2026-12-14T09:00:00Z');
    const quote = tiling;
    const versionId = await versionOf(quote.jobId);
    const list = (now: string) =>
      withBusiness(t.db, business, async (scope) =>
        (await ringList(scope, new Date(now))).map((item) => item.title),
      );
    expect(await list('2026-12-15T08:10:00Z')).toEqual(['Bathroom tiling']);
    const answer = () =>
      withBusiness(t.db, business, async (scope) =>
        closeRingItem(scope, { versionId, outcome: 'rung', by: partyActor(business.parties.operator) }, day),
      );
    expect(await answer()).toBe('closed');
    expect(await list('2026-12-15T08:10:00Z')).toEqual([]);
    expect(await answer()).toBe('closed');
    expect(
      (await eventsOf('quote.ring_closed')).filter(
        (row) => (row.payload as { jobId: string }).jobId === quote.jobId,
      ),
    ).toHaveLength(1);
  });

  it("counts the week's big quotes by whether Ben rang, and how many of each paid", async () => {
    const week = await withBusiness(t.db, business, (scope) =>
      ringWeek(scope, { start: new Date('2026-12-07T00:00:00Z'), end: new Date('2026-12-15T00:00:00Z') }),
    );
    // A ring fell due for the wall and the loft and Ben rang neither; he rang the bathroom tiling. No ring
    // was due for the fence (it paid within the hour) or the shed (never opened), and the fence paid.
    expect(week).toEqual({
      linePence: line,
      rung: { quotes: 1, paid: 0 },
      notRung: { quotes: 2, paid: 0 },
      rest: { quotes: 2, paid: 1 },
    });
  });

  it('counts a job in the week its first big quote was approved, however many versions it has', async () => {
    const changed = await quoted('Changed quote job', '2026-12-29T09:00:00Z');
    await changed.onThePage('quote_opened', '2026-12-29T09:05:00Z');
    const first = await withBusiness(
      t.db,
      business,
      async (scope) => (await loadQuoteForJob(scope, changed.jobId))!.current!.id,
    );
    await withBusiness(t.db, business, (scope) =>
      closeRingItem(
        scope,
        { versionId: first, outcome: 'rung', by: partyActor(business.parties.operator) },
        new Date('2026-12-30T09:00:00Z'),
      ),
    );
    const second = await changed.requote('2027-01-05T09:00:00Z');
    expect(second).not.toBe(first);
    await withBusiness(t.db, business, (scope) =>
      recordQuotePageInteraction(
        scope,
        {
          versionId: second,
          name: 'paid',
          detail: { amountPence: 3_000, mode: 'deposit' },
          variation: QUOTE_PAGE_BASELINE,
          by: partyActor(changed.partyId),
        },
        new Date('2027-01-05T10:00:00Z'),
      ),
    );
    const weekOf = (start: string, end: string) =>
      withBusiness(t.db, business, (scope) =>
        ringWeek(scope, { start: new Date(start), end: new Date(end) }),
      );
    expect(await weekOf('2026-12-28T00:00:00Z', '2027-01-04T00:00:00Z')).toMatchObject({
      rung: { quotes: 1, paid: 1 },
      notRung: { quotes: 0, paid: 0 },
      rest: { quotes: 0, paid: 0 },
    });
    expect(await weekOf('2027-01-04T00:00:00Z', '2027-01-11T00:00:00Z')).toMatchObject({
      rung: { quotes: 0, paid: 0 },
      notRung: { quotes: 0, paid: 0 },
      rest: { quotes: 0, paid: 0 },
    });
  });

  it('also rings a stalled complex quote under the line (captain on HAO-1136), and still none at line 0', async () => {
    const asksFor = (jobs: number) =>
      withBusiness(t.db, business, async (scope) => {
        await scope.tx
          .update(schema.jobs)
          .set({ scope: { lines: Array.from({ length: jobs }, (_, i) => ({ title: `Job ${i}` })) } })
          .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, patio.jobId)));
        await appendEvent(scope, {
          type: 'job.enquiry_projected',
          actor: BY,
          subjectId: patio.jobId,
          payload: { scopeVersion: 1 },
          idempotencyKey: `ring:complex:${jobs}`,
          jobId: patio.jobId,
        });
      });
    // The patio's customer tapped Book at 10:00 and left, so a ring is owed at 11:00 only if it is complex.
    expect(await ringsAt('2026-12-07T11:00:00Z')).not.toContain('Patio sealing');
    await asksFor(5);
    expect(await ringsAt('2026-12-07T11:00:00Z')).toContain('Patio sealing');
    await withBusiness(t.db, business, (scope) =>
      setHouseRule(scope, 'calls.ring_line_pence', 0, { by: BY, reason: 'test' }),
    );
    expect(await ringsAt('2026-12-07T11:00:00Z')).toEqual([]);
    await withBusiness(t.db, business, (scope) =>
      setHouseRule(scope, 'calls.ring_line_pence', line, { by: BY, reason: 'test' }),
    );
    await asksFor(1);
  });

  it('rings nobody when the founder sets the ring line to 0', async () => {
    await withBusiness(t.db, business, (scope) =>
      setHouseRule(scope, 'calls.ring_line_pence', 0, { by: BY, reason: 'test' }),
    );
    expect(await ringsAt('2026-12-08T08:30:00Z')).toEqual([]);
  });
});
