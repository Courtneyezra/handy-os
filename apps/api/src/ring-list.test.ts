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
import { receiveMessage } from '@handy-os/comms';
import { createFakeProviders, type FakeProviders } from '@handy-os/comms/testing';
import {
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
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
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
    writes,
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
let shed: Quoted;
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
  shed = await quoted('Shed roof', '2026-12-07T09:00:00Z');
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
    expect(await ringsAt('2026-12-08T07:59:00Z')).toEqual([]);
    expect(await ringsAt('2026-12-08T08:00:00Z')).toEqual(['Loft boarding']);
  });

  it('leaves out the small quote, the one that paid and the one never opened', async () => {
    const titles = await ringsAt('2026-12-08T08:30:00Z');
    expect(titles).toEqual(['Loft boarding']);
  });

  it('shows the price, how far they got and when it fell due, and asks nothing of Ben', async () => {
    const view = await home('2026-12-08T08:30:00Z');
    expect(view.rings).toHaveLength(1);
    expect(view.rings[0]).toMatchObject({
      jobId: loft.jobId,
      title: 'Loft boarding',
      reach: 'opened',
      quotedAt: '2026-12-07T09:00:00.000Z',
      dueAt: '2026-12-08T08:00:00.000Z',
      spoke: false,
    });
    expect(view.rings[0]!.totalPence).toBeGreaterThanOrEqual(line);
    const queue = await withBusiness(t.db, business, (scope) =>
      exceptionsQueue(scope, new Date('2026-12-08T08:30:00Z')),
    );
    expect(queue.items.map((item) => item.job?.jobId)).not.toContain(loft.jobId);
  });

  it("names them in the 8am brief and says nothing when there is nobody", async () => {
    expect(await briefAt('2026-12-08T08:30:00Z')).toContainEqual(
      expect.stringMatching(/^1 customer to ring about a big quote, the largest £[\d,]+ for Loft boarding\./),
    );
    expect((await briefAt('2026-12-07T08:30:00Z')).some((line) => line.includes('to ring'))).toBe(false);
  });

  it('holds the ring to the end of that call-hours day, then it lapses to the desk follow-up', async () => {
    expect(await ringsAt('2026-12-08T17:59:00Z')).toEqual(['Loft boarding']);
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
});

describe("Ben's answer on a ring", () => {
  it('takes the customer off the list, once, whether he rang or there is no need', async () => {
    const versionOf = async (jobId: string) =>
      (
        await withBusiness(t.db, business, async (scope) =>
          (await loadQuoteForJob(scope, jobId))?.current?.id,
        )
      )!;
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
        closeRingItem(
          scope,
          { versionId, outcome: 'rung', by: partyActor(business.parties.operator) },
          day,
        ),
      );
    expect(await answer()).toBe('closed');
    expect(await list('2026-12-15T08:10:00Z')).toEqual([]);
    expect(await answer()).toBe('closed');
    expect((await eventsOf('quote.ring_closed')).filter((row) => row.payload.jobId === quote.jobId)).toHaveLength(1);
  });

  it("counts the week's big quotes by whether Ben rang, and how many of each paid", async () => {
    const week = await withBusiness(t.db, business, (scope) =>
      ringWeek(scope, { start: new Date('2026-12-07T00:00:00Z'), end: new Date('2026-12-15T00:00:00Z') }),
    );
    // The wall, loft, fence and shed are over the line and not rung, and the fence paid; the
    // bathroom tiling is the one Ben rang.
    expect(week).toEqual({
      linePence: line,
      rung: { quotes: 1, paid: 0 },
      notRung: { quotes: 4, paid: 1 },
    });
  });

  it('rings nobody when the founder sets the ring line to 0', async () => {
    await withBusiness(t.db, business, (scope) =>
      setHouseRule(scope, 'calls.ring_line_pence', 0, { by: BY, reason: 'test' }),
    );
    expect(await ringsAt('2026-12-08T08:30:00Z')).toEqual([]);
  });
});
