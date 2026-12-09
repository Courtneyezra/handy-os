/**
 * The customer's link, the price lock and the reissue, over two seeded businesses: the lock runs
 * from the first open, a lapsed quote is reissued once at five per cent and renewed once, and
 * nothing is reissued that has not lapsed.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { agentActor, exceptionKey, partyActor, systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import {
  openException,
  hasPendingQuoteInput,
  raiseOutsideGuardrails,
  recordAgentDecision,
} from '@handy-os/desk';
import { receiveMessage, holdForWhichJob } from '@handy-os/comms';
import {
  createTestDatabase,
  failure,
  seedTestBusinesses,
  type SeededBusiness,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { and, eq } from 'drizzle-orm';
import { DEFAULT_COST_ASSUMPTIONS, setCostAssumptions } from './economics';
import type { IntakeLine } from './estimator';
import { unsentApprovedVersion } from './deliver-quote';
import { approveOrEditQuote, reissueQuote, reviewQuoteScope } from './price-writer';
import {
  businessOfQuoteLinkToken,
  createQuoteLink,
  findQuoteLink,
  loadPriceLock,
  newQuoteLinkToken,
  recordQuoteOpened,
} from './quote-links';
import { loadQuoteForJob, loadQuoteVersion, onSiteMinutes } from './quotes';
import { draftQuoteFromIntake } from './route';
import { createFakeModel, createFakeRunner } from './testing';

const TEST = systemActor('test');
const DESK = agentActor('desk');
let t: TestDatabase;
let seeded: SeededBusinesses;
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
});
afterAll(() => t.close());

const OPENED = new Date('2026-10-06T10:00:00Z');
const hoursOn = (hours: number, from: Date = OPENED) => new Date(from.getTime() + hours * 3_600_000);

const intake: IntakeLine[] = [
  { lineId: 'line_1', title: 'Fix the dripping kitchen tap', category: 'plumbing_minor' },
  { lineId: 'line_2', title: 'Put up three shelves', category: 'shelving' },
];

/** A job whose quote the seeded handyman has approved as the engine drafted it: £204, £11 of it materials. */
async function approvedQuote(business: SeededBusiness = seeded.first) {
  const jobId = await withBusiness(t.db, business, async (scope) => {
    const id = randomUUID();
    await scope.tx.insert(schema.jobs).values({
      id,
      businessId: scope.businessId,
      objectiveId: business.objectiveId,
      customerPartyId: business.parties.customer,
      stage: 'quoted',
    });
    await appendEvent(scope, {
      type: 'job.created',
      actor: TEST,
      subjectId: id,
      payload: { objectiveId: business.objectiveId, stage: 'quoted' },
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
  const drafted = await draftQuoteFromIntake(
    t.db,
    business,
    { jobId, intakeLines: intake },
    {
      llm: createFakeModel({ priceFor: (id) => (id === 'line_1' ? 9_000 : 12_000) }),
      runner: createFakeRunner(async (call) => {
        await call('submit_build', {
          lines: [
            {
              lineIndex: 0,
              time: { minutes: 60, confidence: 'high' },
              materials: [{ skuCode: 'MAT-TAP-CART-35', quantity: 1 }],
            },
            { lineIndex: 1, time: { minutes: 90, confidence: 'medium' } },
          ],
        });
      }),
      retryDelayMs: 0,
    },
  );
  return { jobId, quoteId: drafted.quoteId, versionId: drafted.versionId };
}

const version = (versionId: string, business: SeededBusiness = seeded.first) =>
  withBusiness(t.db, business, async (scope) => {
    const view = await loadQuoteVersion(scope, versionId);
    if (!view) throw new Error(`no version ${versionId}`);
    return view;
  });
const open = (versionId: string, now: Date) =>
  withBusiness(t.db, seeded.first, async (scope) => {
    const view = await loadQuoteVersion(scope, versionId);
    return recordQuoteOpened(scope, view!, now);
  });
const lock = (versionId: string, now: Date) =>
  withBusiness(t.db, seeded.first, (scope) => loadPriceLock(scope, versionId, now));

describe('a quote’s link', () => {
  it('carries its business and a part nobody can guess, and anything else is not a token', () => {
    const token = newQuoteLinkToken(seeded.first.businessId);
    expect(token).toMatch(/^[A-Za-z0-9_-]{38}$/);
    expect(businessOfQuoteLinkToken(token)).toBe(seeded.first.businessId);
    expect(newQuoteLinkToken(seeded.first.businessId)).not.toBe(token);
    for (const not of ['', 'short', `${token}x`, token.replace(/.$/, '!'), null, 42])
      expect(businessOfQuoteLinkToken(not)).toBeNull();
  });

  it('is one per quote, and opens only in the business that issued it', async () => {
    const { quoteId, jobId } = await approvedQuote();
    const make = () =>
      withBusiness(t.db, seeded.first, (scope) => createQuoteLink(scope, { quoteId, by: TEST }));
    const link = await make();
    expect(link).toMatchObject({ quoteId, jobId, created: true });
    expect(await make()).toMatchObject({ linkId: link.linkId, token: link.token, created: false });

    const find = (business: SeededBusiness, token: string) =>
      withBusiness(t.db, business, (scope) => findQuoteLink(scope, token));
    expect(await find(seeded.first, link.token)).toMatchObject({ linkId: link.linkId, quoteId, jobId });
    expect(await find(seeded.second, link.token)).toBeNull();
    // A token of the right shape that was never issued, and one with another quote's secret.
    expect(await find(seeded.first, newQuoteLinkToken(seeded.first.businessId))).toBeNull();
    expect(
      await failure(
        withBusiness(t.db, seeded.second, (scope) => createQuoteLink(scope, { quoteId, by: TEST })),
      ),
    ).toMatch(/QuoteNotFoundError/);
  });
});

describe('the price lock', () => {
  it('starts when the customer first opens the version, and not before', async () => {
    const { versionId } = await approvedQuote();
    // Unopened, it never lapses, however long it waits.
    expect(await lock(versionId, hoursOn(24 * 365))).toEqual({
      state: 'unopened',
      openedAt: null,
      lockedUntil: null,
    });

    // £204 is under £250: two days from the first open.
    expect(await open(versionId, OPENED)).toEqual({
      state: 'live',
      openedAt: OPENED,
      lockedUntil: hoursOn(48),
    });
    // Opening it again does not move the clock.
    expect(await open(versionId, hoursOn(30))).toMatchObject({ state: 'live', lockedUntil: hoursOn(48) });
    expect(await lock(versionId, hoursOn(48))).toMatchObject({ state: 'lapsed', lockedUntil: hoursOn(48) });
    const events = await t.admin(
      `select type, actor from events where type = 'quote.price_locked' and payload->>'quoteVersionId' = $1`,
      [versionId],
    );
    expect(events).toEqual([{ type: 'quote.price_locked', actor: 'system:quote-page' }]);
  });

  it('is not started by a version the customer may not see', async () => {
    const draft = await version(seeded.first.quoteVersionId);
    expect(draft.status).toBe('draft');
    const answer = await withBusiness(t.db, seeded.second, async (scope) => {
      const own = await loadQuoteVersion(scope, seeded.second.quoteVersionId);
      // The seed opened this one already; a fresh draft is what is being asked about.
      return recordQuoteOpened(scope, { ...own!, id: randomUUID() }, OPENED);
    });
    expect(answer.state).toBe('unopened');
  });
});

describe('reissuing a lapsed quote', () => {
  it('refuses a quote that has not lapsed: unopened, or still inside its lock', async () => {
    const { versionId } = await approvedQuote();
    const reissue = (now: Date) => reissueQuote(t.db, seeded.first, { versionId, by: DESK }, now);
    expect(await failure(reissue(hoursOn(500)))).toMatch(/QuoteNotLapsedError/);
    await open(versionId, OPENED);
    expect(await failure(reissue(hoursOn(47)))).toMatch(/QuoteNotLapsedError/);
    expect((await version(versionId)).status).toBe('approved');
  });

  it('does not offer the customer’s own refresh to be sent again as a new quote (HAO-681 fault 2)', async () => {
    const { jobId, versionId } = await approvedQuote();
    await open(versionId, OPENED);
    const unsent = () => withBusiness(t.db, seeded.first, (scope) => unsentApprovedVersion(scope, jobId));
    const refreshed = await reissueQuote(
      t.db,
      seeded.first,
      { versionId, by: partyActor(seeded.first.parties.customer) },
      hoursOn(49),
    );
    expect(await unsent()).toBeNull();
    // Ben's reissue from the desk is a person's too, but nobody has shown it to the customer: it is sent.
    await open(refreshed.versionId, hoursOn(49));
    const bens = await reissueQuote(
      t.db,
      seeded.first,
      { versionId: refreshed.versionId, by: partyActor(seeded.first.parties.operator), ourDelay: true },
      hoursOn(49 + 49),
    );
    expect(await unsent()).toEqual({ quoteId: refreshed.quoteId, versionId: bens.versionId });
  });

  it('issues it once at five per cent more, rounded up to the pound, with the lines still adding up', async () => {
    const { jobId, quoteId, versionId } = await approvedQuote();
    const before = await version(versionId);
    expect(before).toMatchObject({ totalPence: 20_400, depositPence: 6_900, materialsPence: 1_100 });
    await open(versionId, OPENED);

    const reissued = await reissueQuote(t.db, seeded.first, { versionId, by: DESK }, hoursOn(49));
    // 204 + 5% = 214.20, up to 215. The deposit follows: 11 of materials + 30% of 204 of labour.
    expect(reissued).toMatchObject({
      quoteId,
      kind: 'uplift',
      versionNo: before.versionNo + 1,
      previousTotalPence: 20_400,
      totalPence: 21_500,
      depositPence: 7_200,
    });

    const after = await version(reissued.versionId);
    expect(after).toMatchObject({
      status: 'approved',
      reissueKind: 'uplift',
      supersedesVersionId: versionId,
      createdBy: DESK,
      // The handyman who stood behind the price still does.
      approvedBy: before.approvedBy,
      totalPence: 21_500,
      depositPence: 7_200,
      engineTotalPence: before.engineTotalPence,
      materialsPence: 1_100,
      pricing: { reissue: { kind: 'uplift', fromVersionId: versionId, fromTotalPence: 20_400 } },
    });
    expect(after.lines.map((l) => l.linePence).reduce((a, b) => a + b, 0)).toBe(21_500);
    expect(after.lines.map((l) => [l.lineKey, l.labourPence, l.materialsPence, l.minutes])).toEqual(
      before.lines.map((l) => [l.lineKey, l.labourPence, l.materialsPence, l.minutes]),
    );
    expect(after.lines.map((l) => l.materials)).toEqual(before.lines.map((l) => l.materials));
    expect(onSiteMinutes(after.lines)).toBe(onSiteMinutes(before.lines));

    expect((await version(versionId)).status).toBe('superseded');
    const standing = await withBusiness(t.db, seeded.first, (scope) => loadQuoteForJob(scope, jobId));
    expect(standing?.current?.id).toBe(reissued.versionId);
    const events = await t.admin(`select type, actor from events where subject_id = $1 order by seq`, [
      reissued.versionId,
    ]);
    expect(events).toEqual([{ type: 'quote.version_reissued', actor: DESK }]);
    // The reissued price is held from the customer's next open, not from the reissue.
    expect(await lock(reissued.versionId, hoursOn(1000))).toMatchObject({ state: 'unopened' });
  });

  it('replaces an edit held for the operator, and takes its card off the queue', async () => {
    const { versionId } = await approvedQuote();
    const reserve = (reserveBps: number) =>
      withBusiness(t.db, seeded.first, (scope) =>
        setCostAssumptions(scope, { ...DEFAULT_COST_ASSUMPTIONS, reserveBps }, systemActor('test')),
      );
    // With the whole price reserved the edit falls short of its costs, so it is held.
    await reserve(10_000);
    const held = await approveOrEditQuote(t.db, seeded.first, {
      versionId,
      byPartyId: seeded.first.parties.operator,
      edit: { lines: [{ lineKey: 'line_1', minutes: 120 }] },
    });
    await reserve(DEFAULT_COST_ASSUMPTIONS.reserveBps);
    expect(held.status).toBe('held');
    // The card a held edit left on the queue while a handyman could still send one.
    const { jobId } = await version(held.versionId);
    await withBusiness(t.db, seeded.first, (scope) =>
      raiseOutsideGuardrails(scope, {
        jobId,
        versionId: held.versionId,
        handymanPartyId: seeded.first.parties.contractor,
        estimatedMinutes: 60,
        proposedMinutes: 120,
        stepMinutes: 15,
        maxSteps: 2,
        reason: 'sent_to_operator',
        lineKeys: ['line_1'],
        by: TEST,
      }),
    );
    const card = () =>
      withBusiness(t.db, seeded.first, (scope) =>
        openException(scope, exceptionKey.outsideGuardrails(held.versionId)),
      );
    expect(await card()).not.toBeNull();
    await open(versionId, OPENED);

    await reissueQuote(t.db, seeded.first, { versionId, by: DESK }, hoursOn(49));
    expect((await version(held.versionId)).status).toBe('superseded');
    expect(await card()).toBeNull();
  });

  it('renews once more at the reissued price, then has nothing left to give', async () => {
    const { versionId } = await approvedQuote();
    await open(versionId, OPENED);
    const first = await reissueQuote(t.db, seeded.first, { versionId, by: DESK }, hoursOn(49));
    // Not until its own lock has run from its own first open.
    expect(
      await failure(reissueQuote(t.db, seeded.first, { versionId: first.versionId, by: DESK }, hoursOn(200))),
    ).toMatch(/QuoteNotLapsedError/);
    await open(first.versionId, hoursOn(60));
    const second = await reissueQuote(
      t.db,
      seeded.first,
      { versionId: first.versionId, by: DESK },
      hoursOn(60 + 49),
    );
    expect(second).toMatchObject({ kind: 'renewal', previousTotalPence: 21_500, totalPence: 21_500 });

    await open(second.versionId, hoursOn(120));
    expect(
      await failure(
        reissueQuote(t.db, seeded.first, { versionId: second.versionId, by: DESK }, hoursOn(120 + 49)),
      ),
    ).toMatch(/ReissueSpentError/);
    // The version that was replaced is not the one that stands.
    expect(await failure(reissueQuote(t.db, seeded.first, { versionId, by: DESK }, hoursOn(300)))).toMatch(
      /StaleQuoteVersionError/,
    );
  });

  it('holds the price when the lapse was our own delay', async () => {
    const { versionId } = await approvedQuote();
    await open(versionId, OPENED);
    const held = await reissueQuote(t.db, seeded.first, { versionId, by: DESK, ourDelay: true }, hoursOn(49));
    expect(held).toMatchObject({ kind: 'held', totalPence: 20_400, depositPence: 6_900 });
  });

  it('gives a revised quote a fresh reissue, and reissues nothing once the job is accepted', async () => {
    const { jobId, versionId } = await approvedQuote();
    await open(versionId, OPENED);
    const reissued = await reissueQuote(t.db, seeded.first, { versionId, by: DESK }, hoursOn(49));
    // The handyman adds time: the engine prices a new version, which is no reissue (answer 244).
    const revised = await approveOrEditQuote(t.db, seeded.first, {
      versionId: reissued.versionId,
      byPartyId: seeded.first.parties.operator,
      edit: { lines: [{ lineKey: 'line_2', minutes: 105 }] },
    });
    expect((await version(revised.versionId)).reissueKind).toBeNull();
    await open(revised.versionId, hoursOn(60));
    const again = await reissueQuote(
      t.db,
      seeded.first,
      { versionId: revised.versionId, by: DESK },
      hoursOn(60 + 49),
    );
    expect(again.kind).toBe('uplift');

    await open(again.versionId, hoursOn(120));
    await withBusiness(t.db, seeded.first, async (scope) => {
      await scope.tx
        .update(schema.jobs)
        .set({ stage: 'scheduled' })
        .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)));
      await appendEvent(scope, {
        type: 'job.stage_changed',
        actor: TEST,
        subjectId: jobId,
        payload: { from: 'quoted', to: 'scheduled' },
        idempotencyKey: `test:stage:${jobId}`,
        jobId,
      });
    });
    expect(
      await failure(
        reissueQuote(t.db, seeded.first, { versionId: again.versionId, by: DESK }, hoursOn(120 + 49)),
      ),
    ).toMatch(/QuoteAlreadyAcceptedError/);
  });

  it('cannot reach another business’s quote', async () => {
    const { versionId } = await approvedQuote();
    await open(versionId, OPENED);
    expect(await failure(reissueQuote(t.db, seeded.second, { versionId, by: DESK }, hoursOn(49)))).toMatch(
      /QuoteVersionNotFoundError/,
    );
  });
});

it('rejects a prepared lapsed refresh after authoritative scope review without spending its allowance', async () => {
  const { jobId, versionId } = await approvedQuote();
  await open(versionId, OPENED);
  const before = await version(versionId);
  const prepared = { versionId, by: DESK };
  await withBusiness(t.db, seeded.first, (scope) =>
    reviewQuoteScope(scope, { jobId, turnId: randomUUID(), by: TEST }),
  );
  await expect(reissueQuote(t.db, seeded.first, prepared, hoursOn(49))).rejects.toThrow(/current scope/);
  expect(await version(versionId)).toEqual(before);
  const versions = await withBusiness(t.db, seeded.first, (scope) =>
    scope.tx
      .select()
      .from(schema.quoteVersions)
      .where(
        and(
          eq(schema.quoteVersions.businessId, scope.businessId),
          eq(schema.quoteVersions.quoteId, before.quoteId),
        ),
      ),
  );
  expect(versions).toHaveLength(1);
  expect(versions[0]!.reissueKind).toBeNull();
});

it('keeps candidate quotes fenced after blocked communication classification', async () => {
  const a = await approvedQuote();
  const b = await approvedQuote();
  const received = await receiveMessage(t.db, seeded.first, {
    channel: 'whatsapp',
    from: seeded.first.customerPhone,
    to: seeded.first.businessPhone,
    body: 'Stop contacting me; cancel both jobs',
    providerMessageId: randomUUID(),
  });
  if (received.outcome !== 'recorded') throw new Error(received.outcome);
  await withBusiness(t.db, seeded.first, (scope) =>
    holdForWhichJob(scope, {
      turnIds: [received.turnId],
      jobIds: [a.jobId, b.jobId],
      by: TEST,
    }),
  );
  const pending = () =>
    withBusiness(t.db, seeded.first, async (scope) => [
      await hasPendingQuoteInput(scope, a.jobId, a.versionId),
      await hasPendingQuoteInput(scope, b.jobId, b.versionId),
    ]);
  expect(await pending()).toEqual([true, true]);
  await withBusiness(t.db, seeded.first, (scope) =>
    recordAgentDecision(scope, {
      turnId: received.turnId,
      agent: 'router',
      action: 'communication.classified',
      autonomy: 'auto',
      arguments: { blocked: true },
      rationale: 'all-contact suppression',
      idempotencyKey: `communication:${received.turnId}`,
    }),
  );
  expect(await pending()).toEqual([true, true]);
});
