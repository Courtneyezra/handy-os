/**
 * HandyCam's find screens (HAO-2059 part handycam-screens, acceptance 1 to 3): a find's screen view is
 * mapped from the live extra_work row and the quote version offered for it, agreed lines carry on and
 * changed or added ones wait; the handyman's view holds no price or total, and one that does is
 * refused by the role check; the buttons' routes (send, not-right, replies) move the find the view
 * reads. An embedded Postgres; everyone is invented.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { HandycamFindView, systemActor, type ScreenView } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import {
  answerFoundQuestions,
  correctFoundWork,
  sendFoundWork,
  handycamFindOf,
  recordFoundPrice,
  setHandycamEnabled,
} from '@handy-os/orchestration';
import { createFakeProviders } from '@handy-os/comms/testing';
import { recordImportedBooking } from '@handy-os/scheduling';
import { loadQuoteForJob } from '@handy-os/quoting';
import { and, eq } from 'drizzle-orm';
import { seedFixtureHandyman, seedQuoteFixture } from './quote-fixtures';
import {
  checkHandycamScreen,
  handycamScreen,
  handymanHandycamFind,
  HandycamViewRefused,
} from './views/handycam-find';

const TEST = systemActor('test');
const NOW = new Date('2026-10-07T09:30:00Z');

let t: TestDatabase;
let business: SeededBusiness;
let elsewhere: SeededBusiness;
let sam: string;

beforeAll(async () => {
  t = await createTestDatabase();
  const seeded = await seedTestBusinesses(t.db);
  business = seeded.first;
  elsewhere = seeded.second;
  sam = await seedFixtureHandyman(t.db, business, 'Sam Sample', NOW);
  await withBusiness(t.db, business, (scope) => setHandycamEnabled(scope, true, TEST));
}, 120_000);
afterAll(() => t.close());

/** A quoted job led by Sam (a tap line and three shelves), with a find he described still to price. */
async function described() {
  const fixture = await seedQuoteFixture(t.db, business, { handyman: sam });
  const extraWorkId = randomUUID();
  await withBusiness(t.db, business, async (scope) => {
    await scope.tx.insert(schema.extraWork).values({
      id: extraWorkId,
      businessId: scope.businessId,
      jobId: fixture.jobId,
      status: 'pricing',
      description: 'The wall behind the shelves is crumbling and the tap pipe has no valve',
      foundBy: sam,
      bookedMinutes: 180,
    });
    await appendEvent(scope, {
      type: 'extra.work_found',
      actor: TEST,
      subjectId: extraWorkId,
      payload: { jobId: fixture.jobId },
      idempotencyKey: `test:extra.work_found:${extraWorkId}`,
      jobId: fixture.jobId,
    });
  });
  return { jobId: fixture.jobId, extraWorkId };
}

/** Handy's price for it: one new line, and the shelves line redone. */
async function priced(find: { jobId: string; extraWorkId: string }) {
  const standing = await withBusiness(
    t.db,
    business,
    async (scope) => (await loadQuoteForJob(scope, find.jobId))!.current!,
  );
  const shelves = standing.lines.find((line) => /shelves/i.test(line.description))!;
  const standing_ = await recordFoundPrice(t.db, business, {
    extraWorkId: find.extraWorkId,
    round: 0,
    lines: [
      {
        lineKey: 'x',
        description: 'Fit an isolating valve',
        category: 'plumbing_minor',
        minutes: 30,
        materials: [],
        confidence: 0.9,
        assumptions: [],
      },
      {
        lineKey: 'y',
        description: 'Put up three shelves on a re-boarded wall',
        category: 'shelving',
        minutes: 150,
        materials: [],
        confidence: 0.9,
        assumptions: [],
        replaces: shelves.lineKey,
      },
    ],
  });
  expect(standing_).toBe('checking');
  return { ...find, shelves: shelves.description, tap: standing.lines[0]!.description };
}

const firstLineOf = (jobId: string) =>
  withBusiness(
    t.db,
    business,
    async (scope) => (await loadQuoteForJob(scope, jobId))!.current!.lines[0]!.description,
  );
const view = (jobId: string) =>
  withBusiness(t.db, business, (scope) => handymanHandycamFind(scope, sam, jobId));
const cam = (read: HandycamFindView | null) =>
  read?.find?.view?.subjects.find((s) => s.kind === 'scope')?.facts.handycam;
/** The customer's answer, as the routes write it: the row's status and its event together. */
async function answerAs(
  find: { jobId: string; extraWorkId: string },
  status: 'proposed' | 'accepted' | 'declined',
) {
  const [row] = await t.admin<{ quote_version_id: string }>(
    'select quote_version_id from extra_work where id = $1',
    [find.extraWorkId],
  );
  const quoteVersionId = row!.quote_version_id;
  await withBusiness(t.db, business, async (scope) => {
    await scope.tx
      .update(schema.extraWork)
      .set({ status, ...(status === 'accepted' ? { acceptedBy: business.parties.customer } : {}) })
      .where(
        and(eq(schema.extraWork.businessId, scope.businessId), eq(schema.extraWork.id, find.extraWorkId)),
      );
    await appendEvent(scope, {
      type: `extra.work_${status}` as const,
      actor: TEST,
      subjectId: find.extraWorkId,
      payload:
        status === 'proposed'
          ? { jobId: find.jobId, quoteVersionId, standing: 'proposed' }
          : status === 'accepted'
            ? { quoteVersionId }
            : {},
      idempotencyKey: `test:extra.${status}:${find.extraWorkId}`,
      jobId: find.jobId,
    } as never);
  });
}

describe('the find as HandyCam draws it, with the setting on', () => {
  it('is off by default for another business: no find, no screen', async () => {
    const read = await withBusiness(t.db, elsewhere, (scope) =>
      handymanHandycamFind(scope, sam, randomUUID()),
    );
    expect(read).toEqual({ enabled: false, find: null });
  });

  it('pricing: Handy is reading it and only the agreed work shows', async () => {
    const found = await described();
    const find = { ...found, tap: await firstLineOf(found.jobId) };
    const read = HandycamFindView.parse(await view(find.jobId));
    expect(cam(read)).toMatchObject({ status: 'pricing' });
    expect(cam(read)!.scope_items!.every((item) => item.status === 'agreed' && !item.changed)).toBe(true);
    expect(cam(read)!.scope_items!.map((i) => i.title)).toContain(find.tap);
  });

  it('read: agreed work carries on, a redone line and a new line are proposed', async () => {
    const find = await priced(await described());
    const read = HandycamFindView.parse(await view(find.jobId));
    const facts = cam(read)!;
    expect(facts.status).toBe('read');
    const byTitle = (title: string) => facts.scope_items!.find((item) => item.title === title)!;
    expect(byTitle(find.tap)).toMatchObject({ status: 'agreed', changed: false });
    expect(byTitle('Fit an isolating valve')).toMatchObject({ status: 'proposed', changed: true });
    expect(byTitle('Put up three shelves on a re-boarded wall')).toMatchObject({
      status: 'proposed',
      changed: true,
      detail: `Instead of ${find.shelves}`,
    });
    // The redone line is no longer also agreed work.
    expect(facts.scope_items!.map((i) => i.title)).not.toContain(find.shelves);
    expect(facts.actions!.map((a) => a.label)).toEqual(['Confirm and send', 'Record again']);
    expect(facts.heard).toMatch(/crumbling/);
    expect(facts.made).toBe(
      'Handy read 2 changes: Fit an isolating valve; Put up three shelves on a re-boarded wall.',
    );
  });

  it('waiting, approved and declined follow the find’s answer; agreed lines stay agreed', async () => {
    for (const [status, shown] of [
      ['proposed', 'waiting'],
      ['accepted', 'approved'],
      ['declined', 'declined'],
    ] as const) {
      const find = await priced(await described());
      await answerAs(find, status);
      const facts = cam(await view(find.jobId))!;
      expect(facts.status).toBe(shown);
      expect(facts.scope_items!.filter((i) => i.changed).map((i) => i.status)).toEqual([shown, shown]);
      expect(facts.scope_items!.find((i) => i.title === find.tap)).toMatchObject({ status: 'agreed' });
    }
  });

  it('shows no customer price: the view and layout hold no money field or amount', async () => {
    const find = await priced(await described());
    const text = JSON.stringify(await view(find.jobId));
    expect(text).not.toMatch(/pence|price|total|£|\d+\.\d\d/i);
  });

  it('reads nothing for another handyman’s job', async () => {
    const find = await priced(await described());
    const other = await seedFixtureHandyman(t.db, business, 'Olly Other', NOW);
    expect(
      await withBusiness(t.db, business, (scope) => handymanHandycamFind(scope, other, find.jobId)),
    ).toBeNull();
  });
});

let bookedDays = 0;

/** Sam is on site at the job (each on a day of his own, as one handyman holds one booking a day): booked today and arrived, as the routes behind the buttons require. */
async function arrived(jobId: string) {
  await withBusiness(t.db, business, async (scope) => {
    await recordImportedBooking(
      scope,
      {
        jobId,
        contractorPartyId: sam,
        days: [`2026-11-${String(++bookedDays).padStart(2, '0')}`],
        slot: 'am',
        minutes: 180,
        by: TEST,
      },
      NOW,
    );
    await scope.tx
      .update(schema.jobs)
      .set({ stage: 'scheduled', progressStep: 'arrived' })
      .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)));
    await appendEvent(scope, {
      type: 'job.progress_reported',
      actor: TEST,
      subjectId: jobId,
      payload: { step: 'arrived' },
      idempotencyKey: `test:arrived:${jobId}`,
      jobId,
    });
  });
}

// Acceptance 3: the buttons call today's routes. Their functions are the routes' own; the view then
// reads what they wrote.
describe('what the buttons do to the find', () => {
  const notices = () => ({
    providers: createFakeProviders(),
    now: () => NOW,
    quoteLinkUrl: (token: string) => `https://app.example.invalid/quote/${token}`,
  });

  it('Confirm and send: the route sends the price and the screen shows it waiting', async () => {
    const find = await priced(await described());
    await arrived(find.jobId);
    expect(cam(await view(find.jobId))!.status).toBe('read');
    const sent = await sendFoundWork(
      t.db,
      business,
      { jobId: find.jobId, byPartyId: sam, extraWorkId: find.extraWorkId },
      notices(),
    );
    expect(sent.status).toBe('proposed');
    expect(cam(await view(find.jobId))!.status).toBe('waiting');
  });

  it('Record again: not-right sends it back to Handy and the screen shows it being read again', async () => {
    const find = await priced(await described());
    await arrived(find.jobId);
    await correctFoundWork(
      t.db,
      business,
      {
        jobId: find.jobId,
        byPartyId: sam,
        extraWorkId: find.extraWorkId,
        description: 'It is three rails, not two',
      },
      NOW,
    );
    expect(cam(await view(find.jobId))!.status).toBe('pricing');
  });

  it('Handy’s questions: the screen asks them, and his answers send it back to be priced', async () => {
    const find = await described();
    await arrived(find.jobId);
    await recordFoundPrice(t.db, business, {
      extraWorkId: find.extraWorkId,
      round: 0,
      lines: [],
      questions: ['Is the wall brick or plasterboard?'],
    });
    const asking = await view(find.jobId);
    expect(cam(asking)).toMatchObject({
      status: 'asking',
      questions: ['Is the wall brick or plasterboard?'],
    });
    expect(asking?.find?.questions).toEqual(['Is the wall brick or plasterboard?']);
    await answerFoundQuestions(
      t.db,
      business,
      { jobId: find.jobId, byPartyId: sam, extraWorkId: find.extraWorkId, answers: ['Brick'] },
      NOW,
    );
    expect(cam(await view(find.jobId))!.status).toBe('pricing');
  });
});

describe('the role check on a handyman’s view', () => {
  let screen: ReturnType<typeof handycamScreen>;
  beforeAll(async () => {
    const find = await priced(await described());
    const read = (await withBusiness(t.db, business, (scope) => handycamFindOf(scope, find.jobId)))!;
    screen = handycamScreen(read, {
      businessId: business.businessId,
      partyId: sam,
      jobId: find.jobId,
      jobTitle: 'Fix the tap and put up shelves',
    });
  });
  const scopeOf = (v: ScreenView) => v.subjects.find((s) => s.kind === 'scope')!;
  const refusal = (tampered: typeof screen) => {
    try {
      checkHandycamScreen(tampered, business.businessId);
    } catch (error) {
      expect(error).toBeInstanceOf(HandycamViewRefused);
      return (error as HandycamViewRefused).issues.map((i) => i.code);
    }
    return [];
  };

  it('passes the view the server builds', () => {
    expect(refusal(screen)).toEqual([]);
  });

  it('refuses a view that carries a price fact', () => {
    const view = structuredClone(screen.view);
    scopeOf(view).facts.quote = { preview_pence: 8400 };
    expect(refusal({ ...screen, view })).toContain('price_in_role_view');
  });

  it('refuses a view whose words carry an amount the role was not approved to see', () => {
    const view = structuredClone(screen.view);
    scopeOf(view).facts.handycam!.note = 'The customer pays £84.00 for it';
    expect(refusal({ ...screen, view })).toContain('unapproved_copy');
  });

  it('refuses a layout with a price block', () => {
    const spec = structuredClone(screen.spec);
    spec.blocks.push({
      block: 'price_summary',
      bind: [{ subject: spec.subjects[1]!, fact: 'quote.preview_pence' }],
      subjects: spec.subjects,
    });
    expect(refusal({ ...screen, spec })).toContain('price_in_role_view');
  });

  it('refuses a view made for another role or another business', () => {
    const view = { ...structuredClone(screen.view), role: 'customer' as const };
    expect(refusal({ ...screen, view })).toContain('role_mismatch');
    const foreign = { ...structuredClone(screen.view), business: randomUUID() };
    expect(refusal({ ...screen, view: foreign })).toContain('foreign_subject');
  });
});
