/**
 * read_quote tells the lead agent what the customer chose on each line of their quote: unanswered
 * until they answer, then accepted or declined, as the one price writer recorded it
 * (`decideQuoteLines`, `quote_lines.status`). Without it the agent cannot say which jobs are booked.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { runLeadTool, stateConfigMap, type LeadCase, type LeadToolContext } from '@handy-os/agents';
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
import {
  decideQuoteLines,
  deliverApprovedQuote,
  draftAgentQuote,
  loadQuoteForJob,
  loadQuoteVersion,
  recordQuoteOpened,
} from '@handy-os/quoting';
import { setStandingDay } from '@handy-os/scheduling';
import { leadAgentFor } from './lead-agent';

const TEST = systemActor('test');
const now = () => new Date('2026-10-20T10:00:00Z');
let t: TestDatabase;
let business: SeededBusiness;
// One for the file: a fresh fake numbers its deliveries from the start again, and the database refuses
// a delivery id it has already recorded.
const providers = createFakeProviders();
beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
  // His week is confirmed as of the test's day, so the quote's page has days to pick.
  await withBusiness(t.db, business, (scope) =>
    setStandingDay(
      scope,
      {
        partyId: business.parties.contractor,
        dayOfWeek: 1,
        startTime: '09:00',
        endTime: '18:00',
        isActive: true,
        by: TEST,
      },
      now(),
    ),
  );
});
afterAll(() => t.close());

/** A job the handyman holds, with a three-line quote he approved and the customer was sent. */
async function sentQuote(): Promise<{ jobId: string; quoteId: string; versionId: string }> {
  const jobId = await withBusiness(t.db, business, async (scope) => {
    const objectiveId = randomUUID();
    await scope.tx.insert(schema.objectives).values({
      id: objectiveId,
      businessId: scope.businessId,
      title: 'Three small jobs',
      requestedByPartyId: business.parties.customer,
    });
    await appendEvent(scope, {
      type: 'objective.created',
      actor: TEST,
      subjectId: objectiveId,
      payload: {},
      idempotencyKey: `test:objective:${objectiveId}`,
    });
    const id = randomUUID();
    await scope.tx.insert(schema.jobs).values({
      id,
      businessId: scope.businessId,
      objectiveId,
      customerPartyId: business.parties.customer,
      stage: 'scoping',
    });
    await appendEvent(scope, {
      type: 'job.created',
      actor: TEST,
      subjectId: id,
      payload: { objectiveId, stage: 'scoping' },
      idempotencyKey: `test:job:${id}`,
      jobId: id,
    });
    const assignmentId = randomUUID();
    await scope.tx.insert(schema.assignments).values({
      id: assignmentId,
      businessId: scope.businessId,
      jobId: id,
      contractorPartyId: business.parties.contractor,
      role: 'lead',
    });
    await appendEvent(scope, {
      type: 'assignment.made',
      actor: TEST,
      subjectId: assignmentId,
      payload: { jobId: id, contractorPartyId: business.parties.contractor, role: 'lead' },
      idempotencyKey: `test:assignment:${assignmentId}`,
      jobId: id,
    });
    return id;
  });
  const line = (
    lineKey: string,
    description: string,
    category: 'plumbing_minor' | 'shelving' | 'door_fitting',
    minutes: number,
  ) => ({ lineKey, description, category, minutes, materials: [], confidence: 0.8, assumptions: [] });
  const draft = await draftAgentQuote(t.db, business, {
    jobId,
    pricedForPartyId: business.parties.contractor,
    lines: [
      line('tap', 'Fix the tap', 'plumbing_minor', 60),
      // Two hours, so the deposit is not by chance the same figure as a line's own price.
      line('shelves', 'Put up shelves', 'shelving', 120),
      line('door', 'Ease the door', 'door_fitting', 45),
    ],
    openQuestions: [],
    explanation: 'Three small jobs in one visit.',
    flexDays: {},
    attemptKey: `test:${jobId}`,
  });
  const quote = await withBusiness(t.db, business, (scope) => loadQuoteForJob(scope, jobId));
  expect(
    await deliverApprovedQuote(t.db, business, {
      jobId,
      quoteId: quote!.quoteId,
      versionId: draft.versionId,
      providers,
      publicSiteOrigin: 'https://quotes.example.invalid',
      now: now(),
    }),
  ).toBe(true);
  return { jobId, quoteId: quote!.quoteId, versionId: draft.versionId };
}

/** The lead agent's case for that customer, on the quote they were sent, read by the worker at `at`. */
async function quotedCase(jobId: string, quoteId: string, at: Date) {
  const held = await withBusiness(t.db, business, (scope) => loadCaseFile(scope, business.caseFileId));
  if (!held) throw new Error('missing case');
  const c: LeadCase = {
    caseId: held.file.id,
    jobId,
    state: 'quoted',
    thread: [],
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
  const ports = leadAgentFor(t.db, business, () => at).ports(held.file, c);
  const ctx: LeadToolContext = {
    leadCase: c,
    config: stateConfigMap().get('quoted')!,
    ports,
    state: { reply: null, slots: [], quotePence: [], quoteLink: null },
    effects: [],
    now: at,
  };
  return { ports, ctx };
}

const leaveOutDoor = (versionId: string) =>
  withBusiness(t.db, business, (scope) =>
    decideQuoteLines(scope, { versionId, declined: ['door'], by: partyActor(business.parties.customer) }),
  );

it("reads each line's answer: unanswered until the customer chooses, then accepted or declined", async () => {
  const { jobId, quoteId, versionId } = await sentQuote();
  const { ports, ctx } = await quotedCase(jobId, quoteId, now());
  const answers = async () =>
    (await ports.readQuote!(quoteId))!.lines.map((line) => [line.label, line.status]);

  expect(await answers()).toEqual([
    ['Fix the tap', 'unanswered'],
    ['Put up shelves', 'unanswered'],
    ['Ease the door', 'unanswered'],
  ]);

  await leaveOutDoor(versionId);
  expect(await answers()).toEqual([
    ['Fix the tap', 'accepted'],
    ['Put up shelves', 'accepted'],
    ['Ease the door', 'declined'],
  ]);

  // And the tool hands the model the same answers.
  const read = await runLeadTool('read_quote', { quote_ref: null }, ctx.config.tools, ctx);
  expect(read.refused).toBeUndefined();
  expect((read.result as { lines: { label: string; status: string }[] }).lines).toEqual([
    expect.objectContaining({ label: 'Fix the tap', status: 'accepted' }),
    expect.objectContaining({ label: 'Put up shelves', status: 'accepted' }),
    expect.objectContaining({ label: 'Ease the door', status: 'declined' }),
  ]);
  // The version's total and deposit still count the door she left out, so neither is handed over
  // to be said, and no payment sentence is offered.
  expect(read.result).toMatchObject({ totalPence: null, depositPence: null, paymentSentence: null });
  const whole = (await ports.readQuote!(quoteId))!;
  expect(ctx.state.quotePence).not.toContain(whole.totalPence);
  expect(ctx.state.quotePence).not.toContain(whole.depositPence);
});

// The no-day and expired reads return before the left-out one, so they too must blank the figures that
// still count the door (a fault found once a lapsed usual week left the day picker with no day).
it.each([
  ["no day shows because the handyman's usual week was last confirmed over 14 days ago", 'no_days'],
  ['the price hold has lapsed', 'expired'],
] as const)('hands over no total or deposit for a line left out when %s', async (_, mode) => {
  const { jobId, quoteId, versionId } = await sentQuote();
  await leaveOutDoor(versionId);
  const lock =
    mode === 'expired'
      ? await withBusiness(t.db, business, async (scope) =>
          recordQuoteOpened(scope, (await loadQuoteVersion(scope, versionId))!, now()),
        )
      : null;
  const at =
    mode === 'expired'
      ? new Date(lock!.lockedUntil!.getTime() + 1)
      : new Date(now().getTime() + 15 * 24 * 60 * 60_000);
  const { ports, ctx } = await quotedCase(jobId, quoteId, at);

  const read = await runLeadTool('read_quote', { quote_ref: null }, ctx.config.tools, ctx);
  expect(read.refused).toBeUndefined();
  expect(read.result).toMatchObject(
    mode === 'expired' ? { expired: { canRefresh: true } } : { picker: 'no_days' },
  );
  expect(read.result).toMatchObject({ totalPence: null, depositPence: null, paymentSentence: null });
  expect((read.result as { note: string }).note).toMatch(/left out the lines marked declined/);
  const whole = (await ports.readQuote!(quoteId))!;
  expect(ctx.state.quotePence).not.toContain(whole.totalPence);
  expect(ctx.state.quotePence).not.toContain(whole.depositPence);
});
