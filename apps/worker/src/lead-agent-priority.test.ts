/**
 * Ruling 284: the desk offers Priority only with confirmed room. The room is the customer's own page
 * offering it, so what the worker's quote reader tells the desk follows the handymen's diaries. The
 * accepted flexible plan holds Let us pick to the same rule: the desk names it only where the page does.
 */
import { runLeadTool, stateConfigMap, type LeadCase } from '@handy-os/agents';
import { createFakeProviders } from '@handy-os/comms/testing';
import { systemActor } from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { loadCaseFile } from '@handy-os/desk';
import { vetHandyman } from '@handy-os/orchestration';
import { addTestHandyman, addTestJob, TEST_CENTRE } from '@handy-os/orchestration/testing';
import {
  approveForPicks,
  deliverApprovedQuote,
  draftAgentQuote,
  judgeInstantPrice,
  loadQuoteForJob,
} from '@handy-os/quoting';
import { setStandingDay, setTypedDay } from '@handy-os/scheduling';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { leadAgentFor } from './lead-agent';

const BY = systemActor('test');
/** Monday 30 November 2026: Tuesday and Wednesday are the days inside 48 hours. */
const NOW = new Date('2026-11-30T10:00:00Z');
let t: TestDatabase;
let business: SeededBusiness;
beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
  await vet(business.parties.contractor, false);
}, 120_000);
afterAll(() => t.close());

// One fake for every send: each gives its message the next delivery id, which a second fake would repeat.
const providers = createFakeProviders();
const scoped = <T>(run: Parameters<typeof withBusiness<T>>[2]) => withBusiness(t.db, business, run);
const vet = (partyId: string, approved: boolean) =>
  scoped((scope) => vetHandyman(scope, { partyId, approved, insuredUntil: '2027-11-01', by: BY }, NOW));

/**
 * A job needing these skills, sent to the customer at Handy's price. The shared quote fixture's three
 * jobs: a much smaller price cannot take 15% off labour and still clear the minimum profit, so its
 * page would rightly hide Let us pick.
 */
async function sentInstantQuote(
  skills: string[],
  pricedForPartyId: string,
): Promise<{ jobId: string; quoteId: string }> {
  const jobId = await addTestJob(t.db, business, {
    customerPartyId: business.parties.customer,
    skills,
    location: TEST_CENTRE,
  });
  const line = (
    lineKey: string,
    description: string,
    category: 'plumbing_minor' | 'shelving' | 'door_fitting',
    minutes: number,
  ) => ({
    lineKey,
    description,
    category,
    minutes,
    materials: [],
    confidence: 0.95,
    assumptions: [],
  });
  const draft = await draftAgentQuote(t.db, business, {
    jobId,
    pricedForPartyId,
    lines: [
      line('tap', 'Fix the tap', 'plumbing_minor', 60),
      line('shelves', 'Put up three shelves', 'shelving', 90),
      line('door', 'Ease the sticking door', 'door_fitting', 45),
    ],
    openQuestions: [],
    explanation: 'Three small jobs in one visit.',
    flexDays: {},
    attemptKey: `test:${jobId}`,
  });
  const { quoteId } = (await scoped((scope) => loadQuoteForJob(scope, jobId)))!;
  await scoped((scope) =>
    judgeInstantPrice(scope, {
      quoteId,
      jobId,
      scopeVersion: 1,
      modelConfident: true,
      note: null,
      lineConfidences: [0.95, 0.95, 0.95],
      openQuestionImpacts: [],
      by: BY,
      attemptKey: `test:${jobId}`,
      now: NOW,
    }),
  );
  expect(await scoped((scope) => approveForPicks(scope, draft.versionId, NOW))).toBe(true);
  expect(
    await deliverApprovedQuote(t.db, business, {
      jobId,
      quoteId,
      versionId: draft.versionId,
      providers,
      publicSiteOrigin: 'https://quotes.example.invalid',
      now: NOW,
    }),
  ).toBe(true);
  return { jobId, quoteId };
}

interface PageRead {
  pageSentences: { dates: string; priority?: string; flexible?: string };
  note: string;
}

/** What read_quote tells the desk of the page on a turn where the customer asked this. */
async function readPage({ jobId, quoteId }: { jobId: string; quoteId: string }, asked: string) {
  const held = (await scoped((scope) => loadCaseFile(scope, business.caseFileId)))!;
  const leadCase: LeadCase = {
    caseId: held.file.id,
    jobId,
    state: 'quoted',
    thread: [{ n: 1, from: 'customer', text: asked, at: NOW.toISOString(), media: [] }],
    channel: 'whatsapp',
    window: { open: true },
    identity: { proven: true },
    workingHours: true,
    brief: { category: null, fields: {}, questions: [] },
    questionsAsked: 0,
    callOffered: false,
    prefersText: false,
    spokeToPerson: false,
    quote: { ref: quoteId, status: 'sent' },
    repliesToday: 0,
    humanHoldsThread: false,
  };
  const config = stateConfigMap().get('quoted')!;
  const ctx = {
    leadCase,
    config,
    ports: leadAgentFor(t.db, business, () => NOW).ports(held.file, leadCase),
    state: { reply: null, slots: [], quotePence: [], quoteLink: null },
    effects: [],
    now: NOW,
  };
  const read = await runLeadTool('read_quote', { quote_ref: null }, config.tools, ctx);
  expect(read.refused).toBeUndefined();
  const send = (text: string) => runLeadTool('send_message', { text, template: null }, config.tools, ctx);
  return { ...(read.result as PageRead), send };
}

it('tells the desk of Priority and Let us pick only while the customer’s page offers them', async () => {
  const handyman = await addTestHandyman(t.db, business, {
    skills: ['plumbing', 'carpentry'],
    days: [0, 1, 2, 3, 4, 5, 6],
    now: NOW,
  });
  await vet(handyman, true);
  const quote = await sentInstantQuote(['plumbing', 'carpentry'], handyman);
  const pageSentences = async () => (await readPage(quote, 'Any sooner?')).pageSentences;

  const first = await pageSentences();
  expect(first.priority).toMatch(/Priority: done within 48 hours/);
  expect(first.flexible).toMatch(/Let us pick, at the lower price/);

  // Each change at its own moment: the standing week's event is keyed by handyman and time.
  for (const [dayOfWeek, at] of [
    [2, new Date(NOW.getTime() + 1000)],
    [3, new Date(NOW.getTime() + 2000)],
  ] as const)
    await scoped((scope) =>
      setStandingDay(
        scope,
        { partyId: handyman, dayOfWeek, startTime: '09:00', endTime: '18:00', isActive: false, by: BY },
        at,
      ),
    );
  const later = await pageSentences();
  // The page still books a day: Thursday, the first one left.
  expect(later.dates).toMatch(/the earliest start is Thu 3 Dec/);
  expect(later.priority).toBeUndefined();
  expect(later.flexible).toMatch(/Let us pick/);

  // Every day a flexible job could be held on, four days to a fortnight out, is taken off.
  for (let day = 4; day <= 14; day++)
    await scoped((scope) =>
      setTypedDay(
        scope,
        {
          partyId: handyman,
          day: new Date(NOW.getTime() + day * 86_400_000).toISOString().slice(0, 10),
          isAvailable: false,
          by: BY,
        },
        new Date(NOW.getTime() + 3000 + day),
      ),
    );
  const last = await pageSentences();
  expect(last.dates).toMatch(/the earliest start is/);
  expect(last.flexible).toBeUndefined();
}, 120_000);

// Exception 12e9e3d0, 9 Dec 2026: the customer's page sold Priority on its only two days, and the desk
// was told the page had no dates online and to have Ben find a day.
it('tells the desk a page whose only days are Priority’s books Priority, with no day for Ben to find', async () => {
  // Gwen keeps no standing week and works Tuesday and Wednesday only: both inside Priority's reach,
  // so Pick a Day offers neither.
  const handyman = await addTestHandyman(t.db, business, {
    skills: ['glazing'],
    days: [],
    now: NOW,
    displayName: 'Gwen Twoday',
  });
  for (const day of ['2026-12-01', '2026-12-02'])
    await scoped((scope) =>
      setTypedDay(
        scope,
        { partyId: handyman, day, isAvailable: true, startTime: '09:00', endTime: '18:00', by: BY },
        NOW,
      ),
    );
  await vet(handyman, true);
  const { pageSentences, note, send } = await readPage(
    await sentInstantQuote(['glazing'], handyman),
    'When can you come? I want to book',
  );

  expect(pageSentences.dates).toBe(
    'Your link has no day to pick just now, but it has Priority: done within 48 hours, at the higher price shown there.',
  );
  // An urgent customer is sent the same words: they are Priority's room (ruling 284).
  expect(pageSentences.priority).toBe(pageSentences.dates);
  expect(note).not.toMatch(/no dates to book online/);
  expect(note).toMatch(
    /want to book, send pageSentences\.dates word for word and name no day for it: they book it on their link, with no day for Ben to find\./,
  );
  expect((await send(pageSentences.dates)).refused).toBeUndefined();
}, 120_000);
