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
}, 120_000);
afterAll(() => t.close());

const scoped = <T>(run: Parameters<typeof withBusiness<T>>[2]) => withBusiness(t.db, business, run);
const vet = (partyId: string, approved: boolean) =>
  scoped((scope) => vetHandyman(scope, { partyId, approved, insuredUntil: '2027-11-01', by: BY }, NOW));

it('tells the desk of Priority and Let us pick only while the customer’s page offers them', async () => {
  await vet(business.parties.contractor, false);
  const handyman = await addTestHandyman(t.db, business, {
    skills: ['plumbing', 'carpentry'],
    days: [0, 1, 2, 3, 4, 5, 6],
    now: NOW,
  });
  await vet(handyman, true);
  const jobId = await addTestJob(t.db, business, {
    customerPartyId: business.parties.customer,
    skills: ['plumbing', 'carpentry'],
    location: TEST_CENTRE,
  });
  const draft = await draftAgentQuote(t.db, business, {
    jobId,
    pricedForPartyId: handyman,
    // The shared quote fixture's three jobs: a much smaller price cannot take 15% off labour and
    // still clear the minimum profit, so its page would rightly hide Let us pick.
    lines: [
      {
        lineKey: 'tap',
        description: 'Fix the tap',
        category: 'plumbing_minor',
        minutes: 60,
        materials: [],
        confidence: 0.95,
        assumptions: [],
      },
      {
        lineKey: 'shelves',
        description: 'Put up three shelves',
        category: 'shelving',
        minutes: 90,
        materials: [],
        confidence: 0.95,
        assumptions: [],
      },
      {
        lineKey: 'door',
        description: 'Ease the sticking door',
        category: 'door_fitting',
        minutes: 45,
        materials: [],
        confidence: 0.95,
        assumptions: [],
      },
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
      providers: createFakeProviders(),
      publicSiteOrigin: 'https://quotes.example.invalid',
      now: NOW,
    }),
  ).toBe(true);

  /** The page's sentences as the desk reads them on a turn. */
  async function pageSentences() {
    const held = (await scoped((scope) => loadCaseFile(scope, business.caseFileId)))!;
    const leadCase: LeadCase = {
      caseId: held.file.id,
      jobId,
      state: 'quoted',
      thread: [{ n: 1, from: 'customer', text: 'Any sooner?', at: NOW.toISOString(), media: [] }],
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
    const read = await runLeadTool('read_quote', { quote_ref: null }, config.tools, {
      leadCase,
      config,
      ports: leadAgentFor(t.db, business, () => NOW).ports(held.file, leadCase),
      state: { reply: null, slots: [], quotePence: [], quoteLink: null },
      effects: [],
      now: NOW,
    });
    expect(read.refused).toBeUndefined();
    return (read.result as { pageSentences: { dates: string; priority?: string; flexible?: string } })
      .pageSentences;
  }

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
