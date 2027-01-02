/**
 * A quote made on site, HandyCam's New quote (`docs/desk-rulebook.md` N1 to N5; the accepted plan's part
 * new-quote, cut to a site note and Ben's price-by-hand card after HAO-2144): the handyman types a
 * customer's new work at their home, the job is made, his words are saved as its site note and Ben has
 * the job. Nothing is priced, queued, posted or sent. An embedded Postgres; everyone is invented.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { systemActor } from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { previewManualQuote, QuoteEditRejectedError, sendManualQuote } from '@handy-os/quoting';
import { recordImportedBooking } from '@handy-os/scheduling';
import { assignLead } from './assignments';
import { setHandycamEnabled } from './settings';
import { openSiteQuote, reportSiteQuote, siteQuoteOf } from './site-quote';
import { addTestJob, markTestJobScheduled } from './testing';

const TEST = systemActor('test');
/** Wednesday 7 October 2026, 09:30 in the UK. */
const NOW = new Date('2026-10-07T08:30:00Z');
const SAID = 'Please replace the leaking bathroom tap cartridge and re-seal the basin';

let t: TestDatabase;
let business: SeededBusiness;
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

/** A job of his this week at the customer's home: the one his New quote list names. */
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

const open = async () => {
  const from = await fromJob();
  return { from, ...(await openSiteQuote(t.db, business, { fromJobId: from, byPartyId: handyman() }, NOW)) };
};
const cards = (jobId: string) =>
  t.admin('select reason from exceptions where business_id = $1 and job_id = $2', [
    business.businessId,
    jobId,
  ]);

describe('New quote', () => {
  it('makes a separate job for the same customer and home, saves his words and gives Ben the job', async () => {
    const made = await open();
    expect(made.jobId).not.toBe(made.from);
    const reported = await reportSiteQuote(
      t.db,
      business,
      { jobId: made.jobId, byPartyId: handyman(), description: SAID },
      NOW,
    );
    expect(reported).toEqual({ siteQuoteId: made.siteQuoteId, status: 'with_ben' });
    const [job] = await t.admin<{ same_customer: boolean; same_home: boolean }>(
      `select n.customer_party_id = f.customer_party_id as same_customer, n.property_id = f.property_id as same_home
         from jobs n, jobs f where n.id = $1 and f.id = $2`,
      [made.jobId, made.from],
    );
    expect(job).toEqual({ same_customer: true, same_home: true });
    const row = await withBusiness(t.db, business, (scope) => siteQuoteOf(scope, made.jobId));
    expect(row).toMatchObject({ status: 'with_ben', description: SAID });
    expect(await cards(made.jobId)).toEqual([{ reason: 'site_quote_unpriced' }]);
    // A second tap finds Ben already has it.
    await expect(
      reportSiteQuote(t.db, business, { jobId: made.jobId, byPartyId: handyman(), description: 'x' }, NOW),
    ).resolves.toEqual(reported);
    expect(await cards(made.jobId)).toHaveLength(1);
  });

  // HAO-2144 engineering call: New quote calls no drafter, agent, engine or price writer, so there is
  // nothing to approve, watch, link or send. Gas words take the same path.
  it.each([SAID, 'Please fit a new gas hob and move the gas pipe'])(
    'writes no quote, no version, no queue row, no Feed post and no message for: %s',
    async (words) => {
      const from = await fromJob();
      const before = await rows();
      const made = await openSiteQuote(t.db, business, { fromJobId: from, byPartyId: handyman() }, NOW);
      await reportSiteQuote(
        t.db,
        business,
        { jobId: made.jobId, byPartyId: handyman(), description: words },
        NOW,
      );
      const after = await rows();
      expect(after.quotes).toBe(before.quotes);
      expect(after.versions).toBe(before.versions);
      expect(after.queue).toBe(before.queue);
      expect(after.feed).toBe(before.feed);
      const events = await t.admin<{ type: string }>(
        'select distinct type from events where business_id = $1 and job_id = $2 order by type',
        [business.businessId, made.jobId],
      );
      expect(
        events.map((event) => event.type).filter((type) => /^(quote|message|feed|send)/.test(type)),
      ).toEqual([]);
    },
  );

  const rows = async () => {
    const count = async (sql: string) =>
      Number((await t.admin<{ n: string }>(sql, [business.businessId]))[0]?.n);
    return {
      quotes: await count('select count(*) as n from quotes where business_id = $1'),
      versions: await count('select count(*) as n from quote_versions where business_id = $1'),
      queue: await count('select count(*) as n from queue.jobs where business_id = $1'),
      feed: await count('select count(*) as n from feed_posts where business_id = $1'),
    };
  };
});

describe('pricing a quote made on site by hand', () => {
  const request = {
    jobs: [
      {
        lineKey: 'work',
        title: 'Replace the tap cartridge',
        category: 'plumbing_minor',
        minutes: 90,
        materials: [],
        steps: [],
        assumptions: [],
        notIncluded: [],
      },
    ],
  };
  const byPartyId = () => business.parties.operator;
  const sent = async (words: string) => {
    const made = await open();
    await reportSiteQuote(
      t.db,
      business,
      { jobId: made.jobId, byPartyId: handyman(), description: words },
      NOW,
    );
    return made.jobId;
  };

  // HAO-2144: eligible work keeps ordinary manual pricing, on the price-by-hand card.
  it('stays open for eligible work, on the Price it card', async () => {
    const jobId = await sent(SAID);
    expect(await cards(jobId)).toEqual([{ reason: 'site_quote_unpriced' }]);
    const preview = await previewManualQuote(t.db, business, { jobId, byPartyId: byPartyId(), request });
    const made = await sendManualQuote(t.db, business, {
      jobId,
      byPartyId: byPartyId(),
      request,
      previewKey: preview.previewKey,
    });
    expect(made.versionId).toEqual(expect.any(String));
  });

  // HAO-2144 and K6: gas work and asbestos go to Ben on a review card that names the reason, and
  // the job is never priced.
  it.each([
    ['gas', 'Please fit a new gas hob and move the gas pipe', 'gas work'],
    ['asbestos', 'Take down the artex ceiling, it may contain asbestos', 'asbestos'],
  ])('puts %s on a card that is not Price it, and refuses to price the job', async (kind, words, said) => {
    const jobId = await sent(words);
    expect(await cards(jobId)).toEqual([{ reason: `site_quote_${kind}` }]);
    const row = await withBusiness(t.db, business, (scope) => siteQuoteOf(scope, jobId));
    expect(row).toMatchObject({ status: 'with_ben', regulated: kind });
    const refused = previewManualQuote(t.db, business, { jobId, byPartyId: byPartyId(), request });
    await expect(refused).rejects.toBeInstanceOf(QuoteEditRejectedError);
    await expect(refused).rejects.toThrow(said);
    await expect(
      sendManualQuote(t.db, business, { jobId, byPartyId: byPartyId(), request, previewKey: 'x' }),
    ).rejects.toBeInstanceOf(QuoteEditRejectedError);
  });
});

describe('opening it', () => {
  it('gives a double tap on New quote the same job', async () => {
    const from = await fromJob();
    const first = await openSiteQuote(t.db, business, { fromJobId: from, byPartyId: handyman() }, NOW);
    const again = await openSiteQuote(t.db, business, { fromJobId: from, byPartyId: handyman() }, NOW);
    expect(again).toEqual(first);
  });

  // Review finding 2 (HAO-2144): the switch gates the list, so it gates both writes too.
  it('stops both writes while handyman.handycam is off, and takes them again once it is on', async () => {
    const from = await fromJob();
    const made = await openSiteQuote(t.db, business, { fromJobId: from, byPartyId: handyman() }, NOW);
    await withBusiness(t.db, business, (scope) => setHandycamEnabled(scope, false, TEST));
    try {
      await expect(
        openSiteQuote(t.db, business, { fromJobId: from, byPartyId: handyman() }, NOW),
      ).rejects.toThrow(/not_found/);
      await expect(
        reportSiteQuote(t.db, business, { jobId: made.jobId, byPartyId: handyman(), description: SAID }, NOW),
      ).rejects.toThrow(/not_found/);
    } finally {
      await withBusiness(t.db, business, (scope) => setHandycamEnabled(scope, true, TEST));
    }
    await expect(
      reportSiteQuote(t.db, business, { jobId: made.jobId, byPartyId: handyman(), description: SAID }, NOW),
    ).resolves.toMatchObject({ status: 'with_ben' });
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

  it('refuses his words for a job that has no quote being made on site', async () => {
    const other = await addTestJob(t.db, business, {
      customerPartyId: business.parties.customer,
      skills: [],
      postcode: 'NG1 8ZZ',
      title: 'Not a site quote',
    });
    await expect(
      reportSiteQuote(t.db, business, { jobId: other, byPartyId: handyman(), description: SAID }, NOW),
    ).rejects.toThrow(/not_found/);
  });
});
