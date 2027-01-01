/**
 * The wait before a price Handy approved itself goes (the captain, 1 Jan 2027: a quote sent the moment
 * it is priced reads as a machine's; amended quotes wait too, and a version replaced while its send
 * waits is dropped so only the newest goes). Desk rulebook Q15.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createFakeProviders } from '@handy-os/comms/testing';
import { systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { deliverQuoteNow, quoteLinkWasSent, retryApprovedQuoteLink } from './deliver-quote';
import { draftAgentQuote, PICKS_APPROVER, type AgentDraftInput } from './price-writer';
import { DEFAULT_QUOTE_SEND_WAIT, setQuotingSetting } from './quote-agent-settings';
import { loadQuoteVersion } from './quotes';
import { addSeedHandymanTrades } from './testing';

const TEST = systemActor('test');
const ORIGIN = 'https://quotes.example.invalid';
const MINUTE = 60_000;
let t: TestDatabase;
let business: SeededBusiness;

beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).second;
  await addSeedHandymanTrades(t.db, business, ['carpentry']);
  // The seed sends at once: back to the wait a business that never set one has.
  await withBusiness(t.db, business, (scope) =>
    setQuotingSetting(scope, 'quoting.send_wait', DEFAULT_QUOTE_SEND_WAIT, TEST),
  );
}, 120_000);
afterAll(() => t.close());

async function newJob(): Promise<string> {
  return withBusiness(t.db, business, async (scope) => {
    const objectiveId = randomUUID();
    await scope.tx.insert(schema.objectives).values({
      id: objectiveId,
      businessId: scope.businessId,
      title: 'Dripping tap and shelves',
      requestedByPartyId: business.parties.customer,
    });
    await appendEvent(scope, {
      type: 'objective.created',
      actor: TEST,
      subjectId: objectiveId,
      payload: {},
      idempotencyKey: `test:objective:${objectiveId}`,
    });
    const jobId = randomUUID();
    await scope.tx.insert(schema.jobs).values({
      id: jobId,
      businessId: scope.businessId,
      objectiveId,
      customerPartyId: business.parties.customer,
      stage: 'scoping',
    });
    await appendEvent(scope, {
      type: 'job.created',
      actor: TEST,
      subjectId: jobId,
      payload: { objectiveId, stage: 'scoping' },
      idempotencyKey: `test:job:${jobId}`,
      jobId,
    });
    return jobId;
  });
}

const draftInput = (jobId: string, tapMinutes = 90): AgentDraftInput => ({
  jobId,
  pricedForPartyId: null,
  lines: [
    {
      lineKey: 'line-1',
      description: 'Replace kitchen tap cartridge',
      category: 'plumbing_minor',
      minutes: tapMinutes,
      materials: [{ ref: 'sku:MAT-TAP-CART-35', quantity: 1 }],
      confidence: 0.9,
      assumptions: ['The isolation valve works'],
    },
    {
      lineKey: 'line-2',
      description: 'Put up three shelves',
      category: 'carpentry',
      minutes: 120,
      materials: [],
      confidence: 0.9,
      assumptions: ['Brackets supplied by the customer'],
    },
  ],
  openQuestions: [],
  explanation: 'We will replace the worn cartridge and put up your shelves.',
  flexDays: {},
  attemptKey: `test:${jobId}:${randomUUID()}`,
  scopeConfident: true,
  scopeNote: 'A standard cartridge swap and three shelves on brick.',
});

/** Handy's price for the job, approved by the system at `at`. */
async function handyPrice(jobId: string, at: Date, input = draftInput(jobId)) {
  const drafted = await draftAgentQuote(t.db, business, input, at);
  const version = (await withBusiness(t.db, business, (scope) =>
    loadQuoteVersion(scope, drafted.versionId),
  ))!;
  expect(version).toMatchObject({ status: 'approved', approvedBy: PICKS_APPROVER });
  return { jobId, quoteId: version.quoteId, versionId: version.id };
}

/** When the send queued for the end of the version's wait runs. */
async function waitEndsAt(versionId: string): Promise<Date> {
  const rows = await t.admin<{ run_at: Date }>(
    `select run_at from queue.jobs where business_id = $1 and dedupe_key like $2`,
    [business.businessId, `quote.send_link:${versionId}:wait:%`],
  );
  expect(rows).toHaveLength(1);
  return new Date(rows[0]!.run_at);
}

const linkSent = (versionId: string) =>
  withBusiness(t.db, business, (scope) => quoteLinkWasSent(scope, versionId));

describe('Handy’s price waits a few minutes before it goes', () => {
  it('holds the link 3 to 8 minutes after approval, through a later turn, then sends it once', async () => {
    const approvedAt = new Date();
    const quote = await handyPrice(await newJob(), approvedAt);
    const providers = createFakeProviders('send-wait-');
    const send = { ...quote, providers, publicSiteOrigin: ORIGIN };

    // The turn that made the price sends nothing of it.
    expect(await deliverQuoteNow(t.db, business, { ...send, now: approvedAt })).toMatchObject({
      outcome: 'waiting',
      sent: null,
    });
    const endsAt = await waitEndsAt(quote.versionId);
    expect(endsAt.getTime()).toBeGreaterThanOrEqual(approvedAt.getTime() + 3 * MINUTE);
    expect(endsAt.getTime()).toBeLessThanOrEqual(approvedAt.getTime() + 8 * MINUTE);

    // A turn answering the customer meanwhile, and the two-minute backstop, leave it waiting.
    const answered = await deliverQuoteNow(t.db, business, {
      ...send,
      now: new Date(approvedAt.getTime() + MINUTE),
      answer: 'Yes, the shelves come with brackets.',
    });
    expect(answered).toMatchObject({ outcome: 'waiting', sent: null });
    expect(
      await retryApprovedQuoteLink(t.db, business, {
        ...send,
        now: new Date(approvedAt.getTime() + 2 * MINUTE),
      }),
    ).toBe('waiting');
    expect(providers.messaging.sent).toEqual([]);
    expect(await linkSent(quote.versionId)).toBe(false);
    // Asked again, the wait still ends when it did: one send is queued for it.
    expect((await waitEndsAt(quote.versionId)).getTime()).toBe(endsAt.getTime());

    expect(await retryApprovedQuoteLink(t.db, business, { ...send, now: endsAt })).toBe('sent');
    expect(providers.messaging.sent).toHaveLength(1);
    expect(providers.messaging.sent[0]).toMatchObject({
      body: expect.stringContaining(`${ORIGIN}/q/`),
    });
    expect(await linkSent(quote.versionId)).toBe(true);
  });

  it('sends only the newest version when a re-price replaces one still waiting', async () => {
    const approvedAt = new Date();
    const jobId = await newJob();
    const first = await handyPrice(jobId, approvedAt);
    const providers = createFakeProviders('send-wait-repriced-');
    const send = (quote: typeof first, now: Date) =>
      ({ ...quote, providers, publicSiteOrigin: ORIGIN, now }) as const;
    expect((await deliverQuoteNow(t.db, business, send(first, approvedAt))).outcome).toBe('waiting');
    const firstEnds = await waitEndsAt(first.versionId);

    // The customer changes the work a minute later and the desk prices it again.
    const repricedAt = new Date(approvedAt.getTime() + MINUTE);
    const input = draftInput(jobId, 150);
    const second = await handyPrice(jobId, repricedAt, {
      ...input,
      attemptKey: `${jobId}:redraft:${first.versionId}`,
      sourceVersionId: first.versionId,
      keepIfUnchanged: true,
    });
    expect(second.versionId).not.toBe(first.versionId);
    expect((await deliverQuoteNow(t.db, business, send(second, repricedAt))).outcome).toBe('waiting');
    const secondEnds = await waitEndsAt(second.versionId);
    // The re-price waits its own time, from its own approval.
    expect(secondEnds.getTime()).toBeGreaterThanOrEqual(repricedAt.getTime() + 3 * MINUTE);
    expect(secondEnds.getTime()).toBeLessThanOrEqual(repricedAt.getTime() + 8 * MINUTE);

    expect(await retryApprovedQuoteLink(t.db, business, send(first, firstEnds))).toBe('not_sendable');
    expect(providers.messaging.sent).toEqual([]);
    expect(await retryApprovedQuoteLink(t.db, business, send(second, secondEnds))).toBe('sent');
    expect(providers.messaging.sent).toHaveLength(1);
    expect(await linkSent(second.versionId)).toBe(true);
    expect(await linkSent(first.versionId)).toBe(false);
  });
});
