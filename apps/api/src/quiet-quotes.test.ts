/**
 * Ben's view of quotes nobody has booked (the approved plan for the quote follow-ups, part 2): a
 * `quote_quiet` watch on his home once follow-up 2's time has passed with no booking and no reply,
 * for 7 days from the quote, and a line in the 8am brief counting the quotes sent since the last
 * brief by how far each customer got. Nothing waits on him.
 *
 * Each link is delivered by the real quoting delivery; no worker runs, so no follow-up goes. Every
 * expected time is typed, worked out from the times given; UK time is an hour ahead of UTC here.
 * The embedded test Postgres and the fake providers. Everyone is invented, on Ofcom's drama numbers.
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
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import {
  approveForPicks,
  deliverQuoteNow,
  loadQuoteForJob,
  recordQuotePageInteraction,
} from '@handy-os/quoting';
import { loadPrincipal } from '@handy-os/identity';
import { priceTestJob } from '@handy-os/quoting/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { deskBrief } from './views/brief';
import { exceptionsQueue } from './views/desk';
import { deskHome } from './views/home';
import { jobSheet } from './views/sheet';

const BY = systemActor('quiet-quotes-test');

let t: TestDatabase;
let business: SeededBusiness;
let providers: FakeProviders;
let serial = 700;

/** A customer who asked five minutes before, quoted at `sentAt`. */
async function quoted(title: string, sentAt: string) {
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
      idempotencyKey: `quiet:objective:${objectiveId}`,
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
      idempotencyKey: `quiet:job:${jobId}`,
      jobId,
    });
    await priceTestJob(scope, jobId);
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

let shelf: Quoted;
let tap: Quoted;
let sealant: Quoted;
let fence: Quoted;
let curtain: Quoted;
let door: Quoted;

const home = (now: string) =>
  withBusiness(t.db, business, async (scope) => DeskHomeView.parse(await deskHome(scope, new Date(now))));
const quietAt = async (now: string) => (await home(now)).quietQuotes.map((quote) => quote.title);
const briefAt = async (now: string) =>
  (await withBusiness(t.db, business, (scope) => deskBrief(scope, new Date(now), business.parties.operator)))
    .lines;
const notBooked = async (now: string) => (await briefAt(now)).filter((line) => line.includes('not booked'));

beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
  providers = createFakeProviders();
  // Monday 5 October 2026, 10:00 in the UK: tapped Book and Pay.
  shelf = await quoted('Shelf fitting', '2026-10-05T09:00:00Z');
  await shelf.onThePage('quote_opened', '2026-10-05T09:05:00Z');
  await shelf.onThePage('book_tapped', '2026-10-05T09:06:00Z');
  await shelf.onThePage('pay_tapped', '2026-10-05T09:07:00Z');
  // Tuesday 08:00, the moment that morning's brief opened: opened.
  tap = await quoted('Dripping tap', '2026-10-06T07:00:00Z');
  await tap.onThePage('quote_opened', '2026-10-06T07:10:00Z');
  // Tuesday 12:00: the card was declined.
  sealant = await quoted('Bathroom sealant', '2026-10-06T11:00:00Z');
  await sealant.onThePage('quote_opened', '2026-10-06T11:05:00Z');
  await sealant.onThePage('book_tapped', '2026-10-06T11:06:00Z');
  await sealant.onThePage('card_declined', '2026-10-06T11:08:00Z', { reason: 'insufficient_funds' });
  // Tuesday 13:00: never opened, and answered with a question.
  fence = await quoted('Fence panel repair', '2026-10-06T12:00:00Z');
  await fence.writes('Could you do Friday?', new Date('2026-10-06T13:00:00Z'));
  // Tuesday 14:00: paid.
  curtain = await quoted('Curtain rail', '2026-10-06T13:00:00Z');
  await curtain.onThePage('paid', '2026-10-06T13:10:00Z', { amountPence: 3000, mode: 'deposit' });
  // Wednesday 08:30, after that morning's brief opened.
  door = await quoted('Door handle', '2026-10-07T07:30:00Z');
}, 300_000);
afterAll(() => t?.close());

describe("the quiet quotes on Ben's home", () => {
  it("watches a quote from follow-up 2's time, while it is not booked and not answered", async () => {
    // Follow-up 2 is due at 09:00 UK the day after a quote, never earlier, though the tap's WhatsApp
    // window shut at 07:55: a second that cannot go by then is dropped, not brought forward.
    expect(await quietAt('2026-10-07T07:59:00Z')).toEqual(['Shelf fitting']);
    expect(await quietAt('2026-10-07T08:00:00Z')).toEqual([
      'Bathroom sealant',
      'Dripping tap',
      'Shelf fitting',
    ]);
  });

  it('shows how far they got, why they stopped and which follow-ups went', async () => {
    const [first, second, third] = (await home('2026-10-07T10:00:00Z')).quietQuotes;
    expect(first).toEqual({
      jobId: sealant.jobId,
      title: 'Bathroom sealant',
      district: 'NG1',
      quotedAt: '2026-10-06T11:00:00.000Z',
      reach: 'book',
      stop: { step: 'card_declined', reason: 'insufficient_funds' },
      followUps: [],
    });
    expect(second).toMatchObject({ jobId: tap.jobId, reach: 'opened', stop: null });
    expect(third).toMatchObject({ jobId: shelf.jobId, reach: 'book', stop: null });
  });

  it('marks the job amber and asks nothing of Ben', async () => {
    const view = await home('2026-10-07T10:00:00Z');
    const quiet = [sealant.jobId, tap.jobId, shelf.jobId];
    const flags = new Map(view.unheld.map((row) => [row.jobId, row.flag]));
    expect(quiet.map((jobId) => flags.get(jobId))).toEqual(
      quiet.map(() => ({ tone: 'amber', watch: 'quote_quiet' })),
    );
    expect([fence.jobId, curtain.jobId, door.jobId].map((jobId) => flags.get(jobId))).toEqual([
      null,
      null,
      null,
    ]);
    const asked = [
      ...view.judgement.map((item) => item.jobId),
      ...view.proposals.map((item) => item.jobId),
      ...(
        await withBusiness(t.db, business, (scope) =>
          exceptionsQueue(scope, new Date('2026-10-07T10:00:00Z')),
        )
      ).items.map((item) => item.job?.jobId),
    ];
    expect(asked.filter((jobId) => quiet.includes(jobId!))).toEqual([]);
  });

  it('stops watching 7 days after the quote', async () => {
    expect(await quietAt('2026-10-12T08:59:59Z')).toContain('Shelf fitting');
    expect(await quietAt('2026-10-12T09:00:00Z')).not.toContain('Shelf fitting');
  });
});

describe("the 8am brief's line on quotes not booked", () => {
  it('counts the quotes sent since the last brief, by how far each customer got', async () => {
    // The tap (opened), the sealant (stopped at Book) and the fence (never opened): not the shelf,
    // sent before the last brief, the paid curtain rail or the door handle sent after this one.
    const line = '3 quotes not booked: 1 never opened, 1 opened, 1 stopped at Book.';
    expect(await notBooked('2026-10-07T07:00:00Z')).toEqual([line]);
    expect((await briefAt('2026-10-07T15:00:00Z')).at(-1)).toBe(line);
  });

  it('speaks of one quote in the singular, and only of how far someone got', async () => {
    // Tuesday's brief covers Monday 08:00 to Tuesday 08:00: the shelf alone, as Tuesday's 08:00
    // link belongs to the next.
    expect(await notBooked('2026-10-06T07:30:00Z')).toEqual(['1 quote not booked: 1 stopped at Book.']);
  });

  it('says nothing when no quote went since the last brief', async () => {
    expect(await notBooked('2026-10-09T07:30:00Z')).toEqual([]);
  });
});

// Intent (the approved desk layout): an opened job tells staff when its quote went and was opened,
// its follow-ups, and the money in and left; none of it is on the sheet a handyman reads.
describe('the desk facts on a job sheet', () => {
  const read = (party: 'operator' | 'contractor', jobId: string) =>
    withBusiness(t.db, business, async (scope) => {
      const principal = (await loadPrincipal(scope, business.parties[party]))!;
      return jobSheet(scope, principal, jobId, new Date('2026-10-07T10:00:00Z'));
    });

  it('says when the quote first reached the customer and that nothing has been paid on it', async () => {
    const quote = await withBusiness(t.db, business, (scope) => loadQuoteForJob(scope, fence.jobId));
    const desk = (await read('operator', fence.jobId))!.desk!;
    expect(desk).toMatchObject({
      quote: { sentAt: '2026-10-06T12:00:00.000Z', openedAt: null, followUps: 0 },
      paidPence: 0,
      refundedPence: 0,
      leftPence: null,
      home: { propertyId: business.propertyId, address: '1 Test Street, Nottingham, NG1 1AA' },
    });
    expect(desk.quote!.totalPence).toBe(quote!.current!.totalPence);
    expect(desk.quote!.lines.map((line) => line.description)).toEqual(['Synthetic repair']);
  });

  it('gives the handyman who holds a job none of them', async () => {
    const sheet = await read('contractor', business.jobId);
    expect(sheet).toMatchObject({ viewer: 'assigned' });
    expect(sheet).not.toHaveProperty('desk');
    expect((await read('operator', business.jobId))!.desk).toBeDefined();
  });
});
