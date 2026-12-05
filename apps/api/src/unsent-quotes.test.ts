/**
 * Quotes left in draft: each one reaches Ben's queue, he sends it or closes it, and nothing goes to
 * the customer unless he sends it. The drafts are held as the retired offer chain left them, on an
 * unassigned card. Invented people only; the providers are fakes; an embedded Postgres; no model.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createFakeProviders, type FakeProviders } from '@handy-os/comms/testing';
import {
  exceptionKey,
  partyActor,
  QUOTE_LINK_PRESSED_SLOTS,
  QUOTE_UNSENT_AFTER_HOURS,
  systemActor,
  type JobCategory,
} from '@handy-os/contracts';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { openException, raiseException } from '@handy-os/desk';
import { addIdentifier, liftOptOut, recordOptOut } from '@handy-os/identity';
import { vetHandyman, watchUnsentQuotes } from '@handy-os/orchestration';
import { addTestHandyman } from '@handy-os/orchestration/testing';
import {
  draftAgentQuote,
  instantPriceOf,
  loadQuoteVersion,
  PICKS_APPROVER,
  retryApprovedQuoteLink,
  reviewOf,
  sendHandyPrice,
} from '@handy-os/quoting';
import { and, eq } from 'drizzle-orm';
import { resolveDeskException } from './actions/exceptions';
import { seedFixtureCustomer } from './quote-fixtures';
import { exceptionsQueue } from './views/desk';

const BY = systemActor('test');
const DRAFTED = new Date('2026-09-17T09:20:00Z');
const NOW = new Date('2026-10-07T10:00:00Z');
const HOUR = 60 * 60_000;
let t: TestDatabase;
let business: SeededBusiness;
let providers: FakeProviders;

beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
  providers = createFakeProviders();
  // Ben has vetted a shelver, so the shelves these drafts price have someone to book.
  const shelver = await addTestHandyman(t.db, business, { skills: ['shelving'], now: DRAFTED });
  await at((scope) =>
    vetHandyman(scope, { partyId: shelver, approved: true, insuredUntil: '2027-10-01', by: BY }, DRAFTED),
  );
}, 120_000);
afterAll(() => t.close());

const at = <T>(work: Parameters<typeof withBusiness<T>>[2]) => withBusiness(t.db, business, work);
const ben = () => ({
  businessId: business.businessId,
  partyId: business.parties.operator,
  roles: ['operator' as const],
});
const delivery = (through = providers) => ({
  providers: through,
  now: () => NOW,
  publicSiteOrigin: 'https://quotes.example.invalid',
});
const decide = (key: string, resolution: 'sent' | 'declined', through?: FakeProviders) =>
  resolveDeskException(t.db, ben(), key, resolution, NOW, undefined, null, delivery(through));
const sentTo = (phone: string) => providers.messaging.sent.filter((message) => message.to === phone);
/** A messaging provider that takes nothing for this number, by either of its channels. */
const providerDownFor = (phone: string) => {
  const down = createFakeProviders();
  down.messaging.failNext('whatsapp', phone, null);
  down.messaging.failNext('sms', phone, null);
  return down;
};

const givePhone = (partyId: string, phone: string) =>
  at((scope) =>
    addIdentifier(scope, {
      partyId,
      address: { kind: 'phone_e164', value: phone },
      source: 'whatsapp',
      provenOn: 'whatsapp',
      at: DRAFTED,
      by: BY,
    }),
  );

const SHELVES: { description: string; category: JobCategory; minutes?: number } = {
  description: 'Put up three shelves',
  category: 'shelving',
};
/** More than a day on site, which is checked before it goes (ruling 159). */
const TWO_DAYS_OF_SHELVES = { ...SHELVES, minutes: 960 };

/** Offered in place of `SHELVES`: the customer keeps one of the two. */
const FLOATING_SHELVES = {
  lineKey: 'line_2',
  insteadOf: 'line_1',
  description: 'Put up three floating shelves',
  category: 'shelving' as const,
  minutes: 150,
  materials: [],
  confidence: 0.9,
  assumptions: [],
};

const draftFor = (
  jobId: string,
  attemptKey: string,
  when: Date,
  work = SHELVES,
  options: (typeof FLOATING_SHELVES)[] = [],
) =>
  draftAgentQuote(
    t.db,
    business,
    {
      jobId,
      pricedForPartyId: null,
      lines: [
        {
          lineKey: 'line_1',
          minutes: 90,
          ...work,
          materials: [],
          confidence: 0.9,
          assumptions: [],
        },
        ...options,
      ],
      openQuestions: [{ question: 'Are the walls brick or plasterboard?', impact: 'medium', field: null }],
      explanation: 'Put up three shelves',
      flexDays: {},
      attemptKey,
    },
    when,
  );

/** A job whose draft was drafted at `when` and never went: it waited on a card for a handyman. */
async function stuckDraft(
  name: string,
  phone: string | null,
  when = DRAFTED,
  work = SHELVES,
  options: (typeof FLOATING_SHELVES)[] = [],
) {
  const customer = await seedFixtureCustomer(t.db, business, name);
  if (phone) await givePhone(customer, phone);
  const jobId = randomUUID();
  const card = (reason: 'nobody_to_offer' | 'offers_ran_out') =>
    at((scope) =>
      raiseException(scope, {
        key: exceptionKey.unassigned(jobId),
        kind: 'unassigned',
        reason,
        jobId,
        context: {},
        by: BY,
        at: when,
      }),
    );
  await at(async (scope) => {
    const objectiveId = randomUUID();
    await scope.tx.insert(schema.objectives).values({
      id: objectiveId,
      businessId: scope.businessId,
      title: 'Put up three shelves',
      requestedByPartyId: customer,
    });
    await appendEvent(scope, {
      type: 'objective.created',
      actor: BY,
      subjectId: objectiveId,
      payload: {},
      idempotencyKey: `unsent:objective:${objectiveId}`,
    });
    await scope.tx.insert(schema.jobs).values({
      id: jobId,
      businessId: scope.businessId,
      objectiveId,
      propertyId: business.propertyId,
      customerPartyId: customer,
      stage: 'quoted',
    });
    await appendEvent(scope, {
      type: 'job.created',
      actor: BY,
      subjectId: jobId,
      payload: { objectiveId, stage: 'quoted' },
      idempotencyKey: `unsent:job:${jobId}`,
      jobId,
    });
  });
  await card('nobody_to_offer');
  const { versionId, quoteId } = await draftFor(jobId, `unsent:${jobId}`, when, work, options);
  await card('offers_ran_out');
  return { jobId, quoteId, versionId, customer };
}

const watch = (now = NOW) => watchUnsentQuotes(t.db, business, { now });

/** The unsent-quote cards Ben's queue shows for a job. */
const cardsFor = async (jobId: string) =>
  (await at((scope) => exceptionsQueue(scope, NOW))).items.flatMap((item) =>
    item.kind === 'held' && item.reason === 'quote_not_sent' && item.job?.jobId === jobId ? [item] : [],
  );

const versionRow = async (versionId: string) => {
  const [row] = await t.admin<{
    status: string;
    approved_by: string | null;
    declined_by: string | null;
    total_pence: number;
  }>(
    `select status, approved_by, declined_by, total_pence from quote_versions
      where business_id = $1 and id = $2`,
    [business.businessId, versionId],
  );
  return row!;
};

describe('a quote left in draft', () => {
  it('reaches Ben’s queue once it has stood two days, and nothing is sent', async () => {
    const old = await stuckDraft('Priya Sample', '+447700900811');
    const young = await stuckDraft(
      'Noor Sample',
      '+447700900812',
      new Date(NOW.getTime() - (QUOTE_UNSENT_AFTER_HOURS - 1) * HOUR),
    );
    await watch();
    expect(await watch()).toEqual({ raised: 0, cleared: 0 });

    const cards = await cardsFor(old.jobId);
    expect(cards).toHaveLength(1);
    const stored = await versionRow(old.versionId);
    expect(cards[0]!.unsentQuote).toMatchObject({
      draftedAt: DRAFTED.toISOString(),
      state: 'ready',
      totalPence: stored.total_pence,
      lines: [{ description: 'Put up three shelves' }],
      openQuestions: ['Are the walls brick or plasterboard?'],
    });
    expect(await cardsFor(young.jobId)).toEqual([]);
    expect(stored.status).toBe('draft');
    expect([...sentTo('+447700900811'), ...sentTo('+447700900812')]).toEqual([]);
  });

  // Review of the either-or change: sending the quote sends the option too, so his card lists it.
  it('lists an either-or option after the lines, named as one with its own price', async () => {
    const job = await stuckDraft('Omar Sample', '+447700900839', DRAFTED, SHELVES, [FLOATING_SHELVES]);
    await watch();
    const [card] = await cardsFor(job.jobId);
    const priced = await t.admin<{ line_key: string; line_pence: number }>(
      `select line_key, labour_pence + materials_pence + adjustment_pence as line_pence from quote_lines
        where business_id = $1 and quote_version_id = $2 order by line_key`,
      [business.businessId, job.versionId],
    );
    expect(priced.map((line) => line.line_key)).toEqual(['line_1', 'line_2']);
    expect(card!.unsentQuote!.lines).toEqual([
      { description: 'Put up three shelves', pence: priced[0]!.line_pence },
      { description: 'Or: Put up three floating shelves', pence: priced[1]!.line_pence },
    ]);
    expect(card!.unsentQuote!.totalPence).toBe((await versionRow(job.versionId)).total_pence);
  });

  it('goes to the customer once when Ben sends it, as a price they can book', async () => {
    const job = await stuckDraft('Tom Example', '+447700900813');
    await watch();
    const [card] = await cardsFor(job.jobId);
    expect(await decide(card!.id, 'sent')).toEqual({ id: card!.id, outcome: 'resolved' });
    // The queued send shares the message's key at the gate.
    await retryApprovedQuoteLink(t.db, business, { ...delivery(), now: NOW, ...job });

    expect(sentTo('+447700900813')).toHaveLength(1);
    expect(sentTo('+447700900813')[0]!.body).toContain('https://quotes.example.invalid/q/');
    expect((await versionRow(job.versionId)).status).toBe('approved');
    expect((await at((scope) => instantPriceOf(scope, job.jobId))).instant).toBe(true);
    expect(await cardsFor(job.jobId)).toEqual([]);
    expect(await at((scope) => openException(scope, exceptionKey.unassigned(job.jobId)))).toBeNull();
    expect(await watch()).toEqual({ raised: 0, cleared: 0 });
  });

  // Ruling 159: Ben checks the price first, then the link goes out. His Send is that check.
  it('goes when Ben sends a big job that was never checked, passed in his name', async () => {
    const phone = '+447700900823';
    const job = await stuckDraft('Femi Sample', phone, DRAFTED, TWO_DAYS_OF_SHELVES);
    await watch();
    const [card] = await cardsFor(job.jobId);
    expect(await decide(card!.id, 'sent')).toEqual({ id: card!.id, outcome: 'resolved' });

    expect(sentTo(phone)).toHaveLength(1);
    const version = (await at((scope) => loadQuoteVersion(scope, job.versionId)))!;
    expect(version).toMatchObject({ status: 'approved', approvedBy: PICKS_APPROVER });
    expect(reviewOf(version.pricing)).toMatchObject({
      reasons: expect.arrayContaining(['two_days']),
      releasedBy: partyActor(business.parties.operator),
    });
    expect(await at((scope) => openException(scope, exceptionKey.quoteReview(job.jobId)))).toBeNull();
    expect(await cardsFor(job.jobId)).toEqual([]);
  });

  // The founder on the price check: it ends by sending or changing the price, never by closing it.
  it('leaves a price held for its check to that card, which cannot close it', async () => {
    const phone = '+447700900822';
    const carded = await stuckDraft('Nia Example', phone, DRAFTED, TWO_DAYS_OF_SHELVES);
    await watch();
    const [unsent] = await cardsFor(carded.jobId);
    const hold = (versionId: string) => at((scope) => sendHandyPrice(scope, versionId, NOW));
    expect(await hold(carded.versionId)).toBe(false);
    expect(await cardsFor(carded.jobId)).toEqual([]);
    await expect(decide(unsent!.id, 'declined')).rejects.toMatchObject({ status: 404 });
    expect(await at((scope) => openException(scope, exceptionKey.quoteReview(carded.jobId)))).toMatchObject({
      reason: 'quote_review',
    });

    const uncarded = await stuckDraft('Rui Fixture', '+447700900824', DRAFTED, TWO_DAYS_OF_SHELVES);
    await hold(uncarded.versionId);
    await watch();
    expect(await cardsFor(uncarded.jobId)).toEqual([]);

    // A pass that read the draft before it was held leaves a card behind: the next pass closes it.
    await at((scope) =>
      raiseException(scope, {
        key: exceptionKey.quoteNotSent(uncarded.versionId),
        kind: 'held',
        reason: 'quote_not_sent',
        jobId: uncarded.jobId,
        context: { unsentQuote: { versionId: uncarded.versionId, draftedAt: DRAFTED.toISOString() } },
        by: BY,
        at: NOW,
      }),
    );
    await watch();
    expect(await cardsFor(uncarded.jobId)).toEqual([]);
    for (const job of [carded, uncarded]) expect((await versionRow(job.versionId)).status).toBe('draft');
    expect([...sentTo(phone), ...sentTo('+447700900824')]).toEqual([]);
  });

  it('is closed on Ben’s word with nothing sent, and does not come back', async () => {
    const job = await stuckDraft('Aisha Fixture', '+447700900814');
    await watch();
    const [card] = await cardsFor(job.jobId);
    expect(await decide(card!.id, 'declined')).toEqual({ id: card!.id, outcome: 'resolved' });
    await watch(new Date(NOW.getTime() + 72 * HOUR));

    expect(await versionRow(job.versionId)).toMatchObject({
      status: 'declined',
      declined_by: `party:${business.parties.operator}`,
    });
    expect(sentTo('+447700900814')).toEqual([]);
    expect(await cardsFor(job.jobId)).toEqual([]);
    expect(await at((scope) => openException(scope, exceptionKey.unassigned(job.jobId)))).toBeNull();
    const [stands] = await at((scope) =>
      scope.tx
        .select({ stage: schema.jobs.stage, closedAt: schema.jobs.closedAt })
        .from(schema.jobs)
        .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, job.jobId))),
    );
    expect(stands).toEqual({ stage: 'quoted', closedAt: null });
  });

  it('cannot be sent once the work has changed, and can still be closed', async () => {
    const job = await stuckDraft('Sam Example', '+447700900815');
    await watch();
    await at(async (scope) => {
      await scope.tx
        .update(schema.jobs)
        .set({ scopeVersion: 2 })
        .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, job.jobId)));
      await appendEvent(scope, {
        type: 'job.enquiry_projected',
        actor: BY,
        subjectId: job.jobId,
        payload: { scopeVersion: 2 },
        idempotencyKey: `unsent:scope:${job.jobId}`,
        jobId: job.jobId,
      });
    });
    const [card] = await cardsFor(job.jobId);
    expect(card!.unsentQuote?.state).toBe('work_changed');
    await expect(decide(card!.id, 'sent')).rejects.toMatchObject({ status: 400 });
    expect((await versionRow(job.versionId)).status).toBe('draft');
    expect(sentTo('+447700900815')).toEqual([]);

    await decide(card!.id, 'declined');
    expect((await versionRow(job.versionId)).status).toBe('declined');
  });

  it('waits for a phone number or email address before it can be sent', async () => {
    const job = await stuckDraft('Lee Sample', null);
    await watch();
    const [card] = await cardsFor(job.jobId);
    expect(card!.unsentQuote?.state).toBe('no_address');
    await expect(decide(card!.id, 'sent')).rejects.toMatchObject({ status: 400 });
    expect((await versionRow(job.versionId)).status).toBe('draft');

    await givePhone(job.customer, '+447700900816');
    await decide(card!.id, 'sent');
    expect(sentTo('+447700900816')).toHaveLength(1);
  });

  // The rule a new price already obeys (the price writer asks `eligibleForJob`): no customer is sent
  // a page nobody can be booked from. Trade, accreditation and area are each proved by
  // `eligibleForJob`'s tests (picks-vetting.test.ts); here the card asks it, while the seeded plumber
  // and the shelver are vetted and neither tiles.
  it('cannot be sent while no vetted handyman does its work, and can once one does', async () => {
    const phone = '+447700900821';
    const job = await stuckDraft('Ola Fixture', phone, DRAFTED, {
      description: 'Tile the bathroom splashback',
      category: 'tiling',
    });
    await watch();
    const [card] = await cardsFor(job.jobId);

    expect(card!.unsentQuote?.state).toBe('nobody_fits');
    await expect(decide(card!.id, 'sent')).rejects.toMatchObject({ status: 400 });
    expect((await versionRow(job.versionId)).status).toBe('draft');
    expect(sentTo(phone)).toEqual([]);

    const tiler = await addTestHandyman(t.db, business, { skills: ['tiling'], now: DRAFTED });
    await at((scope) =>
      vetHandyman(scope, { partyId: tiler, approved: true, insuredUntil: '2027-10-01', by: BY }, DRAFTED),
    );
    expect((await cardsFor(job.jobId))[0]?.unsentQuote?.state).toBe('ready');
    await decide(card!.id, 'sent');
    expect(sentTo(phone)).toHaveLength(1);
  });

  it('stays on Ben’s queue until its link has reached the customer', async () => {
    const phone = '+447700900819';
    const job = await stuckDraft('Jo Example', phone);
    await watch();
    const [card] = await cardsFor(job.jobId);
    await expect(decide(card!.id, 'sent', providerDownFor(phone))).rejects.toMatchObject({
      status: 502,
      code: 'send_failed',
    });
    expect((await cardsFor(job.jobId))[0]?.unsentQuote?.state).toBe('not_gone');
    expect(sentTo(phone)).toEqual([]);

    expect(await decide(card!.id, 'sent')).toEqual({ id: card!.id, outcome: 'resolved' });
    expect(sentTo(phone)).toHaveLength(1);
    expect(await cardsFor(job.jobId)).toEqual([]);
  });

  // Intent: a later Send makes a fresh try once whatever refused the first one is gone.
  it('goes on a later press once what refused it has gone', async () => {
    const phone = '+447700900825';
    const job = await stuckDraft('Ada Example', null);
    const identifierId = await givePhone(job.customer, phone);
    const stop = await at((scope) =>
      recordOptOut(scope, { identifierId, partyId: job.customer, scope: 'all', by: BY }),
    );
    await watch();
    const [card] = await cardsFor(job.jobId);
    // Refused while the customer's stop stands, and still Ben's to send.
    for (let press = 0; press < 2; press++) {
      await expect(decide(card!.id, 'sent')).rejects.toMatchObject({ status: 502, code: 'send_failed' });
      expect((await cardsFor(job.jobId))[0]?.unsentQuote?.state).toBe('not_gone');
    }
    expect(sentTo(phone)).toEqual([]);

    await at((scope) => liftOptOut(scope, { consentId: stop.consentId, by: BY }));
    expect(await decide(card!.id, 'sent')).toEqual({ id: card!.id, outcome: 'resolved' });
    expect(sentTo(phone)).toHaveLength(1);
    expect(sentTo(phone)[0]!.body).toContain('https://quotes.example.invalid/q/');
    expect(await cardsFor(job.jobId)).toEqual([]);
  });

  it('can only be closed once every try to send it has failed', async () => {
    const phone = '+447700900820';
    const job = await stuckDraft('Max Sample', phone);
    await watch();
    const [card] = await cardsFor(job.jobId);
    const down = providerDownFor(phone);
    // One press for each keyed try, then the press that finds none left.
    for (let press = 0; press <= QUOTE_LINK_PRESSED_SLOTS; press++)
      await expect(decide(card!.id, 'sent', down)).rejects.toMatchObject({ status: 502 });
    expect((await cardsFor(job.jobId))[0]?.unsentQuote?.state).toBe('undeliverable');
    await expect(decide(card!.id, 'sent')).rejects.toMatchObject({ status: 400 });
    expect(sentTo(phone)).toEqual([]);

    await decide(card!.id, 'declined');
    expect(await cardsFor(job.jobId)).toEqual([]);
  });

  it('leaves Ben’s queue when a newer draft replaces it', async () => {
    const job = await stuckDraft('Kim Example', '+447700900817');
    await watch();
    const [card] = await cardsFor(job.jobId);
    // The newer draft waits too, so the old card is all that can clear.
    await at((scope) =>
      raiseException(scope, {
        key: exceptionKey.unassigned(job.jobId),
        kind: 'unassigned',
        reason: 'nobody_to_offer',
        jobId: job.jobId,
        context: {},
        by: BY,
        at: NOW,
      }),
    );
    await draftFor(job.jobId, `unsent:again:${job.jobId}`, NOW);
    expect(await watch()).toEqual({ raised: 0, cleared: 1 });
    expect(await at((scope) => openException(scope, card!.id))).toBeNull();
    expect(await cardsFor(job.jobId)).toEqual([]);
  });

  // The captain, 3 Dec 2026: only Handy's AI or Ben prices. A draft left from when a handyman was
  // asked to approve it is Ben's.
  it('is approved in Ben’s name when a handyman holds the job', async () => {
    const job = await stuckDraft('Ana Sample', '+447700900818');
    await at(async (scope) => {
      const id = randomUUID();
      await scope.tx.insert(schema.assignments).values({
        id,
        businessId: scope.businessId,
        jobId: job.jobId,
        contractorPartyId: business.parties.contractor,
        role: 'lead',
      });
      await appendEvent(scope, {
        type: 'assignment.made',
        actor: BY,
        subjectId: id,
        payload: { jobId: job.jobId, contractorPartyId: business.parties.contractor, role: 'lead' },
        jobId: job.jobId,
        idempotencyKey: `unsent:assignment:${id}`,
      });
    });
    await watch();
    const [card] = await cardsFor(job.jobId);
    await decide(card!.id, 'sent');

    // The approval writes a successor that pays whoever holds the job.
    const [standing] = await t.admin<{ id: string }>(
      'select id from quote_versions where business_id = $1 and quote_id = $2 order by version_no desc limit 1',
      [business.businessId, job.quoteId],
    );
    expect(await versionRow(standing!.id)).toMatchObject({
      status: 'approved',
      approved_by: `party:${business.parties.operator}`,
    });
    expect(sentTo('+447700900818')).toHaveLength(1);
  });
});
