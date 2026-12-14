/**
 * Today's tailoring against the standard version, as the founder reads it on Who books (HAO-1096
 * Part 1): quoted customers and booked share per version since the test began, each with its 95%
 * range, the difference, the split by whether a cue was said, and the quick signals.
 *
 * Invented customers on the embedded database; each quote link is delivered by the real quoting
 * delivery and the case files are kept as the desk keeps them. No model, key or network.
 */
import { randomUUID } from 'node:crypto';
import { attributeTurnToJob, receiveMessage } from '@handy-os/comms';
import { createFakeProviders, type FakeProviders } from '@handy-os/comms/testing';
import { partyActor, QUOTE_PAGE_BASELINE, systemActor, type TailoringVersion } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { setTailoring } from '@handy-os/desk';
import {
  approveForPicks,
  deliverQuoteNow,
  loadQuoteForJob,
  recordQuotePageInteraction,
} from '@handy-os/quoting';
import { priceTestJob } from '@handy-os/quoting/testing';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bookedShare } from './booked-share';
import { founderBookings } from './founder-bookings';
import { combined, differenceRange } from './founder-tailoring';

const BY = systemActor('tailoring-view-test');
const MINUTE = 60_000;
const SWITCHED_ON = new Date('2026-12-01T09:00:00Z');
const QUOTED = new Date('2026-12-02T10:00:00Z');
/** Events carry the real clock, so the screen reads a little after it. */
const NOW = new Date(Date.now() + 10 * 24 * 60 * MINUTE);

let t: TestDatabase;
let seeded: SeededBusinesses;
let business: SeededBusiness;
let providers: FakeProviders;
let serial = 800;

beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  business = seeded.first;
  providers = createFakeProviders();
  await withBusiness(t.db, business, (scope) =>
    setTailoring(scope, { enabled: true, percent: 50, by: BY, at: SWITCHED_ON }),
  );
}, 120_000);
afterAll(() => t.close());

interface Placed {
  version?: TailoringVersion;
  /** The desk held a said cue for them. */
  cue?: boolean;
  /** When they were placed; the day the quote went unless given. */
  at?: Date;
  /** The quote link went to them. */
  quoted?: boolean;
  opened?: boolean;
  tapped?: boolean;
  paid?: boolean;
  /** They wrote back this long after the link went. */
  wroteAfterMinutes?: number;
  /** The case is the tenant's own conversation about a repair a landlord pays for. */
  tenantRepair?: boolean;
  /** A landlord's own job at a let home: it names a tenant who is not the customer. */
  letHomeTenant?: boolean;
}

/** One invented customer with a job, a priced quote, and a case file as the desk keeps it. */
async function customer(title: string, placed: Placed) {
  const sentAt = new Date();
  const phone = `+447700900${serial++}`;
  const arrived = await receiveMessage(
    t.db,
    business,
    {
      channel: 'whatsapp',
      from: `whatsapp:${phone}`,
      to: `whatsapp:${business.businessPhone}`,
      body: `Can you help? ${title}.`,
      profileName: 'Alex Example',
      providerMessageId: `SM${randomUUID().replaceAll('-', '')}`,
    },
    { now: () => new Date(sentAt.getTime() - 5 * MINUTE) },
  );
  if (arrived.outcome !== 'recorded') throw new Error(`the message was ${arrived.outcome}`);
  const jobId = randomUUID();
  const quote = await withBusiness(t.db, business, async (scope) => {
    const objectiveId = randomUUID();
    await scope.tx.insert(schema.objectives).values({
      id: objectiveId,
      businessId: scope.businessId,
      title,
      requestedByPartyId: arrived.partyId,
    });
    await appendEvent(scope, {
      type: 'objective.created',
      actor: BY,
      subjectId: objectiveId,
      payload: {},
      idempotencyKey: `tailoring:objective:${objectiveId}`,
    });
    await scope.tx.insert(schema.jobs).values({
      id: jobId,
      businessId: scope.businessId,
      objectiveId,
      propertyId: business.propertyId,
      customerPartyId: arrived.partyId,
      stage: 'scoping',
      createdAt: new Date(sentAt.getTime() - 5 * MINUTE),
    });
    await appendEvent(scope, {
      type: 'job.created',
      actor: BY,
      subjectId: jobId,
      payload: { objectiveId, stage: 'scoping' },
      idempotencyKey: `tailoring:job:${jobId}`,
      jobId,
    });
    await attributeTurnToJob(scope, { turnId: arrived.turnId, jobId, by: BY });
    const caseFileId = randomUUID();
    const openedAt = placed.at ?? QUOTED;
    await scope.tx.insert(schema.caseFiles).values({
      id: caseFileId,
      businessId: scope.businessId,
      conversationId: arrived.conversationId,
      partyId: arrived.partyId,
      jobId,
      stage: 'quoted',
      openedAt,
      record: {
        ...(placed.version ? { tailoring: { version: placed.version, at: openedAt.toISOString() } } : {}),
        context: {
          presentations: [
            {
              id: 'presentation:quote',
              purpose: 'quote',
              ...(placed.version ? { tailoring: placed.version, saidCue: !!placed.cue } : {}),
            },
          ],
        },
      },
    });
    await appendEvent(scope, {
      type: 'casefile.opened',
      actor: BY,
      subjectId: caseFileId,
      payload: { conversationId: arrived.conversationId, partyId: arrived.partyId },
      idempotencyKey: `tailoring:casefile:${caseFileId}`,
    });
    await priceTestJob(scope, jobId);
    const priced = (await loadQuoteForJob(scope, jobId))!;
    const versionId = priced.current!.id;
    if (!(await approveForPicks(scope, versionId, sentAt))) throw new Error('the quote was not approved');
    return { jobId, versionId, quoteId: priced.quoteId };
  });
  if (placed.quoted !== false) {
    const delivered = await deliverQuoteNow(t.db, business, {
      ...quote,
      providers,
      publicSiteOrigin: 'https://quotes.example.invalid',
      now: sentAt,
    });
    if (delivered.outcome !== 'sent') throw new Error(`the quote link was ${delivered.outcome}`);
  }
  // Made a tenant's repair once its quote has gone: approving one to a tenant is Ben's, not the test's.
  if (placed.tenantRepair || placed.letHomeTenant)
    await withBusiness(t.db, business, async (scope) => {
      await scope.tx
        .update(schema.jobs)
        .set({ tenantPartyId: placed.tenantRepair ? arrived.partyId : business.parties.tenant })
        .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)));
      await appendEvent(scope, {
        type: 'job.stage_changed',
        actor: BY,
        subjectId: jobId,
        payload: { from: 'quoted', to: 'quoted' },
        idempotencyKey: `tailoring:tenant:${jobId}`,
        jobId,
      });
    });
  const onThePage = (name: 'quote_opened' | 'book_tapped') =>
    withBusiness(t.db, business, (scope) =>
      recordQuotePageInteraction(
        scope,
        {
          versionId: quote.versionId,
          name,
          detail: {},
          variation: QUOTE_PAGE_BASELINE,
          by: partyActor(arrived.partyId),
        },
        new Date(sentAt.getTime() + 20 * MINUTE),
      ),
    );
  if (placed.opened) await onThePage('quote_opened');
  if (placed.tapped) await onThePage('book_tapped');
  if (placed.paid)
    await withBusiness(t.db, business, (scope) =>
      appendEvent(scope, {
        type: 'checkout.paid',
        actor: BY,
        subjectId: randomUUID(),
        jobId,
        payload: { invoiceId: randomUUID(), paymentId: randomUUID() },
        idempotencyKey: `tailoring:paid:${jobId}`,
      }),
    );
  if (placed.wroteAfterMinutes !== undefined) {
    const wrote = await receiveMessage(
      t.db,
      business,
      {
        channel: 'whatsapp',
        from: `whatsapp:${phone}`,
        to: `whatsapp:${business.businessPhone}`,
        body: 'One question about the quote',
        profileName: 'Alex Example',
        providerMessageId: `SM${randomUUID().replaceAll('-', '')}`,
      },
      { now: () => new Date(sentAt.getTime() + placed.wroteAfterMinutes! * MINUTE) },
    );
    if (wrote.outcome !== 'recorded') throw new Error(`the reply was ${wrote.outcome}`);
    await withBusiness(t.db, business, (scope) =>
      attributeTurnToJob(scope, { turnId: wrote.turnId, jobId, by: BY }),
    );
  }
  return quote;
}

const read = () => withBusiness(t.db, business, (scope) => founderBookings(scope, NOW));

describe('the Tailored against standard panel', () => {
  // Intent: the plan's panel: quoted customers and booked share per version, difference with range,
  // a split by whether a cue was said, and quick signals; unplaced and unquoted customers are not counted.
  it('counts each version’s quoted customers, their bookings and signals, and leaves the rest out', async () => {
    await customer('standard, cue, booked', {
      version: 'standard',
      cue: true,
      opened: true,
      tapped: true,
      paid: true,
      wroteAfterMinutes: 60,
    });
    await customer('standard, no cue', { version: 'standard', opened: true });
    await customer('tailored, cue, booked', {
      version: 'tailored',
      cue: true,
      opened: true,
      tapped: true,
      paid: true,
    });
    await customer('tailored, no cue', { version: 'tailored', wroteAfterMinutes: 3 * 24 * 60 });
    await customer('tailored, no cue, quiet', { version: 'tailored' });
    // Never quoted: placed, but there is nothing to book yet.
    await customer('standard, not quoted', { version: 'standard', quoted: false });
    // Wrote before the test was on: no placement, so no part of the comparison.
    await customer('earlier customer', { paid: true });
    // A tenant's repair a landlord pays for is always tailored and left out, even when placed.
    await customer('tenant repair', { version: 'tailored', paid: true, tenantRepair: true });

    const { tailoring } = await read();
    expect(tailoring.enabled).toBe(true);
    expect(tailoring.since).toBe(SWITCHED_ON.toISOString());
    expect(tailoring.standard).toMatchObject({
      opened: 2,
      booked: 1,
      quoteOpened: 2,
      bookTapped: 1,
      wroteBack: 1,
    });
    expect(tailoring.tailored).toMatchObject({
      opened: 3,
      booked: 1,
      quoteOpened: 1,
      bookTapped: 1,
      wroteBack: 0,
    });
    expect(tailoring.standard.rate).toBe(0.5);
    expect(tailoring.tailored.rate).toBeCloseTo(1 / 3, 10);
    expect(tailoring.difference!.points).toBeCloseTo(100 / 6, 6);
    expect(tailoring.difference!.low).toBeLessThan(0);
    expect(tailoring.difference!.high).toBeGreaterThan(tailoring.difference!.points);
    expect(tailoring.excluded).toBe(1);
    expect(tailoring.byCue).toEqual([
      { saidCue: true, standard: bookedShare(1, 1), tailored: bookedShare(1, 1) },
      { saidCue: false, standard: bookedShare(1, 0), tailored: bookedShare(2, 0) },
    ]);
  });

  it('counts the periods the share held over separately once it has moved', async () => {
    await withBusiness(t.db, business, (scope) =>
      setTailoring(scope, { enabled: true, percent: 20, by: BY, at: new Date('2026-12-05T09:00:00Z') }),
    );
    await customer('after the share moved', {
      version: 'standard',
      at: new Date('2026-12-06T09:00:00Z'),
      paid: true,
    });
    const { tailoring } = await read();
    expect(tailoring.standardPercent).toBe(20);
    expect(tailoring.periods.map((p) => [p.from, p.standardPercent])).toEqual([
      [SWITCHED_ON.toISOString(), 50],
      ['2026-12-05T09:00:00.000Z', 20],
    ]);
    expect(tailoring.periods[0]!.standard.opened).toBe(2);
    expect(tailoring.periods[1]!.standard).toMatchObject({ opened: 1, booked: 1 });
    expect(tailoring.periods[1]!.tailored.opened).toBe(0);
    expect(tailoring.standard.opened).toBe(3);
  });

  // Intent: the plan excludes only a tenant's repair a landlord pays for; noteAccessTenant also names a
  // tenant on a landlord's own booked job at a let home, which must stay counted.
  it('keeps a landlord’s own booked job at a let home in the count', async () => {
    const before = (await read()).tailoring;
    await customer('landlord own job, booked', { version: 'standard', paid: true, letHomeTenant: true });
    const after = (await read()).tailoring;
    expect(after.standard.opened).toBe(before.standard.opened + 1);
    expect(after.standard.booked).toBe(before.standard.booked + 1);
    expect(after.excluded).toBe(before.excluded);
  });

  // Intent: the plan counts "period by period when the share changes": each period shows its own
  // difference and the headline is drawn from them, not from pooled counts.
  it('gives each period its own difference and draws the headline from the periods', async () => {
    const { tailoring } = await read();
    expect(tailoring.periods.length).toBeGreaterThan(1);
    for (const p of tailoring.periods) expect(p.difference).toEqual(differenceRange(p.standard, p.tailored));
    const spans = tailoring.periods.map((p) => ({
      t: p.tailored,
      s: p.standard,
      difference: p.difference,
    }));
    expect(tailoring.difference).toEqual(combined(spans));
    expect(tailoring.byCueFrom).toBe(tailoring.periods.at(-1)!.from);
  });

  it('never counts another business’s customers', async () => {
    const other = await withBusiness(t.db, seeded.second, (scope) => founderBookings(scope, NOW));
    expect(other.tailoring).toMatchObject({
      enabled: false,
      since: null,
      standard: { opened: 0 },
      tailored: { opened: 0 },
      difference: null,
      periods: [],
    });
  });
});

describe('the difference across periods', () => {
  // Intent: a drift in booking rate between periods must not favour the version that took more of the
  // later customers. Typed: period one 10/20 standard vs 10/20 tailored (0 points); period two 2/20
  // standard vs 1/80 tailored; pooled counts would say 12/40 against 11/100.
  it('weights each period’s own difference by its size', () => {
    const one = { s: bookedShare(20, 10), t: bookedShare(20, 10) };
    const two = { s: bookedShare(20, 2), t: bookedShare(80, 1) };
    const spans = [one, two].map((x) => ({ ...x, difference: differenceRange(x.s, x.t) }));
    const result = combined(spans)!;
    // Weights are 20*20/40 = 10 and 20*80/100 = 16; points are 0 and 10 - 1.25 = 8.75.
    expect(result.points).toBeCloseTo((10 * 0 + 16 * 8.75) / 26, 8);
    expect(result.points).not.toBeCloseTo(
      differenceRange(bookedShare(40, 12), bookedShare(100, 11))!.points,
      1,
    );
  });

  it('is none when no period has both versions', () => {
    const only = { s: bookedShare(5, 1), t: bookedShare(0, 0) };
    expect(combined([{ ...only, difference: differenceRange(only.s, only.t) }])).toBeNull();
  });
});

describe('the difference between the versions', () => {
  // Intent: a worked check of the Newcombe range on typed figures: 50 of 100 against 40 of 100.
  it('is standard minus tailored in points, with a range that spans zero when the groups are this small', () => {
    const range = differenceRange(bookedShare(100, 50), bookedShare(100, 40))!;
    expect(range.points).toBeCloseTo(10, 6);
    expect(range.low).toBeCloseTo(-3.7, 1);
    expect(range.high).toBeCloseTo(23.2, 1);
  });

  it('is none while either version has nobody', () => {
    expect(differenceRange(bookedShare(0, 0), bookedShare(10, 3))).toBeNull();
    expect(differenceRange(bookedShare(10, 3), bookedShare(0, 0))).toBeNull();
  });
});
