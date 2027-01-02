/**
 * A quote made on site, HandyCam's New quote (`docs/desk-rulebook.md` S1 to S6; the accepted plan's
 * part new-quote, acceptance 1 to 5): the handyman films a customer's new work at their home, Handy
 * drafts the job's first quote with the desk's drafter and the price writer holds it for Ben, who sends
 * it through the desk's Send; nothing reaches the customer otherwise. Ben has it unpriced for gas,
 * asbestos, tree work, a question to clarify or a price Handy will not hold. An embedded Postgres,
 * a scripted model and the real worker function; everyone is invented.
 */
import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FakeModelClient, type DescribeCall, type QuoteAgentOutput } from '@handy-os/agents';
import { queueMaxAttempts, systemActor } from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import {
  assignLead,
  confirmJobFile,
  memoryObjectStore,
  openSiteQuote,
  prepareJobFile,
  reportSiteQuote,
  setHandycamEnabled,
  siteQuoteOf,
  watchUnsentQuotes,
} from '@handy-os/orchestration';
import { addTestJob, markTestJobScheduled } from '@handy-os/orchestration/testing';
import { loadQuoteForJob, releaseHeldPrice } from '@handy-os/quoting';
import { createFakePaymentProvider } from '@handy-os/money';
import { recordImportedBooking } from '@handy-os/scheduling';
import { queueHandlers } from './handlers';
import { priceSiteQuoteJob } from './site-quote';

const TEST = systemActor('test');
/** Wednesday 7 October 2026, 09:30 in the UK. */
const NOW = new Date('2026-10-07T08:30:00Z');
const SAID = 'Please replace the leaking bathroom tap cartridge and re-seal the basin';
const VIDEO_READ = 'Said: the tap drips and the seal is split. Shown: a basin tap with a wet base.';
const PHOTO_READ = 'A basin tap with a worn handle.';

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
const store = memoryObjectStore();
const handyman = () => business.parties.contractor;
let day = 0;

beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
  await withBusiness(t.db, business, (scope) => setHandycamEnabled(scope, true, TEST));
});
afterAll(async () => {
  await t.close();
});

/** A job of his today at the customer's home: the one his New quote list names. */
async function fromJob(): Promise<string> {
  const jobId = await addTestJob(t.db, business, {
    customerPartyId: business.parties.customer,
    skills: [],
    postcode: `NG1 ${day % 9}A${String.fromCharCode(65 + Math.floor(day++ / 9))}`,
    title: 'Fix a tap',
  });
  await withBusiness(t.db, business, async (scope) => {
    await recordImportedBooking(
      scope,
      {
        jobId,
        contractorPartyId: handyman(),
        days: [`2026-10-${String(7 + (day % 7)).padStart(2, '0')}`],
        slot: Math.floor(day / 7) % 2 ? 'pm' : 'am',
        minutes: 5,
        by: TEST,
      },
      NOW,
    );
    await assignLead(scope, { jobId, contractorPartyId: handyman(), by: TEST }, NOW);
    await markTestJobScheduled(scope, jobId);
  });
  return jobId;
}

async function file(
  jobId: string,
  kind: 'extra_work_video' | 'extra_work_photo' | 'receipt' | 'signature' | 'before',
  contentType: string,
) {
  const bytes = Uint8Array.from(Buffer.from(`${jobId}:${kind}`));
  const prepared = await prepareJobFile(
    t.db,
    business,
    {
      jobId,
      byPartyId: handyman(),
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
    { jobId, byPartyId: handyman(), documentId: prepared.documentId },
    store,
  );
  return prepared.documentId;
}

/** He taps New quote for the customer, films, and sends it. */
async function filmed(words = SAID) {
  const from = await fromJob();
  const opened = await openSiteQuote(t.db, business, { fromJobId: from, byPartyId: handyman() }, NOW);
  const videoId = await file(opened.jobId, 'extra_work_video', 'video/mp4');
  const photoId = await file(opened.jobId, 'extra_work_photo', 'image/png');
  const reported = await reportSiteQuote(
    t.db,
    business,
    { jobId: opened.jobId, byPartyId: handyman(), videoId, description: words, photoIds: [photoId] },
    NOW,
  );
  return { ...opened, from, reported };
}

const describeAs =
  (seen: DescribeCall[], video = VIDEO_READ, photo = PHOTO_READ) =>
  async (input: DescribeCall) => {
    seen.push(input);
    return {
      ok: true as const,
      description: input.kind === 'video' ? video : photo,
      confidence: 'high' as const,
      model: 'vision-test',
      usage: null,
      durationMs: 1,
    };
  };
const price = (siteQuoteId: string, client: FakeModelClient, describe = describeAs([])) =>
  priceSiteQuoteJob(t.db, business, { siteQuoteId }, NOW, {
    quoteAgent: { client, vroom: null, now: () => NOW },
    describe,
  });
const statusOf = async (jobId: string) =>
  withBusiness(t.db, business, async (scope) => (await siteQuoteOf(scope, jobId))!);
const cards = (jobId: string) =>
  t.admin('select reason from exceptions where business_id = $1 and job_id = $2', [
    business.businessId,
    jobId,
  ]);

/** Nothing left for the customer: no quote link or other quote job queued, and a later sweep approves nothing. */
const neverSentToCustomer = async (jobId: string) => {
  await watchUnsentQuotes(t.db, business, { now: new Date(NOW.getTime() + 3 * 60 * 60_000) });
  const quote = await withBusiness(t.db, business, (scope) => loadQuoteForJob(scope, jobId));
  expect(quote?.current?.status).toBe('draft');
  expect(
    await t.admin(
      "select type from queue.jobs where business_id = $1 and type like 'quote.%' and payload::text like $2",
      [business.businessId, `%${jobId}%`],
    ),
  ).toEqual([]);
};

describe('New quote through the worker', () => {
  it('makes a separate job for the same customer and home, and prices it from his film and words', async () => {
    const made = await filmed();
    expect(made.jobId).not.toBe(made.from);
    expect(made.reported.status).toBe('pricing');
    const seen: DescribeCall[] = [];
    const client = new FakeModelClient({ specialist: () => ANSWER });
    const outcome = await price(made.siteQuoteId, client, describeAs(seen));
    expect(outcome).toBe('priced');
    expect(seen.map((call) => [call.kind, call.purpose])).toEqual([
      ['video', 'found_work'],
      ['image', undefined],
    ]);
    const asked = client.calls[0]!.user;
    expect(asked).toContain(SAID);
    expect(asked).toContain(VIDEO_READ);
    expect(asked).toContain(PHOTO_READ);
    const quote = await withBusiness(t.db, business, (scope) => loadQuoteForJob(scope, made.jobId));
    expect(quote?.current?.status).toBe('draft');
    expect(quote?.current?.lines.map((line) => line.description)).toEqual([
      'Replace the bathroom tap cartridge and re-seal',
    ]);
    const [job] = await t.admin<{ same_customer: boolean; same_home: boolean }>(
      `select n.customer_party_id = f.customer_party_id as same_customer, n.property_id = f.property_id as same_home
         from jobs n, jobs f where n.id = $1 and f.id = $2`,
      [made.jobId, made.from],
    );
    expect(job).toEqual({ same_customer: true, same_home: true });
    expect((await statusOf(made.jobId)).status).toBe('priced');
    // Ben has it as a held price, and only his Send can release it.
    expect(await cards(made.jobId)).toEqual([{ reason: 'quote_review' }]);
    await neverSentToCustomer(made.jobId);
    // A repeat finds nothing left to price.
    expect(await price(made.siteQuoteId, client)).toBe('skipped');
    expect(client.calls).toHaveLength(1);
  });
});

describe('what goes to Ben, and nothing sent', () => {
  const neverSent = async (jobId: string, reason: string) => {
    expect((await statusOf(jobId)).benReason).toBe(reason);
    expect((await statusOf(jobId)).status).toBe('with_ben');
    expect(await cards(jobId)).toEqual([{ reason: 'site_quote_unpriced' }]);
    const quote = await withBusiness(t.db, business, (scope) => loadQuoteForJob(scope, jobId));
    expect(quote?.current?.status ?? 'draft').not.toBe('approved');
  };

  it('sends gas work named in his words to Ben before any model is asked', async () => {
    const made = await filmed('Please fit a new gas hob and move the gas pipe');
    expect(made.reported.status).toBe('with_ben');
    const client = new FakeModelClient({ specialist: () => ANSWER });
    expect(await price(made.siteQuoteId, client)).toBe('skipped');
    expect(client.calls).toHaveLength(0);
    await neverSent(made.jobId, 'gas');
  });

  it('sends asbestos that only the video shows to Ben', async () => {
    const made = await filmed();
    const client = new FakeModelClient({ specialist: () => ANSWER });
    const video = 'Said: take this down. Shown: artex ceiling that may contain asbestos.';
    expect(await price(made.siteQuoteId, client, describeAs([], video))).toBe('held');
    expect(client.calls).toHaveLength(0);
    await neverSent(made.jobId, 'asbestos');
  });

  it('sends tree work to Ben', async () => {
    const made = await filmed('Please fell the tree at the bottom of the garden');
    await neverSent(made.jobId, 'tree_work');
  });

  it('sends a draft with a question the customer would have to answer to Ben to clarify', async () => {
    const made = await filmed();
    const unsure: QuoteAgentOutput = {
      ...ANSWER,
      open_questions: [{ question: 'Is the basin ceramic or steel?', impact: 'high', field: null }],
    };
    expect(await price(made.siteQuoteId, new FakeModelClient({ specialist: () => unsure }))).toBe('held');
    await neverSent(made.jobId, 'clarify');
  });
});

describe('a quote Ben holds stays unsent until he sends it', () => {
  // HAO-2144 stop: New quote sends nothing to the customer; the desk's own Send is the only way out.
  it('is not sent by the ordinary quote watch when it waits on a question, and no message or link job is queued', async () => {
    const made = await filmed();
    const unsure: QuoteAgentOutput = {
      ...ANSWER,
      open_questions: [{ question: 'Is the basin ceramic or steel?', impact: 'high', field: null }],
    };
    expect(await price(made.siteQuoteId, new FakeModelClient({ specialist: () => unsure }))).toBe('held');
    expect(await statusOf(made.jobId)).toMatchObject({ status: 'with_ben' });
    await neverSentToCustomer(made.jobId);
  });

  it("goes out through the desk's Send, by Ben, and by nothing else", async () => {
    const made = await filmed();
    await price(made.siteQuoteId, new FakeModelClient({ specialist: () => ANSWER }));
    await neverSentToCustomer(made.jobId);
    const version = await withBusiness(t.db, business, (scope) => loadQuoteForJob(scope, made.jobId));
    await releaseHeldPrice(
      t.db,
      business,
      { versionId: version!.current!.id, byPartyId: business.parties.operator },
      NOW,
    );
    const sent = await t.admin(
      "select type from queue.jobs where business_id = $1 and type = 'quote.send_link' and payload::text like $2",
      [business.businessId, `%${made.jobId}%`],
    );
    expect(sent).toHaveLength(1);
  });
});

describe('what he may file while quoting', () => {
  // Review finding 3 (HAO-2144): the recording and photos of the work, and no other file on the job.
  it('takes his recording and photos and refuses a receipt or a signature on the job', async () => {
    const from = await fromJob();
    const made = await openSiteQuote(t.db, business, { fromJobId: from, byPartyId: handyman() }, NOW);
    await expect(file(made.jobId, 'extra_work_video', 'video/mp4')).resolves.toEqual(expect.any(String));
    for (const kind of ['receipt', 'signature', 'before'] as const)
      await expect(file(made.jobId, kind, 'image/png')).rejects.toThrow(/not_found/);
  });
});

describe('opening it', () => {
  it('gives a double tap on New quote the same job', async () => {
    const from = await fromJob();
    const first = await openSiteQuote(t.db, business, { fromJobId: from, byPartyId: handyman() }, NOW);
    const again = await openSiteQuote(t.db, business, { fromJobId: from, byPartyId: handyman() }, NOW);
    expect(again).toEqual(first);
  });

  it('leaves one job for two taps at once', async () => {
    const from = await fromJob();
    const taps = await Promise.all([
      openSiteQuote(t.db, business, { fromJobId: from, byPartyId: handyman() }, NOW),
      openSiteQuote(t.db, business, { fromJobId: from, byPartyId: handyman() }, NOW),
    ]);
    expect(taps[1]).toEqual(taps[0]);
    const [count] = await t.admin<{ n: string }>(
      'select count(*) as n from site_quotes where business_id = $1 and from_job_id = $2',
      [business.businessId, from],
    );
    expect(Number(count?.n)).toBe(1);
  });

  // Review finding 2 (HAO-2144): the switch gates the list, so it gates both writes too.
  it('stops both writes while handyman.handycam is off, and takes them again once it is on', async () => {
    const from = await fromJob();
    const made = await openSiteQuote(t.db, business, { fromJobId: from, byPartyId: handyman() }, NOW);
    const videoId = await file(made.jobId, 'extra_work_video', 'video/mp4');
    const off = () => withBusiness(t.db, business, (scope) => setHandycamEnabled(scope, false, TEST));
    await off();
    try {
      await expect(
        openSiteQuote(t.db, business, { fromJobId: from, byPartyId: handyman() }, NOW),
      ).rejects.toThrow(/not_found/);
      await expect(
        reportSiteQuote(t.db, business, { jobId: made.jobId, byPartyId: handyman(), videoId }, NOW),
      ).rejects.toThrow(/not_found/);
    } finally {
      await withBusiness(t.db, business, (scope) => setHandycamEnabled(scope, true, TEST));
    }
    await expect(
      openSiteQuote(t.db, business, { fromJobId: from, byPartyId: handyman() }, NOW),
    ).resolves.toEqual(made);
    await expect(
      reportSiteQuote(t.db, business, { jobId: made.jobId, byPartyId: handyman(), videoId }, NOW),
    ).resolves.toMatchObject({ status: 'pricing' });
  });

  it('refuses a job that is not his booked job this week', async () => {
    const other = await addTestJob(t.db, business, {
      customerPartyId: business.parties.customer,
      skills: [],
      postcode: 'NG1 9ZZ',
      title: 'Not his',
    });
    await expect(
      openSiteQuote(t.db, business, { fromJobId: other, byPartyId: handyman() }, NOW),
    ).rejects.toThrow(/not_found/);
  });
});

describe('pricing that cannot finish', () => {
  // Review finding 5 (HAO-2144): a screen must not say Handy is pricing for ever once the tries are spent.
  const run = async (siteQuoteId: string, attempt: number) => {
    const failing = new FakeModelClient({ specialist: () => ANSWER });
    const handlers = queueHandlers({
      db: t.db,
      payments: createFakePaymentProvider(),
      quoteAgent: { client: failing, vroom: null, now: () => NOW },
      describeMedia: async () => {
        throw new Error('the vision service is down');
      },
    });
    return handlers['site_quote.price'](
      {
        id: randomUUID(),
        businessId: business.businessId,
        type: 'site_quote.price',
        payload: { siteQuoteId },
        attempt,
      },
      NOW,
    );
  };

  it('is tried again until the last try, then goes to Ben with nothing sent', async () => {
    const made = await filmed();
    await expect(run(made.siteQuoteId, 1)).rejects.toThrow();
    expect((await statusOf(made.jobId)).status).toBe('pricing');
    expect(await run(made.siteQuoteId, queueMaxAttempts('site_quote.price'))).toBe('held');
    expect(await statusOf(made.jobId)).toMatchObject({ status: 'with_ben', benReason: 'outside' });
    expect(await cards(made.jobId)).toEqual([{ reason: 'site_quote_unpriced' }]);
  });
});
