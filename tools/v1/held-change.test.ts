/**
 * A customer with two open quotes changes the work, and the desk asks which job it is about. Both
 * quotes close. Intent: a customer's change never leaves a quote closed to them with nothing for
 * that job on Ben's list, whether or not the desk agent replies, whoever says which job it is.
 */
import { randomUUID } from 'node:crypto';
import { expect, it, onTestFinished } from 'vitest';
import { CASE_ROUTER_SYSTEM, COMMUNICATION_SYSTEM } from '@handy-os/agents';
import { classifiedSource, FakeModelClient, routerReading } from '@handy-os/agents/testing';
import { createQuotePageRoutes } from '@handy-os/api';
import { seedQuoteFixture } from '@handy-os/api/testing';
import { closeHeldTurn, linkConversationJob, receiveMessage, routeHeldTurn } from '@handy-os/comms';
import { createFakeProviders } from '@handy-os/comms/testing';
import { partyActor, QUOTE_PAGE_ROUTES } from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import { createTestDatabase, seedTestBusinesses } from '@handy-os/db/testing';
import { createCaseFile, loadCaseFile } from '@handy-os/desk';
import { createFakeDocumentStore, createFakePaymentProvider } from '@handy-os/money';
import { assignLead } from '@handy-os/orchestration';
import { addTestHandyman } from '@handy-os/orchestration/testing';
import { approveForPicks, deliverApprovedQuote } from '@handy-os/quoting';
import { watchCustomerWaiting, workDeskQueue } from '@handy-os/worker';
import { exceptionsQueue } from '../../apps/api/src/views/desk';

const CHANGE = 'Actually, two blinds. One is into tiles.';
const HOUR = 60 * 60_000;

interface Story {
  name: string;
  handymanHolds: boolean;
  placedBy: 'Ben' | 'customer' | 'nobody yet';
  /** Whether the first reader, at intake, sees the change; the desk's own reader always does. */
  firstReaderSees: boolean;
  agent: 'replies' | 'stays silent';
  pages: [string, string];
}

it.each<Story>([
  {
    name: 'Ben places it on a job a handyman holds and the agent stays silent',
    handymanHolds: true,
    placedBy: 'Ben',
    firstReaderSees: false,
    agent: 'stays silent',
    pages: ['unavailable', 'open'],
  },
  {
    name: 'the customer says which job and the agent replies',
    handymanHolds: false,
    placedBy: 'customer',
    firstReaderSees: true,
    agent: 'replies',
    pages: ['unavailable', 'unavailable'],
  },
  {
    name: 'the customer says which job and the agent stays silent',
    handymanHolds: false,
    placedBy: 'customer',
    firstReaderSees: true,
    agent: 'stays silent',
    pages: ['unavailable', 'unavailable'],
  },
  {
    name: 'the customer says which of the jobs a handyman holds, and only the desk reads the change',
    handymanHolds: true,
    placedBy: 'customer',
    firstReaderSees: false,
    agent: 'stays silent',
    pages: ['unavailable', 'unavailable'],
  },
  {
    name: 'the customer has not yet said which job',
    handymanHolds: false,
    placedBy: 'nobody yet',
    firstReaderSees: true,
    agent: 'stays silent',
    pages: ['unavailable', 'unavailable'],
  },
])(
  'puts every quote a change closes on the list Ben reads: $name',
  async (story) => {
    const t = await createTestDatabase();
    onTestFinished(() => t.close());
    const business = (await seedTestBusinesses(t.db)).first;
    // Holds are timed by the database's clock, so the story runs on the real one.
    const start = new Date(Date.now() - 60_000);
    let clock = start.getTime();
    const now = () => new Date(clock);
    const by = partyActor(business.parties.operator);
    const providers = createFakeProviders();
    const handyman = await addTestHandyman(t.db, business, {
      skills: ['plumbing_minor', 'shelving'],
      now: start,
    });
    const quote = async () => {
      const seeded = await seedQuoteFixture(t.db, business, { handyman, lead: false });
      await withBusiness(t.db, business, async (scope) => {
        expect(await approveForPicks(scope, seeded.versionId, start)).toBe(true);
        if (story.handymanHolds)
          await assignLead(scope, { jobId: seeded.jobId, contractorPartyId: handyman, by }, start);
      });
      expect(
        await deliverApprovedQuote(t.db, business, {
          ...seeded,
          providers,
          publicSiteOrigin: 'https://quotes.example.invalid',
          now: start,
        }),
      ).toBe(true);
      await withBusiness(t.db, business, async (scope) => {
        const file = structuredClone((await loadCaseFile(scope, business.caseFileId))!.file);
        file.id = randomUUID();
        file.stage = 'quoted';
        file.job.quoteRef = seeded.quoteId;
        for (const turn of file.turns) turn.handledBy = 'earlier-run';
        await createCaseFile(scope, {
          file,
          conversationId: business.conversationId,
          jobId: seeded.jobId,
          partyId: business.parties.customer,
          by,
        });
        await linkConversationJob(scope, {
          conversationId: business.conversationId,
          jobId: seeded.jobId,
          by,
        });
      });
      return seeded;
    };
    const quotes = [await quote(), await quote()] as const;
    const changed = quotes[0];
    let placed = false;
    const client = new FakeModelClient({
      router: (call) => {
        if (call.system === COMMUNICATION_SYSTEM)
          return {
            communication: { kind: 'none', confidence: 1 },
            scopeAmendment: story.firstReaderSees && !!classifiedSource(call)?.includes('two blinds'),
          };
        if (call.system === CASE_ROUTER_SYSTEM)
          return {
            intent: 'quote_followup',
            case_id: placed ? `case:${changed.jobId}` : null,
            urgency: 'none',
            confidence: 1,
            entities: { job: null, location: null, when: null },
          };
        return routerReading({
          intent: 'after_quote',
          proposedStage: 'quoted',
          scopeAmendment: { words: CHANGE },
        });
      },
      specialist: () => ({ statements: [], fields: [], flags: [], counts: [], terms: [] }),
      lead: ({ messages }) =>
        story.agent === 'replies' && messages?.at(-1)?.role !== 'tool_results'
          ? {
              tools: [
                { name: 'send_message', input: { text: 'Shall we update your quote?', template: null } },
              ],
            }
          : {
              final: {
                rationale: 'scripted',
                outcome: story.agent === 'replies' ? 'replied' : 'silent',
                declined: false,
              },
            },
    });
    const writes = async (body: string) => {
      const turn = await receiveMessage(
        t.db,
        business,
        {
          channel: 'whatsapp',
          from: business.customerPhone,
          to: business.businessPhone,
          body,
          providerMessageId: randomUUID(),
        },
        { now },
      );
      if (turn.outcome !== 'recorded') throw new Error(turn.outcome);
      clock += 1000;
      return turn.turnId;
    };
    const desk = () =>
      workDeskQueue(t.db, business, {
        providers,
        now,
        quietMs: 0,
        desk: { client },
        caseRouter: true,
        leadAgent: true,
      });
    const bensList = () =>
      withBusiness(t.db, business, async (scope) => (await exceptionsQueue(scope, now())).items);
    const routes = createQuotePageRoutes({
      db: t.db,
      payments: createFakePaymentProvider({ now }),
      documents: createFakeDocumentStore(),
      paymentWebhookSecretFor: () => 'synthetic-secret',
      publicBaseUrl: 'https://api.example.invalid',
      webBaseUrl: 'https://web.example.invalid',
      now,
    });
    const pages = () =>
      Promise.all(
        quotes.map(async ({ token }) => {
          const url = `https://api.example.invalid${QUOTE_PAGE_ROUTES.view.replace(':token', token)}`;
          return ((await (await routes(new Request(url))).json()) as { state: string }).state;
        }),
      );

    // A job nobody holds has its own card already; only what the change adds says Ben was told of it.
    const before = new Set((await bensList()).map((item) => item.id));
    expect(await pages()).toEqual(['open', 'open']);
    const turnId = await writes(CHANGE);
    await desk();
    placed = true;
    clock = Date.now();
    if (story.placedBy === 'Ben') {
      expect(
        await withBusiness(t.db, business, (scope) =>
          routeHeldTurn(scope, { turnId, jobId: changed.jobId, by }),
        ),
      ).toBe('routed');
      clock = Date.now() + 1000;
      await desk();
    }
    if (story.placedBy === 'customer') {
      await writes('The first one.');
      await desk();
    }
    clock += HOUR;
    await watchCustomerWaiting(t.db, business, { now: now() });

    expect(await pages()).toEqual(story.pages);
    const told = (await bensList()).filter((item) => !before.has(item.id));
    const toldJobs = new Set(told.map((item) => item.job?.jobId));
    for (const [index, { jobId }] of quotes.entries())
      if (story.pages[index] !== 'open') expect(toldJobs).toContain(jobId);

    // What Ben was told of is his to end: placed already, his note reopens the quote.
    if (story.placedBy === 'Ben') {
      expect(
        await withBusiness(t.db, business, (scope) =>
          closeHeldTurn(scope, { turnId, by, note: 'Agreed the second blind with the customer.' }),
        ),
      ).toBe('done');
      expect(await pages()).toEqual(['open', 'open']);
      expect((await bensList()).filter((item) => !before.has(item.id))).toEqual([]);
    }
  },
  120_000,
);
