/**
 * Intent: the captain's ask of 6 Dec 2026 to give customers an earlier fault left without a quote
 * (Dee, 22 Nov, a vulnerable customer; Markos, 18 Nov) a way to restart their quote draft, then to
 * prepare a quote or a reply for each, with nothing sent until a person's click. One invented
 * customer on an Ofcom drama number, scripted models, fake providers: no network and no spend.
 */
import { randomUUID } from 'node:crypto';
import { FakeModelClient, type QuoteAgentOutput } from '@handy-os/agents';
import { ensureConversation, sendProposedReply } from '@handy-os/comms';
import { createFakeProviders } from '@handy-os/comms/testing';
import { partyActor, systemActor } from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { createCaseFile, listOpenExceptions, loadCaseFile } from '@handy-os/desk';
import { openConversation } from '@handy-os/desk/testing';
import { watchUnsentQuotes } from '@handy-os/orchestration';
import { addTestHandyman, addTestJob, milesNorth } from '@handy-os/orchestration/testing';
import { liftOptOut, optOutsOfParty } from '@handy-os/identity';
import { loadQuoteForJob, loadQuoteVersion, releaseHeldPrice } from '@handy-os/quoting';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { restartQuoteDraft, restartReplyWords } from './restart-quote';

let t: TestDatabase;
let business: SeededBusiness;
const NOW = new Date('2026-12-06T10:00:00Z');
beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
  await addTestHandyman(t.db, business, { skills: ['restart'], radiusMiles: 15, now: NOW });
}, 120_000);
afterAll(() => t.close());

const MESSAGE = 'Hi, my back door has dropped and catches at the bottom. Could you look at it? NG9 1AA';
const INTAKE = {
  lines: [
    {
      title: 'Rehang the back door',
      category: 'door_fitting',
      qty: 1,
      detail: 'It has dropped and catches at the bottom',
      assumptions: [],
      notIncluded: [],
    },
  ],
  missing: [],
};
const DRAFT: QuoteAgentOutput = {
  lines: [
    {
      line_key: 'line_1',
      description: 'Rehang the back door so it closes freely',
      hours: 1.5,
      category: 'door_fitting',
      materials: [],
      confidence: 0.9,
      assumptions: [],
      not_included: [],
      scope_steps: ['Take the door off', 'Reset the hinges', 'Check it closes'],
    },
  ],
  open_questions: [],
  no_catalogue_match: [],
  explanation: 'The back door is rehung so it closes freely.',
  headline: 'Back door rehung',
  job_top_line: 'Back door rehung',
};

const model = (intake: unknown = INTAKE, draft: unknown = DRAFT) =>
  new FakeModelClient({
    specialist: ({ user }) => (user.includes('Thread, oldest first') ? intake : draft),
  });

/** A job whose customer wrote weeks ago and was never quoted: the conversation holds their message and nothing else. */
async function stalledJob() {
  const customerPartyId = business.parties.customer;
  const jobId = await addTestJob(t.db, business, {
    customerPartyId,
    postcode: 'NG9 1AA',
    skills: ['restart'],
    location: milesNorth(2),
    priced: false,
  });
  await withBusiness(t.db, business, async (scope) => {
    const by = systemActor('test');
    const { conversationId } = await ensureConversation(scope, customerPartyId, by);
    const { file } = openConversation(
      { personId: customerPartyId, text: MESSAGE, at: '2026-11-22T09:00:00Z' },
      {
        now: () => new Date('2026-11-22T09:00:00Z'),
        newId: () => randomUUID(),
      },
    );
    await createCaseFile(scope, { file, conversationId, partyId: customerPartyId, jobId, by });
  });
  return jobId;
}

const restart = (jobId: string, client: FakeModelClient) =>
  restartQuoteDraft(t.db, business, { jobId }, { client, vroom: null, now: () => NOW });

const queued = async (jobId: string) =>
  (
    await t.admin<{ type: string }>(
      "select type from queue.jobs where business_id = $1 and payload->>'jobId' = $2 and type = 'quote.send_link'",
      [business.businessId, jobId],
    )
  ).length;

it('restarts a quote draft and holds it for a person: the customer is sent nothing until Send', async () => {
  const jobId = await stalledJob();
  const result = await restart(jobId, model());
  if (result.outcome !== 'quote_held')
    throw new Error(`expected a held quote, got ${JSON.stringify(result)}`);

  const version = await withBusiness(t.db, business, (scope) => loadQuoteVersion(scope, result.versionId));
  expect(version).toMatchObject({ status: 'draft' });
  expect((version!.pricing as { review?: { reasons: string[] } }).review?.reasons).toEqual(['restarted']);
  const cards = await withBusiness(t.db, business, (scope) => listOpenExceptions(scope));
  expect(
    cards.filter((card) => card.jobId === jobId).map((card) => card.kind === 'held' && card.reason),
  ).toContain('quote_review');
  expect(await queued(jobId)).toBe(0);

  await releaseHeldPrice(
    t.db,
    business,
    { versionId: result.versionId, byPartyId: business.parties.operator },
    NOW,
  );
  expect(await queued(jobId)).toBe(1);
  const sent = await withBusiness(t.db, business, (scope) => loadQuoteForJob(scope, jobId));
  expect(sent?.current).toMatchObject({ id: result.versionId, status: 'approved' });
});

it('keeps a restarted draft held, and its card open, through the quote watch, until Ben sends it', async () => {
  const jobId = await stalledJob();
  const result = await restart(jobId, model());
  if (result.outcome !== 'quote_held')
    throw new Error(`expected a held quote, got ${JSON.stringify(result)}`);
  const reviewCards = () =>
    withBusiness(t.db, business, async (scope) =>
      (await listOpenExceptions(scope)).filter(
        (card) => card.jobId === jobId && card.kind === 'held' && card.reason === 'quote_review',
      ),
    );
  expect(await reviewCards()).toHaveLength(1);

  // Past the ten-minute draft grace, so the sweep reads this draft as standing.
  const later = new Date(NOW.getTime() + 30 * 60_000);
  await watchUnsentQuotes(t.db, business, { now: later });

  expect(await reviewCards()).toHaveLength(1);
  const version = await withBusiness(t.db, business, (scope) => loadQuoteVersion(scope, result.versionId));
  expect(version).toMatchObject({ status: 'draft' });
  expect(await queued(jobId)).toBe(0);

  await releaseHeldPrice(
    t.db,
    business,
    { versionId: result.versionId, byPartyId: business.parties.operator },
    later,
  );
  expect(await queued(jobId)).toBe(1);
});

it('prepares the apology as a held message when there is no work to quote, and sends it only on approval', async () => {
  const jobId = await stalledJob();
  // The seeded customer once opted out of marketing: the apology is marketing copy, so none is prepared.
  expect(await restart(jobId, model({ lines: [], missing: [] }))).toEqual({
    outcome: 'skipped',
    reason: 'opted_out',
  });
  await withBusiness(t.db, business, async (scope) => {
    for (const stop of await optOutsOfParty(scope, business.parties.customer))
      await liftOptOut(scope, { consentId: stop.consentId, by: systemActor('test') });
  });
  const result = await restart(jobId, model({ lines: [], missing: [] }));
  if (result.outcome !== 'reply_proposed') throw new Error(`expected a reply, got ${JSON.stringify(result)}`);
  expect(result.why).toBe('no_draft');

  const words = restartReplyWords('Sam Drama');
  expect(words).toBe(
    'Hi Sam, you messaged us about a job a while back and never heard anything back. Sorry about that. Still need it doing? Reply here and we will sort you a fixed price. Reply STOP to opt out.',
  );
  const row = await withBusiness(t.db, business, async (scope) =>
    (await listOpenExceptions(scope)).find(
      (card) => card.kind === 'held' && card.context.recovery?.itemId === result.itemId,
    ),
  );
  if (!row || row.kind !== 'held') throw new Error('the held message did not reach the queue');

  const providers = createFakeProviders();
  expect(providers.messaging.sent).toHaveLength(0);
  const outcome = await sendProposedReply(
    t.db,
    business,
    { row, by: partyActor(business.parties.operator), note: 'Send it', at: NOW },
    { providers, now: () => NOW },
  );
  expect(outcome).toMatchObject({ outcome: 'sent' });
  expect(providers.messaging.sent).toHaveLength(1);
  expect(providers.messaging.sent[0]!.body).toMatch(/^Hi .+, you messaged us about a job a while back/);
  const stored = await withBusiness(
    t.db,
    business,
    async (scope) => (await loadCaseFile(scope, row.context.recovery!.caseFileId!))?.file,
  );
  expect(stored!.held.some((item) => item.id === result.itemId)).toBe(false);
});

it('does not restart twice, nor a job that has a quote, nor one nobody wrote to us about', async () => {
  const jobId = await stalledJob();
  const first = await restart(jobId, model({ lines: [], missing: [] }));
  expect(first.outcome).toBe('reply_proposed');
  expect(await restart(jobId, model())).toEqual({ outcome: 'skipped', reason: 'already_restarted' });

  const quoted = await stalledJob();
  const held = await restart(quoted, model());
  expect(held.outcome).toBe('quote_held');
  expect(await restart(quoted, model())).toEqual({ outcome: 'skipped', reason: 'has_quote' });

  const none = await addTestJob(t.db, business, {
    customerPartyId: business.parties.customer,
    postcode: 'NG9 1AA',
    skills: ['restart'],
    location: milesNorth(2),
    priced: false,
  });
  expect(await restart(none, model())).toEqual({ outcome: 'skipped', reason: 'no_conversation' });
});
