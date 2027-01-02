/**
 * Intent: the accepted plan's part new-quote, cut to a draft held for Ben (HAO-2144 stop): the signed
 * journeys quote-from-site and quote-from-site-gas-work, played through the real worker. A handyman
 * films new work at a customer's home, the worker reads it and drafts the first quote with the desk's
 * drafter, and the price writer holds it for Ben (gas work goes to Ben unpriced). On every path no
 * message reaches the customer and no quote link is queued, however long the sweep runs. The models
 * are scripted: they word what the code chose.
 */
import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FakeModelClient, type DescribeCall, type QuoteAgentOutput } from '@handy-os/agents';
import { handymanSiteQuote } from '@handy-os/api';
import { createFakeProviders, type FakeProviders } from '@handy-os/comms/testing';
import { systemActor } from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { loadJourneys, playJourney, type BeatObservation, type JourneyDoor } from '@handy-os/evals';
import {
  assignLead,
  confirmJobFile,
  memoryObjectStore,
  openSiteQuote,
  prepareJobFile,
  reportSiteQuote,
  setHandycamEnabled,
  watchUnsentQuotes,
} from '@handy-os/orchestration';
import { addTestJob, markTestJobScheduled, milesNorth } from '@handy-os/orchestration/testing';
import { loadQuoteForJob } from '@handy-os/quoting';
import { recordImportedBooking } from '@handy-os/scheduling';
import { runDueQueue } from '@handy-os/worker/testing';

const TEST = systemActor('test');
/** Wednesday 7 October 2026, 09:30 in the UK. */
const START = new Date('2026-10-07T08:30:00Z');
/** A Friday, when the second handyman works near the customer and the quoting handyman does not. */
const HOME = milesNorth(6);
const MINUTE = 60_000;

const ANSWER: QuoteAgentOutput = {
  lines: [
    {
      line_key: null,
      description: 'Replace the bathroom tap cartridge and re-seal',
      hours: 1.5,
      materials: [],
      confidence: 0.9,
      category: 'plumbing_minor',
      not_included: [],
      assumptions: ['The basin is sound'],
    },
  ],
  open_questions: [],
  no_catalogue_match: [],
  explanation: 'Replace the cartridge and re-seal the basin.',
};

let t: TestDatabase;
let business: SeededBusiness;
let providers: FakeProviders;
let clock = START;
let booked = 0;
const store = memoryObjectStore();
const quoter = () => business.parties.contractor;

beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
  await withBusiness(t.db, business, (scope) => setHandycamEnabled(scope, true, TEST));
}, 300_000);
afterAll(() => t.close());

async function file(jobId: string, kind: 'extra_work_video' | 'extra_work_photo', contentType: string) {
  const bytes = Uint8Array.from(Buffer.from(`${jobId}:${kind}`));
  const prepared = await prepareJobFile(
    t.db,
    business,
    {
      jobId,
      byPartyId: quoter(),
      kind,
      taskId: null,
      contentType,
      byteLength: bytes.byteLength,
      sha256: createHash('sha256').update(bytes).digest('hex'),
    },
    store,
  );
  if ('durability' in prepared) throw new Error('the file was already stored');
  await store.receive(prepared.url.slice('/object-uploads/'.length), bytes, contentType);
  await confirmJobFile(
    t.db,
    business,
    { jobId, byPartyId: quoter(), documentId: prepared.documentId },
    store,
  );
  return prepared.documentId;
}

/** The customer's job he is booked to today, at the home the new quote will be for. */
async function customerJob(): Promise<string> {
  const jobId = await addTestJob(t.db, business, {
    customerPartyId: business.parties.customer,
    skills: [],
    location: HOME,
    postcode: 'NG5 2AB',
    title: 'Fix a tap',
  });
  await withBusiness(t.db, business, async (scope) => {
    await recordImportedBooking(
      scope,
      {
        jobId,
        contractorPartyId: quoter(),
        days: [`2026-10-0${7 + booked++}`],
        slot: 'pm',
        minutes: 60,
        by: TEST,
      },
      START,
    );
    await assignLead(scope, { jobId, contractorPartyId: quoter(), by: TEST }, START);
    await markTestJobScheduled(scope, jobId);
  });
  return jobId;
}

function door(): JourneyDoor {
  let jobId = '';
  let siteQuoteId = '';
  const run = () =>
    runDueQueue(t.db, {
      clock: () => clock,
      providers,
      webBaseUrl: 'https://handy.example.invalid',
      quoteAgent: {
        client: new FakeModelClient({ specialist: () => ANSWER }),
        vroom: null,
        now: () => clock,
      },
      describeMedia: async (input: DescribeCall) => ({
        ok: true as const,
        description: input.kind === 'video' ? shows : 'A basin tap with a worn handle.',
        confidence: 'high' as const,
        model: 'vision-test',
        usage: null,
        durationMs: 1,
      }),
    });
  let shows = '';
  const observe = async (): Promise<BeatObservation> => {
    const view = await withBusiness(t.db, business, (scope) =>
      handymanSiteQuote(scope, quoter(), jobId, clock),
    );
    const quote = await withBusiness(t.db, business, (scope) => loadQuoteForJob(scope, jobId));
    const [row] = await t.admin<{ status: string }>('select status from site_quotes where id = $1', [
      siteQuoteId,
    ]);
    const queued = await t.admin(
      "select id from queue.jobs where business_id = $1 and type like 'quote.%' and payload::text like $2",
      [business.businessId, `%${jobId}%`],
    );
    const cards = await t.admin<{ kind: string }>(
      'select distinct kind from exceptions where business_id = $1 and job_id = $2 and resolved_at is null order by kind',
      [business.businessId, jobId],
    );
    return {
      received: [],
      channel: null,
      template: null,
      openCards: cards.map((card) => card.kind).join(',') || 'none',
      // Every way a quote could reach her: a message, a queued link, or a version no person released.
      siteQuoteSent:
        providers.messaging.sent.some((message) => /\/q\//.test(message.body)) ||
        queued.length > 0 ||
        ['approved', 'offered', 'accepted'].includes(quote?.current?.status ?? 'draft'),
      siteQuoteStanding: row?.status,
      siteQuoteHandymanSeesPrice: /pence|price|£/i.test(JSON.stringify({ ...view, status: '' })),
    } as unknown as BeatObservation;
  };
  return {
    prepare: async () => {
      clock = START;
    },
    play: async (beat) => {
      if (beat.do === 'site_quote_films') {
        shows = beat.shows;
        const from = await customerJob();
        const opened = await openSiteQuote(t.db, business, { fromJobId: from, byPartyId: quoter() }, clock);
        jobId = opened.jobId;
        siteQuoteId = opened.siteQuoteId;
        const videoId = await file(jobId, 'extra_work_video', 'video/mp4');
        const photoId = await file(jobId, 'extra_work_photo', 'image/png');
        await reportSiteQuote(
          t.db,
          business,
          { jobId, byPartyId: quoter(), videoId, description: beat.words, photoIds: [photoId] },
          clock,
        );
        await run();
      } else if (beat.do === 'site_quote_wait') {
        clock = new Date(clock.getTime() + beat.minutes * MINUTE);
        await watchUnsentQuotes(t.db, business, { now: clock });
        await run();
      } else throw new Error(`the site-quote door does not play ${beat.do}`);
      return observe();
    },
  };
}

describe('the signed quote-from-site journeys', () => {
  const { journeys, problems } = loadJourneys();
  it('load without problems', () => expect(problems).toEqual([]));
  it.each(['quote-from-site', 'quote-from-site-gas-work'])(
    'plays %s',
    async (id) => {
      providers = createFakeProviders();
      const journey = journeys.find((candidate) => candidate.id === id)!;
      expect(journey).toBeDefined();
      const report = await playJourney(door(), journey);
      expect(report.failures).toEqual([]);
    },
    120_000,
  );
});
