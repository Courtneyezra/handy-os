/**
 * The approved plan for who priced a quote, 30 Nov 2026: the chat's sentence follows who approved the
 * version the customer's link shows. Every quote here is stored by the price writer that stores it in
 * production, and read back by the worker's own quote reader.
 */
import { runLeadTool, stateConfigMap, type LeadCase } from '@handy-os/agents';
import { createFakeProviders } from '@handy-os/comms/testing';
import { partyActor, systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { loadCaseFile } from '@handy-os/desk';
import { assignLead } from '@handy-os/orchestration';
import { addTestJob, TEST_CENTRE } from '@handy-os/orchestration/testing';
import {
  adoptOwnPrice,
  approveForPicks,
  approveOrEditQuote,
  deliverApprovedQuote,
  guideRangeOf,
  loadQuoteForJob,
  previewManualQuote,
  proposeOwnPrice,
  recordImportedQuote,
  startManualQuote,
} from '@handy-os/quoting';
import { priceTestJob } from '@handy-os/quoting/testing';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { leadAgentFor } from './lead-agent';

const SYSTEM =
  "Your price was worked out by Handy AI, Handy's assistant, from the job itself: the kind of job and the time and materials it needs.";
const OWN_PRICE = "That one is our handyman's own price for the job.";
const PERSON = 'Handy AI worked it out from the job, and we checked and approved it.';

const NOW = new Date('2026-11-30T10:00:00Z');
let t: TestDatabase;
let business: SeededBusiness;
// One provider for the file: a fresh fake numbers its deliveries from the start again, and a repeated
// delivery id is refused by the database.
const providers = createFakeProviders();
beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
}, 120_000);
afterAll(() => t.close());

const scoped = <T>(run: Parameters<typeof withBusiness<T>>[2]) => withBusiness(t.db, business, run);

const newJob = () =>
  addTestJob(t.db, business, {
    customerPartyId: business.parties.customer,
    skills: ['general_fixing'],
    location: TEST_CENTRE,
  });

/** A job with Handy's draft on it. */
async function drafted() {
  const jobId = await newJob();
  await scoped((scope) => priceTestJob(scope, jobId, 180));
  const quote = (await scoped((scope) => loadQuoteForJob(scope, jobId)))!;
  return { jobId, quoteId: quote.quoteId, versionId: quote.current!.id };
}

async function send(quote: { jobId: string; quoteId: string; versionId: string }) {
  const sent = await deliverApprovedQuote(t.db, business, {
    ...quote,
    providers,
    publicSiteOrigin: 'https://quotes.example.invalid',
    now: NOW,
  });
  expect(sent).toBe(true);
}

/** Handy's price approved by the system and sent. */
async function sentBySystem() {
  const quote = await drafted();
  expect(await scoped((scope) => approveForPicks(scope, quote.versionId, NOW))).toBe(true);
  await send(quote);
  return quote;
}

/** What the chat reads when the customer asks who priced the job on this quote. */
async function asked(quote: { jobId: string; quoteId: string }) {
  const held = (await scoped((scope) => loadCaseFile(scope, business.caseFileId)))!;
  const leadCase: LeadCase = {
    caseId: held.file.id,
    jobId: quote.jobId,
    state: 'quoted',
    thread: [
      { n: 1, from: 'customer', text: 'Who worked out this price?', at: NOW.toISOString(), media: [] },
    ],
    channel: 'whatsapp',
    window: { open: true },
    identity: { proven: true },
    workingHours: true,
    brief: { category: null, fields: {}, questions: [] },
    questionsAsked: 0,
    callOffered: false,
    prefersText: false,
    spokeToPerson: false,
    quote: { ref: quote.quoteId, status: 'sent' },
    repliesToday: 0,
    humanHoldsThread: false,
  };
  const config = stateConfigMap().get('quoted')!;
  const read = await runLeadTool('read_quote', { quote_ref: null }, config.tools, {
    leadCase,
    config,
    ports: leadAgentFor(t.db, business, () => NOW).ports(held.file, leadCase),
    state: { reply: null, slots: [], quotePence: [], quoteLink: null },
    effects: [],
    now: NOW,
  });
  expect(read.refused).toBeUndefined();
  return (read.result as { pricedBySentence: string | null }).pricedBySentence;
}

describe('who priced the version the link shows', () => {
  it('is the system for a price it approved, a later unsent draft notwithstanding', async () => {
    const quote = await sentBySystem();
    expect(await asked(quote)).toBe(SYSTEM);
    await scoped(async (scope) => {
      await scope.tx
        .update(schema.jobs)
        .set({ scopeVersion: 2 })
        .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, quote.jobId)));
      await appendEvent(scope, {
        type: 'job.enquiry_projected',
        actor: systemActor('test'),
        subjectId: quote.jobId,
        payload: { scopeVersion: 2 },
        idempotencyKey: `test:replacement-scope:${quote.jobId}`,
        jobId: quote.jobId,
      });
      await priceTestJob(scope, quote.jobId, 240);
    });
    expect((await scoped((scope) => loadQuoteForJob(scope, quote.jobId)))?.current?.status).toBe('draft');
    expect(await asked(quote)).toBe(SYSTEM);
  });

  it.each(['contractor', 'operator'] as const)('is us for a price the %s approved', async (who) => {
    const quote = await drafted();
    // A contractor may approve only a job they lead.
    if (who === 'contractor')
      await scoped((scope) =>
        assignLead(
          scope,
          { jobId: quote.jobId, contractorPartyId: business.parties.contractor, by: systemActor('test') },
          NOW,
        ),
      );
    const approved = await approveOrEditQuote(t.db, business, {
      versionId: quote.versionId,
      byPartyId: business.parties[who],
    });
    expect(approved.status).toBe('approved');
    await send({ ...quote, versionId: approved.versionId });
    expect(await asked(quote)).toBe(PERSON);
  });

  it('is the handyman for their own price once picked, and nobody’s sentence once we change it', async () => {
    const quote = await sentBySystem();
    const handyman = business.parties.contractor;
    const range = (await scoped((scope) => guideRangeOf(scope, quote.jobId)))!;
    const offer = await scoped((scope) =>
      proposeOwnPrice(scope, {
        jobId: quote.jobId,
        handymanPartyId: handyman,
        pricePence: range.handyPricePence,
        by: partyActor(handyman),
      }),
    );
    if (!offer.ok) throw new Error(`own price refused: ${offer.reason}`);
    // Offered and not picked, the link still shows Handy's price.
    expect(await asked(quote)).toBe(SYSTEM);
    await scoped((scope) =>
      adoptOwnPrice(scope, { versionId: offer.versionId, by: partyActor(business.parties.customer) }),
    );
    expect(await asked(quote)).toBe(OWN_PRICE);

    const changed = await approveOrEditQuote(t.db, business, {
      versionId: offer.versionId,
      byPartyId: business.parties.operator,
      edit: { lines: [{ lineKey: 'fixture', minutes: 210 }] },
    });
    expect(changed.status).toBe('approved');
    await send({ ...quote, versionId: changed.versionId });
    expect(await asked(quote)).toBeNull();
  });

  it('is nobody’s sentence for a price we wrote by hand, which the system records as its approval', async () => {
    const jobId = await newJob();
    const edit = {
      lines: [{ lineKey: 'leak', add: { title: 'Stop a leak', category: 'plumbing_minor', minutes: 30 } }],
    };
    const byPartyId = business.parties.operator;
    const preview = await previewManualQuote(t.db, business, { jobId, byPartyId, edit });
    const written = await startManualQuote(t.db, business, {
      jobId,
      byPartyId,
      edit,
      previewKey: preview.previewKey,
    });
    await scoped((scope) => approveForPicks(scope, written.versionId, NOW));
    const quote = { jobId, quoteId: written.quoteId, versionId: written.versionId };
    expect((await scoped((scope) => loadQuoteForJob(scope, jobId)))?.current?.approvedBy).toBe('agent:picks');
    await send(quote);
    expect(await asked(quote)).toBeNull();
  });

  it('is nobody’s sentence for a price brought from the old app', async () => {
    const jobId = await newJob();
    const imported = await scoped((scope) =>
      recordImportedQuote(scope, {
        jobId,
        sourceKey: `test:who-priced:${jobId}`,
        standing: 'approved',
        approvedByPartyId: business.parties.contractor,
        agreedLabourSharePercent: 60,
        lines: [
          {
            description: 'Imported work',
            category: 'other',
            minutes: 60,
            labourPence: 6000,
            materialsPence: 0,
          },
        ],
        depositPence: 0,
        by: systemActor('test'),
      }),
    );
    const quote = { jobId, quoteId: imported.quoteId, versionId: imported.versionId };
    await send(quote);
    expect(await asked(quote)).toBeNull();
  });
});
