/**
 * The routes of the contract, over two seeded businesses with the dashboard fixtures in each and a
 * stand-in login provider. No keys and no network.
 */
import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  API_ROUTES,
  BUSINESS_HEADER,
  exceptionKey,
  partyActor,
  systemActor,
  type ApiResponse,
  type ApiRouteKey,
  type ExceptionItem,
  type JobCard,
  type JobStage,
} from '@handy-os/contracts';
import { appendEvent, readSettingHistory, schema, withBusiness, writeSetting } from '@handy-os/db';
import {
  raiseComplaint,
  raiseCommunicationRecovery,
  raiseConversationHolds,
  raiseException,
  raisePaidVersionReplaced,
  raiseRefund,
  setRefundLimit,
  setServiceArea,
  resolveException,
} from '@handy-os/desk';
import {
  createTestDatabase,
  snapshotTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { and, eq } from 'drizzle-orm';
import {
  accountBalance,
  createFakePaymentProvider,
  issueInvoice,
  memoryObjectStore,
  type MemoryObjectStore,
  type PaymentProvider,
  pricedLine,
  recordCustomerPayment,
  refundCustomer,
} from '@handy-os/money';
import {
  receiveMessage,
  linkConversationJob,
  setConversationControl,
  conversationControl,
  conversationOf,
  attributeTurnToJob,
  beginInboundCall,
  onAssigneeStatus,
  openJobMaskedSession,
  setMaskedNumber,
} from '@handy-os/comms';
import {
  setTestSetting,
  createFakeProviders,
  createFakeVoiceProvider,
  type FakeVoiceProvider,
} from '@handy-os/comms/testing';
import {
  assignRole,
  createStubAuthProvider,
  linkLogin,
  loadPrincipal,
  revokeRole,
  type AuthIdentity,
} from '@handy-os/identity';
import { startOfferChain, respondToOffer, type JobMatcher } from '@handy-os/orchestration';
import { addTestHandyman, addTestJob } from '@handy-os/orchestration/testing';
import {
  draftAgentQuote,
  draftQuoteFromIntake,
  quoteLink,
  loadQuoteForJob,
  loadQuoteVersion,
  reviewQuoteScope,
} from '@handy-os/quoting';
import { createFakeModel, createFakeRunner, priceTestJob } from '@handy-os/quoting/testing';
import { createApp } from './app';
import type { Auth } from './auth';
import { seedDashboardFixtures, type DashboardFixtures } from './fixtures';
import type { ExceptionSource } from './views/desk';
import type { DraftQuoteSource } from './views/handyman';
import { areaOf, readScope } from './views/jobs';

const NOW = new Date('2026-10-06T10:00:00Z');
const ORIGIN = 'https://api.handy-os.example.invalid';
/** One durable memory store for every app this file builds, so an upload grant survives the next request. */
const files: MemoryObjectStore = memoryObjectStore({ durability: 'stored' });

let t: TestDatabase;
let seeded: SeededBusinesses;
let fixtures: { first: DashboardFixtures; second: DashboardFixtures };
let auth: Auth;

/** The stand-in logins: each credential is a login linked to that person in both businesses. */
const PEOPLE = {
  handyman: 'user_testhandyman',
  other: 'user_testhandymantwo',
  operator: 'user_seedoperator',
  owner: 'user_testowner',
  customer: 'user_testcustomer',
} as const;
type Person = keyof typeof PEOPLE;

async function initializeRouteFixtures() {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  fixtures = {
    first: await seedDashboardFixtures(t.db, seeded.first, NOW),
    second: await seedDashboardFixtures(t.db, seeded.second, NOW),
  };
  const by = systemActor('test');
  for (const side of ['first', 'second'] as const) {
    const business = seeded[side];
    const partyOf: Record<Exclude<Person, 'operator'>, string> = {
      handyman: business.parties.contractor,
      other: fixtures[side].otherHandyman,
      owner: business.parties.owner,
      customer: business.parties.customer,
    };
    await withBusiness(t.db, business, async (scope) => {
      for (const [person, partyId] of Object.entries(partyOf))
        await linkLogin(scope, { partyId, provider: 'clerk', subject: PEOPLE[person as Person], by });
    });
  }
  const identities: Record<string, AuthIdentity> = { stranger: identity('user_nobodyinvited') };
  for (const [person, subject] of Object.entries(PEOPLE)) identities[person] = identity(subject);
  auth = {
    db: t.db,
    provider: createStubAuthProvider(identities),
    clerkWebhookSigningSecret: null,
    now: () => NOW,
  };
}
let resetRoutes: () => Promise<void>;
beforeAll(async () => {
  await initializeRouteFixtures();
  resetRoutes = await snapshotTestDatabase(t);
}, 180_000);
afterAll(() => t.close());

/** Regression fixtures restore the original jobs, then return the shared file's current state. */
async function isolatedRouteFixtures(run: () => Promise<void>) {
  const restoreShared = await snapshotTestDatabase(t);
  try {
    await resetRoutes();
    await run();
  } finally {
    await restoreShared();
  }
}

const identity = (subject: string): AuthIdentity => ({
  provider: 'clerk',
  subject,
  expiresAt: new Date(NOW.getTime() + 3_600_000),
});

const pathOf = (key: ApiRouteKey, jobId?: string) => API_ROUTES[key].path.replace(':jobId', jobId ?? '');

interface Asking {
  as?: Person | 'stranger';
  in?: SeededBusiness;
  sources?: readonly ExceptionSource[];
  drafts?: DraftQuoteSource;
  method?: 'GET' | 'POST';
  body?: unknown;
  deliver?: { providers: ReturnType<typeof createFakeProviders>; now?: () => Date };
  documentId?: string;
}

const ask = (
  path: string,
  { as, in: business = seeded.first, sources, drafts, method, body, deliver }: Asking = {},
) =>
  createApp({
    auth,
    photos: files,
    ...(sources ? { exceptionSources: sources } : {}),
    ...(drafts ? { draftQuotes: drafts } : {}),
    ...(deliver ? { delivery: { ...deliver, publicSiteOrigin: 'https://quotes.example.invalid' } } : {}),
  }).request(`${ORIGIN}${path}`, {
    ...(method ? { method } : {}),
    headers: {
      ...(as ? { authorization: `Bearer ${as}` } : {}),
      [BUSINESS_HEADER]: business.businessId,
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });

/** Ask a route and hold its answer to the contract, as the web app does. */
async function read<K extends ApiRouteKey>(
  key: K,
  asking: Asking & { jobId?: string },
): Promise<ApiResponse<K>> {
  const response = await ask(pathOf(key, asking.jobId), asking);
  expect(response.status, `${key} as ${asking.as}`).toBe(200);
  return API_ROUTES[key].response.parse(await response.json()) as ApiResponse<K>;
}

/** Post a command and hold its answer to the contract. */
async function command<K extends ApiRouteKey>(
  key: K,
  body: unknown,
  asking: Asking & { jobId?: string; versionId?: string; offerId?: string },
): Promise<ApiResponse<K>> {
  const path = API_ROUTES[key].path
    .replace(':jobId', asking.jobId ?? '')
    .replace(':versionId', asking.versionId ?? '')
    .replace(':offerId', asking.offerId ?? '')
    .replace(':documentId', asking.documentId ?? '');
  const response = await ask(path, { ...asking, method: 'POST', body });
  expect(response.status, `${key} as ${asking.as}`).toBe(200);
  return API_ROUTES[key].response.parse(await response.json()) as ApiResponse<K>;
}

/** The upload arm of a `jobFileUpload` answer: a file not yet stored is always given a URL. */
function granted(result: ApiResponse<'jobFileUpload'>) {
  if (!('uploadUrl' in result)) throw new Error('expected an upload URL');
  return result;
}

const titles = (cards: readonly JobCard[]) => cards.map((card) => card.title);

describe('every route under /v1', () => {
  it('answers 401 to nobody: no credential, an unknown one, and a login nobody invited', async () => {
    for (const key of Object.keys(API_ROUTES) as ApiRouteKey[]) {
      const path = pathOf(key, fixtures.first.jobs.doors);
      for (const as of [undefined, 'stranger'] as const) {
        const response = await ask(path, { as });
        expect(response.status, `${key} as ${as}`).toBe(401);
        expect(await response.json()).toEqual({ error: 'unauthenticated' });
      }
    }
    expect((await ask('/v1/no-such-route')).status).toBe(401);
  });

  it('answers 403 to someone who holds none of the route’s capabilities, as the contract lists them', async () => {
    const refused: Array<[ApiRouteKey, Person]> = [
      ['handymanWork', 'operator'],
      ['handymanWork', 'customer'],
      ['deskExceptions', 'handyman'],
      ['deskExceptions', 'customer'],
      ['deskJobs', 'handyman'],
      ['jobSheet', 'customer'],
      ['handymanInbox', 'operator'],
      ['handymanInbox', 'customer'],
      ['handymanDay', 'operator'],
      ['handymanDay', 'customer'],
      ['jobDates', 'handyman'],
      ['handymanQuote', 'operator'],
      ['handymanQuote', 'customer'],
      ['offerRespond', 'operator'],
      ['offerRespond', 'customer'],
      ['handymanOfferPack', 'operator'],
      ['handymanOfferPack', 'customer'],
      ['jobReceipt', 'operator'],
      ['jobReceipt', 'customer'],
      ['deskBrief', 'handyman'],
      ['deskBrief', 'customer'],
      ['deskHandymen', 'handyman'],
      ['handymanWeeklyStatements', 'operator'],
      ['handymanWeeklyStatements', 'customer'],
      ['founderView', 'handyman'],
      ['founderView', 'operator'],
      ['founderView', 'customer'],
      ['founderSettings', 'handyman'],
      ['founderSettings', 'operator'],
      ['founderSettings', 'customer'],
      ['jobFileUpload', 'operator'],
      ['jobFileUpload', 'customer'],
      ['jobFileStored', 'operator'],
      ['jobFileStored', 'customer'],
      ['handymanQuotePreview', 'operator'],
      ['handymanQuotePreview', 'customer'],
    ];
    for (const [key, as] of refused) {
      const post =
        key === 'offerRespond' ||
        key === 'jobReceipt' ||
        key === 'jobFileUpload' ||
        key === 'jobFileStored' ||
        key === 'handymanQuotePreview';
      const response = await ask(pathOf(key, seeded.first.jobId), {
        as,
        ...(post ? { method: 'POST' as const, body: {} } : {}),
      });
      expect(response.status, `${key} as ${as}`).toBe(403);
      expect(await response.json()).toEqual({ error: 'forbidden' });
    }
  });

  it('is never cached, and answers 404 as JSON for a path that is not a route', async () => {
    const response = await ask(pathOf('me'), { as: 'handyman' });
    expect(response.headers.get('cache-control')).toBe('no-store');
    const missing = await ask('/v1/no-such-route', { as: 'handyman' });
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ error: 'not_found' });
    expect((await ask('/nowhere')).status).toBe(404);
  });

  it('answers 500 without the reason when a read fails', async () => {
    const broken: ExceptionSource = async () => {
      throw new Error('the reason, which stays in the log');
    };
    const logged: unknown[] = [];
    const error = console.error;
    console.error = (...args: unknown[]) => void logged.push(...args);
    try {
      const response = await ask(pathOf('deskExceptions'), { as: 'operator', sources: [broken] });
      expect(response.status).toBe(500);
      expect(await response.json()).toEqual({ error: 'internal' });
    } finally {
      console.error = error;
    }
    expect(String(logged[0])).toMatch(/stays in the log/);
  });
});

describe('GET /v1/me', () => {
  it('says who is asking, where, and what they may do, as `can` answers it', async () => {
    const handyman = await read('me', { as: 'handyman' });
    expect(handyman).toMatchObject({
      businessId: seeded.first.businessId,
      businessName: 'Handy Services',
      partyId: seeded.first.parties.contractor,
      displayName: 'Test Handyman',
      roles: ['contractor'],
    });
    expect(handyman.capabilities).toContain('offers.respond');
    expect(handyman.capabilities).not.toContain('desk.view_all');

    const operator = await read('me', { as: 'operator', in: seeded.second });
    expect(operator).toMatchObject({ businessName: 'Second Test Business', roles: ['operator'] });
    expect(operator.capabilities).toEqual([
      'desk.view_all',
      'desk.reply',
      'approvals.decide',
      'threads.hold',
      'data.erase',
      'contacts.lift_stop',
      'knowledge.edit',
      'knowledge.approve',
      'knowledge.approve_reserved',
      'diaries.manage',
      'handymen.manage',
      'showcase.manage',
      'feed.manage',
    ]);
  });
});

describe('GET /v1/handyman/work', () => {
  it('lists what is in front of him: open offers, quoted jobs and booked jobs', async () => {
    const work = await read('handymanWork', { as: 'handyman' });
    expect(titles(work.offers.map((offer) => offer.job))).toEqual(['Hang three internal doors']);
    // The tap is still a draft, so it is his to approve.
    expect(titles(work.toApprove)).toEqual(['Fix the dripping kitchen tap']);
    expect(work.toApprove[0]).toMatchObject({ customerName: 'Test Customer', stage: 'scoping' });
    expect(titles(work.quoted)).toEqual(['Re-grout the bathroom tiles']);
    expect(titles(work.booked)).toEqual(['Fit a new kitchen worktop']);

    const [offer] = work.offers;
    expect(offer).toMatchObject({
      offerId: fixtures.first.openOfferId,
      skills: ['general'],
      distanceMiles: 2,
      job: {
        area: 'Nottingham NG2',
        estimatedMinutes: 240,
        photoCount: 2,
        materialCount: 2,
        stage: 'scoping',
      },
    });
    expect(new Date(offer!.expiresAt).getTime()).toBe(NOW.getTime() + 20 * 60_000);
    expect(offer).toMatchObject({
      paused: false,
      workingSecondsLeft: 1200,
      workingSecondsTotal: 1800,
      clockAt: NOW.toISOString(),
      payPence: expect.any(Number),
      payMinutes: expect.any(Number),
      outsideRadiusMiles: null,
      materialsBackPence: null,
    });
    expect(work.quoted[0]).toMatchObject({ customerName: 'Test Customer', estimatedMinutes: 210 });
  });

  it('lists a job to approve only while a draft quote waits for him, asking only about his unquoted jobs', async () => {
    const asked: Array<[string, string, readonly string[]]> = [];
    const drafts: DraftQuoteSource = async (scope, partyId, jobIds) => {
      asked.push([scope.businessId, partyId, jobIds]);
      return new Set([seeded.first.jobId, fixtures.first.jobs.grout, fixtures.first.jobs.shelves]);
    };
    const work = await read('handymanWork', { as: 'handyman', drafts });
    expect(titles(work.toApprove)).toEqual(['Fix the dripping kitchen tap']);
    expect(work.toApprove[0]).toMatchObject({ customerName: 'Test Customer', stage: 'scoping' });
    expect(titles(work.quoted)).toEqual(['Re-grout the bathroom tiles']);
    expect(asked).toEqual([[seeded.first.businessId, seeded.first.parties.contractor, [seeded.first.jobId]]]);

    asked.length = 0;
    const others = await read('handymanWork', { as: 'other', drafts });
    expect(others.toApprove).toEqual([]);
    expect(asked).toEqual([]);
  });

  it('holds nothing of another handyman’s, and no offer that was answered or ran out', async () => {
    const mine = await read('handymanWork', { as: 'handyman' });
    const everything = [...mine.offers.map((o) => o.job), ...mine.toApprove, ...mine.quoted, ...mine.booked];
    expect(titles(everything)).not.toContain('Put up shelves in the study');
    expect(titles(everything)).not.toContain('Repair the garden fence');
    expect(titles(everything)).not.toContain('Clear and refix the gutter');

    const others = await read('handymanWork', { as: 'other' });
    expect(titles(others.offers.map((offer) => offer.job))).toEqual(['Clear and refix the gutter']);
    expect(titles(others.quoted)).toEqual(['Put up shelves in the study']);
    expect(others.toApprove).toEqual([]);
    expect(others.booked).toEqual([]);
  });

  it('is one business’s work only: the same login in the other business sees that business’s jobs', async () => {
    const first = await read('handymanWork', { as: 'handyman' });
    const second = await read('handymanWork', { as: 'handyman', in: seeded.second });
    const ids = (work: typeof first) =>
      [...work.offers.map((o) => o.job), ...work.toApprove, ...work.quoted, ...work.booked].map(
        (c) => c.jobId,
      );
    expect(ids(second)).toHaveLength(4);
    expect(ids(second).filter((id) => ids(first).includes(id))).toEqual([]);
    expect(second.offers[0]?.offerId).toBe(fixtures.second.openOfferId);
  });
  it('uses the first readable customer photo after unreadable photos on offered and assigned jobs', async () => {
    await isolatedRouteFixtures(async () => {
      const jobIds = [fixtures.first.jobs.doors, fixtures.first.jobs.grout];
      for (const jobId of jobIds) {
        await withBusiness(t.db, seeded.first, async (scope) => {
          for (let n = 0; n < 2; n++) {
            const id = randomUUID();
            const storageKey = `tests/${jobId}/${id}`;
            await files.put(storageKey, new Uint8Array([n + 1]), 'image/jpeg');
            await scope.tx.insert(schema.documents).values({
              id,
              businessId: scope.businessId,
              jobId,
              kind: 'customer_photo',
              storageKey,
              durability: 'stored',
              retentionClass: 'job_record',
              createdAt: new Date(Date.now() + 60_000 + n * 1000),
            });
            await appendEvent(scope, {
              type: 'document.recorded',
              subjectId: id,
              actor: systemActor('test'),
              payload: { kind: 'customer_photo' },
              idempotencyKey: `photo:${id}`,
            });
          }
        });
      }
      const work = await read('handymanWork', { as: 'handyman' });
      for (const jobId of jobIds) {
        const card = [...work.offers.map((offer) => offer.job), ...work.quoted].find(
          (job) => job.jobId === jobId,
        );
        expect(card?.thumbnailUrl).toMatch(/^https:\/\/api\.handy-os\.example\.invalid\/object-reads\//);
        const response = await createApp({ auth, photos: files }).request(card!.thumbnailUrl!);
        expect(response.status).toBe(200);
        expect(new Uint8Array(await response.arrayBuffer())).toEqual(new Uint8Array([1]));
      }
    });
  }, 180_000);
  it('preserves the actual nonconsecutive booking days on assigned cards', async () => {
    await isolatedRouteFixtures(async () => {
      const { jobId } = await freshDraft();
      const days = ['2026-10-13', '2026-10-15'];
      await bookDraft(jobId, days);
      const work = await read('handymanWork', { as: 'handyman' });
      expect(work.toApprove.find((job) => job.jobId === jobId)).toMatchObject({
        bookingDay: days[0],
        bookingDays: days,
        bookingSlot: 'am',
      });
    });
  }, 180_000);
});

describe('GET /v1/jobs/:jobId', () => {
  it('gives the job’s handyman the work, and the door only once the job is booked and still open', async () => {
    const sheet = await read('jobSheet', { as: 'handyman', jobId: fixtures.first.jobs.grout });
    expect(sheet.viewer).toBe('assigned');
    expect(sheet.job.title).toBe('Re-grout the bathroom tiles');
    expect(sheet.scope).toEqual({
      summary: 'Rake out and re-grout the tiles round the bath, then reseal the edge.',
      version: 1,
    });
    expect(sheet.tasks.map((task) => [task.title, task.estimatedMinutes])).toEqual([
      ['Rake out the old grout', 90],
      ['Re-grout and seal', 120],
    ]);
    expect(sheet.materials).toEqual([
      { name: 'Grout, white', quantity: 2, unit: 'kg' },
      { name: 'Sanitary silicone', quantity: 1, unit: 'tube' },
    ]);
    expect(sheet.photos).toHaveLength(3);
    expect(sheet.photos[0]).toMatchObject({ kind: 'customer_photo', url: null });
    // Quoted, and not booked: the work, never whose home it is.
    expect(sheet.visit).toBeNull();
    expect(JSON.stringify(sheet)).not.toMatch(/Test Customer|Example Road|NG3 1AA|Side gate/);
    expect(sheet.lead).toMatchObject({ partyId: seeded.first.parties.contractor, name: 'Test Handyman' });
    // The chain and the event record are the desk's.
    expect(sheet.offers).toEqual([]);
    expect(sheet.timeline).toEqual([]);

    const desk = await read('jobSheet', { as: 'operator', jobId: fixtures.first.jobs.grout });
    expect(desk.visit).toMatchObject({
      customerName: 'Test Customer',
      address: { line1: '3 Example Road', postcode: 'NG3 1AA' },
      accessNotes: 'Side gate is unlocked.',
    });

    const booked = await read('jobSheet', { as: 'handyman', jobId: fixtures.first.jobs.worktop });
    expect(booked.viewer).toBe('assigned');
    expect(booked.job.stage).toBe('scheduled');
    expect(booked.visit).toEqual({
      customerName: 'Test Customer',
      address: { line1: '4 Example Road', line2: null, town: 'Nottingham', postcode: 'NG4 1AA' },
      accessNotes: 'Side gate is unlocked.',
      parkingNotes: 'On the street, outside.',
    });
  });

  it('gives the job’s handyman the work and his record, but not the door, once the job is done or cancelled', async () => {
    const jobId = fixtures.first.jobs.grout;
    const move = (from: JobStage, to: JobStage, key: string) =>
      withBusiness(t.db, seeded.first, async (scope) => {
        await scope.tx
          .update(schema.jobs)
          .set({ stage: to })
          .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)));
        await appendEvent(scope, {
          type: 'job.stage_changed',
          actor: systemActor('test'),
          subjectId: jobId,
          jobId,
          payload: { from, to },
          idempotencyKey: `test:finished-sheet:${key}`,
        });
      });
    try {
      for (const [from, to] of [
        ['quoted', 'done'],
        ['done', 'cancelled'],
      ] as const) {
        await move(from, to, to);
        const sheet = await read('jobSheet', { as: 'handyman', jobId });
        expect(sheet.viewer).toBe('assigned');
        expect(sheet.job.stage).toBe(to);
        expect(sheet.materials).toHaveLength(2);
        expect(sheet.lead).toMatchObject({ partyId: seeded.first.parties.contractor });
        expect(sheet.visit).toBeNull();
        expect(JSON.stringify(sheet)).not.toMatch(/Test Customer|Example Road|NG3 1AA|Side gate/);

        const desk = await read('jobSheet', { as: 'operator', jobId });
        expect(desk.visit?.accessNotes).toBe('Side gate is unlocked.');
      }
    } finally {
      await move('cancelled', 'quoted', 'restored');
    }
  });

  it('gives a handyman who has only been offered the job the work and the area, never whose home it is', async () => {
    const sheet = await read('jobSheet', { as: 'handyman', jobId: fixtures.first.jobs.doors });
    expect(sheet.viewer).toBe('offered');
    expect(sheet.job.area).toBe('Nottingham NG2');
    expect(sheet.materials).toHaveLength(2);
    expect(sheet.photos).toHaveLength(2);
    expect(sheet.visit).toBeNull();
    expect(sheet.lead).toBeNull();
    expect(JSON.stringify(sheet)).not.toMatch(/Test Customer|Example Road|NG2 1AA/);
  });

  it('gives the desk the offer chain and what has happened, from the event record', async () => {
    const sheet = await read('jobSheet', { as: 'operator', jobId: fixtures.first.jobs.fence });
    expect(sheet.viewer).toBe('desk');
    expect(sheet.visit?.customerName).toBe('Test Customer');
    expect(sheet.lead).toBeNull();
    expect(sheet.offers.map((o) => [o.rank, o.contractorName, o.response])).toEqual([
      [1, 'Test Handyman', 'declined'],
      [2, 'Test Handyman Two', 'timed_out'],
    ]);
    expect(sheet.timeline.map((event) => event.type)).toEqual([
      'job.created',
      'job.stage_changed',
      'task.created',
      'task.created',
      'document.recorded',
      'document.recorded',
      'quote.opened',
      'quote.version_drafted',
      'quote.line_priced',
      'offer.made',
      'offer.responded',
      'offer.made',
      'offer.responded',
      'exception.raised',
    ]);
    expect(new Set(sheet.timeline.map((event) => event.actor))).toEqual(new Set(['system', 'agent']));
  });

  it('lists the tasks in the order they were recorded, though one transaction wrote them at one moment', async () => {
    const recorded: Array<[keyof DashboardFixtures['jobs'], string[]]> = [
      ['doors', ['Hang three doors', 'Fit handles and latches']],
      ['grout', ['Rake out the old grout', 'Re-grout and seal']],
      ['fence', ['Replace two fence panels', 'Reset the loose post']],
    ];
    for (const business of [seeded.first, seeded.second]) {
      const jobs = business === seeded.first ? fixtures.first.jobs : fixtures.second.jobs;
      for (const [name, tasks] of recorded) {
        const sheet = await read('jobSheet', { as: 'operator', in: business, jobId: jobs[name] });
        expect(sheet.tasks.map((task) => task.title)).toEqual(tasks);
      }
    }
  });

  it('answers 404 for a job that is none of his, one that is not a job, and another business’s', async () => {
    const none: Array<[Person, string, SeededBusiness?]> = [
      // Another handyman's job; one he declined; one whose offer to him ran out.
      ['handyman', fixtures.first.jobs.shelves],
      ['handyman', fixtures.first.jobs.fence],
      ['handyman', fixtures.first.jobs.gutter],
      ['handyman', 'not-a-job-id'],
      ['handyman', '00000000-0000-4000-8000-000000000000'],
      // The other business's job, asked for in this one, and this one's asked for in the other.
      ['operator', fixtures.second.jobs.fence],
      ['operator', fixtures.first.jobs.fence, seeded.second],
      ['handyman', fixtures.second.jobs.grout],
    ];
    for (const [as, jobId, business] of none) {
      const response = await ask(pathOf('jobSheet', jobId), { as, ...(business ? { in: business } : {}) });
      expect(response.status, `${as} ${jobId}`).toBe(404);
      expect(await response.json()).toEqual({ error: 'not_found' });
    }
  });
});

describe('GET /v1/desk/exceptions', () => {
  it('lists the jobs nobody holds after the offer chain ran out, the longest wait first, with the chain', async () => {
    const { items } = await read('deskExceptions', { as: 'operator' });
    expect(items.map((item) => [item.kind, item.job?.title])).toEqual([
      ['unassigned', 'Replace a cracked window pane'],
      ['unassigned', 'Repair the garden fence'],
    ]);
    const [window, fence] = items;
    expect(window).toMatchObject({
      id: `unassigned:${fixtures.first.jobs.window}`,
      reason: 'nobody_to_offer',
      offers: [],
      customerName: 'Test Customer',
      since: new Date(NOW.getTime() - 180 * 60_000).toISOString(),
    });
    expect(fence).toMatchObject({ reason: 'offers_ran_out', job: { area: 'Nottingham NG5' } });
    expect(window?.kind === 'unassigned' && window.handymen.map((h) => h.name)).toContain('Test Handyman');
    expect(fence?.kind === 'unassigned' && fence.offers.map((o) => o.response)).toEqual([
      'declined',
      'timed_out',
    ]);
  });

  it('holds no job that needs no decision: one still being offered round, one the desk has since assigned', async () => {
    const { items } = await read('deskExceptions', { as: 'owner' });
    const waiting = items.map((item) => item.job?.jobId);
    expect(waiting).not.toContain(fixtures.first.jobs.gutter);
    expect(waiting).not.toContain(fixtures.first.jobs.worktop);
    expect(waiting).not.toContain(fixtures.first.jobs.doors);
  });

  it('is one business’s queue only', async () => {
    const { items } = await read('deskExceptions', { as: 'operator', in: seeded.second });
    expect(items.map((item) => item.job?.jobId).sort()).toEqual(
      [fixtures.second.jobs.window, fixtures.second.jobs.fence].sort(),
    );
  });

  it('ranks what a lane adds with the table: the most urgent first, and the longest wait when they are equal', async () => {
    const { items: own } = await read('deskExceptions', { as: 'operator' });
    const job = own[0]!.job;
    const lanes: ExceptionSource = async (_scope, now) => [
      {
        id: 'held:complaint-1',
        kind: 'held',
        job,
        customerName: 'Test Customer',
        since: new Date(now.getTime() - 120 * 60_000).toISOString(),
        urgency: 30,
        assignee: 'desk',
        reason: 'complaint',
      },
      {
        id: 'outside_guardrails:quote-1',
        kind: 'outside_guardrails',
        job,
        customerName: 'Test Customer',
        since: new Date(now.getTime() - 600 * 60_000).toISOString(),
        urgency: 50,
        assignee: 'desk',
        handymanName: 'Test Handyman',
        estimatedMinutes: 120,
        proposedMinutes: 180,
        stepMinutes: 30,
        maxSteps: 1,
        reason: 'time_outside_steps',
      },
    ];
    const { items } = await read('deskExceptions', { as: 'operator', sources: [lanes] });
    expect(items.map((item: ExceptionItem) => item.id)).toEqual([
      `unassigned:${fixtures.first.jobs.window}`,
      `unassigned:${fixtures.first.jobs.fence}`,
      'outside_guardrails:quote-1',
      'held:complaint-1',
    ]);
  });
});

describe('Ben’s call to a new lead on the desk (WP2)', () => {
  it.each(['', '[Customer]: What time is he coming tomorrow?\n[Ben]: I will check with him.'])(
    'shows a call card with available call words: %s',
    async (words) => {
      await isolatedRouteFixtures(async () => {
        const [conversation] = await t.admin<{ id: string }>(
          'select id from conversations where business_id = $1 limit 1',
          [seeded.first.businessId],
        );
        const callTurnId = randomUUID();
        const key = `call_on_handyman_job:${callTurnId}`;
        await withBusiness(t.db, seeded.first, async (scope) => {
          const [original] = await scope.tx
            .select()
            .from(schema.turns)
            .where(
              and(
                eq(schema.turns.businessId, scope.businessId),
                eq(schema.turns.conversationId, conversation!.id),
              ),
            )
            .limit(1);
          await scope.tx.insert(schema.turns).values({
            ...original!,
            id: callTurnId,
            direction: 'inbound',
            channel: 'call',
            body: words,
            media: [],
            deliveryId: null,
            occurredAt: new Date(original!.occurredAt.getTime() + 1000),
          });
          await appendEvent(scope, {
            type: 'turn.recorded',
            subjectId: callTurnId,
            actor: systemActor('test'),
            payload: { conversationId: conversation!.id, direction: 'inbound', channel: 'call' },
            idempotencyKey: `test:${callTurnId}`,
          });
          await raiseException(scope, {
            kind: 'held',
            reason: 'call_on_handyman_job',
            key,
            conversationId: conversation!.id,
            jobId: null,
            urgency: 70,
            context: { callTurnId },
            by: systemActor('test'),
            at: NOW,
          });
        });
        try {
          const { items } = await read('deskExceptions', { as: 'operator' });
          expect(items.find((item) => item.id === key)).toMatchObject({
            kind: 'held',
            reason: 'call_on_handyman_job',
            ...(words ? { callWords: words } : {}),
          });
          if (!words) expect(items.find((item) => item.id === key)).not.toHaveProperty('callWords');
        } finally {
          await withBusiness(t.db, seeded.first, (scope) =>
            resolveException(scope, { key, resolution: 'cleared', by: systemActor('test'), at: NOW }),
          );
        }
      });
    },
  );

  it('shows the call task with its enquiry reference, contact and opening message', async () => {
    await isolatedRouteFixtures(async () => {
      const [conversation] = await t.admin<{ id: string }>(
        'select id from conversations where business_id = $1 limit 1',
        [seeded.first.businessId],
      );
      const [firstTurn] = await t.admin<{ id: string; body: string }>(
        'select id, body from turns where business_id = $1 and conversation_id = $2 limit 1',
        [seeded.first.businessId, conversation!.id],
      );
      expect(firstTurn).toBeDefined();
      const secondTurnId = randomUUID();
      const documentId = randomUUID();
      const storageKey = `tests/call-task/${documentId}`;
      await files.put(storageKey, new Uint8Array([1, 2, 3]), 'image/jpeg');
      await withBusiness(t.db, seeded.first, async (scope) => {
        const [original] = await scope.tx
          .select()
          .from(schema.turns)
          .where(and(eq(schema.turns.businessId, scope.businessId), eq(schema.turns.id, firstTurn!.id)));
        await scope.tx.insert(schema.documents).values({
          id: documentId,
          businessId: scope.businessId,
          kind: 'customer_photo',
          storageKey,
          durability: 'stored',
          retentionClass: 'conversation',
        });
        await appendEvent(scope, {
          type: 'document.recorded',
          subjectId: documentId,
          actor: systemActor('test'),
          payload: { kind: 'customer_photo' },
          idempotencyKey: `test:${documentId}`,
        });
        await scope.tx.insert(schema.turns).values({
          ...original!,
          id: secondTurnId,
          direction: 'inbound',
          body: 'Here is the door photo.',
          media: [documentId],
          deliveryId: null,
          occurredAt: new Date(original!.occurredAt.getTime() + 1000),
        });
        await appendEvent(scope, {
          type: 'turn.recorded',
          subjectId: secondTurnId,
          actor: systemActor('test'),
          payload: { conversationId: conversation!.id, direction: 'inbound', channel: original!.channel },
          idempotencyKey: `test:${secondTurnId}`,
        });
      });
      const key = `call_task:${conversation!.id}`;
      await withBusiness(t.db, seeded.first, (scope) =>
        raiseException(scope, {
          kind: 'held',
          reason: 'call_task',
          key,
          conversationId: conversation!.id,
          jobId: null,
          urgency: 85,
          context: {
            callTask: {
              firstTurnId: firstTurn!.id,
              turnIds: [firstTurn!.id, secondTurnId],
              dueAt: new Date(NOW.getTime() + 15 * 60_000).toISOString(),
              outOfHours: false,
              mediaCount: 1,
              formFields: ['name', 'phone', 'message'],
            },
          },
          by: systemActor('test'),
          at: NOW,
        }),
      );
      try {
        const { items } = await read('deskExceptions', { as: 'operator' });
        const task = items.find((item) => item.kind === 'held' && item.reason === 'call_task');
        expect(task).toMatchObject({
          kind: 'held',
          reason: 'call_task',
          callTask: {
            conversationId: conversation!.id,
            message: `${firstTurn!.body}\n\nHere is the door photo.`,
            media: [{ documentId, url: expect.any(String) }],
            contact: expect.any(Array),
            ...(firstTurn ? { firstTurnId: firstTurn.id } : {}),
            dueAt: new Date(NOW.getTime() + 15 * 60_000).toISOString(),
            outOfHours: false,
            mediaCount: 1,
            formFields: ['name', 'phone', 'message'],
          },
        });
      } finally {
        await withBusiness(t.db, seeded.first, (scope) =>
          resolveException(scope, { key, resolution: 'cleared', by: systemActor('test'), at: NOW }),
        );
      }
    });
  });
});

describe('POST /v1/desk/exceptions', () => {
  const payments = createFakePaymentProvider({ now: () => NOW });
  const post = (
    key: 'resolveException' | 'reassignException',
    exceptionId: string,
    body: unknown,
    asking: Asking & { refunds?: PaymentProvider | null } = {},
  ) => {
    const { as, in: business = seeded.first, sources, refunds = payments } = asking;
    const path = API_ROUTES[key].path.replace(':exceptionId', encodeURIComponent(exceptionId));
    return createApp({
      auth,
      ...(sources ? { exceptionSources: sources } : {}),
      ...(refunds ? { payments: refunds } : {}),
    }).request(`${ORIGIN}${path}`, {
      method: 'POST',
      headers: {
        ...(as ? { authorization: `Bearer ${as}` } : {}),
        [BUSINESS_HEADER]: business.businessId,
        'content-type': 'application/json',
      },
      body: JSON.stringify(body),
    });
  };
  const close = (key: string) =>
    withBusiness(t.db, seeded.first, (scope) =>
      resolveException(scope, { key, resolution: 'cleared', by: systemActor('test') }),
    );
  const receive = (jobId: string, grossPence: number, reference: string) =>
    withBusiness(t.db, seeded.first, async (scope) => {
      const invoice = await issueInvoice(scope, {
        jobId,
        lines: [pricedLine('general_repairs', 'labour', grossPence)],
        paymentOption: 'pay_in_full',
        by: systemActor('test'),
      });
      await recordCustomerPayment(scope, {
        invoiceId: invoice.invoiceId,
        amountPence: invoice.totalGrossPence,
        provider: 'fake',
        providerReference: reference,
        receivedAt: NOW,
        by: systemActor('test'),
      });
      return invoice.totalGrossPence;
    });
  const taken = (jobId: string) =>
    withBusiness(t.db, seeded.first, async (scope) => {
      const sales = await accountBalance(scope, 'sales', { jobId });
      const vat = await accountBalance(scope, 'vat_control', { jobId });
      return sales + vat;
    });

  it('a refund above £250 is the founder’s: handed back to Ben, it goes back to the founder to decide', async () => {
    const subjectId = randomUUID();
    const key = exceptionKey.refund(subjectId);
    await withBusiness(t.db, seeded.first, (scope) =>
      raiseRefund(scope, {
        jobId: fixtures.first.jobs.worktop,
        subjectId,
        amountPence: 30_000,
        by: systemActor('test'),
      }),
    );
    try {
      const { items } = await read('deskExceptions', { as: 'operator' });
      expect(items.find((item) => item.id === key)).toMatchObject({
        kind: 'refund',
        assignee: 'founder',
        amountPence: 30_000,
        urgency: 80,
      });
      expect(
        (await post('resolveException', key, { resolution: 'refunded' }, { as: 'operator' })).status,
      ).toBe(403);
      expect((await post('reassignException', key, { to: 'desk' }, { as: 'operator' })).status).toBe(403);
      const handed = await post('reassignException', key, { to: 'desk' }, { as: 'owner' });
      expect(handed.status).toBe(200);
      expect(await handed.json()).toEqual({ id: key, outcome: 'reassigned' });
      const paid = await receive(fixtures.first.jobs.worktop, 36_000, `refund-${subjectId}`);
      const before = await taken(fixtures.first.jobs.worktop);
      expect(before).toBe(paid);
      const marked = await post('resolveException', key, { resolution: 'refunded' }, { as: 'operator' });
      expect(marked.status).toBe(200);
      expect(await marked.json()).toEqual({ id: key, outcome: 'reassigned' });
      expect(await taken(fixtures.first.jobs.worktop)).toBe(before);
      const again = await read('deskExceptions', { as: 'operator' });
      expect(again.items.find((item) => item.id === key)).toMatchObject({ assignee: 'founder' });
      const resolved = await post('resolveException', key, { resolution: 'refunded' }, { as: 'owner' });
      expect(resolved.status).toBe(200);
      expect(await resolved.json()).toEqual({ id: key, outcome: 'resolved' });
      expect(await taken(fixtures.first.jobs.worktop)).toBe(before - 30_000);
      const after = await read('deskExceptions', { as: 'operator' });
      expect(after.items.map((item) => item.id)).not.toContain(key);
    } finally {
      await close(key);
    }
  });

  it('a held card closes only with a note of how it was settled, and the note stays on the row', async () => {
    const checkoutId = randomUUID();
    const raised = await withBusiness(t.db, seeded.first, (scope) =>
      raisePaidVersionReplaced(scope, {
        jobId: fixtures.first.jobs.doors,
        checkoutId,
        by: systemActor('test'),
      }),
    );
    const key = raised.key;
    try {
      const bare = await post('resolveException', key, { resolution: 'cleared' }, { as: 'operator' });
      expect(bare.status).toBe(400);
      const settled = await post(
        'resolveException',
        key,
        { resolution: 'cleared', note: 'Refunded the difference by card.' },
        { as: 'operator' },
      );
      expect(settled.status).toBe(200);
      const { items } = await read('deskExceptions', { as: 'operator' });
      expect(items.map((item) => item.id)).not.toContain(key);
      const rows = await withBusiness(t.db, seeded.first, (scope) =>
        scope.tx
          .select({ note: schema.exceptions.resolutionNote })
          .from(schema.exceptions)
          .where(eq(schema.exceptions.publicKey, key)),
      );
      expect(rows).toEqual([{ note: 'Refunded the difference by card.' }]);
    } finally {
      await close(key);
    }
  });

  it('offers a job nobody took round again, and refuses that for any other card or with another act', async () => {
    const key = `unassigned:${fixtures.first.jobs.fence}`;
    const again = await post('reassignException', key, { reoffer: true }, { as: 'operator' });
    expect(again.status).toBe(200);
    expect(await again.json()).toEqual({ id: key, outcome: 'escalated' });
    const { items } = await read('deskExceptions', { as: 'operator' });
    expect(items.map((item) => item.id)).toContain(key);
    expect(
      (await post('reassignException', key, { reoffer: true, to: 'founder' }, { as: 'operator' })).status,
    ).toBe(400);

    const subjectId = randomUUID();
    const complaint = exceptionKey.complaint(subjectId);
    await withBusiness(t.db, seeded.first, (scope) =>
      raiseComplaint(scope, { jobId: fixtures.first.jobs.doors, subjectId, by: systemActor('test') }),
    );
    try {
      expect((await post('reassignException', complaint, { reoffer: true }, { as: 'operator' })).status).toBe(
        400,
      );
    } finally {
      await close(complaint);
    }
  });

  it('leaves a job the founder holds to the founder: the operator can neither place it nor offer it round', async () => {
    const key = `unassigned:${fixtures.first.jobs.window}`;
    expect((await post('reassignException', key, { to: 'founder' }, { as: 'owner' })).status).toBe(200);
    try {
      expect((await post('reassignException', key, { reoffer: true }, { as: 'operator' })).status).toBe(403);
      expect(
        (
          await post(
            'reassignException',
            key,
            { contractorPartyId: seeded.first.parties.contractor },
            { as: 'operator' },
          )
        ).status,
      ).toBe(403);
      const { items } = await read('deskExceptions', { as: 'operator' });
      expect(items.find((item) => item.id === key)).toMatchObject({ assignee: 'founder' });
    } finally {
      await post('reassignException', key, { to: 'desk' }, { as: 'owner' });
    }
  });

  it('a complaint the operator resolves leaves the queue, and a missing exception is 404', async () => {
    const subjectId = randomUUID();
    const key = exceptionKey.complaint(subjectId);
    await withBusiness(t.db, seeded.first, (scope) =>
      raiseComplaint(scope, { jobId: fixtures.first.jobs.doors, subjectId, by: systemActor('test') }),
    );
    try {
      const missingNote = await post('resolveException', key, { resolution: 'cleared' }, { as: 'operator' });
      expect(missingNote.status).toBe(400);
      const resolved = await post(
        'resolveException',
        key,
        { resolution: 'cleared', note: 'Booked a no-charge return visit.' },
        { as: 'operator' },
      );
      expect(resolved.status).toBe(200);
      const [closed] = await withBusiness(t.db, seeded.first, (scope) =>
        scope.tx
          .select({ resolutionNote: schema.exceptions.resolutionNote })
          .from(schema.exceptions)
          .where(
            and(
              eq(schema.exceptions.businessId, seeded.first.businessId),
              eq(schema.exceptions.publicKey, key),
            ),
          ),
      );
      expect(closed?.resolutionNote).toBe('Booked a no-charge return visit.');
      const { items } = await read('deskExceptions', { as: 'operator' });
      expect(items.map((item) => item.id)).not.toContain(key);
      const missing = await post(
        'resolveException',
        exceptionKey.complaint(randomUUID()),
        { resolution: 'cleared' },
        {
          as: 'operator',
        },
      );
      expect(missing.status).toBe(404);
      expect(await missing.json()).toEqual({ error: 'not_found' });
    } finally {
      await close(key);
    }
  });

  it('posts a refund Ben resolves, and leaves the card open when the job has not received that much', async () => {
    const subjectId = randomUUID();
    const key = exceptionKey.refund(subjectId);
    const jobId = fixtures.first.jobs.doors;
    await withBusiness(t.db, seeded.first, (scope) =>
      raiseRefund(scope, { jobId, subjectId, amountPence: 4_000, by: systemActor('test') }),
    );
    try {
      const refused = await post('resolveException', key, { resolution: 'refunded' }, { as: 'operator' });
      expect(refused.status).toBe(400);
      expect((await read('deskExceptions', { as: 'operator' })).items.map((item) => item.id)).toContain(key);
      const declined = await post('resolveException', key, { resolution: 'declined' }, { as: 'operator' });
      expect(declined.status).toBe(200);
      expect(await taken(jobId)).toBe(0);
    } finally {
      await close(key);
    }

    const priced = randomUUID();
    const pricedKey = exceptionKey.refund(priced);
    await receive(jobId, 10_000, `refund-${priced}`);
    await withBusiness(t.db, seeded.first, (scope) =>
      raiseRefund(scope, { jobId, subjectId: priced, amountPence: 4_000, by: systemActor('test') }),
    );
    const before = await taken(jobId);
    const resolved = await post(
      'resolveException',
      pricedKey,
      { resolution: 'refunded' },
      { as: 'operator' },
    );
    expect(resolved.status).toBe(200);
    expect(await taken(jobId)).toBe(before - 4_000);
  });

  it('posts a refund only once the provider confirms it, and keeps the card and its reason when it does not', async () => {
    const subjectId = randomUUID();
    const key = exceptionKey.refund(subjectId);
    const jobId = fixtures.first.jobs.grout;
    await receive(jobId, 10_000, `refund-${subjectId}`);
    await withBusiness(t.db, seeded.first, (scope) =>
      raiseRefund(scope, { jobId, subjectId, amountPence: 2_500, by: systemActor('test') }),
    );
    const before = await taken(jobId);
    const unconfigured = await post(
      'resolveException',
      key,
      { resolution: 'refunded' },
      { as: 'operator', refunds: null },
    );
    expect(unconfigured.status).toBe(503);
    payments.failRefunds('insufficient_funds');
    try {
      const failed = await post(
        'resolveException',
        key,
        { resolution: 'refunded', refundReason: 'complaint' },
        { as: 'operator' },
      );
      expect(failed.status).toBe(502);
      expect(await failed.json()).toEqual({ error: 'refund_failed' });
    } finally {
      payments.failRefunds(null);
    }
    expect(await taken(jobId)).toBe(before);
    const { items } = await read('deskExceptions', { as: 'operator' });
    expect(items.find((item) => item.id === key)).toMatchObject({
      kind: 'refund',
      refundFailed: 'insufficient_funds',
    });
    const resolved = await post(
      'resolveException',
      key,
      { resolution: 'refunded', refundReason: 'goodwill' },
      { as: 'operator' },
    );
    expect(resolved.status).toBe(200);
    expect(
      await t.admin(
        `select e.payload from events e join exceptions x on x.business_id = e.business_id and x.id = e.subject_id
        where x.public_key = $1 and e.type = 'exception.resolved'`,
        [key],
      ),
    ).toEqual([{ payload: { resolution: 'refunded', refundReason: 'goodwill' } }]);
    expect(await taken(jobId)).toBe(before - 2_500);
    expect((await read('deskExceptions', { as: 'operator' })).items.map((item) => item.id)).not.toContain(
      key,
    );
  });

  it('takes a refund the provider cancelled as a refusal: the card can be closed, and a retry asks anew', async () => {
    const subjectId = randomUUID();
    const key = exceptionKey.refund(subjectId);
    const jobId = fixtures.first.jobs.fence;
    await receive(jobId, 10_000, `refund-${subjectId}`);
    await withBusiness(t.db, seeded.first, (scope) =>
      raiseRefund(scope, { jobId, subjectId, amountPence: 2_000, by: systemActor('test') }),
    );
    const before = await taken(jobId);
    const asked: string[] = [];
    const cancelling: PaymentProvider = {
      ...payments,
      refundPayment: async (request) => {
        asked.push(request.idempotencyKey);
        return { ...(await payments.refundPayment(request)), status: 'cancelled', succeededAt: null };
      },
    };
    const first = await post(
      'resolveException',
      key,
      { resolution: 'refunded' },
      { as: 'operator', refunds: cancelling },
    );
    expect(first.status).toBe(502);
    const card = (await read('deskExceptions', { as: 'operator' })).items.find((item) => item.id === key);
    expect(card).toMatchObject({ refundFailed: 'refund_cancelled' });
    expect(card).not.toHaveProperty('pendingPence');
    expect(
      (
        await post(
          'resolveException',
          key,
          { resolution: 'refunded' },
          { as: 'operator', refunds: cancelling },
        )
      ).status,
    ).toBe(502);
    expect(new Set(asked).size).toBe(2);
    expect(await taken(jobId)).toBe(before);
    expect((await post('resolveException', key, { resolution: 'declined' }, { as: 'operator' })).status).toBe(
      200,
    );
  });

  it('refuses a retry of a pending complaint refund for another amount, and posts what the provider confirmed', async () => {
    const subjectId = randomUUID();
    const key = exceptionKey.complaint(subjectId);
    const jobId = fixtures.first.jobs.window;
    await receive(jobId, 20_000, `refund-${subjectId}`);
    await withBusiness(t.db, seeded.first, (scope) =>
      raiseComplaint(scope, { jobId, subjectId, by: systemActor('test') }),
    );
    const before = await taken(jobId);
    const asked: number[] = [];
    const lost: PaymentProvider = {
      ...payments,
      refundPayment: (request) => {
        asked.push(request.amountPence);
        return Promise.reject(new Error('the provider did not answer'));
      },
    };
    const confirming: PaymentProvider = {
      ...payments,
      refundPayment: async (request) => {
        asked.push(request.amountPence);
        return { ...(await payments.refundPayment(request)), amountPence: 9_000 };
      },
    };
    const refund = (
      amountPence: number,
      refunds: PaymentProvider,
      refundReason: 'goodwill' | 'complaint' = 'complaint',
    ) =>
      post(
        'resolveException',
        key,
        { resolution: 'refunded', amountPence, refundReason, note: 'Arranged a no-charge return visit.' },
        { as: 'operator', refunds },
      );
    expect((await refund(10_000, lost, 'goodwill')).status).toBe(502);
    expect((await refund(5_000, confirming)).status).toBe(400);
    expect((await refund(30_000, confirming)).status).toBe(400);
    expect((await post('resolveException', key, { resolution: 'cleared' }, { as: 'operator' })).status).toBe(
      400,
    );
    expect(asked).toEqual([10_000]);
    expect(
      (await read('deskExceptions', { as: 'operator' })).items.filter(
        (item) => item.kind === 'refund' && item.job?.jobId === jobId,
      ),
    ).toEqual([]);
    expect(await taken(jobId)).toBe(before);
    expect(
      (await read('deskExceptions', { as: 'operator' })).items.find((item) => item.id === key),
    ).toMatchObject({ refundFailed: 'refund_pending', pendingPence: 10_000 });
    expect((await refund(10_000, confirming)).status).toBe(200);
    expect(asked).toEqual([10_000, 10_000]);
    expect(await taken(jobId)).toBe(before - 9_000);
    expect(
      await t.admin(
        `select e.payload from events e join exceptions x on x.business_id = e.business_id and x.id = e.subject_id
          where x.public_key = $1 and e.type = 'exception.resolved'`,
        [key],
      ),
    ).toEqual([{ payload: { resolution: 'refunded', refundReason: 'goodwill' } }]);
  });

  it('keeps the card open as pending when the provider’s answer never comes, and a retry asks after the same refund', async () => {
    const subjectId = randomUUID();
    const key = exceptionKey.refund(subjectId);
    const jobId = fixtures.first.jobs.gutter;
    await receive(jobId, 10_000, `refund-${subjectId}`);
    await withBusiness(t.db, seeded.first, (scope) =>
      raiseRefund(scope, { jobId, subjectId, amountPence: 3_000, by: systemActor('test') }),
    );
    const before = await taken(jobId);
    const asked: string[] = [];
    const lost: PaymentProvider = {
      ...payments,
      refundPayment: (request) => {
        asked.push(request.idempotencyKey);
        return Promise.reject(new Error('the provider did not answer'));
      },
    };
    const failed = await post(
      'resolveException',
      key,
      { resolution: 'refunded' },
      { as: 'operator', refunds: lost },
    );
    expect(failed.status).toBe(502);
    expect(await failed.json()).toEqual({ error: 'refund_failed' });
    expect(await taken(jobId)).toBe(before);
    expect(
      (await read('deskExceptions', { as: 'operator' })).items.find((item) => item.id === key),
    ).toMatchObject({ refundFailed: 'refund_pending' });

    const retried: PaymentProvider = {
      ...payments,
      refundPayment: (request) => {
        asked.push(request.idempotencyKey);
        return payments.refundPayment(request);
      },
    };
    const resolved = await post(
      'resolveException',
      key,
      { resolution: 'refunded' },
      { as: 'operator', refunds: retried },
    );
    expect(resolved.status).toBe(200);
    expect(asked).toHaveLength(2);
    expect(asked[1]).toBe(asked[0]);
    expect(await taken(jobId)).toBe(before - 3_000);
  });

  it('closes the card when the provider’s refund webhook has already posted the refund', async () => {
    const subjectId = randomUUID();
    const key = exceptionKey.refund(subjectId);
    const jobId = fixtures.first.jobs.gutter;
    await withBusiness(t.db, seeded.first, (scope) =>
      raiseRefund(scope, { jobId, subjectId, amountPence: 1_500, by: systemActor('test') }),
    );
    const before = await taken(jobId);
    const webhookFirst: PaymentProvider = {
      ...payments,
      refundPayment: async (request) => {
        const confirmed = await payments.refundPayment(request);
        await withBusiness(t.db, seeded.first, async (scope) => {
          await refundCustomer(scope, {
            jobId,
            amountPence: confirmed.amountPence,
            by: systemActor('payment-provider'),
            at: new Date(),
            idempotencyKey: request.ledgerKey!,
          });
          await resolveException(scope, { key, resolution: 'refunded', by: systemActor('payment-provider') });
        });
        return confirmed;
      },
    };
    const resolved = await post(
      'resolveException',
      key,
      { resolution: 'refunded' },
      { as: 'operator', refunds: webhookFirst },
    );
    expect(resolved.status).toBe(200);
    expect(await taken(jobId)).toBe(before - 1_500);
  });

  it('counts every refund on a job towards Ben’s £250: one that would take it past is the founder’s', async () => {
    const jobId = fixtures.first.jobs.shelves;
    const first = randomUUID();
    await receive(jobId, 40_000, `refund-${first}`);
    await withBusiness(t.db, seeded.first, (scope) =>
      raiseRefund(scope, { jobId, subjectId: first, amountPence: 20_000, by: systemActor('test') }),
    );
    const before = await taken(jobId);
    expect(
      (
        await post(
          'resolveException',
          exceptionKey.refund(first),
          { resolution: 'refunded' },
          { as: 'operator' },
        )
      ).status,
    ).toBe(200);
    expect(await taken(jobId)).toBe(before - 20_000);

    const raised = await ask(pathOf('raiseJobRefund', jobId), {
      method: 'POST',
      as: 'operator',
      body: { amountPence: 10_000, reason: 'goodwill' },
    });
    expect(await raised.json()).toEqual({
      id: exceptionKey.refund(`raised:${jobId}:10000`),
      assignee: 'founder',
    });
    await close(exceptionKey.refund(`raised:${jobId}:10000`));

    const askedId = `held_${randomUUID()}`;
    await withBusiness(t.db, seeded.first, (scope) =>
      raiseConversationHolds(scope, {
        jobId,
        conversationId: seeded.first.conversationId,
        held: [{ id: askedId, exception: 'refund', asked: 'Please refund £100' }],
        by: systemActor('test'),
      }),
    );
    expect(
      (await read('deskExceptions', { as: 'operator' })).items.find(
        (item) => item.id === exceptionKey.refund(askedId),
      ),
    ).toMatchObject({ assignee: 'founder', amountPence: 10_000 });
    await close(exceptionKey.refund(askedId));

    const second = randomUUID();
    const secondKey = exceptionKey.refund(second);
    await withBusiness(t.db, seeded.first, (scope) =>
      raiseRefund(scope, { jobId, subjectId: second, amountPence: 10_000, by: systemActor('test') }),
    );
    const marked = await post('resolveException', secondKey, { resolution: 'refunded' }, { as: 'operator' });
    expect(await marked.json()).toEqual({ id: secondKey, outcome: 'reassigned' });
    expect(await taken(jobId)).toBe(before - 20_000);

    const complaint = randomUUID();
    await withBusiness(t.db, seeded.first, (scope) =>
      raiseComplaint(scope, { jobId, subjectId: complaint, by: systemActor('test') }),
    );
    const sent = await post(
      'resolveException',
      exceptionKey.complaint(complaint),
      {
        resolution: 'refunded',
        amountPence: 6_000,
        note: 'Customer refund sent for the agreed remedy.',
      },
      { as: 'operator' },
    );
    expect(sent.status).toBe(200);
    expect(await taken(jobId)).toBe(before - 20_000);
    const { items } = await read('deskExceptions', { as: 'operator' });
    expect(
      items
        .filter((item) => item.kind === 'refund' && item.job?.jobId === jobId)
        .map((item) => item.assignee),
    ).toEqual(['founder', 'founder']);
    await close(secondKey);
    for (const item of items)
      if (item.kind === 'refund' && item.job?.jobId === jobId && item.id !== secondKey) await close(item.id);
  });

  it('a complaint Ben refunds above £250 becomes the founder’s card, and nothing is posted', async () => {
    const subjectId = randomUUID();
    const key = exceptionKey.complaint(subjectId);
    const jobId = fixtures.first.jobs.fence;
    await withBusiness(t.db, seeded.first, (scope) =>
      raiseComplaint(scope, { jobId, subjectId, by: systemActor('test') }),
    );
    const before = await taken(jobId);
    const resolved = await post(
      'resolveException',
      key,
      {
        resolution: 'refunded',
        amountPence: 30_000,
        note: 'Sent to founder to decide the customer refund.',
      },
      { as: 'operator' },
    );
    expect(resolved.status).toBe(200);
    expect(await taken(jobId)).toBe(before);
    const { items } = await read('deskExceptions', { as: 'operator' });
    expect(items.map((item) => item.id)).not.toContain(key);
    expect(items.find((item) => item.kind === 'refund' && item.job?.jobId === jobId)).toMatchObject({
      assignee: 'founder',
      amountPence: 30_000,
    });
  });

  it('lets Ben open a complaint and a refund from the job, and a handyman cannot', async () => {
    const jobId = fixtures.first.jobs.gutter;
    const complaint = await ask(pathOf('raiseJobComplaint', jobId), {
      method: 'POST',
      as: 'operator',
      body: {},
    });
    expect(complaint.status).toBe(200);
    const opened = (await complaint.json()) as { id: string; assignee: string };
    expect(opened).toEqual({ id: exceptionKey.complaint(`raised:${jobId}`), assignee: 'desk' });
    const again = await ask(pathOf('raiseJobComplaint', jobId), { method: 'POST', as: 'operator', body: {} });
    expect(await again.json()).toEqual(opened);

    // WP9 (PRD 26): a refund is asked for with its reason, a closed word, or not at all.
    for (const body of [{ amountPence: 30_000 }, { amountPence: 30_000, reason: 'felt like it' }]) {
      const refused = await ask(pathOf('raiseJobRefund', jobId), { method: 'POST', as: 'operator', body });
      expect(refused.status).toBe(400);
    }
    const refund = await ask(pathOf('raiseJobRefund', jobId), {
      method: 'POST',
      as: 'operator',
      body: { amountPence: 30_000, reason: 'work_not_done' },
    });
    expect(await refund.json()).toEqual({
      id: exceptionKey.refund(`raised:${jobId}:30000`),
      assignee: 'founder',
    });
    expect(
      (await ask(pathOf('raiseJobComplaint', jobId), { method: 'POST', as: 'handyman', body: {} })).status,
    ).toBe(403);
    expect(
      (await ask(pathOf('raiseJobComplaint', randomUUID()), { method: 'POST', as: 'operator', body: {} }))
        .status,
    ).toBe(404);
  });
});

describe('GET /v1/desk/jobs', () => {
  it('lists every open job in the business, newest first, with who holds it', async () => {
    const { jobs } = await read('deskJobs', { as: 'operator' });
    // The seeded job is as old as the clock that seeded it, so its place is not this test's to say.
    const seededJob = jobs.find((job) => job.jobId === seeded.first.jobId);
    expect(seededJob).toMatchObject({ title: 'Fix the dripping kitchen tap', leadName: 'Test Handyman' });
    expect(jobs.filter((job) => job !== seededJob).map((job) => [job.title, job.leadName])).toEqual([
      ['Hang three internal doors', null],
      ['Clear and refix the gutter', null],
      ['Repair the garden fence', null],
      ['Replace a cracked window pane', null],
      ['Re-grout the bathroom tiles', 'Test Handyman'],
      ['Put up shelves in the study', 'Test Handyman Two'],
      ['Fit a new kitchen worktop', 'Test Handyman'],
    ]);
    const second = await read('deskJobs', { as: 'operator', in: seeded.second });
    expect(second.jobs).toHaveLength(8);
    expect(second.jobs.map((job) => job.jobId).filter((id) => jobs.some((job) => job.jobId === id))).toEqual(
      [],
    );
  });
});

describe('GET /v1/desk/handymen/:partyId/stats', () => {
  const path = (partyId: string) => `/v1/desk/handymen/${partyId}/stats`;

  it('counts the offers sent to one handyman, and lists them and his quotes, for the desk only', async () => {
    const response = await ask(path(seeded.first.parties.contractor), { as: 'operator' });
    expect(response.status).toBe(200);
    const view = API_ROUTES.deskHandymanStats.response.parse(await response.json());
    expect(view.days).toBe(30);
    expect(view.offerList).toHaveLength(view.offers.sent);
    expect(view.offers.accepted + view.offers.declined + view.offers.missed).toBeLessThanOrEqual(
      view.offers.sent,
    );
    expect(view.quoteList).toHaveLength(view.quotes.sent);
    expect(view.offerList.every((offer) => offer.title.length > 0)).toBe(true);

    expect((await ask(path(seeded.first.parties.contractor), { as: 'handyman' })).status).toBe(403);
    expect((await ask(path('not-a-uuid'), { as: 'operator' })).status).toBe(404);
  });

  it('never counts another business’s offers', async () => {
    const response = await ask(path(seeded.first.parties.contractor), { as: 'operator', in: seeded.second });
    expect(response.status).toBe(200);
    const view = API_ROUTES.deskHandymanStats.response.parse(await response.json());
    expect(view.offers.sent).toBe(0);
    expect(view.offerList).toEqual([]);
    expect(view.quoteList).toEqual([]);
  });
});

describe('GET /v1/desk/customers/:partyId and /v1/desk/jobs/:jobId/customer', () => {
  it('gives a customer’s contact, jobs and timeline, the same by party or by one of their jobs', async () => {
    const byParty = await ask(`/v1/desk/customers/${seeded.first.parties.customer}`, { as: 'operator' });
    expect(byParty.status).toBe(200);
    const view = API_ROUTES.deskCustomer.response.parse(await byParty.json());
    expect(view.partyId).toBe(seeded.first.parties.customer);
    expect(view.jobs.map((job) => job.jobId)).toContain(seeded.first.jobId);
    expect(view.timeline.length).toBeGreaterThan(0);
    // Newest first, and only events about this customer or one of their jobs.
    const times = view.timeline.map((event) => Date.parse(event.at));
    expect(times).toEqual([...times].sort((a, b) => b - a));
    const theirs = new Set(view.jobs.map((job) => job.jobId));
    expect(view.timeline.every((event) => event.jobId === null || theirs.has(event.jobId))).toBe(true);

    const byJob = await read('deskJobCustomer', { as: 'operator', jobId: seeded.first.jobId });
    expect(byJob.partyId).toBe(view.partyId);
    expect(byJob.jobs).toEqual(view.jobs);
  });

  it('is the desk’s only, never crosses a business, and is not a way to look up staff', async () => {
    const path = `/v1/desk/customers/${seeded.first.parties.customer}`;
    expect((await ask(path, { as: 'handyman' })).status).toBe(403);
    expect((await ask(path, { as: 'operator', in: seeded.second })).status).toBe(404);
    expect(
      (await ask(`/v1/desk/customers/${seeded.first.parties.contractor}`, { as: 'operator' })).status,
    ).toBe(404);
    expect((await ask('/v1/desk/customers/not-a-uuid', { as: 'operator' })).status).toBe(404);
  });
});

describe('the readers of what a lane will shape', () => {
  it('read a scope’s summary and materials, and treat anything else as not there', () => {
    expect(readScope({})).toEqual({ summary: null, materials: [] });
    expect(readScope(null)).toEqual({ summary: null, materials: [] });
    expect(readScope({ summary: '  ', materials: 'two bags' })).toEqual({ summary: null, materials: [] });
    expect(
      readScope({
        summary: ' Fit it. ',
        materials: [
          { name: 'Screws', quantity: 8 },
          { name: '' },
          { quantity: 2 },
          'nails',
          { name: 'Glue', quantity: -1, unit: 'tube' },
        ],
      }),
    ).toEqual({
      summary: 'Fit it.',
      materials: [
        { name: 'Screws', quantity: 8, unit: null },
        { name: 'Glue', quantity: null, unit: 'tube' },
      ],
    });
  });

  it('give an area that is the town and the outward postcode, or nothing', () => {
    const address = { line1: '1 Test Street', line2: null, town: 'Nottingham', postcode: 'NG1 1AA' };
    expect(areaOf(address)).toBe('Nottingham NG1');
    expect(areaOf({ ...address, town: null })).toBe('NG1');
    expect(areaOf({ ...address, postcode: null })).toBe('Nottingham');
    expect(areaOf({ line1: null, line2: null, town: null, postcode: null })).toBeNull();
  });
});

describe('POST /v1/jobs/:jobId/calls', () => {
  let voice: FakeVoiceProvider;
  beforeAll(() => {
    voice = createFakeVoiceProvider();
  });

  const post = (
    jobId: string,
    { as, key, configured = true }: Asking & { key?: string; configured?: boolean } = {},
  ) =>
    createApp({
      auth,
      ...(configured ? { calls: { voice, publicBaseUrl: ORIGIN } } : {}),
    }).request(`${ORIGIN}/v1/jobs/${jobId}/calls`, {
      method: 'POST',
      headers: {
        ...(as ? { authorization: `Bearer ${as}` } : {}),
        [BUSINESS_HEADER]: seeded.first.businessId,
        ...(key !== undefined ? { 'idempotency-key': key } : {}),
      },
    });

  const release = (bridgeId: string) =>
    onAssigneeStatus(
      t.db,
      seeded.first,
      bridgeId,
      { callStatus: 'no-answer', callSid: null, durationSeconds: null },
      { publicBaseUrl: ORIGIN, now: () => NOW },
    );

  it('lets only the desk ring a lead by conversation through Ben’s call command', async () => {
    const [conversation] = await t.admin<{ id: string }>(
      'select id from conversations where business_id=$1 limit 1',
      [seeded.first.businessId],
    );
    await setTestSetting(t.db, seeded.first, 'call.ben_e164', '+441632960811', NOW);
    // A business line Ben calls from, and the handyman's masked number.
    await setTestSetting(t.db, seeded.first, 'call.pool_numbers', ['+447700900995', '+447700900996'], NOW);
    await withBusiness(t.db, seeded.first, (scope) =>
      setMaskedNumber(
        scope,
        { partyId: seeded.first.parties.contractor, maskedNumber: '+447700900996', by: systemActor('test') },
        NOW,
      ),
    );
    const request = (person: Person, conversationId = conversation!.id) =>
      createApp({ auth, calls: { voice, publicBaseUrl: ORIGIN } }).request(
        `${ORIGIN}/v1/desk/conversations/${conversationId}/calls`,
        {
          method: 'POST',
          headers: {
            authorization: `Bearer ${person}`,
            [BUSINESS_HEADER]: seeded.first.businessId,
          },
        },
      );
    expect((await request('customer')).status).toBe(403);
    const [other] = await t.admin<{ id: string }>(
      'select id from conversations where business_id=$1 limit 1',
      [seeded.second.businessId],
    );
    expect((await request('operator', other!.id)).status).toBe(404);
    const response = await request('operator');
    expect(response.status).toBe(200);
    expect(voice.placed.at(-1)?.to).toBe('+441632960811');
    const result = API_ROUTES.deskLeadCall.response.parse(await response.json());
    await release(result.bridgeId);
  });

  it('is still 401 when nobody asks, including with GET', async () => {
    expect((await ask(`/v1/jobs/${seeded.first.jobId}/calls`)).status).toBe(401);
    expect((await post(seeded.first.jobId)).status).toBe(401);
  });

  it('lets the assigned handyman place the call, and the desk rings that handyman too', async () => {
    await withBusiness(t.db, seeded.first, (scope) =>
      openJobMaskedSession(
        scope,
        {
          jobId: seeded.first.jobId,
          contractorPartyId: seeded.first.parties.contractor,
          by: systemActor('test'),
        },
        NOW,
      ),
    );
    expect((await post(seeded.first.jobId, { as: 'customer' })).status).toBe(403);
    expect((await post(seeded.first.jobId, { as: 'operator', configured: false })).status).toBe(503);
    expect(await (await post(seeded.first.jobId, { as: 'operator', configured: false })).json()).toEqual({
      error: 'not_configured',
    });

    const handyman = await post(seeded.first.jobId, { as: 'handyman' });
    expect(handyman.status).toBe(200);
    expect(handyman.headers.get('cache-control')).toBe('no-store');
    const body = (await handyman.json()) as { bridgeId: string; status: string };
    expect(body.status).toBe('ringing_assignee');
    expect(voice.placed.at(-1)).toMatchObject({
      to: seeded.first.contractorPhone,
      from: '+447700900996',
    });
    await release(body.bridgeId);

    const before = voice.placed.length;
    const operator = await post(seeded.first.jobId, { as: 'operator' });
    expect(operator.status).toBe(200);
    expect(voice.placed).toHaveLength(before + 1);
    expect(voice.placed.at(-1)?.to).toBe(seeded.first.contractorPhone);
    await release(((await operator.json()) as { bridgeId: string }).bridgeId);
  });

  it('dials once for one idempotency key, and refuses a key it cannot keep', async () => {
    const before = voice.placed.length;
    const key = 'place-once';
    const first = await post(seeded.first.jobId, { as: 'handyman', key });
    const again = await post(seeded.first.jobId, { as: 'handyman', key });
    expect(first.status).toBe(200);
    expect(again.status).toBe(200);
    const firstBody = (await first.json()) as { bridgeId: string; status: string };
    expect(await again.json()).toMatchObject(firstBody);
    expect(voice.placed).toHaveLength(before + 1);
    await release(firstBody.bridgeId);

    expect((await post(seeded.first.jobId, { as: 'handyman', key: 'has a space' })).status).toBe(400);
    expect(voice.placed).toHaveLength(before + 1);
    expect((await post('not-a-job', { as: 'operator' })).status).toBe(404);
  });
});

describe('GET /v1/handyman/day', () => {
  const travelCount = () =>
    t.admin<{ n: number }>(`select count(*)::int as n from travel_times`).then((rows) => rows[0]!.n);

  it('shows the soonest packed day, his pay, and nothing of another handyman or another business', async () => {
    const before = await travelCount();
    const day = await read('handymanDay', { as: 'handyman' });
    // The tap is booked for Wednesday morning, so it sits there and nowhere else.
    expect(day.day).toBe('2026-10-07');
    expect(day.aimPence).toBe(20_000);
    expect(day.maxDriveMinutes).toBe(25);
    expect(day.withinDriveLimit).toBe(true);
    expect(day.stops).toEqual([
      expect.objectContaining({
        jobId: seeded.first.jobId,
        title: 'Fix the dripping kitchen tap',
        area: 'Nottingham NG1',
        state: 'accepted',
        startAt: '2026-10-07T08:00:00.000Z',
        driveMinutesBefore: 0,
        payPence: 5000,
      }),
    ]);
    expect(day).toMatchObject({ jobCount: 1, totalPayPence: 5000, workMinutes: 90 });

    const other = await read('handymanDay', { as: 'other' });
    expect(other).toMatchObject({
      day: '2026-10-06',
      totalPayPence: 0,
      jobCount: 0,
      workMinutes: 0,
      withinDriveLimit: true,
      stops: [],
    });

    const second = await read('handymanDay', { as: 'handyman', in: seeded.second });
    expect(second.day).toBe('2026-10-07');
    const firstIds = day.stops.map((stop) => stop.jobId);
    expect(second.stops.map((stop) => stop.jobId).filter((id) => firstIds.includes(id))).toEqual([]);
    expect(await travelCount()).toBe(before);
  });
});

describe('GET /v1/jobs/:jobId/dates', () => {
  it('shows a customer their own job, and tells them someone else’s is not there', async () => {
    const before = await t
      .admin<{ n: number }>(`select count(*)::int as n from travel_times`)
      .then((rows) => rows[0]!.n);
    const own = await read('jobDates', { as: 'customer', jobId: fixtures.first.jobs.doors });
    expect(own.jobId).toBe(fixtures.first.jobs.doors);
    expect(own.days.length).toBeGreaterThan(0);
    for (const date of own.days) expect(Object.keys(date)).toEqual(['day']);

    const missing = await ask(pathOf('jobDates', 'not-a-job'), { as: 'operator' });
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ error: 'not_found' });

    const absent = await ask(pathOf('jobDates', '00000000-0000-4000-8000-000000000099'), { as: 'operator' });
    expect(absent.status).toBe(404);

    const tenantJob = await addTestJob(t.db, seeded.first, {
      customerPartyId: seeded.first.parties.tenant,
      skills: ['plumbing'],
    });
    const hidden = await ask(pathOf('jobDates', tenantJob), { as: 'customer' });
    expect(hidden.status).toBe(404);
    expect(await hidden.json()).toEqual({ error: 'not_found' });

    const desk = await read('jobDates', { as: 'operator', jobId: tenantJob });
    expect(desk.jobId).toBe(tenantJob);
    expect(Array.isArray(desk.days)).toBe(true);
    expect(
      await t.admin<{ n: number }>(`select count(*)::int as n from travel_times`).then((rows) => rows[0]!.n),
    ).toBe(before);
  });

  it('gives a customer the dates alone, and the desk why each is there', async () => {
    const skill = 'dates_only_skill';
    await addTestHandyman(t.db, seeded.first, { skills: [skill], now: NOW });
    const jobId = await addTestJob(t.db, seeded.first, {
      customerPartyId: seeded.first.parties.customer,
      skills: [skill],
    });
    const desk = await read('jobDates', { as: 'operator', jobId });
    expect(desk.days.length).toBeGreaterThan(0);
    expect(desk.days[0]).toEqual({
      day: expect.any(String),
      grouped: expect.any(Boolean),
      aimGapPence: expect.any(Number),
      payPence: expect.any(Number),
    });

    const response = await ask(pathOf('jobDates', jobId), { as: 'customer' });
    expect(response.status).toBe(200);
    const own = (await response.json()) as { jobId: string; days: Array<Record<string, unknown>> };
    expect(own.days).toEqual(desk.days.map(({ day }) => ({ day })));
  });
});

describe('starting the api', () => {
  it('refuses a routing table that is not ours', () => {
    vi.stubEnv('HANDY_OSRM_URL', 'https://routing.openstreetmap.de/routed-car');
    try {
      expect(() => createApp({ auth })).toThrow(/HANDY_OSRM_ALLOWED_HOSTS/);
    } finally {
      vi.unstubAllEnvs();
    }
    expect(() => createApp({ auth })).not.toThrow();
  });
});

describe('POST /v1/desk/handymen/:partyId/masked-number', () => {
  const post = (partyId: string, body: unknown, as: Person, business = seeded.first) =>
    createApp({ auth }).request(`${ORIGIN}/v1/desk/handymen/${partyId}/masked-number`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${as}`,
        [BUSINESS_HEADER]: business.businessId,
        'content-type': 'application/json',
      },
      body: JSON.stringify(body),
    });

  it('lets Ben give a handyman a spare pool number and take it back, and nobody else', async () => {
    const spare = '+447700900941';
    await setTestSetting(t.db, seeded.second, 'call.pool_numbers', [spare], NOW);
    const handyman = seeded.second.parties.contractor;
    expect((await post(handyman, { maskedNumber: spare }, 'handyman', seeded.second)).status).toBe(403);
    expect((await post(handyman, { maskedNumber: '07700 900941' }, 'operator', seeded.second)).status).toBe(
      400,
    );
    const outside = await post(handyman, { maskedNumber: '+447700900942' }, 'operator', seeded.second);
    expect(outside.status).toBe(409);
    expect(await outside.json()).toEqual({ error: 'masked_number_not_in_pool' });
    // Another business's handyman is not found here.
    expect(
      (await post(seeded.first.parties.contractor, { maskedNumber: spare }, 'operator', seeded.second))
        .status,
    ).toBe(404);
    const given = await post(handyman, { maskedNumber: spare }, 'operator', seeded.second);
    expect(given.status).toBe(200);
    expect(await given.json()).toEqual({ partyId: handyman, maskedNumber: spare });
    const view = await read('deskHandymen', { as: 'operator', in: seeded.second });
    expect(view.people.find((person) => person.partyId === handyman)?.maskedNumber).toBe(spare);
    expect(view.spareMaskedNumbers).toEqual([]);
    const back = await post(handyman, { maskedNumber: null }, 'operator', seeded.second);
    expect(await back.json()).toEqual({ partyId: handyman, maskedNumber: null });
    expect((await read('deskHandymen', { as: 'operator', in: seeded.second })).spareMaskedNumbers).toEqual([
      spare,
    ]);
  });
});

describe('POST /v1/jobs/:jobId', () => {
  const post = (path: string, body: unknown, { as, in: business = seeded.first }: Asking = {}) =>
    createApp({ auth }).request(`${ORIGIN}${path}`, {
      method: 'POST',
      headers: {
        ...(as ? { authorization: `Bearer ${as}` } : {}),
        [BUSINESS_HEADER]: business.businessId,
        'content-type': 'application/json',
      },
      body: JSON.stringify(body),
    });

  it('refuses progress on a job that is not booked, and refuses it to someone who cannot report it', async () => {
    const grout = pathOf('jobProgress', fixtures.first.jobs.grout);
    const handyman = await post(grout, { step: 'on_my_way' }, { as: 'handyman' });
    expect(handyman.status).toBe(409);
    expect(await handyman.json()).toEqual({ error: 'not_booked' });

    const operator = await post(grout, { step: 'on_my_way' }, { as: 'operator' });
    expect(operator.status).toBe(403);
    expect(await operator.json()).toEqual({ error: 'forbidden' });
  });
});

describe('Clerk’s webhook', () => {
  it('is mounted apart from the routes, and refused while no signing secret is configured', async () => {
    const response = await createApp({ auth }).request(`${ORIGIN}/webhooks/clerk`, {
      method: 'POST',
      body: '{}',
    });
    expect(response.status).toBe(503);
    expect((await createApp({ auth }).request(`${ORIGIN}/webhooks/clerk`)).status).toBe(405);
  });
});

/** PUT the bytes the signed URL asked for. The URL is the credential. */
async function putObject(
  url: string,
  bytes: Uint8Array,
  contentType: string,
  store: MemoryObjectStore = files,
) {
  const response = await createApp({ auth, photos: store }).request(url, {
    method: 'PUT',
    headers: { 'content-type': contentType },
    body: bytes,
  });
  expect(response.status).toBe(204);
}

/** The phone's upload on the shared durable store: ask for a URL, PUT the bytes, then confirm. */
async function storeJobFile(
  jobId: string,
  kind: 'before' | 'after' | 'receipt' | 'signature' | 'price_photo',
  bytes: Uint8Array,
  options: { contentType?: string; taskId?: string; as?: Person } = {},
) {
  const contentType = options.contentType ?? 'image/jpeg';
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const asking = { as: options.as ?? 'handyman', jobId };
  const prepared = await command(
    'jobFileUpload',
    {
      kind,
      contentType,
      byteLength: bytes.byteLength,
      sha256,
      ...(options.taskId ? { taskId: options.taskId } : {}),
    },
    asking,
  );
  if (!('uploadUrl' in prepared)) return { ...prepared, sha256 };
  await putObject(prepared.uploadUrl, bytes, contentType);
  const stored = await command('jobFileStored', {}, { ...asking, documentId: prepared.documentId });
  return { ...stored, sha256 };
}

/** A confirmed place, so a before or after photo is allowed on a draft that is not booked yet. */
async function bookDraft(jobId: string, days = ['2026-10-08']) {
  await withBusiness(t.db, seeded.first, async (scope) => {
    const id = randomUUID();
    const day = days[0]!;
    const holdExpiresAt = new Date(NOW.getTime() + 20 * 60_000);
    await scope.tx.insert(schema.bookings).values({
      id,
      businessId: scope.businessId,
      jobId,
      contractorPartyId: seeded.first.parties.contractor,
      status: 'confirmed',
      slot: 'am',
      days,
      firstDay: day,
      lastDay: days.at(-1)!,
      minutes: 60,
      heldBy: systemActor('test'),
      heldAt: NOW,
      holdExpiresAt,
      confirmedAt: NOW,
    });
    await appendEvent(scope, {
      type: 'booking.confirmed',
      actor: systemActor('test'),
      subjectId: id,
      payload: {
        contractorPartyId: seeded.first.parties.contractor,
        day,
        slot: 'am',
        days: days.length,
      },
      idempotencyKey: `test:booking.confirmed:${id}`,
      jobId,
    });
  });
}

/** A job of this business, with the engine's draft on it, so the seeded tap stays a draft. */
/** A job for the seeded customer that the seeded handyman leads, with no quote yet. */
async function freshJob(business: SeededBusiness = seeded.first) {
  const by = systemActor('test');
  return withBusiness(t.db, business, async (scope) => {
    const objectiveId = randomUUID();
    await scope.tx.insert(schema.objectives).values({
      id: objectiveId,
      businessId: scope.businessId,
      title: 'Tap and shelves',
      requestedByPartyId: business.parties.customer,
    });
    await appendEvent(scope, {
      type: 'objective.created',
      actor: by,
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
      actor: by,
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
      actor: by,
      subjectId: assignmentId,
      payload: { jobId: id, contractorPartyId: business.parties.contractor, role: 'lead' },
      idempotencyKey: `test:assignment:${assignmentId}`,
      jobId: id,
    });
    return id;
  });
}

async function freshDraft(business: SeededBusiness = seeded.first) {
  const jobId = await freshJob(business);
  const drafted = await draftQuoteFromIntake(
    t.db,
    business,
    {
      jobId,
      intakeLines: [
        {
          lineId: 'line_1',
          title: 'Fix the dripping kitchen tap',
          category: 'plumbing_minor',
          assumptions: ['isolation valve works'],
        },
        { lineId: 'line_2', title: 'Put up three shelves', category: 'shelving' },
      ],
    },
    {
      llm: createFakeModel({ priceFor: (id) => (id === 'line_1' ? 9_000 : 12_000) }),
      runner: createFakeRunner(async (call) => {
        await call('submit_build', {
          lines: [
            {
              lineIndex: 0,
              time: { minutes: 60, confidence: 'high', rangeMinutes: [45, 80] },
              materials: [{ skuCode: 'MAT-TAP-CART-35', quantity: 1 }],
            },
            { lineIndex: 1, time: { minutes: 90, confidence: 'medium' } },
          ],
        });
      }),
      retryDelayMs: 0,
    },
  );
  return { jobId, ...drafted };
}

const PRICE_LEAK = /totalPence|depositPence|labourPence|materialsPence|unitCost|vatPence|£/;

describe('the handyman’s quote', () => {
  it('refuses immediate API approval of a pending customer correction before Desk consumes it', async () => {
    const { jobId, versionId } = await freshDraft();
    await withBusiness(t.db, seeded.first, (scope) =>
      linkConversationJob(scope, {
        conversationId: seeded.first.conversationId,
        jobId,
        by: systemActor('test'),
      }),
    );
    // Ben holds this job's correction; unrelated seeded live jobs must not claim it.
    const previousControl = await withBusiness(
      t.db,
      seeded.first,
      async (scope) => (await conversationOf(scope, seeded.first.parties.customer))!.control,
    );
    await withBusiness(t.db, seeded.first, (scope) =>
      setConversationControl(scope, {
        conversationId: seeded.first.conversationId,
        control: 'human',
        by: systemActor('test'),
      }),
    );
    const arrived = await receiveMessage(
      t.db,
      seeded.first,
      {
        channel: 'whatsapp',
        from: seeded.first.customerPhone,
        to: seeded.first.businessPhone,
        body: 'There are two shelves, not three',
        providerMessageId: randomUUID(),
      },
      { now: () => NOW },
    );
    expect(arrived.outcome).toBe('recorded');
    if (arrived.outcome !== 'recorded') throw new Error(arrived.outcome);
    await withBusiness(t.db, seeded.first, (scope) =>
      attributeTurnToJob(scope, { turnId: arrived.turnId, jobId, by: systemActor('test') }),
    );
    await withBusiness(t.db, seeded.first, (scope) =>
      setConversationControl(scope, {
        conversationId: seeded.first.conversationId,
        control: previousControl,
        by: systemActor('test'),
      }),
    );
    const response = await ask(pathOf('handymanQuoteDecision', jobId), {
      as: 'handyman',
      method: 'POST',
      body: { versionId },
    });
    expect(response.status).toBe(404);
    const [version] = await t.admin<{ status: string }>(
      'select status from quote_versions where business_id=$1 and id=$2',
      [seeded.first.businessId, versionId],
    );
    expect(version!.status).toBe('draft');
  });

  it('shows the seeded draft as his pay and his steps, and no customer price', async () => {
    const quote = await read('handymanQuote', { as: 'handyman', jobId: seeded.first.jobId });
    expect(quote).toMatchObject({
      jobId: seeded.first.jobId,
      quoteId: seeded.first.quoteId,
      versionId: seeded.first.quoteVersionId,
      status: 'draft',
      editable: true,
      pendingDecision: false,
      payPence: 6_300,
      maxSteps: 1,
    });
    expect(quote.lines.find((line) => line.lineKey === 'line_1')).toMatchObject({
      assumptions: [],
      notIncluded: [],
      minutes: 45,
      aiMinutes: 45,
      stepMinutes: 15,
      allowedLowMinutes: 30,
      allowedHighMinutes: 60,
    });
    const codes = quote.catalogue.map((item) => item.skuCode);
    expect(codes).toContain('MAT-PTFE');
    expect(codes).not.toContain('MAT-DISCONTINUED');
    expect(JSON.stringify(quote)).not.toMatch(PRICE_LEAK);
    expect(quote.rates).toMatchObject({ source: 'business', materialsMarkupPercent: 27 });
    expect(quote.rates.lines.map((line) => line.lineKey).sort()).toEqual(
      quote.lines.map((l) => l.lineKey).sort(),
    );
    expect(quote.rates.lines.map((line) => line.payPencePerHour)).toEqual([4667, 3600]);
  });

  it('shows legacy hourly pay and markup consistently with its pricing engine', async () => {
    await setTestSetting(t.db, seeded.first, 'pricing.setup_minutes', 0);
    await setTestSetting(t.db, seeded.first, 'pricing.cleanup_minutes', 0);
    try {
      const { jobId } = await freshDraft();
      const quote = await read('handymanQuote', { as: 'handyman', jobId });
      expect(quote.rates.lines[0]!.payPencePerHour).toBe(3800);
      expect(quote.rates.materialsMarkupPercent).toBe(27);
    } finally {
      await setTestSetting(t.db, seeded.first, 'pricing.setup_minutes', 15);
      await setTestSetting(t.db, seeded.first, 'pricing.cleanup_minutes', 15);
    }
  });

  it('says when the customer has sent no photo or video, so he knows he is quoting from her words', async () => {
    expect((await read('handymanQuote', { as: 'handyman', jobId: seeded.first.jobId })).withoutMedia).toBe(
      false,
    );
    const { jobId } = await freshDraft();
    expect((await read('handymanQuote', { as: 'handyman', jobId })).withoutMedia).toBe(true);
  });

  it('shows the quote agent’s open questions and how sure it was of each line, and marks what a redraft changed', async () => {
    const jobId = await freshJob();
    const handyman = seeded.first.parties.contractor;
    const line = {
      lineKey: 'tap',
      description: 'Replace the kitchen tap cartridge',
      category: 'plumbing_minor' as const,
      minutes: 30,
      materials: [{ ref: 'sku:MAT-TAP-CART-35', quantity: 1 }],
      confidence: 0.4,
      assumptions: ['The leak is from the spout.'],
    };
    const first = await draftAgentQuote(t.db, seeded.first, {
      jobId,
      pricedForPartyId: handyman,
      lines: [line, ...['seal', 'assumption', 'excluded'].map((lineKey) => ({ ...line, lineKey }))],
      openQuestions: [
        { question: 'Where exactly is the water coming from?', impact: 'high', field: 'leak_location' },
      ],
      explanation: 'A leaking kitchen tap.',
      flexDays: {},
      attemptKey: `test:${jobId}:1`,
    });
    const drafted = await read('handymanQuote', { as: 'handyman', jobId });
    expect(drafted.openQuestions).toEqual([
      { question: 'Where exactly is the water coming from?', impact: 'high' },
    ]);
    expect(drafted.lines.map((item) => [item.lineKey, item.confidence])).toEqual([
      ['tap', 'low'],
      ['seal', 'low'],
      ['assumption', 'low'],
      ['excluded', 'low'],
    ]);
    expect(drafted.sentBack).toBeUndefined();
    expect(drafted.redraftOf).toBeUndefined();

    await command(
      'handymanQuoteSendBack',
      { versionId: first.versionId, reason: 'wrong_fix', lineKey: 'tap', note: 'It is the connector.' },
      { as: 'handyman', jobId },
    );
    await draftAgentQuote(t.db, seeded.first, {
      jobId,
      pricedForPartyId: handyman,
      lines: [
        { ...line, description: 'Replace the leaking flexi connector', minutes: 90, confidence: 0.85 },
        { ...line, lineKey: 'seal' },
        { ...line, lineKey: 'assumption', assumptions: ['The wall is plasterboard.'] },
        { ...line, lineKey: 'excluded', notIncluded: ['Wall repairs.'] },
      ],
      openQuestions: [],
      explanation: 'A leaking connector under the sink.',
      flexDays: {},
      attemptKey: `test:${jobId}:2`,
      sourceVersionId: first.versionId,
    });
    const redrafted = await read('handymanQuote', { as: 'handyman', jobId });
    expect(redrafted.versionId).not.toBe(first.versionId);
    expect(redrafted.redraftOf).toEqual({ versionNo: 1 });
    expect(redrafted.sentBack).toBeUndefined();
    expect(redrafted.openQuestions).toBeUndefined();
    expect(redrafted.lines.map((item) => [item.lineKey, item.changedInRedraft])).toEqual([
      ['tap', true],
      ['seal', false],
      ['assumption', true],
      ['excluded', true],
    ]);
  });

  it('puts a job he must see first on Ben’s queue with why and the line, and his quote waits for Ben', async () => {
    const { jobId, versionId } = await freshDraft();
    const key = `visit_needed:${jobId}`;
    try {
      const refused = await ask(pathOf('handymanQuoteVisit', jobId), {
        as: 'handyman',
        method: 'POST',
        body: { versionId, why: 'cheaper' },
      });
      expect(refused.status).toBe(400);
      const notHis = await ask(pathOf('handymanQuoteVisit', jobId), {
        as: 'other',
        method: 'POST',
        body: { versionId, why: 'other' },
      });
      expect([403, 404]).toContain(notHis.status);
      expect(
        await command(
          'handymanQuoteVisit',
          { versionId, why: 'needs_measuring', lineKey: 'line_2' },
          { as: 'handyman', jobId },
        ),
      ).toEqual({ status: 'with_ben' });
      expect(await read('handymanQuote', { as: 'handyman', jobId })).toMatchObject({
        versionId,
        editable: true,
        visitFlagged: true,
      });
      const { items } = await read('deskExceptions', { as: 'operator' });
      expect(items.find((item) => item.id === key)).toMatchObject({
        kind: 'held',
        reason: 'visit_needed',
        job: { jobId },
        visit: { why: 'needs_measuring', lineDescription: 'Put up three shelves' },
      });
      const waiting = await ask(pathOf('handymanQuoteDecision', jobId), {
        as: 'handyman',
        method: 'POST',
        body: { versionId },
      });
      expect(waiting.status).toBe(400);
    } finally {
      await withBusiness(t.db, seeded.first, (scope) =>
        resolveException(scope, {
          key,
          resolution: 'cleared',
          by: systemActor('test'),
          note: 'Quote it as it is.',
        }),
      );
    }
    expect((await read('handymanQuote', { as: 'handyman', jobId })).visitFlagged).toBeUndefined();
    expect((await command('handymanQuoteDecision', { versionId }, { as: 'handyman', jobId })).status).toBe(
      'approved',
    );
  });

  it('says how the quote is set out for the customer and whether the welcome gift is on, and no more', async () => {
    const { jobId } = await freshDraft();
    const quote = await read('handymanQuote', { as: 'handyman', jobId });
    // No directives were kept for this version, so it is the standard one: nothing of why is carried.
    expect(quote.customerVersion).toEqual({ detail: 'standard', leadWith: 'standard' });
    expect(typeof quote.welcomeGift).toBe('boolean');
    expect(JSON.stringify(quote)).not.toMatch(PRICE_LEAK);
    expect(JSON.stringify(quote)).not.toMatch(/evidence|pictureVersion|showProof|listPricePence/);
    // His home card for the draft: how many lines, and his pay, the same figure the quote shows.
    const work = await read('handymanWork', { as: 'handyman' });
    expect(work.toApprove.find((card) => card.jobId === jobId)?.quoteDraft).toEqual({
      lineCount: 2,
      payPence: quote.payPence,
    });
  });

  it('holds the quote for Ben when he sends a line over, with the line named on Ben’s card', async () => {
    const { jobId, versionId } = await freshDraft();
    // A list that names no line, or is not a list, is refused before anything is read.
    for (const sendToBen of [[], 'line_2', ['']]) {
      const refused = await ask(pathOf('handymanQuoteDecision', jobId), {
        as: 'handyman',
        method: 'POST',
        body: { versionId, sendToBen },
      });
      expect(refused.status).toBe(400);
    }
    // The preview says it would wait for Ben, and writes nothing.
    const preview = await command(
      'handymanQuotePreview',
      { versionId, sendToBen: ['line_2'] },
      { as: 'handyman', jobId },
    );
    expect(preview.needsBen).toBe(true);
    expect((await read('handymanQuote', { as: 'handyman', jobId })).pendingDecision).toBe(false);

    const providers = createFakeProviders();
    const decided = await command(
      'handymanQuoteDecision',
      { versionId, sendToBen: ['line_2'] },
      { as: 'handyman', jobId, deliver: { providers } },
    );
    // Nothing reaches the customer: the quote is Ben's to finish and send.
    expect(decided).toMatchObject({ status: 'held', sent: false });
    const work = await read('handymanWork', { as: 'handyman' });
    expect(work.toApprove.some((card) => card.jobId === jobId)).toBe(false);
    expect(work.withDesk?.find((card) => card.jobId === jobId)?.quoteAttention).toBe('held');
    expect(await read('handymanQuote', { as: 'handyman', jobId })).toMatchObject({
      versionId,
      status: 'draft',
      pendingDecision: true,
    });
    const { items } = await read('deskExceptions', { as: 'operator' });
    const card = items.find((item) => item.kind === 'outside_guardrails' && item.job?.jobId === jobId);
    expect(card).toMatchObject({
      kind: 'outside_guardrails',
      reason: 'sent_to_operator',
      estimatedMinutes: 90,
      proposedMinutes: 90,
      lines: ['Put up three shelves'],
    });
    expect(JSON.stringify(card)).not.toMatch(PRICE_LEAK);
  });

  it('records why a time is far from the usual one on the time change, as a word from a closed list', async () => {
    const { jobId, versionId } = await freshDraft();
    // A reason that is not on the list, or a list naming no line, is refused before anything is read.
    for (const timeReasons of [[], [{ lineKey: 'line_1', reason: 'the stairs are steep' }]]) {
      const refused = await ask(pathOf('handymanQuoteDecision', jobId), {
        as: 'handyman',
        method: 'POST',
        body: { versionId, lines: [{ lineKey: 'line_1', minutes: 180 }], timeReasons },
      });
      expect(refused.status).toBe(400);
    }
    const body = {
      versionId,
      lines: [{ lineKey: 'line_1', minutes: 180 }],
      timeReasons: [{ lineKey: 'line_1', reason: 'access' as const }],
    };
    // The preview takes the same body and writes nothing.
    const before = await recordSize();
    await command('handymanQuotePreview', body, { as: 'handyman', jobId });
    expect(await recordSize()).toEqual(before);
    await command('handymanQuoteDecision', body, { as: 'handyman', jobId });
    const adjusted = await withBusiness(t.db, seeded.first, (scope) =>
      scope.tx
        .select({ payload: schema.events.payload })
        .from(schema.events)
        .where(eq(schema.events.type, 'quote.estimate_adjusted')),
    );
    const mine = adjusted
      .map((row) => row.payload as Record<string, unknown>)
      .filter((payload) => payload.jobId === jobId);
    expect(mine).toEqual([expect.objectContaining({ lineKey: 'line_1', minutes: 180, reason: 'access' })]);
  });

  it('sends a draft back with his note for the quote agent to redraft, once, and only his own', async () => {
    const { jobId, versionId } = await freshDraft();
    const sent = await command(
      'handymanQuoteSendBack',
      { versionId, reason: 'wrong_fix', lineKey: 'line_1', note: 'The leak is the connector, not the tap.' },
      { as: 'handyman', jobId },
    );
    expect(sent).toEqual({ status: 'redrafting' });
    const [row] = await t.admin<{ clarification: string }>(
      'select clarification from quote_versions where business_id=$1 and id=$2',
      [seeded.first.businessId, versionId],
    );
    expect(row!.clarification).toBe(
      'The fix is wrong. Line "Fix the dripping kitchen tap": The leak is the connector, not the tap.',
    );
    const redrafts = await t.admin<{ type: string }>(
      "select type from queue.jobs where business_id=$1 and type='quote.redraft' and payload->>'versionId'=$2",
      [seeded.first.businessId, versionId],
    );
    expect(redrafts).toHaveLength(1);
    const view = await read('handymanQuote', { as: 'handyman', jobId });
    expect(view).toMatchObject({ versionId, editable: true, sentBack: true });

    const again = await ask(pathOf('handymanQuoteSendBack', jobId), {
      as: 'handyman',
      method: 'POST',
      body: { versionId, reason: 'other', note: 'And the waste.' },
    });
    expect(again.status).toBe(400);
    expect(await again.json()).toEqual({ error: 'rejected' });

    const { jobId: other, versionId: otherVersion } = await freshDraft();
    for (const body of [
      { versionId: otherVersion, reason: 'wrong_fix', lineKey: 'line_9', note: 'No such line.' },
      { versionId: otherVersion, reason: 'wrong_fix', note: '   ' },
      { versionId: otherVersion, reason: 'cheaper', note: 'Not a reason.' },
      { versionId: otherVersion, reason: 'other', note: 'A price: £40', price: 4000 },
    ]) {
      const refused = await ask(pathOf('handymanQuoteSendBack', other), {
        as: 'handyman',
        method: 'POST',
        body,
      });
      expect(refused.status).toBe(400);
    }
    const notHis = await ask(pathOf('handymanQuoteSendBack', other), {
      as: 'other',
      method: 'POST',
      body: { versionId: otherVersion, reason: 'other', note: 'Not my job.' },
    });
    expect([403, 404]).toContain(notHis.status);
    await command('handymanQuoteDecision', { versionId: otherVersion }, { as: 'handyman', jobId: other });
    const stale = await ask(pathOf('handymanQuoteSendBack', other), {
      as: 'handyman',
      method: 'POST',
      body: { versionId: otherVersion, reason: 'other', note: 'Too late.' },
    });
    expect(stale.status).toBe(409);
    const [untouched] = await t.admin<{ clarification: string | null }>(
      'select clarification from quote_versions where business_id=$1 and id=$2',
      [seeded.first.businessId, otherVersion],
    );
    expect(untouched!.clarification).toBeNull();
  });

  it('answers 404 when he is not the lead, and when the job is not his to see', async () => {
    const missing = await ask(pathOf('handymanQuote', seeded.first.jobId), { as: 'other' });
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ error: 'not_found' });
    const absent = await ask(pathOf('handymanQuote', randomUUID()), { as: 'handyman' });
    expect(absent.status).toBe(404);
  });

  it('approves a fresh draft as it stands, and does not send when nothing is there to send through', async () => {
    const { jobId, versionId } = await freshDraft();
    const result = await command('handymanQuoteDecision', { versionId }, { as: 'handyman', jobId });
    expect(result).toEqual({ status: 'approved', payPence: 8_800, sent: false });
    const quote = await read('handymanQuote', { as: 'handyman', jobId });
    expect(quote).toMatchObject({
      versionId,
      status: 'approved',
      editable: false,
      payPence: 8_800,
      linkSent: false,
    });
    const work = await read('handymanWork', { as: 'handyman' });
    expect(work.withDesk?.find((card) => card.jobId === jobId)?.quoteAttention).toBe('approved_not_sent');
    expect([...work.quoted, ...work.toApprove].some((card) => card.jobId === jobId)).toBe(false);
    expect(JSON.stringify(result)).not.toMatch(PRICE_LEAK);
  });

  it('sends the quote link, and no price, once the draft is approved', async () => {
    const { jobId, quoteId, versionId } = await freshDraft();
    const providers = createFakeProviders();
    const result = await command(
      'handymanQuoteDecision',
      { versionId },
      {
        as: 'handyman',
        jobId,
        deliver: { providers, now: () => new Date(Date.now() + 48 * 60 * 60 * 1000) },
      },
    );
    expect(result).toMatchObject({ status: 'approved', sent: true });
    const work = await read('handymanWork', { as: 'handyman' });
    expect(work.quoted.some((card) => card.jobId === jobId)).toBe(true);
    expect(work.toApprove.some((card) => card.jobId === jobId)).toBe(false);
    expect(work.withDesk?.some((card) => card.jobId === jobId)).toBe(false);
    expect(await read('handymanQuote', { as: 'handyman', jobId })).toMatchObject({ linkSent: true });
    const repeat = await ask(pathOf('handymanQuoteDecision', jobId), {
      as: 'handyman',
      method: 'POST',
      body: { versionId },
      deliver: { providers },
    });
    expect(repeat.status).toBe(400);
    expect(providers.messaging.sent).toHaveLength(1);
    expect(providers.email.sent).toHaveLength(0);
    const [link] = await withBusiness(t.db, seeded.first, (scope) =>
      scope.tx
        .select({ token: schema.quoteLinks.token })
        .from(schema.quoteLinks)
        .where(
          and(eq(schema.quoteLinks.businessId, scope.businessId), eq(schema.quoteLinks.quoteId, quoteId)),
        ),
    );
    expect(providers.messaging.sent[0]).toMatchObject({
      template: {
        id: 'HXe181e8dc98db5977824e58d7190b7af1',
        variables: { '2': quoteLink(link!.token, 'https://quotes.example.invalid') },
      },
    });
    expect(JSON.stringify(providers.email.sent)).not.toMatch(/£/);
  });

  it('approves one step and two alike, with no card for Ben, and a later post of the old version is stale', async () => {
    const { jobId, versionId } = await freshDraft();
    const inside = await command(
      'handymanQuoteDecision',
      { versionId, lines: [{ lineKey: 'line_1', minutes: 75 }] },
      { as: 'handyman', jobId },
    );
    expect(inside).toMatchObject({ status: 'approved', payPence: 9_500, sent: false });
    expect(inside.payPence % 100).toBe(0);
    const stale = await ask(pathOf('handymanQuoteDecision', jobId), {
      as: 'handyman',
      method: 'POST',
      body: { versionId, lines: [{ lineKey: 'line_1', minutes: 60 }] },
    });
    expect(stale.status).toBe(409);
    expect(await stale.json()).toEqual({ error: 'stale' });

    // Two steps from the estimate is still his own: approved, not held, and nothing raised for Ben.
    const { jobId: farJob, versionId: standing } = await freshDraft();
    const far = await command(
      'handymanQuoteDecision',
      { versionId: standing, lines: [{ lineKey: 'line_1', minutes: 90 }] },
      { as: 'handyman', jobId: farJob },
    );
    expect(far).toMatchObject({ status: 'approved', sent: false });
    expect(far.payPence).toBeGreaterThan(inside.payPence);
    const farWork = await read('handymanWork', { as: 'handyman' });
    expect(
      farWork.withDesk?.some((card) => card.jobId === farJob && card.quoteAttention === 'held'),
    ).not.toBe(true);
    expect(farWork.toApprove.some((card) => card.jobId === farJob)).toBe(false);
    expect(await read('handymanQuote', { as: 'handyman', jobId: farJob })).toMatchObject({
      status: 'approved',
      pendingDecision: false,
    });
    const { items } = await read('deskExceptions', { as: 'operator' });
    expect(items.some((item) => item.kind === 'outside_guardrails' && item.job?.jobId === farJob)).toBe(
      false,
    );
    const unknown = await ask(pathOf('handymanQuoteDecision', farJob), {
      as: 'handyman',
      method: 'POST',
      body: { versionId: randomUUID(), lines: [{ lineKey: 'line_1', minutes: 75 }] },
    });
    expect(unknown.status).toBe(404);
    const anotherJobs = await ask(pathOf('handymanQuoteDecision', farJob), {
      as: 'handyman',
      method: 'POST',
      body: { versionId: seeded.first.quoteVersionId },
    });
    expect(anotherJobs.status).toBe(404);
  });

  it('prices a material not yet bought from a shelf price photo, and tells Ben the receipt is owed', async () => {
    const { jobId, versionId } = await freshDraft();
    const bytes = Uint8Array.from([5, 6, 7, 8]);
    // Before the job is booked: a quote's price photo comes before anything is bought.
    const stored = await storeJobFile(jobId, 'price_photo', bytes);
    const decided = await command(
      'handymanQuoteDecision',
      {
        versionId,
        lines: [
          {
            lineKey: 'line_1',
            materials: [
              { skuCode: 'MAT-TAP-CART-35', quantity: 1 },
              {
                name: 'Flexi hose',
                quantity: 2,
                receiptUnitPence: 699,
                receiptDocumentId: stored.documentId,
              },
            ],
          },
        ],
      },
      { as: 'handyman', jobId },
    );
    expect(decided.status).toBe('approved');
    const [photo] = await withBusiness(t.db, seeded.first, (scope) =>
      scope.tx
        .select({ kind: schema.documents.kind })
        .from(schema.documents)
        .where(eq(schema.documents.id, stored.documentId)),
    );
    expect(photo).toEqual({ kind: 'price_photo' });
    const quote = await read('handymanQuote', { as: 'handyman', jobId });
    expect(quote.lines.find((line) => line.lineKey === 'line_1')?.materials).toContainEqual({
      skuCode: null,
      name: 'Flexi hose',
      quantity: 2,
      receipt: true,
      receiptDocumentId: stored.documentId,
      receiptUnitPence: 699,
      pricePhoto: true,
    });
    const { items } = await read('deskExceptions', { as: 'operator' });
    const card = items.find((item) => item.id === `receipt_to_check:${stored.documentId}`);
    expect(card).toMatchObject({ kind: 'receipt_to_check', pricePhoto: true });
    await withBusiness(t.db, seeded.first, (scope) =>
      resolveException(scope, {
        key: `receipt_to_check:${stored.documentId}`,
        resolution: 'checked',
        by: systemActor('test'),
      }),
    );
  });

  it('files a receipt photo once, holds a quote he sends to Ben, and sends the link and flags the receipt once Ben approves', async () => {
    const { jobId, quoteId, versionId } = await freshDraft();
    const bytes = Uint8Array.from([1, 2, 3, 4]);
    const stored = await storeJobFile(jobId, 'receipt', bytes);
    const materials = () => [
      { skuCode: 'MAT-TAP-CART-35', quantity: 1 },
      {
        name: 'Shop tape',
        quantity: 2,
        receiptUnitPence: 450,
        receiptDocumentId: stored.documentId,
      },
    ];
    const first = await command(
      'handymanQuoteDecision',
      {
        versionId,
        lines: [{ lineKey: 'line_1', minutes: 90, materials: materials() }],
        sendToBen: ['line_1'],
      },
      { as: 'handyman', jobId },
    );
    expect(first).toMatchObject({ status: 'held', sent: false });
    const again = await command(
      'handymanQuoteDecision',
      {
        versionId,
        lines: [{ lineKey: 'line_1', minutes: 90, materials: materials() }],
        sendToBen: ['line_1'],
      },
      { as: 'handyman', jobId },
    );
    expect(again).toMatchObject({ status: 'held', sent: false });
    const photos = await withBusiness(t.db, seeded.first, (scope) =>
      scope.tx
        .select({
          id: schema.documents.id,
          kind: schema.documents.kind,
          durability: schema.documents.durability,
          retentionClass: schema.documents.retentionClass,
          jobId: schema.documents.jobId,
        })
        .from(schema.documents)
        .where(eq(schema.documents.id, stored.documentId)),
    );
    expect(photos).toEqual([
      {
        id: stored.documentId,
        kind: 'receipt',
        durability: 'stored',
        retentionClass: 'job_record',
        jobId,
      },
    ]);

    const before = await read('deskExceptions', { as: 'operator' });
    const waiting = before.items.filter((item) => item.job?.jobId === jobId);
    expect(waiting.map((item) => item.kind)).toEqual(['outside_guardrails']);
    expect(JSON.stringify(waiting)).not.toMatch(PRICE_LEAK);
    const providers = createFakeProviders();
    const decided = await ask(
      API_ROUTES.resolveException.path.replace(':exceptionId', encodeURIComponent(waiting[0]?.id ?? '')),
      {
        as: 'operator',
        method: 'POST',
        body: { resolution: 'approved' },
        deliver: { providers, now: () => new Date(Date.now() + 48 * 60 * 60 * 1000) },
      },
    );
    expect(decided.status).toBe(200);
    expect(await decided.json()).toEqual({ id: waiting[0]?.id, outcome: 'resolved' });
    const [link] = await withBusiness(t.db, seeded.first, (scope) =>
      scope.tx
        .select({ token: schema.quoteLinks.token })
        .from(schema.quoteLinks)
        .where(
          and(eq(schema.quoteLinks.businessId, scope.businessId), eq(schema.quoteLinks.quoteId, quoteId)),
        ),
    );
    expect(providers.messaging.sent).toHaveLength(1);
    expect(providers.messaging.sent[0]).toMatchObject({
      template: {
        id: 'HXe181e8dc98db5977824e58d7190b7af1',
        variables: { '2': quoteLink(link!.token, 'https://quotes.example.invalid') },
      },
    });
    const after = await read('deskExceptions', { as: 'operator' });
    const flagged = after.items.filter((item) => item.job?.jobId === jobId);
    expect(flagged.map((item) => item.kind)).toEqual(['receipt_to_check']);
    const card = flagged[0];
    expect(card?.kind).toBe('receipt_to_check');
    if (card?.kind !== 'receipt_to_check') throw new Error('the receipt was not flagged');
    expect(card.photoUrl).toMatch(/^https:\/\/api\.handy-os\.example\.invalid\/object-reads\//);
    const photo = await createApp({ auth, photos: files }).request(card.photoUrl!);
    expect(photo.status).toBe(200);
    expect(photo.headers.get('content-type')).toBe('image/jpeg');
    expect(new Uint8Array(await photo.arrayBuffer())).toEqual(bytes);
    expect(JSON.stringify(flagged)).not.toMatch(PRICE_LEAK);
  });
});

/** Every event and quote version in both businesses: a preview adds to neither. */
async function recordSize() {
  let events = 0;
  let versions = 0;
  for (const business of [seeded.first, seeded.second]) {
    await withBusiness(t.db, business, async (scope) => {
      events += (await scope.tx.select({ id: schema.events.id }).from(schema.events)).length;
      versions += (await scope.tx.select({ id: schema.quoteVersions.id }).from(schema.quoteVersions)).length;
    });
  }
  return { events, versions };
}

describe('the handyman’s pay preview', () => {
  it('answers the pay of the version as it stands, the same as the quote shows', async () => {
    const { jobId, versionId } = await freshDraft();
    const quote = await read('handymanQuote', { as: 'handyman', jobId });
    const preview = await command('handymanQuotePreview', { versionId }, { as: 'handyman', jobId });
    expect(preview).toEqual({ payPence: quote.payPence, needsBen: false, welcomeGift: quote.welcomeGift });
    const decided = await command('handymanQuoteDecision', { versionId }, { as: 'handyman', jobId });
    expect(decided.payPence).toBe(preview.payPence);
  });

  it('answers one step up as the pay approving it gives, and writes nothing', async () => {
    const { jobId, versionId } = await freshDraft();
    const quote = await read('handymanQuote', { as: 'handyman', jobId });
    const edit = { versionId, lines: [{ lineKey: 'line_1', minutes: 75 }] };
    const before = await recordSize();
    const preview = await command('handymanQuotePreview', edit, { as: 'handyman', jobId });
    const twice = await command('handymanQuotePreview', edit, { as: 'handyman', jobId });
    expect(await recordSize()).toEqual(before);
    expect(twice).toEqual(preview);
    expect(preview.needsBen).toBe(false);
    expect(preview.payPence).toBeGreaterThan(quote.payPence);
    expect(JSON.stringify(preview)).not.toMatch(PRICE_LEAK);
    expect(await read('handymanQuote', { as: 'handyman', jobId })).toMatchObject({
      versionId,
      status: 'draft',
    });

    const decided = await command('handymanQuoteDecision', edit, { as: 'handyman', jobId });
    expect(decided).toMatchObject({ status: 'approved', payPence: preview.payPence });
  });

  it('says Ben is not needed for a time two steps from the estimate, as the decision then approves it', async () => {
    const { jobId, versionId } = await freshDraft();
    const edit = { versionId, lines: [{ lineKey: 'line_1', minutes: 90 }] };
    const before = await recordSize();
    const preview = await command('handymanQuotePreview', edit, { as: 'handyman', jobId });
    expect(await recordSize()).toEqual(before);
    expect(preview.needsBen).toBe(false);
    const decided = await command('handymanQuoteDecision', edit, { as: 'handyman', jobId });
    expect(decided).toMatchObject({ status: 'approved', payPence: preview.payPence });
  });

  it('refuses a stale version, an edit that types a price, another business’s job, and anyone but the lead', async () => {
    const { jobId, versionId } = await freshDraft();
    await command(
      'handymanQuoteDecision',
      { versionId, lines: [{ lineKey: 'line_1', minutes: 75 }] },
      { as: 'handyman', jobId },
    );
    const stale = await ask(pathOf('handymanQuotePreview', jobId), {
      as: 'handyman',
      method: 'POST',
      body: { versionId },
    });
    expect(stale.status).toBe(409);
    expect(await stale.json()).toEqual({ error: 'stale' });

    const fresh = await freshDraft();
    const priced = await ask(pathOf('handymanQuotePreview', fresh.jobId), {
      as: 'handyman',
      method: 'POST',
      body: { versionId: fresh.versionId, lines: [{ lineKey: 'line_1', pricePence: 1 }] },
    });
    expect(priced.status).toBe(400);
    expect(await priced.json()).toEqual({ error: 'rejected' });

    const elsewhere = await freshDraft(seeded.second);
    const across = await ask(pathOf('handymanQuotePreview', elsewhere.jobId), {
      as: 'handyman',
      method: 'POST',
      body: { versionId: elsewhere.versionId },
    });
    expect(across.status).toBe(404);
    expect(await across.json()).toEqual({ error: 'not_found' });

    const notLead = await ask(pathOf('handymanQuotePreview', fresh.jobId), {
      as: 'other',
      method: 'POST',
      body: { versionId: fresh.versionId },
    });
    expect(notLead.status).toBe(404);
    for (const as of ['operator', 'customer'] as const) {
      const refused = await ask(pathOf('handymanQuotePreview', fresh.jobId), {
        as,
        method: 'POST',
        body: { versionId: fresh.versionId },
      });
      expect(refused.status, as).toBe(403);
      expect(await refused.json()).toEqual({ error: 'forbidden' });
    }
  });
});

describe('the pay on an offer', () => {
  it('is the quote check’s pay, with a receipt paid back and nothing promised for materials', async () => {
    const { jobId, versionId } = await freshDraft();
    const stored = await storeJobFile(jobId, 'receipt', Uint8Array.from([5, 6, 7, 8]));
    const before = await read('handymanQuote', { as: 'handyman', jobId });
    await command(
      'handymanQuoteDecision',
      {
        versionId,
        lines: [
          {
            lineKey: 'line_1',
            materials: [
              { skuCode: 'MAT-TAP-CART-35', quantity: 1 },
              {
                name: 'Shop tape',
                quantity: 2,
                receiptUnitPence: 450,
                receiptDocumentId: stored.documentId,
              },
            ],
          },
        ],
      },
      { as: 'handyman', jobId },
    );
    const quote = await read('handymanQuote', { as: 'handyman', jobId });
    expect(quote.payPence).toBe(before.payPence + 2 * 450);
    await withBusiness(t.db, seeded.first, async (scope) => {
      const id = randomUUID();
      const contractorPartyId = seeded.first.parties.contractor;
      await scope.tx.insert(schema.offers).values({
        id,
        businessId: scope.businessId,
        jobId,
        contractorPartyId,
        rank: 1,
        offeredAt: NOW,
        expiresAt: new Date(NOW.getTime() + 30 * 60_000),
      });
      await appendEvent(scope, {
        type: 'offer.made',
        actor: systemActor('test'),
        subjectId: id,
        payload: { jobId, contractorPartyId, rank: 1 },
        idempotencyKey: `test:offer.made:${id}`,
        jobId,
      });
    });
    const work = await read('handymanWork', { as: 'handyman' });
    const offer = work.offers.find((card) => card.job.jobId === jobId);
    expect(offer).toMatchObject({ payPence: quote.payPence, materialsBackPence: null });
  });
});

describe('a receipt he sends again from the day', () => {
  const receipt = (documentId: string, receiptUnitPence: number) => ({
    name: 'Wall plugs',
    quantity: 3,
    receiptUnitPence,
    documentId,
  });
  const contextChanges = (key: string) =>
    t
      .admin<{ n: number }>(
        `select count(*)::int as n from events e join exceptions x on x.id = e.subject_id
         where x.public_key = $1 and e.type = 'exception.context_changed'`,
        [key],
      )
      .then((rows) => rows[0]!.n);

  it('gives the open check the new cost, once for the same figures', async () => {
    const { jobId } = await freshDraft();
    const stored = await storeJobFile(jobId, 'receipt', Uint8Array.from([11, 12, 13]));
    const first = await command('jobReceipt', receipt(stored.documentId, 120), { as: 'handyman', jobId });
    const again = await command('jobReceipt', receipt(stored.documentId, 150), { as: 'handyman', jobId });
    expect(again.documentId).toBe(first.documentId);
    await command('jobReceipt', receipt(stored.documentId, 150), { as: 'handyman', jobId });
    const key = `receipt_to_check:${first.documentId}`;
    expect(await contextChanges(key)).toBe(1);
    const queue = await read('deskExceptions', { as: 'operator' });
    expect(queue.items.filter((item) => item.id === key)).toEqual([
      expect.objectContaining({ material: { name: 'Wall plugs', quantity: 3, receiptUnitPence: 150 } }),
    ]);
  });

  it('is refused once Ben has checked it, and the check stays closed', async () => {
    const { jobId } = await freshDraft();
    const stored = await storeJobFile(jobId, 'receipt', Uint8Array.from([14, 15, 16]));
    const { documentId } = await command('jobReceipt', receipt(stored.documentId, 120), {
      as: 'handyman',
      jobId,
    });
    const key = `receipt_to_check:${documentId}`;
    const checked = await ask(
      API_ROUTES.resolveException.path.replace(':exceptionId', encodeURIComponent(key)),
      {
        as: 'operator',
        method: 'POST',
        body: { resolution: 'checked' },
      },
    );
    expect(checked.status).toBe(200);
    const refused = await ask(pathOf('jobReceipt', jobId), {
      as: 'handyman',
      method: 'POST',
      body: receipt(stored.documentId, 150),
    });
    expect([refused.status, await refused.json()]).toEqual([409, { error: 'already_checked' }]);
    const rows = await t.admin<{ open: boolean; context: unknown }>(
      `select resolved_at is null as open, context from exceptions where public_key = $1`,
      [key],
    );
    expect(rows).toEqual([
      {
        open: false,
        context: { documentId, material: { name: 'Wall plugs', quantity: 3, receiptUnitPence: 120 } },
      },
    ]);
    expect(await contextChanges(key)).toBe(0);
  });
});

describe('a job file in the object store', () => {
  const jpeg = Uint8Array.from([1, 2, 3, 4]);
  const sha = () => createHash('sha256').update(jpeg).digest('hex');
  const uploadBody = (kind: string, extra: Record<string, unknown> = {}) => ({
    kind,
    contentType: 'image/jpeg',
    byteLength: jpeg.byteLength,
    sha256: sha(),
    ...extra,
  });
  const storedEvents = (documentId: string) =>
    t
      .admin<{ n: number }>(
        `select count(*)::int as n from events where type = 'document.stored' and subject_id = $1`,
        [documentId],
      )
      .then((rows) => rows[0]!.n);

  it('refuses to confirm before the bytes are there, then stores the same file once', async () => {
    const { jobId } = await freshDraft();
    const prepared = granted(
      await command('jobFileUpload', uploadBody('receipt'), { as: 'handyman', jobId }),
    );
    const early = await ask(
      API_ROUTES.jobFileStored.path.replace(':jobId', jobId).replace(':documentId', prepared.documentId),
      { as: 'handyman', method: 'POST', body: {} },
    );
    expect([early.status, await early.json()]).toEqual([409, { error: 'not_uploaded' }]);

    const again = await command('jobFileUpload', uploadBody('receipt'), { as: 'handyman', jobId });
    expect(again.documentId).toBe(prepared.documentId);
    await putObject(prepared.uploadUrl, jpeg, 'image/jpeg');
    const once = await command(
      'jobFileStored',
      {},
      { as: 'handyman', jobId, documentId: prepared.documentId },
    );
    const twice = await command(
      'jobFileStored',
      {},
      { as: 'handyman', jobId, documentId: prepared.documentId },
    );
    expect(once).toMatchObject({ documentId: prepared.documentId, durability: 'stored' });
    expect(twice.documentId).toBe(once.documentId);
    expect(once.url).toMatch(/^https:\/\/api\.handy-os\.example\.invalid\/object-reads\//);
    expect(await storedEvents(prepared.documentId)).toBe(1);
    const retried = await command('jobFileUpload', uploadBody('receipt'), { as: 'handyman', jobId });
    expect(retried).toMatchObject({ documentId: prepared.documentId, durability: 'stored' });
    expect(retried).not.toHaveProperty('uploadUrl');
    expect((retried as { url: string }).url).toMatch(
      /^https:\/\/api\.handy-os\.example\.invalid\/object-reads\//,
    );
    expect(await storedEvents(prepared.documentId)).toBe(1);
  });

  it('tells a handyman who does not lead the job that there is no such job, before reading the body', async () => {
    const { jobId } = await freshDraft();
    const response = await ask(pathOf('jobFileUpload', jobId), {
      as: 'other',
      method: 'POST',
      body: { nonsense: true },
    });
    expect([response.status, await response.json()]).toEqual([404, { error: 'not_found' }]);
  });

  it('refuses a receipt that is not an image, that is too large, or that names a task', async () => {
    const { jobId } = await freshDraft();
    const plain = await ask(pathOf('jobFileUpload', jobId), {
      as: 'handyman',
      method: 'POST',
      body: { kind: 'receipt', contentType: 'text/plain', byteLength: 4, sha256: 'ab'.repeat(32) },
    });
    expect([plain.status, await plain.json()]).toEqual([400, { error: 'invalid' }]);
    const huge = await ask(pathOf('jobFileUpload', jobId), {
      as: 'handyman',
      method: 'POST',
      body: { kind: 'receipt', contentType: 'image/jpeg', byteLength: 15_000_001, sha256: 'ab'.repeat(32) },
    });
    expect([huge.status, await huge.json()]).toEqual([413, { error: 'too_large' }]);
    const tasked = await ask(pathOf('jobFileUpload', jobId), {
      as: 'handyman',
      method: 'POST',
      body: uploadBody('receipt', { taskId: randomUUID() }),
    });
    expect([tasked.status, await tasked.json()]).toEqual([400, { error: 'invalid' }]);
  });

  it('refuses a before photo until the job is booked, and a task that is not on the job', async () => {
    const { jobId } = await freshDraft();
    const early = await ask(pathOf('jobFileUpload', jobId), {
      as: 'handyman',
      method: 'POST',
      body: uploadBody('before'),
    });
    expect([early.status, await early.json()]).toEqual([409, { error: 'not_booked' }]);
    await bookDraft(jobId);
    const stranger = await ask(pathOf('jobFileUpload', jobId), {
      as: 'handyman',
      method: 'POST',
      body: uploadBody('before', { taskId: randomUUID() }),
    });
    expect([stranger.status, await stranger.json()]).toEqual([400, { error: 'invalid' }]);
    const filed = await storeJobFile(jobId, 'before', jpeg);
    expect(filed.durability).toBe('stored');
  });

  it('puts the receipt on the job record for the handyman and for Ben, at a signed address', async () => {
    const { jobId } = await freshDraft();
    const stored = await storeJobFile(jobId, 'receipt', jpeg);
    for (const as of ['handyman', 'operator'] as const) {
      const sheet = await read('jobSheet', { as, jobId });
      const receipt = sheet.photos.find((photo) => photo.kind === 'receipt');
      expect(receipt).toMatchObject({ documentId: stored.documentId, kind: 'receipt' });
      expect(receipt?.url).toMatch(/^https:\/\/api\.handy-os\.example\.invalid\/object-reads\//);
    }
    const sheet = await read('jobSheet', { as: 'handyman', jobId });
    const url = sheet.photos.find((photo) => photo.documentId === stored.documentId)?.url;
    const got = await createApp({ auth, photos: files }).request(url!);
    expect(got.status).toBe(200);
    expect(got.headers.get('content-type')).toBe('image/jpeg');
    expect(got.headers.get('access-control-allow-origin')).toBe('*');
    expect(got.headers.get('cache-control')).toBe('private, no-store');
    expect(new Uint8Array(await got.arrayBuffer())).toEqual(jpeg);
  });

  it('keeps the receipt off the job record of a handyman who has only been offered the job', async () => {
    const { jobId } = await freshDraft();
    const stored = await storeJobFile(jobId, 'receipt', Uint8Array.from([21, 22, 23]));
    await withBusiness(t.db, seeded.first, async (scope) => {
      const id = randomUUID();
      const contractorPartyId = fixtures.first.otherHandyman;
      await scope.tx.insert(schema.offers).values({
        id,
        businessId: scope.businessId,
        jobId,
        contractorPartyId,
        rank: 1,
        offeredAt: NOW,
        expiresAt: new Date(NOW.getTime() + 30 * 60_000),
      });
      await appendEvent(scope, {
        type: 'offer.made',
        actor: systemActor('test'),
        subjectId: id,
        payload: { jobId, contractorPartyId, rank: 1 },
        idempotencyKey: `test:offer.made:${id}`,
        jobId,
      });
    });
    const sheet = await read('jobSheet', { as: 'other', jobId });
    expect(sheet.viewer).toBe('offered');
    expect(sheet.photos.map((photo) => photo.documentId)).not.toContain(stored.documentId);
    expect(sheet.photos.every((photo) => photo.kind !== 'receipt' && photo.kind !== 'signature')).toBe(true);
  });

  it('serves each read token its own bytes, and refuses a token it never issued', async () => {
    const { jobId } = await freshDraft();
    const first = await storeJobFile(jobId, 'receipt', jpeg);
    const second = await storeJobFile(jobId, 'receipt', Uint8Array.from([9, 8, 7]));
    const app = createApp({ auth, photos: files });
    const left = await app.request(first.url!);
    const right = await app.request(second.url!);
    expect(new Uint8Array(await left.arrayBuffer())).toEqual(jpeg);
    expect(new Uint8Array(await right.arrayBuffer())).toEqual(Uint8Array.from([9, 8, 7]));
    const missing = await app.request(`${ORIGIN}/object-reads/not-a-token`);
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ error: 'not_found' });
  });

  it('answers a preflight on the upload path so the browser can PUT', async () => {
    const response = await createApp({ auth, photos: files }).request(`${ORIGIN}/object-uploads/token`, {
      method: 'OPTIONS',
    });
    expect(response.status).toBe(204);
    expect(response.headers.get('access-control-allow-origin')).toBe('*');
    expect(response.headers.get('access-control-allow-methods')).toBe('PUT, GET, OPTIONS');
    expect(response.headers.get('access-control-allow-headers')).toBe('content-type');
  });

  it('leaves the row local_only when the store itself is not durable', async () => {
    const local = memoryObjectStore();
    const { jobId } = await freshDraft();
    const headers = {
      authorization: 'Bearer handyman',
      [BUSINESS_HEADER]: seeded.first.businessId,
      'content-type': 'application/json',
    };
    const app = () => createApp({ auth, photos: local });
    const granted = await app().request(`${ORIGIN}${pathOf('jobFileUpload', jobId)}`, {
      method: 'POST',
      headers,
      body: JSON.stringify(uploadBody('receipt')),
    });
    expect(granted.status).toBe(200);
    const upload = API_ROUTES.jobFileUpload.response.parse(await granted.json());
    if (!('uploadUrl' in upload)) throw new Error('expected an upload URL');
    await putObject(upload.uploadUrl, jpeg, 'image/jpeg', local);
    const confirmed = await app().request(
      `${ORIGIN}${API_ROUTES.jobFileStored.path
        .replace(':jobId', jobId)
        .replace(':documentId', upload.documentId)}`,
      { method: 'POST', headers, body: '{}' },
    );
    expect(confirmed.status).toBe(200);
    const stored = API_ROUTES.jobFileStored.response.parse(await confirmed.json());
    expect(stored).toMatchObject({ documentId: upload.documentId, durability: 'local_only' });
    expect(stored.url).toMatch(/^https:\/\/api\.handy-os\.example\.invalid\/object-reads\//);
    const [row] = await withBusiness(t.db, seeded.first, (scope) =>
      scope.tx
        .select({ durability: schema.documents.durability })
        .from(schema.documents)
        .where(eq(schema.documents.id, upload.documentId)),
    );
    expect(row).toEqual({ durability: 'local_only' });
    expect(await storedEvents(upload.documentId)).toBe(0);
  });

  it('refuses a quote that names a receipt whose bytes have not arrived', async () => {
    const { jobId, versionId } = await freshDraft();
    const prepared = await command('jobFileUpload', uploadBody('receipt'), { as: 'handyman', jobId });
    const refused = await ask(pathOf('handymanQuoteDecision', jobId), {
      as: 'handyman',
      method: 'POST',
      body: {
        versionId,
        lines: [
          {
            lineKey: 'line_1',
            materials: [
              {
                name: 'Tape',
                quantity: 1,
                receiptUnitPence: 100,
                receiptDocumentId: prepared.documentId,
              },
            ],
          },
        ],
      },
    });
    expect([refused.status, await refused.json()]).toEqual([409, { error: 'not_uploaded' }]);
  });
});

describe('POST /v1/offers/:offerId/respond', () => {
  const match: JobMatcher = async (_scope, query) => {
    const contractor = seeded.first.parties.contractor;
    if (query.exclude?.includes(contractor)) return [];
    return [
      {
        contractorPartyId: contractor,
        skills: ['general'],
        distanceMiles: 1,
        firstFreeDay: '2026-10-08',
        freeDays: 4,
      },
    ];
  };

  async function offeredJob(at: Date = NOW): Promise<{ jobId: string; offerId: string }> {
    const jobId = await addTestJob(t.db, seeded.first, {
      priced: true,
      customerPartyId: seeded.first.parties.customer,
      skills: ['general'],
    });
    const started = await withBusiness(t.db, seeded.first, (scope) =>
      startOfferChain(scope, { jobId, by: partyActor(seeded.first.parties.owner) }, at, { match }),
    );
    expect(started.outcome).toBe('offered');
    if (started.outcome !== 'offered') throw new Error('the chain did not offer the job');
    return { jobId, offerId: started.offerId };
  }

  it.each(['pending', 'reviewed', 'repriced'] as const)(
    'offer acceptance fences withdrawn work (%s)',
    async (state) =>
      isolatedRouteFixtures(async () => {
        const offered = await offeredJob();
        const quote = await withBusiness(t.db, seeded.first, (scope) =>
          loadQuoteForJob(scope, offered.jobId),
        );
        const history = await withBusiness(t.db, seeded.first, (scope) =>
          loadQuoteVersion(scope, quote!.current!.id),
        );
        await withBusiness(t.db, seeded.first, (scope) =>
          linkConversationJob(scope, {
            conversationId: seeded.first.conversationId,
            jobId: offered.jobId,
            by: systemActor('test'),
          }),
        );
        const assignments = await t.admin('select * from assignments where business_id=$1 and job_id=$2', [
          seeded.first.businessId,
          offered.jobId,
        ]);
        const previousControl = await withBusiness(
          t.db,
          seeded.first,
          async (scope) => (await conversationOf(scope, seeded.first.parties.customer))!.control,
        );
        await withBusiness(t.db, seeded.first, (scope) =>
          setConversationControl(scope, {
            conversationId: seeded.first.conversationId,
            control: 'human',
            by: systemActor('test'),
          }),
        );
        const inbound = await receiveMessage(
          t.db,
          seeded.first,
          {
            channel: 'whatsapp',
            from: seeded.first.customerPhone,
            to: seeded.first.businessPhone,
            body: 'Please withdraw all the work',
            providerMessageId: randomUUID(),
          },
          { now: () => NOW },
        );
        expect(inbound.outcome).toBe('recorded');
        if (inbound.outcome !== 'recorded') throw new Error(inbound.outcome);
        await withBusiness(t.db, seeded.first, (scope) =>
          attributeTurnToJob(scope, {
            turnId: inbound.turnId,
            jobId: offered.jobId,
            by: systemActor('test'),
          }),
        );
        await withBusiness(t.db, seeded.first, (scope) =>
          setConversationControl(scope, {
            conversationId: seeded.first.conversationId,
            control: previousControl,
            by: systemActor('test'),
          }),
        );
        const owners = await t.admin('select id,control from conversations where business_id=$1 and id=$2', [
          seeded.first.businessId,
          seeded.first.conversationId,
        ]);
        if (state !== 'pending')
          await withBusiness(t.db, seeded.first, (scope) =>
            reviewQuoteScope(scope, {
              jobId: offered.jobId,
              turnId: inbound.turnId,
              by: partyActor(seeded.first.parties.operator),
            }),
          );
        if (state === 'repriced') {
          await withBusiness(t.db, seeded.first, (scope) => priceTestJob(scope, offered.jobId, 90));
          const replacement = await withBusiness(t.db, seeded.first, (scope) =>
            loadQuoteForJob(scope, offered.jobId),
          );
          expect(replacement!.current!.id).not.toBe(history!.id);
        }
        const beforeAcceptance = await withBusiness(t.db, seeded.first, (scope) =>
          loadQuoteVersion(scope, history!.id),
        );
        expect(beforeAcceptance).toEqual({
          ...history,
          status: state === 'repriced' ? 'superseded' : history!.status,
        });
        const response = await ask(API_ROUTES.offerRespond.path.replace(':offerId', offered.offerId), {
          as: 'handyman',
          method: 'POST',
          body: { response: 'accepted' },
        });
        expect(response.status).toBe(409);
        expect(await response.json()).toEqual({ error: 'closed', reason: 'closed' });
        expect(
          await t.admin('select * from assignments where business_id=$1 and job_id=$2', [
            seeded.first.businessId,
            offered.jobId,
          ]),
        ).toEqual(assignments);
        expect(
          await t.admin('select id,control from conversations where business_id=$1 and id=$2', [
            seeded.first.businessId,
            seeded.first.conversationId,
          ]),
        ).toEqual(owners);
        expect(
          (
            await t.admin('select response from offers where business_id=$1 and id=$2', [
              seeded.first.businessId,
              offered.offerId,
            ])
          )[0],
        ).toEqual({ response: null });
        expect(
          await withBusiness(t.db, seeded.first, (scope) => loadQuoteVersion(scope, history!.id)),
        ).toEqual(beforeAcceptance);
        if (state === 'repriced') {
          const next = await withBusiness(t.db, seeded.first, async (scope) =>
            respondToOffer(
              scope,
              {
                offerId: offered.offerId,
                response: 'declined',
                by: (await loadPrincipal(scope, seeded.first.parties.contractor))!,
              },
              NOW,
              {
                match: async () => [
                  {
                    contractorPartyId: fixtures.first.otherHandyman,
                    skills: ['general'],
                    distanceMiles: 1,
                    firstFreeDay: '2026-10-08',
                    freeDays: 4,
                  },
                ],
              },
            ),
          );
          if (next.response !== 'declined' || next.next?.outcome !== 'offered')
            throw new Error('replacement not offered');
          const accepted = await command(
            'offerRespond',
            { response: 'accepted' },
            { as: 'other', offerId: next.next.offerId },
          );
          expect(accepted).toMatchObject({ response: 'accepted', changed: true, jobId: offered.jobId });
        }
      }),
  );

  it('offer acceptance replays its prior receipt after withdrawal and scope advancement', async () =>
    isolatedRouteFixtures(async () => {
      const offered = await offeredJob();
      await withBusiness(t.db, seeded.first, (scope) =>
        linkConversationJob(scope, {
          conversationId: seeded.first.conversationId,
          jobId: offered.jobId,
          by: systemActor('test'),
        }),
      );
      expect(
        await command('offerRespond', { response: 'accepted' }, { as: 'handyman', offerId: offered.offerId }),
      ).toMatchObject({ response: 'accepted', changed: true });
      const assignments = await t.admin('select * from assignments where business_id=$1 and job_id=$2', [
        seeded.first.businessId,
        offered.jobId,
      ]);
      const owners = await t.admin('select control from conversations where business_id=$1 and id=$2', [
        seeded.first.businessId,
        seeded.first.conversationId,
      ]);
      const inbound = await receiveMessage(
        t.db,
        seeded.first,
        {
          channel: 'whatsapp',
          from: seeded.first.customerPhone,
          to: seeded.first.businessPhone,
          body: 'Please withdraw all the work',
          providerMessageId: randomUUID(),
        },
        { now: () => NOW },
      );
      if (inbound.outcome !== 'recorded') throw new Error(inbound.outcome);
      for (const reviewed of [false, true]) {
        if (reviewed)
          await withBusiness(t.db, seeded.first, (scope) =>
            reviewQuoteScope(scope, {
              jobId: offered.jobId,
              turnId: inbound.turnId,
              by: partyActor(seeded.first.parties.operator),
            }),
          );
        expect(
          await command(
            'offerRespond',
            { response: 'accepted' },
            { as: 'handyman', offerId: offered.offerId },
          ),
        ).toMatchObject({ response: 'accepted', changed: false });
        expect(
          await t.admin('select * from assignments where business_id=$1 and job_id=$2', [
            seeded.first.businessId,
            offered.jobId,
          ]),
        ).toEqual(assignments);
        expect(
          await t.admin('select control from conversations where business_id=$1 and id=$2', [
            seeded.first.businessId,
            seeded.first.conversationId,
          ]),
        ).toEqual(owners);
      }
    }));

  it('offer acceptance requires provenance for a legacy unanswered offer', async () =>
    isolatedRouteFixtures(async () => {
      const offerId = randomUUID();
      await withBusiness(t.db, seeded.first, async (scope) => {
        const [original] = await scope.tx
          .select()
          .from(schema.offers)
          .where(
            and(
              eq(schema.offers.businessId, scope.businessId),
              eq(schema.offers.id, fixtures.first.openOfferId),
            ),
          );
        await respondToOffer(
          scope,
          {
            offerId: original!.id,
            response: 'declined',
            by: (await loadPrincipal(scope, seeded.first.parties.contractor))!,
          },
          NOW,
          { match: async () => [] },
        );
        await scope.tx.insert(schema.offers).values({ ...original!, id: offerId, rank: 2 });
        await appendEvent(scope, {
          type: 'offer.made',
          subjectId: offerId,
          jobId: original!.jobId,
          actor: systemActor('legacy-offer-fixture'),
          payload: { jobId: original!.jobId, contractorPartyId: original!.contractorPartyId, rank: 2 },
          idempotencyKey: `legacy-offer:${offerId}`,
        });
      });
      const response = await ask(API_ROUTES.offerRespond.path.replace(':offerId', offerId), {
        as: 'handyman',
        method: 'POST',
        body: { response: 'accepted' },
      });
      expect(response.status).toBe(409);
      expect((await t.admin('select response from offers where id=$1', [offerId]))[0]).toEqual({
        response: null,
      });
    }));

  it('lets him accept his own offer, and decline another, without touching the fixture offer', async () => {
    const accepted = await offeredJob();
    const answer = await command(
      'offerRespond',
      { response: 'accepted' },
      { as: 'handyman', offerId: accepted.offerId },
    );
    expect(answer).toMatchObject({ response: 'accepted', changed: true, jobId: accepted.jobId });

    const declined = await offeredJob();
    const no = await command(
      'offerRespond',
      { response: 'declined' },
      { as: 'handyman', offerId: declined.offerId },
    );
    expect(no).toMatchObject({ response: 'declined', changed: true, jobId: declined.jobId });

    const work = await read('handymanWork', { as: 'handyman' });
    expect(work.offers.some((offer) => offer.offerId === fixtures.first.openOfferId)).toBe(true);
  });

  it('keeps the reason he gives for a decline, and refuses a reason on an accept', async () => {
    const declined = await offeredJob();
    const no = await command(
      'offerRespond',
      { response: 'declined', declineReason: 'busy' },
      { as: 'handyman', offerId: declined.offerId },
    );
    expect(no).toMatchObject({ response: 'declined', changed: true, jobId: declined.jobId });
    const [event] = await t.admin<{ payload: unknown }>(
      `select payload from events where subject_id = $1 and type = 'offer.responded'`,
      [declined.offerId],
    );
    expect(event?.payload).toEqual({ response: 'declined', declineReason: 'busy' });

    const accepted = await offeredJob();
    const refused = await ask(API_ROUTES.offerRespond.path.replace(':offerId', accepted.offerId), {
      as: 'handyman',
      method: 'POST',
      body: { response: 'accepted', declineReason: 'busy' },
    });
    expect(refused.status).toBe(400);
  });

  it('refuses an accept once the offer’s clock has run out, and leaves it unanswered', async () => {
    const late = await offeredJob(new Date(NOW.getTime() - 7 * 24 * 60 * 60 * 1000));
    const response = await ask(API_ROUTES.offerRespond.path.replace(':offerId', late.offerId), {
      as: 'handyman',
      method: 'POST',
      body: { response: 'accepted' },
    });
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: 'closed', reason: 'expired' });

    const [offer] = await withBusiness(t.db, seeded.first, (scope) =>
      scope.tx
        .select({ response: schema.offers.response, expiresAt: schema.offers.expiresAt })
        .from(schema.offers)
        .where(and(eq(schema.offers.businessId, scope.businessId), eq(schema.offers.id, late.offerId))),
    );
    expect(offer!.expiresAt.getTime()).toBeLessThanOrEqual(NOW.getTime());
    expect(offer!.response).toBeNull();
    const assigned = await withBusiness(t.db, seeded.first, (scope) =>
      scope.tx
        .select({ id: schema.assignments.id })
        .from(schema.assignments)
        .where(
          and(eq(schema.assignments.businessId, scope.businessId), eq(schema.assignments.jobId, late.jobId)),
        ),
    );
    expect(assigned).toEqual([]);
  });

  it('his own second yes is answered as before, and changes nothing', async () => {
    const offered = await offeredJob();
    await command('offerRespond', { response: 'accepted' }, { as: 'handyman', offerId: offered.offerId });
    const again = await ask(API_ROUTES.offerRespond.path.replace(':offerId', offered.offerId), {
      as: 'handyman',
      method: 'POST',
      body: { response: 'accepted' },
    });
    // His own yes, again: answered as before, nothing changed.
    expect(again.status).toBe(200);
    expect(await again.json()).toMatchObject({ response: 'accepted', changed: false });
    const declined = await ask(API_ROUTES.offerRespond.path.replace(':offerId', offered.offerId), {
      as: 'handyman',
      method: 'POST',
      body: { response: 'declined' },
    });
    expect(declined.status).toBe(200);
  });

  it('serves the offer pack to the handyman it is open to, and to nobody else (PRD 16)', async () => {
    const offered = await offeredJob();
    const asked = await ask(API_ROUTES.handymanOfferPack.path.replace(':offerId', offered.offerId), {
      as: 'handyman',
    });
    expect(asked.status).toBe(200);
    const pack = API_ROUTES.handymanOfferPack.response.parse(await asked.json());
    expect(pack).toMatchObject({ offerId: offered.offerId, jobId: offered.jobId, callSummary: null });
    expect(pack.draftQuote.length).toBeGreaterThan(0);
    expect(JSON.stringify(pack)).not.toMatch(PRICE_LEAK);
    const foreign = await ask(API_ROUTES.handymanOfferPack.path.replace(':offerId', offered.offerId), {
      as: 'other',
    });
    expect(foreign.status).toBe(404);
    await command('offerRespond', { response: 'declined' }, { as: 'handyman', offerId: offered.offerId });
    const closed = await ask(API_ROUTES.handymanOfferPack.path.replace(':offerId', offered.offerId), {
      as: 'handyman',
    });
    expect(closed.status).toBe(409);
  });

  it('hides an offer that is not his, and refuses a body that is not an answer', async () => {
    const missing = await ask(
      API_ROUTES.offerRespond.path.replace(':offerId', '00000000-0000-4000-8000-000000009999'),
      { as: 'handyman', method: 'POST', body: { response: 'accepted' } },
    );
    expect(missing.status).toBe(404);

    const foreign = await ask(API_ROUTES.offerRespond.path.replace(':offerId', fixtures.first.openOfferId), {
      as: 'other',
      method: 'POST',
      body: { response: 'declined' },
    });
    expect(foreign.status).toBe(404);
    const bad = await ask(API_ROUTES.offerRespond.path.replace(':offerId', fixtures.first.openOfferId), {
      as: 'handyman',
      method: 'POST',
      body: { response: 'maybe' },
    });
    expect(bad.status).toBe(400);
    const work = await read('handymanWork', { as: 'handyman' });
    expect(work.offers.some((offer) => offer.offerId === fixtures.first.openOfferId)).toBe(true);
  });
});

describe('the 8am brief, the handymen, and the founder’s week', () => {
  it('opens the brief after 8am, in the same order as the queue, and says what the night and the day hold', async () => {
    const queue = await read('deskExceptions', { as: 'operator' });
    const brief = await read('deskBrief', { as: 'operator' });
    expect(brief.available).toBe(true);
    expect(brief.day).toBe('2026-10-06');
    expect(brief.opensAt).toBeUndefined();
    expect(brief.items.map((item) => item.id)).toEqual(queue.items.map((item) => item.id));
    expect(brief.needsYou).toBe(queue.items.filter((item) => item.assignee === 'desk').length);
    // Two fixture jobs were raised between 20:00 yesterday and 08:00 today, and both had left enquiry.
    expect(brief.overnight).toEqual({ enquiries: 2, scoped: 2, waiting: 0 });
    expect(brief.today).toEqual({ jobs: 0, everyOneHasAHandyman: true });
    expect(brief.lines[0]).toBe('Morning Test Operator. Tuesday 6 October.');
    expect(brief.lines).toContain(
      'Overnight: 2 new enquiries. 2 were answered and scoped, 0 are waiting for you.',
    );
    expect(brief.lines).toContain('No jobs are on today.');
    expect(brief.lines.join(' ')).not.toMatch(/£/);

    const other = await read('deskBrief', { as: 'operator', in: seeded.second });
    expect(other.items.map((item) => item.id)).not.toEqual(brief.items.map((item) => item.id));
  });

  it('leaves a cancelled overnight job out of the enquiries, so the night adds up', async () => {
    const jobId = fixtures.first.jobs.window;
    const move = (from: JobStage, to: JobStage) =>
      withBusiness(t.db, seeded.first, async (scope) => {
        await scope.tx
          .update(schema.jobs)
          .set({ stage: to })
          .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)));
        await appendEvent(scope, {
          type: 'job.stage_changed',
          actor: systemActor('test'),
          subjectId: jobId,
          jobId,
          payload: { from, to },
          idempotencyKey: `test:overnight-cancelled:${to}`,
        });
      });
    await move('scoping', 'cancelled');
    try {
      const brief = await read('deskBrief', { as: 'operator' });
      expect(brief.overnight).toEqual({ enquiries: 1, scoped: 1, waiting: 0 });
      expect(brief.lines).toContain(
        'Overnight: 1 new enquiry. 1 was answered and scoped, 0 are waiting for you.',
      );
    } finally {
      await move('cancelled', 'scoping');
    }
  });

  it('counts a job as on today only on the days its booking takes, not the days between them', async () => {
    const briefAt = async (now: string) => {
      const response = await createApp({
        auth: {
          ...auth,
          provider: createStubAuthProvider({
            operator: {
              ...identity(PEOPLE.operator),
              expiresAt: new Date(new Date(now).getTime() + 3_600_000),
            },
          }),
          now: () => new Date(now),
        },
      }).request(`${ORIGIN}${pathOf('deskBrief')}`, {
        headers: { authorization: 'Bearer operator', [BUSINESS_HEADER]: seeded.first.businessId },
      });
      expect(response.status).toBe(200);
      return API_ROUTES.deskBrief.response.parse(await response.json()).today.jobs;
    };
    const saturday = '2026-10-10T09:00:00Z';
    const monday = '2026-10-12T09:00:00Z';
    const before = { saturday: await briefAt(saturday), monday: await briefAt(monday) };

    const jobId = await addTestJob(t.db, seeded.first, {
      customerPartyId: seeded.first.parties.customer,
      skills: ['plumbing'],
    });
    await withBusiness(t.db, seeded.first, async (scope) => {
      const bookingId = randomUUID();
      const contractorPartyId = seeded.first.parties.contractor;
      await scope.tx.insert(schema.bookings).values({
        id: bookingId,
        businessId: scope.businessId,
        jobId,
        contractorPartyId,
        status: 'confirmed',
        slot: 'full_day',
        days: ['2026-10-09', '2026-10-12'],
        firstDay: '2026-10-09',
        lastDay: '2026-10-12',
        minutes: 480,
        heldBy: 'system:test',
        heldAt: NOW,
        holdExpiresAt: new Date(NOW.getTime() + 60 * 60_000),
        confirmedAt: NOW,
      });
      await appendEvent(scope, {
        type: 'booking.confirmed',
        actor: 'system:test',
        subjectId: bookingId,
        payload: { contractorPartyId, day: '2026-10-09', slot: 'full_day', days: 2 },
        idempotencyKey: `booking.confirmed:${bookingId}`,
        occurredAt: NOW,
        jobId,
        partyId: contractorPartyId,
      });
    });

    expect(await briefAt(saturday)).toBe(before.saturday);
    expect(await briefAt(monday)).toBe(before.monday + 1);
  });

  it('carries what a lane adds to the queue, so the brief and the desk agree', async () => {
    const { items: own } = await read('deskExceptions', { as: 'operator' });
    const lane: ExceptionSource = async (_scope, now) => [
      {
        id: 'held:complaint-brief',
        kind: 'held',
        job: own[0]!.job,
        customerName: 'Test Customer',
        since: new Date(now.getTime() - 30 * 60_000).toISOString(),
        urgency: 30,
        assignee: 'desk',
        reason: 'complaint',
      },
    ];
    const queue = await read('deskExceptions', { as: 'operator', sources: [lane] });
    const brief = await read('deskBrief', { as: 'operator', sources: [lane] });
    expect(brief.items.map((item) => item.id)).toEqual(queue.items.map((item) => item.id));
    expect(brief.items.map((item) => item.id)).toContain('held:complaint-brief');
    expect(brief.needsYou).toBe(queue.items.filter((item) => item.assignee === 'desk').length);
  });

  it('has not opened before 8am London, and the lines are empty', async () => {
    const response = await createApp({
      auth: { ...auth, now: () => new Date('2026-10-06T06:30:00Z') },
    }).request(`${ORIGIN}${pathOf('deskBrief')}`, {
      headers: { authorization: 'Bearer operator', [BUSINESS_HEADER]: seeded.first.businessId },
    });
    expect(response.status).toBe(200);
    const brief = API_ROUTES.deskBrief.response.parse(await response.json());
    expect(brief.available).toBe(false);
    expect(brief.lines).toEqual([]);
    expect(brief.opensAt).toBe('2026-10-06T07:00:00.000Z');
    expect(brief.day).toBe('2026-10-06');
  });

  it('lists the handymen who can be offered work, onboarded first, with nothing on file that is not', async () => {
    const { people } = await read('deskHandymen', { as: 'operator' });
    const ids = people.map((person) => person.partyId);
    expect(ids).toContain(seeded.first.parties.contractor);
    expect(ids).toContain(fixtures.first.otherHandyman);
    expect(ids).not.toContain(seeded.second.parties.contractor);
    expect(ids).not.toContain(fixtures.second.otherHandyman);
    expect(people.find((person) => person.partyId === seeded.first.parties.contractor)).toMatchObject({
      name: 'Test Handyman',
      stage: 'onboarded',
      identityOnFile: false,
      insuranceOnFile: false,
      insuranceExpiresOn: null,
    });
    expect(people.find((person) => person.partyId === fixtures.first.otherHandyman)).toMatchObject({
      name: 'Test Handyman Two',
      stage: 'applied',
      identityOnFile: false,
      insuranceOnFile: false,
      insuranceExpiresOn: null,
    });
    const onboardedAt = people.findIndex((person) => person.stage === 'onboarded');
    const appliedAt = people.findIndex((person) => person.partyId === fixtures.first.otherHandyman);
    expect(onboardedAt).toBeGreaterThanOrEqual(0);
    expect(onboardedAt).toBeLessThan(appliedAt);
  });

  it('shows the owner the settings as they stand, read only, with who changed what', async () => {
    const before = await read('founderSettings', { as: 'owner', in: seeded.second });
    expect(before.groups.map((group) => group.title)).toEqual([
      'Voice and wording',
      'Calls',
      'Quotes and prices',
      'Where we work and what we do',
      'Customer policies',
    ]);
    const setting = (view: typeof before, id: string) =>
      view.groups.flatMap((group) => group.settings).find((s) => s.id === id)!;
    expect(before.groups.flatMap((group) => group.settings)).toHaveLength(18);
    expect(setting(before, 'deposit')).toMatchObject({
      source: 'default',
      signer: 'ben',
      summary: 'All of the materials and 30% of the labour; 3% off paid in full',
      lastChange: null,
    });
    expect(setting(before, 'autonomy')).toMatchObject({
      source: 'default',
      lastChange: null,
    });
    expect(setting(before, 'voice')).toMatchObject({ source: 'code', edit: null });
    expect(setting(before, 'emoji')).toMatchObject({ source: 'default', edit: { style: 'friendly' } });
    expect(setting(before, 'refund_limit')).toMatchObject({
      source: 'default',
      edit: { pence: 25_000 },
      summary: 'Ben decides refunds up to £250 on a job',
    });
    expect(setting(before, 'price_card').facts).toContainEqual({
      label: 'Emergency rate',
      value: 'not set: emergency quoting is off',
    });

    await withBusiness(t.db, seeded.second, async (scope) => {
      await writeSetting(scope, {
        key: 'pricing.deposit_percent',
        value: 40,
        by: partyActor(seeded.second.parties.operator),
      });
      await writeSetting(scope, { key: 'pricing.deposit_percent', value: 35, by: systemActor('test') });
    });
    await withBusiness(t.db, seeded.second, async (scope) => {
      for (const [key, value, at] of [
        ['autonomy.level:draft_quote:*', 1, '2026-10-20T09:00:00Z'],
        ['autonomy.level:draft_quote:tv_mounting', 2, '2026-10-21T09:00:00Z'],
        ['autonomy.level:draft_quote:*', 0, '2026-10-22T09:00:00Z'],
      ] as const) {
        await writeSetting(scope, {
          key,
          value,
          by: partyActor(seeded.second.parties.operator),
          at: new Date(at),
        });
      }
    });
    const after = await read('founderSettings', { as: 'owner', in: seeded.second });
    expect(setting(after, 'autonomy')).toMatchObject({
      source: 'set',
      summary: '2 action levels moved from launch',
      lastChange: {
        by: 'Test Operator',
        at: '2026-10-22T09:00:00.000Z',
        versions: 3,
      },
    });
    const otherBusiness = await read('founderSettings', { as: 'owner' });
    expect(setting(otherBusiness, 'autonomy')).toMatchObject({
      source: 'default',
      lastChange: null,
    });
    expect(setting(after, 'deposit')).toMatchObject({
      source: 'set',
      summary: 'All of the materials and 35% of the labour; 3% off paid in full',
      lastChange: { by: 'The system', versions: 2 },
    });
  });

  it('waits for Ben to co-sign the deposit and the area, never the asker, and a second signer for pay share', async () => {
    const business = seeded.second;
    const post = (path: string, body: unknown, as: 'owner' | 'operator') =>
      ask(path, { as, in: business, method: 'POST', body });
    const settingOf = async (id: string) =>
      (await read('founderSettings', { as: 'owner', in: business })).groups
        .flatMap((group) => group.settings)
        .find((s) => s.id === id)!;
    const ask_ = async (id: string, edit: unknown, reason?: string) => {
      const previewed = API_ROUTES.founderSettingPreview.response.parse(
        await (await post(`/v1/founder/settings/${id}/preview`, edit, 'owner')).json(),
      );
      const saved = await post(
        `/v1/founder/settings/${id}`,
        { edit, previewKey: previewed.previewKey, ...(reason ? { reason } : {}) },
        'owner',
      );
      expect(saved.status, id).toBe(200);
      return API_ROUTES.founderSettingSave.response.parse(await saved.json());
    };
    const waitingFor = async (id: string, as: 'owner' | 'operator') =>
      (await read('settingProposals', { as, in: business })).proposals.find((p) => p.settingId === id);
    const decide = (proposalId: string, decision: 'approve' | 'decline', as: 'owner' | 'operator') =>
      post(`/v1/settings/proposals/${proposalId}`, { decision }, as);

    // The deposit waits for Ben, and is not live until he co-signs it.
    const deposit = (await settingOf('deposit')).edit as { labourPercent: number; payInFullPercent: number };
    const raised = { ...deposit, labourPercent: deposit.labourPercent + 5 };
    const asked = await ask_('deposit', raised, 'Materials cost more');
    expect(asked.pending).toMatchObject({ signer: 'ben', canDecide: false, reason: 'Materials cost more' });
    expect((await settingOf('deposit')).edit).toEqual(deposit);
    const waiting = (await waitingFor('deposit', 'operator'))!;
    expect(waiting).toMatchObject({ canDecide: true, proposedBy: 'Test Owner' });
    expect(waiting.changes).toContainEqual({
      label: 'Deposit on labour',
      before: `${deposit.labourPercent}%`,
      after: `${raised.labourPercent}%`,
    });
    // The person who asked may not co-sign it; Ben does, and it goes live with both names on it.
    expect((await decide(waiting.id, 'approve', 'owner')).status).toBe(403);
    const approved = await decide(waiting.id, 'approve', 'operator');
    expect(await approved.json()).toEqual({ status: 'approved' });
    expect((await settingOf('deposit')).edit).toEqual(raised);
    expect((await settingOf('deposit')).pending ?? null).toBeNull();
    const history = await withBusiness(t.db, business, (scope) =>
      readSettingHistory(scope, 'pricing.deposit_percent'),
    );
    expect(history[0]).toMatchObject({
      value: raised.labourPercent,
      reason: 'Materials cost more',
      changedBy: partyActor(business.parties.owner),
      cosignedBy: partyActor(business.parties.operator),
    });
    expect((await decide(waiting.id, 'approve', 'operator')).status).toBe(409);

    const cancellation = { freeHours: 72, after: 'keep_deposit', keptPence: null };
    await ask_('cancellation', cancellation);
    const cancelling = (await waitingFor('cancellation', 'operator'))!;
    expect(await (await decide(cancelling.id, 'approve', 'operator')).json()).toEqual({ status: 'approved' });
    expect((await settingOf('cancellation')).edit).toEqual(cancellation);

    // A change asked for over a value the setting no longer holds goes stale, not live.
    await ask_('service_area', { districts: ['NG1', 'NG2'] });
    const area = (await waitingFor('service_area', 'operator'))!;
    await withBusiness(t.db, business, (scope) =>
      setServiceArea(scope, ['NG5'], { by: systemActor('test') }),
    );
    expect((await decide(area.id, 'approve', 'operator')).status).toBe(409);
    expect(await waitingFor('service_area', 'operator')).toBeUndefined();
    expect((await settingOf('service_area')).edit).toEqual({ districts: ['NG5'] });

    // The pay share needs a second staff signer: Ben may not, another admin may.
    const share = (await settingOf('pay_share')).edit as { percent: number };
    await ask_('pay_share', { percent: share.percent === 60 ? 55 : 60 });
    const shareWaiting = (await waitingFor('pay_share', 'owner'))!;
    expect(shareWaiting).toMatchObject({ signer: 'second_signer', canDecide: false });
    expect((await decide(shareWaiting.id, 'approve', 'operator')).status).toBe(403);
    const admin = { partyId: business.parties.operator, role: 'admin' as const, by: systemActor('test') };
    await withBusiness(t.db, business, (scope) => assignRole(scope, admin));
    try {
      expect(await (await decide(shareWaiting.id, 'decline', 'operator')).json()).toEqual({
        status: 'declined',
      });
      expect((await settingOf('pay_share')).edit).toEqual(share);
    } finally {
      await withBusiness(t.db, business, (scope) => revokeRole(scope, admin));
    }
  });

  it('changes a setting only as previewed, held to its guardrails, and keeps who changed it and why', async () => {
    const business = seeded.second;
    const path = (id: string, preview = false) => `/v1/founder/settings/${id}${preview ? '/preview' : ''}`;
    const post = (id: string, body: unknown, as: 'owner' | 'operator' = 'owner', preview = false) =>
      ask(path(id, preview), { as, in: business, method: 'POST', body });
    const card = {
      hourlyPence: 5_000,
      minimumChargePence: 6_000,
      materialsMarkupPercent: 27,
      emergency: null,
    };

    // Ben may not, and a setting that is not changed in the app is not found.
    expect((await post('price_card', card, 'operator', true)).status).toBe(403);
    expect((await post('voice', {}, 'owner', true)).status).toBe(404);
    // The guardrails: a pound out of range, and Pick a Day kept at full price.
    const tooLow = await post('price_card', { ...card, hourlyPence: 100 }, 'owner', true);
    expect(tooLow.status).toBe(400);
    expect(await tooLow.json()).toMatchObject({ error: 'refused' });
    const before = await read('founderSettings', { as: 'owner', in: business });
    const tiers = before.groups.flatMap((g) => g.settings).find((s) => s.id === 'date_options')!.edit as {
      tiers: { tier: string; discountPercent: number }[];
    };
    const pickADay = await post(
      'date_options',
      { tiers: tiers.tiers.map((t) => (t.tier === 'pick_a_day' ? { ...t, discountPercent: 10 } : t)) },
      'owner',
      true,
    );
    expect(pickADay.status).toBe(400);
    expect(await pickADay.json()).toMatchObject({ reason: 'Pick a Day stays at full price.' });

    // The preview writes nothing and says what would change.
    const previewed = API_ROUTES.founderSettingPreview.response.parse(
      await (await post('price_card', card, 'owner', true)).json(),
    );
    expect(previewed.changes).toEqual([
      { label: 'Hourly rate', before: '£67', after: '£50' },
      { label: 'Minimum charge', before: '£95', after: '£60' },
    ]);
    expect(await read('founderSettings', { as: 'owner', in: business })).toEqual(before);

    // A save must be the value previewed.
    const stale = await post('price_card', {
      edit: { ...card, hourlyPence: 5_500 },
      previewKey: previewed.previewKey,
    });
    expect(stale.status).toBe(409);
    const saved = await post('price_card', {
      edit: card,
      previewKey: previewed.previewKey,
      reason: 'New rates for 2027',
    });
    expect(saved.status).toBe(200);
    expect(API_ROUTES.founderSettingSave.response.parse(await saved.json())).toMatchObject({
      id: 'price_card',
      source: 'set',
      summary: '£50 an hour, £60 minimum, 27% on materials',
      lastChange: { by: 'Test Owner' },
    });
    // Its history keeps the reason; the old preview is spent.
    const history = await withBusiness(t.db, business, (scope) =>
      readSettingHistory(scope, 'quoting.price_card'),
    );
    expect(history[0]).toMatchObject({
      reason: 'New rates for 2027',
      changedBy: partyActor(business.parties.owner),
    });
    expect((await post('price_card', { edit: card, previewKey: previewed.previewKey })).status).toBe(409);

    // The refund limit is the business's: the founder's week and Ben's queue read it.
    const limit = API_ROUTES.founderSettingPreview.response.parse(
      await (await post('refund_limit', { pence: 40_000 }, 'owner', true)).json(),
    );
    expect(limit.changes).toEqual([{ label: 'Ben may refund on a job', before: '£250', after: '£400' }]);
    expect(
      (await post('refund_limit', { edit: { pence: 40_000 }, previewKey: limit.previewKey })).status,
    ).toBe(200);
    expect((await read('founderView', { as: 'owner', in: business })).refundLimitPence).toBe(40_000);
    expect((await read('deskExceptions', { as: 'operator', in: business })).refundLimitPence).toBe(40_000);
  });

  it('changes the house rules from the settings page, previewing the rule the desk is told', async () => {
    const business = seeded.second;
    const path = (id: string, preview = false) => `/v1/founder/settings/${id}${preview ? '/preview' : ''}`;
    const post = (id: string, body: unknown, preview = false) =>
      ask(path(id, preview), { as: 'owner', in: business, method: 'POST', body });
    const change = async (id: string, edit: unknown) => {
      const previewed = API_ROUTES.founderSettingPreview.response.parse(
        await (await post(id, edit, true)).json(),
      );
      const saved = await post(id, { edit, previewKey: previewed.previewKey });
      expect(saved.status).toBe(200);
      return { previewed, saved: API_ROUTES.founderSettingSave.response.parse(await saved.json()) };
    };
    const settingOf = async (id: string) =>
      (await read('founderSettings', { as: 'owner', in: business })).groups
        .flatMap((g) => g.settings)
        .find((s) => s.id === id)!;
    expect((await settingOf('call_offer')).edit).toEqual({ policy: 'selective', thresholdPence: 30_000 });

    const offer = await change('call_offer', { policy: 'selective', thresholdPence: 50_000 });
    expect(offer.previewed.changes).toEqual([
      {
        label: 'The desk is told',
        before: expect.stringMatching(/more than about £300/),
        after: expect.stringMatching(/more than about £500/),
      },
    ]);
    expect(offer.previewed.notes).toContain(
      'Quotes of £500 or more will offer a call with whoever is doing the job.',
    );
    expect(offer.saved.summary).toMatch(/more than about £500/);
    expect((await settingOf('quote_call')).summary).toBe(
      'Quotes of £500 or more offer a call with whoever is doing the job',
    );

    const emoji = await change('emoji', { style: 'none' });
    expect(emoji.previewed.changes[0]).toMatchObject({ after: 'Use no emoji at all.' });
    expect(emoji.saved).toMatchObject({ source: 'set', summary: 'Use no emoji at all.' });
    expect((await change('quote_call', { enabled: false })).saved.summary).toBe('Quotes offer no call');

    // A threshold off the £50 steps, or a rule that is not one, is refused.
    expect((await post('call_offer', { policy: 'selective', thresholdPence: 31_000 }, true)).status).toBe(
      400,
    );
    expect((await post('call_offer', { policy: 'always', thresholdPence: 30_000 }, true)).status).toBe(400);

    const quoteEdit = { enabled: true };
    const quotePreview = API_ROUTES.founderSettingPreview.response.parse(
      await (await post('quote_call', quoteEdit, true)).json(),
    );
    await change('call_offer', { policy: 'selective', thresholdPence: 60_000 });
    expect((await post('quote_call', { edit: quoteEdit, previewKey: quotePreview.previewKey })).status).toBe(
      409,
    );

    const offerEdit = { policy: 'selective', thresholdPence: 70_000 };
    const offerPreview = API_ROUTES.founderSettingPreview.response.parse(
      await (await post('call_offer', offerEdit, true)).json(),
    );
    await change('quote_call', { enabled: true });
    expect((await post('call_offer', { edit: offerEdit, previewKey: offerPreview.previewKey })).status).toBe(
      409,
    );

    // Back to the defaults, for the tests after this one.
    await change('call_offer', { policy: 'selective', thresholdPence: 30_000 });
    await change('emoji', { style: 'friendly' });
    await change('quote_call', { enabled: true });
  });

  it('works emergency rates and every service option into price previews', async () => {
    const business = seeded.second;
    const settings = await read('founderSettings', { as: 'owner', in: business });
    const values = settings.groups.flatMap((group) => group.settings);
    const card = values.find((setting) => setting.id === 'price_card')!.edit as {
      hourlyPence: number;
      minimumChargePence: number;
      materialsMarkupPercent: number;
      emergency: null;
    };
    const preview = async (id: string, body: unknown) => {
      const response = await ask(`/v1/founder/settings/${id}/preview`, {
        as: 'owner',
        in: business,
        method: 'POST',
        body,
      });
      expect(response.status).toBe(200);
      return API_ROUTES.founderSettingPreview.response.parse(await response.json());
    };
    for (const change of [
      { hourlyPence: 6_000 },
      { minimumChargePence: 20_000 },
      { materialsMarkupPercent: 40 },
    ]) {
      const next = { ...card, ...change };
      const result = await preview('price_card', next);
      expect(result.quotes).toContainEqual({
        title: 'Worked quote: two hours of labour and £40 of materials',
        beforePence: Math.max(
          card.hourlyPence * 2 + 4_000 * (1 + card.materialsMarkupPercent / 100),
          card.minimumChargePence,
        ),
        afterPence: Math.max(
          next.hourlyPence * 2 + 4_000 * (1 + next.materialsMarkupPercent / 100),
          next.minimumChargePence,
        ),
      });
    }
    const emergency = await preview('price_card', {
      ...card,
      emergency: { hourlyPence: 8_000, minimumChargePence: 15_000 },
    });
    expect(emergency.quotes).toContainEqual({
      title: 'Emergency attendance: 90 minutes of labour',
      beforePence: Math.max(Math.round(card.hourlyPence * 1.5), card.minimumChargePence),
      afterPence: 15_000,
    });
    const options = values.find((setting) => setting.id === 'service_options')!.edit as {
      options: { option: string; enabled: boolean; fixedPence: number; percent: number }[];
    };
    const next = options.options.map((option) => ({ ...option, fixedPence: 4_000, percent: 10 }));
    const services = await preview('service_options', { options: next });
    expect(services.notes).toEqual([
      'These are option prices added to the quote; disabled options are not offered. The new prices and offered options apply to every quote not yet booked, including quotes already sent.',
    ]);
    expect(services.quotes).toEqual(
      options.options.map((option) => ({
        title: `${option.option.replaceAll('_', ' ')} on a £240 quote`,
        beforePence: option.fixedPence + Math.round((24_000 * option.percent) / 100),
        afterPence: 6_400,
      })),
    );
  });

  it('previews refund limits with earlier refunds on each job only', async () => {
    const business = seeded.second;
    const jobId = fixtures.second.jobs.shelves;
    const otherJobId = fixtures.second.jobs.gutter;
    const now = Date.now();
    await withBusiness(t.db, business, async (scope) => {
      await setRefundLimit(scope, { pence: 40_000, by: systemActor('test') });
      const invoice = await issueInvoice(scope, {
        jobId,
        lines: [pricedLine('general_repairs', 'labour', 50_000)],
        paymentOption: 'pay_in_full',
        by: systemActor('test'),
      });
      await recordCustomerPayment(scope, {
        invoiceId: invoice.invoiceId,
        amountPence: invoice.totalGrossPence,
        provider: 'fake',
        providerReference: randomUUID(),
        receivedAt: new Date(now - 121 * 86_400_000),
        by: systemActor('test'),
      });
      await refundCustomer(scope, {
        jobId,
        amountPence: 20_000,
        by: systemActor('test'),
        at: new Date(now - 120 * 86_400_000),
        idempotencyKey: randomUUID(),
      });
      for (const job of [jobId, otherJobId]) {
        await raiseRefund(scope, {
          jobId: job,
          subjectId: randomUUID(),
          amountPence: 10_000,
          by: systemActor('test'),
          at: new Date(now - 86_400_000),
        });
      }
      await refundCustomer(scope, {
        jobId,
        amountPence: 15_000,
        by: systemActor('test'),
        at: new Date(now),
        idempotencyKey: randomUUID(),
      });
    });
    const response = await ask('/v1/founder/settings/refund_limit/preview', {
      as: 'owner',
      in: business,
      method: 'POST',
      body: { pence: 25_000 },
    });
    expect(response.status).toBe(200);
    const preview = API_ROUTES.founderSettingPreview.response.parse(await response.json());
    expect(preview.notes).toEqual([
      '1 of the 2 refunds asked for in the last 90 days would have come to you (0 would have at the current limit).',
    ]);
  });

  it('counts the last closed week and month for the owner, and does not invent a review', async () => {
    const view = await read('founderView', { as: 'owner' });
    expect(view.week.from).toBe('2026-09-28');
    expect(view.week.to).toBe('2026-10-04');
    expect(view.previousWeek.from).toBe('2026-09-21');
    expect(view.previousWeek.to).toBe('2026-09-27');
    expect(view.previousWeek.enquiries.count).toBe(0);
    // The worktop was created in that week. Its stage events are dated when the fixture ran, after
    // the week closed, so the closed week still has it as an enquiry and not as booked.
    expect(view.week.enquiries).toMatchObject({
      count: 1,
      jobs: [{ title: 'Fit a new kitchen worktop' }],
    });
    expect(view.week.funnel.map((row) => row.count)).toEqual([1, 0, 0, 0, 0]);
    expect(view.week.largestDrop).toMatchObject({ from: 'Enquiries', to: 'Scoped', count: 1 });
    expect(view.week.quoteToBooking.rate).toBeNull();
    expect(view.week.funnel.map((row) => row.label)).toEqual([
      'Enquiries',
      'Scoped',
      'Quoted',
      'Accepted',
      'Booked',
    ]);
    expect(view.month.from).toBe('2026-09-01');
    expect(view.month.to).toBe('2026-09-30');
    expect(view.previousMonth.from).toBe('2026-08-01');
    expect(view.previousMonth.to).toBe('2026-08-31');
    expect(view.month.reviews).toEqual({ available: false, count: null, jobs: [], people: [] });
    expect(view.month.rework).toEqual({ available: false, count: null, jobs: [], people: [] });
    // The open refunds are the founder's ones on the desk's queue, left open by the tests above.
    const { items } = await read('deskExceptions', { as: 'owner' });
    const founders = items.filter((item) => item.kind === 'refund' && item.assignee === 'founder');
    expect(founders.length).toBeGreaterThan(0);
    expect(view.founderRefunds.map((refund) => refund.id).sort()).toEqual(
      founders.map((item) => item.id).sort(),
    );
  });
});

describe('opening invoice payment-link desk action', () => {
  const path = API_ROUTES.openingBalances.path;
  it('requires the desk capability before attempting collection', async () => {
    expect((await ask(path, { as: 'handyman', method: 'POST', body: { dryRun: false } })).status).toBe(403);
  });
  it('rejects an invalid preview and refuses collection without configured providers', async () => {
    expect((await ask(path, { as: 'operator', method: 'POST', body: { dryRun: 'false' } })).status).toBe(400);
    expect((await ask(path, { as: 'operator', method: 'POST', body: { dryRun: true } })).status).toBe(503);
  });
});

describe('customer timeframe on job and offer APIs', () => {
  it('refuses a manual re-offer until pricing exists', async () => {
    const key = `unassigned:${fixtures.first.jobs.window}`;
    const response = await ask(API_ROUTES.reassignException.path.replace(':exceptionId', key), {
      as: 'operator',
      method: 'POST',
      body: { reoffer: true },
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: 'pricing_required' });
  });

  it('shows the same preference to the offered handyman and Ben', async () => {
    const jobId = fixtures.first.jobs.doors;
    const customerTimeframe = { urgency: 'flexible' as const, byDate: null, label: 'No rush' };
    await withBusiness(t.db, seeded.first, async (scope) => {
      await scope.tx.update(schema.jobs).set({ customerTimeframe }).where(eq(schema.jobs.id, jobId));
      await appendEvent(scope, {
        type: 'job.customer_timeframe_recorded',
        actor: systemActor('test'),
        subjectId: jobId,
        payload: {},
        idempotencyKey: `test:timeframe:${jobId}`,
      });
    });
    const work = await read('handymanWork', { as: 'handyman' });
    const offer = work.offers.find((o) => o.job.jobId === jobId)!;
    expect(offer).not.toHaveProperty('customerTimeframe');
    expect(offer.job.customerTimeframe).toEqual(customerTimeframe);
    expect(offer.payPence).toBeGreaterThan(0);
    const desk = await read('jobSheet', { as: 'operator', jobId });
    expect(desk.job.customerTimeframe).toEqual(customerTimeframe);
    expect(desk).not.toHaveProperty('customerTimeframe');
  });
});

it('prefills Ben’s live call and permits only the desk to confirm its facts inside its own business', async () => {
  await withBusiness(t.db, seeded.first, async (scope) => {
    const [existing] = await scope.tx
      .select()
      .from(schema.settings)
      .where(and(eq(schema.settings.businessId, scope.businessId), eq(schema.settings.key, 'call.ben_e164')));
    if (existing) return;
    await writeSetting(scope, { key: 'call.ben_e164', value: '+441632960811', by: systemActor('test') });
  });
  const callSid = `CA${randomUUID().replaceAll('-', '')}`;
  await beginInboundCall(
    t.db,
    seeded.first,
    { callSid, from: '+447700900871', to: seeded.first.businessPhone },
    { publicBaseUrl: ORIGIN, now: () => NOW },
  );
  const [bridge] = await t.admin<{ id: string }>(
    'select id from bridge_calls where business_id=$1 and parent_call_sid=$2',
    [seeded.first.businessId, callSid],
  );
  const facts = { name: 'Alex', postcode: 'NG9 2AB', job: 'leaking kitchen tap', fit: 'clear' };
  const path = `/v1/desk/calls/${bridge!.id}/facts`;
  expect((await ask(path, { as: 'handyman', method: 'POST', body: facts })).status).toBe(403);
  expect((await ask(path, { as: 'operator', in: seeded.second, method: 'POST', body: facts })).status).toBe(
    400,
  );
  expect((await ask(path, { as: 'operator', method: 'POST', body: facts })).status).toBe(200);
  const read = await ask('/v1/desk/calls', { as: 'operator' });
  expect(read.status).toBe(200);
  const view = (await read.json()) as ApiResponse<'deskCalls'>;
  expect(view.items.find((item) => item.bridgeId === bridge!.id)?.facts).toEqual(facts);
  const other = await ask('/v1/desk/calls', { as: 'operator', in: seeded.second });
  expect(
    ((await other.json()) as ApiResponse<'deskCalls'>).items.some((item) => item.bridgeId === bridge!.id),
  ).toBe(false);
});

describe('opt-out workflow', () => {
  let sequence = 700;
  async function review(kind: 'call_only' | 'all_contact' | null, previous: 'desk' | 'human' = 'desk') {
    const phone = `+447700900${sequence++}`;
    const source = await receiveMessage(
      t.db,
      seeded.first,
      {
        channel: 'whatsapp',
        from: `whatsapp:${phone}`,
        to: `whatsapp:${seeded.first.businessPhone}`,
        body: 'Synthetic uncertain contact request',
        providerMessageId: randomUUID(),
      },
      { now: () => NOW },
    );
    if (source.outcome !== 'recorded') throw new Error(source.outcome);
    const card = await withBusiness(t.db, seeded.first, async (scope) => {
      if (previous === 'human')
        await setConversationControl(scope, {
          conversationId: source.conversationId,
          control: previous,
          by: partyActor(seeded.first.parties.operator),
          at: NOW,
        });
      const before = await conversationControl(scope, source.conversationId);
      await setConversationControl(scope, {
        conversationId: source.conversationId,
        control: 'human',
        by: systemActor('desk-communication'),
        at: NOW,
      });
      const held = await conversationControl(scope, source.conversationId);
      return raiseCommunicationRecovery(scope, {
        jobId: null,
        conversationId: source.conversationId,
        sourceId: `confirm_opt_out:${source.turnId}`,
        turnId: source.turnId,
        failureKind: 'unresolved_hold',
        by: systemActor('desk-communication'),
        at: NOW,
        communicationReview: {
          requiresConfirmation: true,
          sourceTurnIds: [source.turnId],
          proposedKind: kind,
          confidence: 0.5,
          threshold: 0.9,
          previousControl: before.control,
          previousRevision: before.revision,
          reviewRevision: held.revision,
        },
      });
    });
    return { source, card, phone };
  }
  const decide = (key: string, resolution: string, as: Person = 'operator') =>
    ask(API_ROUTES.resolveException.path.replace(':exceptionId', encodeURIComponent(key)), {
      as,
      method: 'POST',
      body: { resolution, note: 'Synthetic operator decision after source review' },
    });
  it.each(['call_only', 'all_contact'] as const)(
    'confirms only the proposed %s scope, once, through the API',
    async (kind) => {
      const { source, card } = await review(kind);
      expect((await decide(card.key, 'confirm_opt_out', 'handyman')).status).toBe(403);
      expect((await decide(card.key, 'cleared')).status).toBe(400);
      expect((await decide(card.key, 'confirm_opt_out')).status).toBe(200);
      expect((await decide(card.key, 'confirm_opt_out')).status).toBe(200);
      expect(
        await t.admin('select scope, recorded_from_turn_id from consents where recorded_from_turn_id=$1', [
          source.turnId,
        ]),
      ).toEqual([{ scope: kind === 'call_only' ? 'call' : 'all', recorded_from_turn_id: source.turnId }]);
      const events = await t.admin<{ payload: { communicationDecision: string } }>(
        "select payload from events where subject_id=$1 and type='exception.resolved'",
        [card.id],
      );
      expect(events).toEqual([
        { payload: { resolution: 'cleared', communicationDecision: 'confirm_opt_out' } },
      ]);
    },
  );
  it.each(['desk', 'human'] as const)(
    'declines without consent and preserves prior %s control',
    async (previous) => {
      const { source, card } = await review(null, previous);
      expect((await decide(card.key, 'confirm_opt_out')).status).toBe(400);
      expect((await decide(card.key, 'decline_opt_out')).status).toBe(200);
      expect((await decide(card.key, 'decline_opt_out')).status).toBe(200);
      expect(
        await t.admin('select id from consents where recorded_from_turn_id=$1', [source.turnId]),
      ).toEqual([]);
      expect(
        (await withBusiness(t.db, seeded.first, (scope) => conversationControl(scope, source.conversationId)))
          .control,
      ).toBe(previous);
    },
  );
  it('decides the original source after changed ownership or newer input', async () => {
    for (const change of ['owner', 'input']) {
      const { source, card, phone } = await review('all_contact');
      if (change === 'owner')
        await withBusiness(t.db, seeded.first, async (scope) => {
          await setConversationControl(scope, {
            conversationId: source.conversationId,
            control: 'desk',
            by: partyActor(seeded.first.parties.operator),
          });
          await setConversationControl(scope, {
            conversationId: source.conversationId,
            control: 'human',
            by: partyActor(seeded.first.parties.operator),
          });
        });
      else
        await receiveMessage(
          t.db,
          seeded.first,
          {
            channel: 'whatsapp',
            from: `whatsapp:${phone}`,
            to: `whatsapp:${seeded.first.businessPhone}`,
            body: 'Newer synthetic correction',
            providerMessageId: randomUUID(),
          },
          { now: () => new Date(NOW.getTime() + 1000) },
        );
      expect((await decide(card.key, 'confirm_opt_out')).status).toBe(200);
      expect(
        await t.admin('select scope from consents where recorded_from_turn_id=$1', [source.turnId]),
      ).toEqual([{ scope: 'all' }]);
    }
  });
  it('declines only this review and leaves unrelated holds in control', async () => {
    const { source, card } = await review('call_only');
    const other = await withBusiness(t.db, seeded.first, (scope) =>
      raiseCommunicationRecovery(scope, {
        jobId: null,
        conversationId: source.conversationId,
        sourceId: `other:${source.turnId}`,
        turnId: source.turnId,
        failureKind: 'delivery_unknown',
        by: systemActor('test'),
        at: NOW,
      }),
    );
    expect((await decide(card.key, 'decline_opt_out')).status).toBe(200);
    expect(
      (await withBusiness(t.db, seeded.first, (scope) => conversationControl(scope, source.conversationId)))
        .control,
    ).toBe('human');
    expect(await t.admin('select resolved_at from exceptions where id=$1', [other.id])).toEqual([
      { resolved_at: null },
    ]);
  });
});
