/**
 * A quote made on site, HandyCam's New quote (`docs/desk-rulebook.md` N1 to N5; the accepted plan's part
 * new-quote, cut to a site note and Ben's price-by-hand card after HAO-2144): the handyman types a
 * customer's new work at their home and sends it; the job, its site note with its regulated
 * classification and Ben's card are made together. Nothing is priced, queued, posted or sent. An embedded Postgres; everyone is invented.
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
import { sendSiteQuote } from './site-quote';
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

const send = async (words: string) => {
  const from = await fromJob();
  return {
    from,
    ...(await sendSiteQuote(
      t.db,
      business,
      { fromJobId: from, byPartyId: handyman(), description: words },
      NOW,
    )),
  };
};
const cards = (jobId: string) =>
  t.admin('select reason from exceptions where business_id = $1 and job_id = $2', [
    business.businessId,
    jobId,
  ]);
const noteOf = async (jobId: string) =>
  (
    await t.admin<{ description: string; regulated: string | null }>(
      'select description, regulated from site_quotes where business_id = $1 and job_id = $2',
      [business.businessId, jobId],
    )
  )[0];
const countJobs = async () =>
  Number(
    (
      await t.admin<{ n: string }>('select count(*) as n from jobs where business_id = $1', [
        business.businessId,
      ])
    )[0]?.n,
  );

const countNotes = async () =>
  Number(
    (
      await t.admin<{ n: string }>('select count(*) as n from site_quotes where business_id = $1', [
        business.businessId,
      ])
    )[0]?.n,
  );

describe('New quote', () => {
  it("makes a separate job for the same customer and home with his words, their classification and Ben's card", async () => {
    const made = await send(SAID);
    expect(made.jobId).not.toBe(made.from);
    const [job] = await t.admin<{ same_customer: boolean; same_home: boolean }>(
      `select n.customer_party_id = f.customer_party_id as same_customer, n.property_id = f.property_id as same_home
         from jobs n, jobs f where n.id = $1 and f.id = $2`,
      [made.jobId, made.from],
    );
    expect(job).toEqual({ same_customer: true, same_home: true });
    expect(await noteOf(made.jobId)).toEqual({ description: SAID, regulated: null });
    expect(await cards(made.jobId)).toEqual([{ reason: 'site_quote_unpriced' }]);
  });

  // HAO-2144 engineering call: the job, its note and Ben's card are one transaction, so a failure at the
  // last step (the card) leaves no job reaching the desk pipeline without its classification.
  it("leaves no job, note or objective behind when Ben's card cannot be raised", async () => {
    const from = await fromJob();
    const before = { jobs: await countJobs(), notes: await countNotes() };
    await t.admin(
      `create function site_quote_boom() returns trigger language plpgsql as $$ begin raise exception 'card refused'; end $$`,
    );
    await t.admin(
      `create trigger site_quote_boom before insert on exceptions for each row when (new.reason like 'site_quote_%') execute function site_quote_boom()`,
    );
    try {
      await expect(
        sendSiteQuote(t.db, business, { fromJobId: from, byPartyId: handyman(), description: SAID }, NOW),
      ).rejects.toThrow(/exceptions/);
    } finally {
      await t.admin('drop trigger site_quote_boom on exceptions');
      await t.admin('drop function site_quote_boom()');
    }
    expect({ jobs: await countJobs(), notes: await countNotes() }).toEqual(before);
  });

  it('gives a double tap with the same words the same job, and Ben one card', async () => {
    const from = await fromJob();
    const ask = { fromJobId: from, byPartyId: handyman(), description: SAID };
    const first = await sendSiteQuote(t.db, business, ask, NOW);
    expect(await sendSiteQuote(t.db, business, ask, NOW)).toEqual(first);
    expect(await cards(first.jobId)).toHaveLength(1);
  });

  // HAO-2144 engineering call: New quote calls no drafter, agent, engine or price writer, so there is
  // nothing to approve, watch, link or send. Gas words take the same path.
  it.each([SAID, 'Please fit a new gas hob and move the gas pipe'])(
    'writes no quote, no version, no queue row, no Feed post and no message for: %s',
    async (words) => {
      const from = await fromJob();
      const before = await rows();
      const made = await sendSiteQuote(
        t.db,
        business,
        { fromJobId: from, byPartyId: handyman(), description: words },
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

  // HAO-2144: eligible work keeps ordinary manual pricing, on the price-by-hand card.
  it('stays open for eligible work, on the Price it card', async () => {
    const { jobId } = await send(SAID);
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
    const { jobId } = await send(words);
    expect(await cards(jobId)).toEqual([{ reason: `site_quote_${kind}` }]);
    expect(await noteOf(jobId)).toMatchObject({ regulated: kind });
    const refused = previewManualQuote(t.db, business, { jobId, byPartyId: byPartyId(), request });
    await expect(refused).rejects.toBeInstanceOf(QuoteEditRejectedError);
    await expect(refused).rejects.toThrow(said);
    await expect(
      sendManualQuote(t.db, business, { jobId, byPartyId: byPartyId(), request, previewKey: 'x' }),
    ).rejects.toBeInstanceOf(QuoteEditRejectedError);
  });
});

describe('refusals', () => {
  // Review finding 2 (HAO-2144): the switch gates the list, so it gates the write too.
  it('stops the write while handyman.handycam is off, and takes it again once it is on', async () => {
    const from = await fromJob();
    const ask = { fromJobId: from, byPartyId: handyman(), description: SAID };
    await withBusiness(t.db, business, (scope) => setHandycamEnabled(scope, false, TEST));
    try {
      await expect(sendSiteQuote(t.db, business, ask, NOW)).rejects.toThrow(/not_found/);
    } finally {
      await withBusiness(t.db, business, (scope) => setHandycamEnabled(scope, true, TEST));
    }
    await expect(sendSiteQuote(t.db, business, ask, NOW)).resolves.toHaveProperty('jobId');
  });

  it('refuses a job that is not his booked job this week', async () => {
    const other = await addTestJob(t.db, business, {
      customerPartyId: business.parties.customer,
      skills: [],
      postcode: 'NG1 9ZZ',
      title: 'Not his',
    });
    await expect(
      sendSiteQuote(t.db, business, { fromJobId: other, byPartyId: handyman(), description: SAID }, NOW),
    ).rejects.toThrow(/not_found/);
  });

  it('refuses empty words', async () => {
    const from = await fromJob();
    await expect(
      sendSiteQuote(t.db, business, { fromJobId: from, byPartyId: handyman(), description: '  ' }, NOW),
    ).rejects.toThrow(/not_found/);
  });
});
