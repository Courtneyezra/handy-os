/**
 * The routes of the contract, over two seeded businesses with the dashboard fixtures in each and a
 * stand-in login provider. No keys and no network.
 */
import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  API_ROUTES,
  BUSINESS_HEADER,
  ESCALATION_URGENCY,
  JOB_SUBCATEGORIES,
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
import { appendBookingEvent } from '@handy-os/scheduling';
import {
  raiseComplaint,
  raiseCommunicationRecovery,
  raiseConversationHolds,
  raiseException,
  raiseNightVisitMore,
  raisePaidVersionReplaced,
  raiseRefund,
  raiseUnassigned,
  setRefundLimit,
  setServiceAreas,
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
  credit,
  debit,
  issueInvoice,
  memoryObjectStore,
  type MemoryObjectStore,
  type PaymentProvider,
  postEntry,
  pricedLine,
  recordCustomerPayment,
  refundCustomer,
} from '@handy-os/money';
import {
  receiveMessage,
  setConversationControl,
  conversationControl,
  beginInboundCall,
  onAssigneeStatus,
  openJobMaskedSession,
  placeBenCall,
  ringWaitingCall,
  setMaskedNumber,
} from '@handy-os/comms';
import {
  setTestSetting,
  createFakeVoiceProvider,
  type FakeProviders,
  type FakeVoiceProvider,
} from '@handy-os/comms/testing';
import {
  assignRole,
  createStubAuthProvider,
  linkLogin,
  revokeRole,
  type AuthIdentity,
} from '@handy-os/identity';
import {
  growthDraftingOn,
  readReviewUrl,
  setGooglePlaceId,
  setGrowthDrafting,
  setTregCapUsd,
  tregCapUsd,
} from '@handy-os/orchestration';
import { addTestHandyman, addTestJob } from '@handy-os/orchestration/testing';
import {
  DEFAULT_QUOTE_PAGE,
  draftAgentQuote,
  draftQuoteFromIntake,
  loadPriceCard,
  loadQuotePageConfig,
  setQuotingSetting,
} from '@handy-os/quoting';
import { createFakeModel, createFakeRunner, draftUnsent } from '@handy-os/quoting/testing';
import { createApp } from './app';
import type { Auth } from './auth';
import { seedDashboardFixtures, type DashboardFixtures } from './fixtures';
import type { ExceptionSource } from './views/desk';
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
  method?: 'GET' | 'POST';
  body?: unknown;
  deliver?: { providers: FakeProviders; now?: () => Date };
  documentId?: string;
}

const ask = (
  path: string,
  { as, in: business = seeded.first, sources, method, body, deliver }: Asking = {},
) =>
  createApp({
    auth,
    photos: files,
    ...(sources ? { exceptionSources: sources } : {}),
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
      ['founderBookings', 'handyman'],
      ['founderBookings', 'operator'],
      ['founderBookings', 'customer'],
      ['measuringAgent', 'handyman'],
      ['measuringAgent', 'operator'],
      ['measuringAgent', 'customer'],
      ['founderVatReturn', 'handyman'],
      ['founderVatReturn', 'operator'],
      ['founderBookkeepingExport', 'handyman'],
      ['founderBookkeepingExport', 'operator'],
      ['founderSettings', 'handyman'],
      ['founderSettings', 'operator'],
      ['founderSettings', 'customer'],
      ['jobFileUpload', 'operator'],
      ['jobFileUpload', 'customer'],
      ['jobFileStored', 'operator'],
      ['jobFileStored', 'customer'],
    ];
    for (const [key, as] of refused) {
      const post = key === 'jobReceipt' || key === 'jobFileUpload' || key === 'jobFileStored';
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
      'email.read',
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
      'landlords.manage',
      'showcase.manage',
      'customers.see_contact',
      'feed.manage',
      'offers.manage',
      // Ruling 290: the desk's vitals are the founder's and Ben's.
      'vitals.view',
    ]);
    expect(handyman.capabilities).not.toContain('customers.see_contact');
  });
});

describe('GET /v1/handyman/work', () => {
  it('lists what is in front of him: jobs being priced, quoted and booked, and never a chain offer or a quote to approve', async () => {
    const work = await read('handymanWork', { as: 'handyman' });
    // The one-at-a-time offer chain is gone: jobs reach him on the Feed, not as offers here.
    expect(work.offers).toEqual([]);
    // The tap is still a draft: Handy is pricing it, and nothing is asked of him.
    expect(titles(work.withDesk!)).toEqual(['Fix the dripping kitchen tap']);
    expect(work.withDesk![0]).toMatchObject({
      customerName: 'Test Customer',
      stage: 'scoping',
      quoteAttention: 'pricing',
    });
    expect(titles(work.quoted)).toEqual(['Re-grout the bathroom tiles']);
    expect(titles(work.booked)).toEqual(['Fit a new kitchen worktop']);
    expect(work.quoted[0]).toMatchObject({ customerName: 'Test Customer', estimatedMinutes: 210 });
  });

  it('holds nothing of another handyman’s, and no offer that was answered or ran out', async () => {
    const mine = await read('handymanWork', { as: 'handyman' });
    const everything = [
      ...mine.offers.map((o) => o.job),
      ...(mine.withDesk ?? []),
      ...mine.quoted,
      ...mine.booked,
    ];
    expect(titles(everything)).not.toContain('Put up shelves in the study');
    expect(titles(everything)).not.toContain('Repair the garden fence');
    expect(titles(everything)).not.toContain('Clear and refix the gutter');

    const others = await read('handymanWork', { as: 'other' });
    expect(others.offers).toEqual([]);
    expect(titles(others.quoted)).toEqual(['Put up shelves in the study']);
    expect(others.withDesk ?? []).toEqual([]);
    expect(others.booked).toEqual([]);
  });

  it('is one business’s work only: the same login in the other business sees that business’s jobs', async () => {
    const first = await read('handymanWork', { as: 'handyman' });
    const second = await read('handymanWork', { as: 'handyman', in: seeded.second });
    const ids = (work: typeof first) =>
      [...work.offers.map((o) => o.job), ...(work.withDesk ?? []), ...work.quoted, ...work.booked].map(
        (c) => c.jobId,
      );
    expect(ids(second)).toHaveLength(3);
    expect(ids(second).filter((id) => ids(first).includes(id))).toEqual([]);
    expect(second.offers).toEqual([]);
  });
  it('uses the first readable customer photo after unreadable photos on assigned jobs', async () => {
    await isolatedRouteFixtures(async () => {
      const jobIds = [fixtures.first.jobs.grout];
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
        const card = work.quoted.find((job) => job.jobId === jobId);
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
      expect(
        [...work.booked, ...work.quoted, ...(work.withDesk ?? [])].find((job) => job.jobId === jobId),
      ).toMatchObject({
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
      customerPhone: seeded.first.customerPhone,
      address: { line1: '3 Example Road', postcode: 'NG3 1AA' },
      accessNotes: 'Side gate is unlocked.',
    });

    const booked = await read('jobSheet', { as: 'handyman', jobId: fixtures.first.jobs.worktop });
    // Booked, he has the door, but never the customer's own number: he rings through the Handy number.
    expect(JSON.stringify(booked)).not.toContain(seeded.first.customerPhone);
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
    // Each card names its customer, so the desk folds one customer's cards into one stack.
    const customers = await t.admin<{ id: string; customer_party_id: string }>(
      'select id, customer_party_id from jobs where id = any($1)',
      [[fixtures.first.jobs.window, fixtures.first.jobs.fence]],
    );
    for (const item of items)
      expect(item.customerPartyId).toBe(
        customers.find((row) => row.id === item.job?.jobId)?.customer_party_id,
      );
    expect(window?.customerPartyId).toBeTruthy();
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

  it('shows Ben the video a night visit filed beside its card, as a signed link he can play', async () => {
    await isolatedRouteFixtures(async () => {
      const [job] = await t.admin<{ id: string }>('select id from jobs where business_id = $1 limit 1', [
        seeded.first.businessId,
      ]);
      const videoId = randomUUID();
      const visitId = randomUUID();
      const storageKey = `tests/night-visit/${videoId}`;
      await files.put(storageKey, new Uint8Array([1, 2, 3]), 'video/mp4');
      await withBusiness(t.db, seeded.first, async (scope) => {
        await scope.tx.insert(schema.documents).values({
          id: videoId,
          businessId: scope.businessId,
          kind: 'extra_work_video',
          storageKey,
          durability: 'stored',
          retentionClass: 'job_record',
          jobId: job!.id,
        });
        await appendEvent(scope, {
          type: 'document.recorded',
          subjectId: videoId,
          actor: systemActor('test'),
          payload: { kind: 'extra_work_video' },
          idempotencyKey: `test:${videoId}`,
          jobId: job!.id,
        });
        await raiseNightVisitMore(scope, {
          jobId: job!.id,
          visitId,
          videoId,
          by: systemActor('test'),
          at: NOW,
        });
      });
      try {
        const { items } = await read('deskExceptions', { as: 'operator' });
        const card = items.find((item) => item.kind === 'held' && item.reason === 'night_visit_more');
        expect(card).toMatchObject({
          nightVisitVideo: { documentId: videoId, url: expect.stringContaining('http') },
        });
      } finally {
        await withBusiness(t.db, seeded.first, (scope) =>
          resolveException(scope, {
            key: `night_visit_more:${visitId}`,
            resolution: 'cleared',
            by: systemActor('test'),
            at: NOW,
          }),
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

  it('leaves a night make-safe visit to the handyman who accepts it: Ben can neither offer it round nor place it', async () => {
    const key = `unassigned:${fixtures.first.jobs.doors}`;
    await withBusiness(t.db, seeded.first, (scope) =>
      raiseUnassigned(scope, {
        jobId: fixtures.first.jobs.doors,
        reason: 'night_visit',
        by: systemActor('test'),
      }),
    );
    try {
      expect((await post('reassignException', key, { reoffer: true }, { as: 'operator' })).status).toBe(400);
      const { items } = await read('deskExceptions', { as: 'operator' });
      expect(items.map((item) => item.id)).toContain(key);
    } finally {
      await close(key);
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

  // The provider made the refund and its answer was lost: the retry reads that refund back under its key
  // and posts it, and never asks for the money again (HAO-1774 part effect-keys).
  it('refuses a retry of a pending complaint refund for another amount, and posts the refund the provider made', async () => {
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
      refundPayment: async (request) => {
        asked.push(request.amountPence);
        await payments.refundPayment(request);
        throw new Error('the provider did not answer');
      },
    };
    const confirming: PaymentProvider = {
      ...payments,
      refundPayment: (request) => {
        asked.push(request.amountPence);
        return payments.refundPayment(request);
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
    expect(asked).toEqual([10_000]);
    expect(await taken(jobId)).toBe(before - 10_000);
    expect(
      await t.admin(
        `select e.payload from events e join exceptions x on x.business_id = e.business_id and x.id = e.subject_id
          where x.public_key = $1 and e.type = 'exception.resolved'`,
        [key],
      ),
    ).toEqual([{ payload: { resolution: 'refunded', refundReason: 'goodwill' } }]);
  });

  it('keeps the card open as pending when the provider’s answer never comes, and a retry only reads back the refund it made', async () => {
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
      refundPayment: async (request) => {
        asked.push(request.idempotencyKey);
        await payments.refundPayment(request);
        throw new Error('the provider did not answer');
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
    expect(asked).toHaveLength(1);
    expect(await taken(jobId)).toBe(before - 3_000);
  });

  // Intent: HAO-1774 part effect-keys, a refund past the limit that the founder approved, whose answer
  // was lost, stays on the founder's list as pending, and the next press only reads back the refund the
  // provider made, given back once.
  it('holds a refund the founder approved whose answer was lost, and the next press reads it back, once', async () => {
    // Every job here already has its one invoice by now; this needs one not yet invoiced.
    await isolatedRouteFixtures(async () => {
      const subjectId = randomUUID();
      const key = exceptionKey.refund(subjectId);
      const jobId = fixtures.first.jobs.fence;
      await receive(jobId, 36_000, `refund-${subjectId}`);
      await withBusiness(t.db, seeded.first, (scope) =>
        raiseRefund(scope, { jobId, subjectId, amountPence: 30_000, by: systemActor('test') }),
      );
      const before = await taken(jobId);
      const asked: string[] = [];
      const lost: PaymentProvider = {
        ...payments,
        refundPayment: async (request) => {
          asked.push(request.idempotencyKey);
          await payments.refundPayment(request);
          throw new Error('the provider did not answer');
        },
      };
      const counted: PaymentProvider = {
        ...payments,
        refundPayment: (request) => {
          asked.push(request.idempotencyKey);
          return payments.refundPayment(request);
        },
      };
      const press = (refunds: PaymentProvider) =>
        post('resolveException', key, { resolution: 'refunded' }, { as: 'owner', refunds });
      expect((await press(lost)).status).toBe(502);
      expect(await taken(jobId)).toBe(before);
      expect(
        (await read('deskExceptions', { as: 'operator' })).items.find((item) => item.id === key),
      ).toMatchObject({ assignee: 'founder', refundFailed: 'refund_pending' });

      expect((await press(counted)).status).toBe(200);
      expect(asked).toHaveLength(1);
      expect(await taken(jobId)).toBe(before - 30_000);
    });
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
      // The seeded night make-safe visit has a job of its own, titled for the repair it came from.
      ['Fix the dripping kitchen tap', null],
      ['Hang three internal doors', null],
      ['Clear and refix the gutter', null],
      ['Repair the garden fence', null],
      ['Replace a cracked window pane', null],
      ['Re-grout the bathroom tiles', 'Test Handyman'],
      ['Put up shelves in the study', 'Test Handyman Two'],
      ['Fit a new kitchen worktop', 'Test Handyman'],
    ]);
    const second = await read('deskJobs', { as: 'operator', in: seeded.second });
    expect(second.jobs).toHaveLength(9);
    // The customer's own number is on every card, for the desk to ring back from any phone.
    expect(seededJob?.customerPhone).toBe(seeded.first.customerPhone);
    expect(second.jobs.every((job) => job.customerPhone === seeded.second.customerPhone)).toBe(true);
    expect(second.jobs.map((job) => job.jobId).filter((id) => jobs.some((job) => job.jobId === id))).toEqual(
      [],
    );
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

  // The production error sweep's err-000630cb: the desk's Call on a card about a job went through the
  // handyman's call, refused while he held no Handy number. The desk's call about a job is Ben's own.
  it('lets only the desk ring a job’s customer through Ben, needing no Handy number of the handyman’s', async () => {
    await isolatedRouteFixtures(async () => {
      await setTestSetting(t.db, seeded.first, 'call.ben_e164', '+441632960811', NOW);
      await setTestSetting(t.db, seeded.first, 'call.pool_numbers', ['+447700900995'], NOW);
      const request = (person: Person, jobId = seeded.first.jobId) =>
        createApp({ auth, calls: { voice, publicBaseUrl: ORIGIN } }).request(
          `${ORIGIN}${API_ROUTES.deskJobCall.path.replace(':jobId', jobId)}`,
          {
            method: 'POST',
            headers: { authorization: `Bearer ${person}`, [BUSINESS_HEADER]: seeded.first.businessId },
          },
        );
      expect((await request('handyman')).status).toBe(403);
      expect((await request('operator', seeded.second.jobId)).status).toBe(404);
      const before = voice.placed.length;
      const response = await request('operator');
      expect(response.status).toBe(200);
      const { bridgeId } = API_ROUTES.deskJobCall.response.parse(await response.json());
      // Ben's phone first, from the business's own line, and nobody else's.
      expect(voice.placed.slice(before)).toEqual([
        expect.objectContaining({ to: '+441632960811', from: '+447700900995' }),
      ]);
      const [bridge] = await t.admin<{
        job_id: string;
        customer_party_id: string;
        contractor_party_id: string | null;
      }>(
        'select job_id, customer_party_id, contractor_party_id from bridge_calls where business_id = $1 and id = $2',
        [seeded.first.businessId, bridgeId],
      );
      expect(bridge).toEqual({
        job_id: seeded.first.jobId,
        customer_party_id: seeded.first.parties.customer,
        contractor_party_id: null,
      });
      await release(bridgeId);
    });
  });

  it('lets only the desk say Ready for a call waiting on it, which claims the one ring for the queue', async () => {
    const [conversation] = await t.admin<{ id: string }>(
      'select id from conversations where business_id=$1 limit 1',
      [seeded.first.businessId],
    );
    await setTestSetting(t.db, seeded.first, 'call.ben_e164', '+441632960811', NOW);
    await setTestSetting(t.db, seeded.first, 'call.pool_numbers', ['+447700900995', '+447700900996'], NOW);
    const placed = await placeBenCall(
      t.db,
      seeded.first,
      { conversationId: conversation!.id, runId: randomUUID() },
      { voice, publicBaseUrl: ORIGIN, now: () => NOW },
    );
    if (!placed.ok) throw new Error(placed.reason);
    const rang = voice.placed.length;
    const ready = (person: Person, bridgeId = placed.bridgeId) =>
      createApp({ auth }).request(`${ORIGIN}/v1/desk/calls/${bridgeId}/ready`, {
        method: 'POST',
        headers: { authorization: `Bearer ${person}`, [BUSINESS_HEADER]: seeded.first.businessId },
      });
    expect((await ready('customer')).status).toBe(403);
    expect((await ready('operator', 'not-an-id')).status).toBe(404);
    expect(await (await ready('operator')).json()).toEqual({ outcome: 'rang' });
    // Ready twice is one ring; the route only claims it, and the worker's `call.ring` places the call.
    expect(await (await ready('operator')).json()).toEqual({ outcome: 'not_waiting' });
    expect(voice.placed).toHaveLength(rang);
    const claims = await t.admin<{ payload: { via: string } }>(
      `select payload from queue.jobs where type = 'call.ring' and payload->>'bridgeId' = $1`,
      [placed.bridgeId],
    );
    expect(claims.map((job) => job.payload.via)).toEqual(['button']);
    await release(placed.bridgeId);
  });

  it('offers Ring me now on a call-thread card only while its call waits for Ready', async () => {
    await isolatedRouteFixtures(async () => {
      const [conversation] = await t.admin<{ id: string }>(
        'select id from conversations where business_id = $1 limit 1',
        [seeded.first.businessId],
      );
      await setTestSetting(t.db, seeded.first, 'call.ben_e164', '+441632960811', NOW);
      await setTestSetting(t.db, seeded.first, 'call.pool_numbers', ['+447700900995', '+447700900996'], NOW);
      const placed = await placeBenCall(
        t.db,
        seeded.first,
        { conversationId: conversation!.id, runId: randomUUID() },
        { voice, publicBaseUrl: ORIGIN, now: () => NOW },
      );
      if (!placed.ok) throw new Error(placed.reason);
      const key = `call_thread:${placed.bridgeId}`;
      const card = async () =>
        (await read('deskExceptions', { as: 'operator' })).items.find((i) => i.id === key);
      // No chat before the call, and still a card: it is where the button is.
      expect(await card()).toMatchObject({
        reason: 'call_thread',
        callWaiting: { bridgeId: placed.bridgeId },
      });

      const deps = { voice, publicBaseUrl: ORIGIN, now: () => NOW };
      expect(
        await ringWaitingCall(t.db, seeded.first, { bridgeId: placed.bridgeId, via: 'ready' }, deps),
      ).toBe('rang');
      expect(await card()).not.toHaveProperty('callWaiting');
      await onAssigneeStatus(
        t.db,
        seeded.first,
        placed.bridgeId,
        { callStatus: 'no-answer', callSid: null, durationSeconds: null },
        deps,
      );
    });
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
    await appendBookingEvent(scope, {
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

async function freshDraft(
  business: SeededBusiness = seeded.first,
  draft = draftQuoteFromIntake,
  tapTitle = 'Fix the dripping kitchen tap',
) {
  const jobId = await freshJob(business);
  const drafted = await draft(
    t.db,
    business,
    {
      jobId,
      intakeLines: [
        {
          lineId: 'line_1',
          title: tapTitle,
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

/** A draft that has not gone to the customer, as one still waiting on her answers stands. */
const standingDraft = () => freshDraft(seeded.first, draftUnsent);

const PRICE_LEAK = /totalPence|depositPence|labourPence|materialsPence|unitCost|vatPence|£/;

describe('the handyman’s quote', () => {
  // HAO-965: the sheet shows each agreed line, never the customer's price. A line's title can carry one.
  it('takes a sum out of a line’s title before his sheet shows the line as agreed work', async () => {
    const { jobId } = await freshDraft(
      seeded.first,
      draftQuoteFromIntake,
      'Replace the £1,040 mixer tap (£25)',
    );
    const { agreed } = await read('jobSheet', { as: 'handyman', jobId });
    expect(agreed!.lines.map((line) => line.description)).toEqual([
      'Replace the mixer tap',
      'Put up three shelves',
    ]);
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
      awaitingAnswers: true,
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
    expect(drafted.redraftOf).toBeUndefined();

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
      awaitingAnswers: true,
    });
    const redrafted = await read('handymanQuote', { as: 'handyman', jobId });
    expect(redrafted.versionId).not.toBe(first.versionId);
    expect(redrafted.redraftOf).toEqual({ versionNo: 1 });
    expect(redrafted.openQuestions).toBeUndefined();
    expect(redrafted.lines.map((item) => [item.lineKey, item.changedInRedraft])).toEqual([
      ['tap', true],
      ['seal', false],
      ['assumption', true],
      ['excluded', true],
    ]);
  });

  it('says how the quote is set out for the customer and whether the welcome gift is on, and no more', async () => {
    const { jobId } = await freshDraft();
    const quote = await read('handymanQuote', { as: 'handyman', jobId });
    // No directives were kept for this version, so it is the standard one: nothing of why is carried.
    expect(quote.customerVersion).toEqual({ detail: 'standard', leadWith: 'standard' });
    expect(typeof quote.welcomeGift).toBe('boolean');
    expect(JSON.stringify(quote)).not.toMatch(PRICE_LEAK);
    expect(JSON.stringify(quote)).not.toMatch(/evidence|pictureVersion|showProof|listPricePence/);
  });

  it('answers 404 when he is not the lead, and when the job is not his to see', async () => {
    const missing = await ask(pathOf('handymanQuote', seeded.first.jobId), { as: 'other' });
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ error: 'not_found' });
    const absent = await ask(pathOf('handymanQuote', randomUUID()), { as: 'handyman' });
    expect(absent.status).toBe(404);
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
    const { jobId } = await standingDraft();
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
    const { jobId } = await standingDraft();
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
        // Against a draft nothing is allowed for yet: all of it is over, and Ben's to check.
        context: {
          documentId,
          material: { name: 'Wall plugs', quantity: 3, receiptUnitPence: 120 },
          overspendPence: 360,
        },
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
      await appendBookingEvent(scope, {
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

  // The founder, 24 Nov 2026: a refund handed to Ben is told apart from a complaint, ranked just under it.
  it('counts a refund hand-over as a refund and a complaint hand-over as a complaint, each apart', async () => {
    const before = await read('deskBrief', { as: 'operator' });
    const said = (lines: string[], words: RegExp) => lines.join(' ').match(words)?.length ?? 0;
    const lane: ExceptionSource = async (_scope, now) =>
      (['refund', 'complaint'] as const).map((reason) => ({
        id: `escalation:${reason}-brief`,
        kind: 'escalation' as const,
        reason,
        escalations: [reason],
        conversationId: null,
        job: null,
        customerName: 'Test Customer',
        since: new Date(now.getTime() - 30 * 60_000).toISOString(),
        urgency: ESCALATION_URGENCY[reason],
        assignee: 'desk' as const,
      }));
    const queue = await read('deskExceptions', { as: 'operator', sources: [lane] });
    const ranked = queue.items.map((item) => item.id);
    expect(ESCALATION_URGENCY.refund).toBe(ESCALATION_URGENCY.complaint - 1);
    expect(ranked.indexOf('escalation:complaint-brief')).toBeLessThan(
      ranked.indexOf('escalation:refund-brief'),
    );
    const brief = await read('deskBrief', { as: 'operator', sources: [lane] });
    expect(said(brief.lines, /\brefunds?\b/g)).toBe(said(before.lines, /\brefunds?\b/g) + 1);
    expect(said(brief.lines, /sent to you first/g)).toBe(said(before.lines, /sent to you first/g));
    expect(brief.needsYou).toBe(before.needsYou + 2);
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
    expect(before.groups.flatMap((group) => group.settings)).toHaveLength(28);
    // The captain's floor for tagging spam, 10 Dec 2026: 70%.
    expect(setting(before, 'spam_floor')).toMatchObject({
      source: 'default',
      edit: { percent: 70 },
      summary:
        'A stranger the desk is 70% sure is selling to you is tagged: no reply, and calls go to voicemail',
    });
    expect(setting(before, 'tailoring')).toMatchObject({
      source: 'set',
      signer: 'founder',
      summary: 'Off: every customer is tailored and nothing is compared',
    });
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
    await ask_('service_area', { areas: [{ name: 'Nottingham', districts: ['NG1', 'NG2'], places: [] }] });
    const area = (await waitingFor('service_area', 'operator'))!;
    await withBusiness(t.db, business, (scope) =>
      setServiceAreas(scope, [{ name: 'Arnold', districts: ['NG5'], places: [] }], {
        by: systemActor('test'),
      }),
    );
    expect((await decide(area.id, 'approve', 'operator')).status).toBe(409);
    expect(await waitingFor('service_area', 'operator')).toBeUndefined();
    expect((await settingOf('service_area')).edit).toEqual({
      areas: [{ name: 'Arnold', districts: ['NG5'], places: [] }],
    });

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

  // HAO-1300: Growth drafts starts weekly paid model calls, so only who may approve a growth draft turns it on.
  it('lets the owner switch Growth drafts on and refuses an admin the preview, the save and the control', async () => {
    const business = seeded.second;
    const path = (preview: boolean) => `/v1/founder/settings/growth_drafts${preview ? '/preview' : ''}`;
    const post = (as: 'owner' | 'operator', body: unknown, preview: boolean) =>
      ask(path(preview), { as, in: business, method: 'POST', body });
    const admin = { partyId: business.parties.operator, role: 'admin' as const, by: systemActor('test') };
    await withBusiness(t.db, business, (scope) => assignRole(scope, admin));
    try {
      const adminView = await read('founderSettings', { as: 'operator', in: business });
      expect(
        adminView.groups.flatMap((g) => g.settings).find((s) => s.id === 'growth_drafts')!.edit,
      ).toBeNull();
      expect((await post('operator', { enabled: true }, true)).status).toBe(403);
      expect(
        (await post('operator', { edit: { enabled: true }, previewKey: 'x', reason: 'on' }, false)).status,
      ).toBe(403);

      const ownerView = await read('founderSettings', { as: 'owner', in: business });
      expect(ownerView.groups.flatMap((g) => g.settings).find((s) => s.id === 'growth_drafts')!.edit).toEqual(
        {
          enabled: false,
        },
      );
      const previewed = API_ROUTES.founderSettingPreview.response.parse(
        await (await post('owner', { enabled: true }, true)).json(),
      );
      const saved = await post(
        'owner',
        { edit: { enabled: true }, previewKey: previewed.previewKey, reason: 'Try weekly drafts' },
        false,
      );
      expect(saved.status).toBe(200);
      expect(await withBusiness(t.db, business, (scope) => growthDraftingOn(scope))).toBe(true);
    } finally {
      await withBusiness(t.db, business, (scope) =>
        setGrowthDrafting(scope, false, systemActor('test'), new Date()),
      );
      await withBusiness(t.db, business, (scope) => revokeRole(scope, admin));
    }
  });

  // HAO-2130: the monthly cap on treg calls is money the worker spends, so only who may approve a growth draft changes it.
  it('lets the owner set the treg cap from 0 to 50 dollars, and refuses an admin and a figure outside it', async () => {
    const business = seeded.second;
    const path = (preview: boolean) => `/v1/founder/settings/growth_treg_cap${preview ? '/preview' : ''}`;
    const post = (as: 'owner' | 'operator', body: unknown, preview: boolean) =>
      ask(path(preview), { as, in: business, method: 'POST', body });
    const admin = { partyId: business.parties.operator, role: 'admin' as const, by: systemActor('test') };
    await withBusiness(t.db, business, (scope) => assignRole(scope, admin));
    try {
      expect(
        (await read('founderSettings', { as: 'operator', in: business })).groups
          .flatMap((g) => g.settings)
          .find((s) => s.id === 'growth_treg_cap')!.edit,
      ).toBeNull();
      expect((await post('operator', { usd: 10 }, true)).status).toBe(403);
      expect(
        (await post('operator', { edit: { usd: 10 }, previewKey: 'x', reason: 'up' }, false)).status,
      ).toBe(403);
      expect((await post('owner', { usd: 50.5 }, true)).status).toBe(400);
      expect((await post('owner', { usd: -1 }, true)).status).toBe(400);
      expect(
        (await read('founderSettings', { as: 'owner', in: business })).groups
          .flatMap((g) => g.settings)
          .find((s) => s.id === 'growth_treg_cap')!.edit,
      ).toEqual({ usd: 5 });
      // The cap covers only the treg caller: its label, summary and previews each say the Maps check is not under it.
      const entry = (await read('founderSettings', { as: 'owner', in: business })).groups
        .flatMap((g) => g.settings)
        .find((s) => s.id === 'growth_treg_cap')!;
      expect(entry.label).toBe('Monthly cap on calls through the treg caller');
      expect(entry.summary).toMatch(/Maps rank check is not one of/);
      for (const usd of [12.5, 0]) {
        const shown = API_ROUTES.founderSettingPreview.response.parse(
          await (await post('owner', { usd }, true)).json(),
        );
        expect(shown.changes[0]!.label).toBe('Monthly cap on calls through the treg caller');
        expect(shown.notes.join(' ')).toMatch(/Maps rank check is not one of/);
      }
      const previewed = API_ROUTES.founderSettingPreview.response.parse(
        await (await post('owner', { usd: 12.5 }, true)).json(),
      );
      const saved = await post(
        'owner',
        { edit: { usd: 12.5 }, previewKey: previewed.previewKey, reason: 'More room for reads' },
        false,
      );
      expect(saved.status).toBe(200);
      expect(await withBusiness(t.db, business, (scope) => tregCapUsd(scope))).toBe(12.5);
    } finally {
      await withBusiness(t.db, business, (scope) => setTregCapUsd(scope, 5, systemActor('test'), new Date()));
      await withBusiness(t.db, business, (scope) => revokeRole(scope, admin));
    }
  });

  // HAO-1940 milestone 7: the review link is set from the founder's Settings, not only the command line.
  it('sets the Review link through its preview, refuses an operator and an address that is not https', async () => {
    const business = seeded.second;
    const path = (preview: boolean) => `/v1/founder/settings/review_link${preview ? '/preview' : ''}`;
    const post = (as: 'owner' | 'operator', body: unknown, preview: boolean) =>
      ask(path(preview), { as, in: business, method: 'POST', body });
    const link = 'https://g.page/r/CaTBbeu5MahxEBM/review';

    expect((await post('operator', { url: link }, true)).status).toBe(403);
    expect((await post('operator', { edit: { url: link }, previewKey: 'x' }, false)).status).toBe(403);
    const insecure = await post('owner', { url: 'http://g.page/r/CaTBbeu5MahxEBM/review' }, true);
    expect(insecure.status).toBe(400);
    expect(await insecure.json()).toMatchObject({
      error: 'refused',
      reason: 'The review link is an https address.',
    });

    const previewed = API_ROUTES.founderSettingPreview.response.parse(
      await (await post('owner', { url: link }, true)).json(),
    );
    expect(previewed.changes).toEqual([{ label: 'Review link', before: 'None', after: link }]);
    // The preview shows the message aftercare sends, with the link in it.
    expect(previewed.notes[0]).toContain(
      `If you have a minute, a short review helps other people find us: ${link}`,
    );
    // With no place id set, the preview claims nothing about a Google profile and nothing is prepared.
    expect(previewed.notes.join(' ')).not.toContain('Google profile');
    const otherView = await read('founderSettings', { as: 'owner', in: business });
    expect(
      otherView.groups.flatMap((g) => g.settings).find((x) => x.id === 'review_link')?.prepared,
    ).toBeNull();
    expect(await withBusiness(t.db, business, (scope) => readReviewUrl(scope))).toBeNull();

    const saved = await post(
      'owner',
      { edit: { url: link }, previewKey: previewed.previewKey, reason: 'Our Google page' },
      false,
    );
    expect(saved.status).toBe(200);
    expect(await withBusiness(t.db, business, (scope) => readReviewUrl(scope))).toBe(link);
    const history = await withBusiness(t.db, business, (scope) =>
      readSettingHistory(scope, 'aftercare.review_url'),
    );
    expect(history[0]).toMatchObject({ value: link, changedBy: partyActor(business.parties.owner) });
    const view = await read('founderSettings', { as: 'owner', in: business });
    expect(view.groups.flatMap((g) => g.settings).find((s) => s.id === 'review_link')).toMatchObject({
      source: 'set',
      edit: { url: link },
    });
  });

  // HAO-725 part review-ask: a business is offered its Google address only once its own place id is set.
  it('prepares the write-a-review address of the business’s own place id only, and says when a link is not recognized', async () => {
    const business = seeded.first;
    const profile = 'https://search.google.com/local/writereview?placeid=ChIJQa8rVwLBeUgRpMFt67kxqHE';
    await withBusiness(t.db, business, (scope) =>
      setGooglePlaceId(scope, 'ChIJQa8rVwLBeUgRpMFt67kxqHE', partyActor(business.parties.owner)),
    );
    const preview = async (url: string) =>
      API_ROUTES.founderSettingPreview.response.parse(
        await (
          await ask('/v1/founder/settings/review_link/preview', {
            as: 'owner',
            in: business,
            method: 'POST',
            body: { url },
          })
        ).json(),
      );
    const prepared = async () =>
      (await read('founderSettings', { as: 'owner', in: business })).groups
        .flatMap((g) => g.settings)
        .find((x) => x.id === 'review_link')?.prepared;
    expect(await prepared()).toEqual({ url: profile });
    expect((await preview('https://g.page/r/CaTBbeu5MahxEBM/review')).notes.join(' ')).toContain(
      'not recognized as this business’s Google profile write-a-review address',
    );
    expect((await preview(`${profile}&placeid=other`)).notes.join(' ')).toContain('not recognized');
    const own = await preview(profile);
    expect(own.notes.join(' ')).not.toContain('not recognized');
    const saved = await ask('/v1/founder/settings/review_link', {
      as: 'owner',
      in: business,
      method: 'POST',
      body: { edit: { url: profile }, previewKey: own.previewKey, reason: 'Our Google profile' },
    });
    expect(saved.status).toBe(200);
    expect(await withBusiness(t.db, business, (scope) => readReviewUrl(scope))).toBe(profile);
    const history = await withBusiness(t.db, business, (scope) =>
      readSettingHistory(scope, 'aftercare.review_url'),
    );
    expect(history[0]).toMatchObject({ value: profile, changedBy: partyActor(business.parties.owner) });
    expect(await prepared()).toBeNull();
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
      tvMountMinimumPence: 12_000,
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
    // A spam floor under the router's 70% would tag nobody (the floor asked for on 10 Dec 2026).
    expect((await post('spam_floor', { percent: 69 }, 'owner', true)).status).toBe(400);
    expect((await post('spam_floor', { percent: 70 }, 'owner', true)).status).toBe(200);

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

  // The founder's pricing decision of November 2026: a TV mount starts at £120. A business holding
  // its own price card keeps the minimum it saved until the founder changes it here.
  it('raises a stored card’s TV mounting minimum, previewing a one-hour mount at the new price', async () => {
    const business = seeded.second;
    const post = (path: string, body: unknown) =>
      ask(`/v1/founder/settings/price_card${path}`, { as: 'owner', in: business, method: 'POST', body });
    const stored = () => withBusiness(t.db, business, loadPriceCard);
    const standing = await stored();
    const store = (version: number, over: Partial<typeof standing>) =>
      withBusiness(t.db, business, (scope) =>
        setQuotingSetting(
          scope,
          'quoting.price_card',
          {
            categoryHourlyPence: standing.categoryHourlyPence,
            categoryMinimumPence: standing.categoryMinimumPence,
            areas: standing.areas,
            hourlyPence: standing.hourlyPence,
            minimumChargePence: standing.minimumChargePence,
            ...over,
            version,
          },
          systemActor('test'),
        ),
      );
    await store(standing.version + 1, {
      hourlyPence: 6_700,
      minimumChargePence: 9_500,
      categoryMinimumPence: { ...standing.categoryMinimumPence, tv_mounting: 9_500 },
    });
    const view = async () =>
      (await read('founderSettings', { as: 'owner', in: business })).groups
        .flatMap((group) => group.settings)
        .find((s) => s.id === 'price_card')!;
    const asSaved = await view();
    expect(asSaved.facts).toContainEqual({ label: 'TV mounting minimum', value: '£95' });
    const save = async (edit: unknown) => {
      const previewed = API_ROUTES.founderSettingPreview.response.parse(
        await (await post('/preview', edit)).json(),
      );
      expect((await post('', { edit, previewKey: previewed.previewKey })).status).toBe(200);
      return previewed;
    };

    const raised = { ...(asSaved.edit as object), tvMountMinimumPence: 12_000 };
    const previewed = await save(raised);
    expect(previewed.changes).toEqual([{ label: 'TV mounting minimum', before: '£95', after: '£120' }]);
    expect(previewed.quotes).toContainEqual({
      title: 'TV mounting: one hour of labour',
      beforePence: 9_500,
      afterPence: 12_000,
    });
    expect((await view()).facts).toContainEqual({ label: 'TV mounting minimum', value: '£120' });
    expect((await stored()).categoryMinimumPence).toMatchObject({
      tv_mounting: 12_000,
      general_fixing: 9_500,
      plumbing_minor: 10_200,
    });

    // Another figure of the card saved afterwards keeps it.
    await save({ ...raised, hourlyPence: 7_000 });
    expect(await stored()).toMatchObject({
      hourlyPence: 7_000,
      categoryMinimumPence: { tv_mounting: 12_000 },
    });
    expect((await post('/preview', { ...raised, tvMountMinimumPence: 60_000 })).status).toBe(400);

    // Back to the card as it stood, for the tests after this one.
    await store((await stored()).version + 1, {});
  });

  // The approved checkout plan: the founder can send Book back to the two panels without a release.
  it('switches the quote page back to the two panels from the settings page, after a preview', async () => {
    const business = seeded.second;
    const post = (path: string, body: unknown, as: 'owner' | 'operator' = 'owner') =>
      ask(`/v1/founder/settings/quote_page${path}`, { as, in: business, method: 'POST', body });
    const setting = async () =>
      (await read('founderSettings', { as: 'owner', in: business })).groups
        .flatMap((group) => group.settings)
        .find((s) => s.id === 'quote_page')!;
    const sent = {
      readyToPay: true,
      extrasOffered: 'one_then_after',
      dayPreset: 'soonest_cheaper',
      priorityRow: true,
      ways: 'three_ways',
    };
    expect(await setting()).toMatchObject({ source: 'default', edit: sent });

    const off = { ...sent, readyToPay: false };
    expect((await post('/preview', off, 'operator')).status).toBe(403);
    const previewed = API_ROUTES.founderSettingPreview.response.parse(
      await (await post('/preview', off)).json(),
    );
    expect(previewed.changes).toEqual([
      { label: 'Book opens', before: 'one ready-to-pay sheet', after: 'two panels' },
    ]);
    expect((await setting()).edit).toEqual(sent);
    expect((await post('', { edit: off, previewKey: previewed.previewKey })).status).toBe(200);
    expect(await setting()).toMatchObject({
      source: 'set',
      edit: off,
      summary: 'Book opens two panels: the day choices, then review and pay',
    });
    const config = await withBusiness(t.db, business, (scope) => loadQuotePageConfig(scope));
    expect(config).toEqual({ ...DEFAULT_QUOTE_PAGE, checkout: off });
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
        label: 'Quotes offer a call from',
        before: '£300',
        after: '£500',
      },
    ]);
    expect(offer.previewed.notes).toContain('Quotes of £500 or more will offer a call.');
    expect(offer.saved.summary).toMatch(/can't get there/);
    expect((await settingOf('quote_call')).summary).toBe('Quotes of £500 or more offer a call');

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
    // The alarm check's £15 is the captain's price (docs/pricing-provenance.md).
    expect(options.options.find((o) => o.option === 'alarm_check')).toMatchObject({
      enabled: true,
      fixedPence: 1_500,
    });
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
      // HAO-453: a refund for a job we cancelled goes back at any amount, so no limit would have moved it.
      await raiseRefund(scope, {
        jobId,
        subjectId: randomUUID(),
        amountPence: 10_000,
        reason: 'cancelled',
        guarantee: true,
        by: systemActor('test'),
        at: new Date(now - 86_400_000),
      });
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

  // Intent: HAO-611 piece 7, the founder reads who books through the route, as the owner.
  it('answers the owner the who-books read with its funnel, ways and tests', async () => {
    const view = await read('founderBookings', { as: 'owner' });
    expect(view.funnel.opened).toBe(0);
    expect(view.ways.map((w) => w.way)).toEqual(['let_us_pick', 'pick_a_day', 'priority']);
    expect(view.tests.map((test) => test.test)).toEqual(['page', 'defaultDay', 'barTheme', 'giftCard']);
  });

  // Intent: the founder downloads the VAT return and the bookkeeping export (the one-agent plan's
  // vat-figures-now part); only the owner holds business.manage, and a bad date is a 404.
  it('answers the owner the VAT return and the bookkeeping export, and a bad date with 404', async () => {
    const vat = API_ROUTES.founderVatReturn.response.parse(
      await (await ask('/v1/founder/vat-returns/2026-01-01', { as: 'owner' })).json(),
    );
    expect([vat.periodStart, vat.periodEnd, vat.boxes.netVatPence]).toEqual(['2026-01-01', '2026-03-31', 0]);
    expect(vat.adviserNote).toContain('adviser checks');
    const book = API_ROUTES.founderBookkeepingExport.response.parse(
      await (await ask('/v1/founder/bookkeeping-export/2026-01-01/2026-03-31', { as: 'owner' })).json(),
    );
    expect(book.csv.split('\r\n')[0]).toBe(
      'Date,Type,Reference,Cash,"Booked, no cash moved",CIS withheld,VAT charged,VAT owed to HMRC,VAT reclaimed,Reverse charge VAT',
    );
    for (const path of [
      '/v1/founder/vat-returns/2026-01-01',
      '/v1/founder/bookkeeping-export/2026-01-01/2026-03-31',
    ])
      for (const as of ['operator', 'handyman', 'customer'] as const)
        expect((await ask(path, { as })).status, `${path} as ${as}`).toBe(403);
    for (const path of [
      '/v1/founder/vat-returns/2026-01-15',
      '/v1/founder/vat-returns/2026-02-30',
      '/v1/founder/bookkeeping-export/2026-03-31/2026-01-01',
      '/v1/founder/bookkeeping-export/nope/2026-01-01',
    ])
      expect((await ask(path, { as: 'owner' })).status, path).toBe(404);
  });

  // Intent: the captain chose proven figures only, so a quarter whose only sale predates every recorded scheme
  // reaches the owner with Box 6 null, not a guess, while the VAT it posted stays.
  it('answers the owner null for a total the records cannot prove, with the posted VAT kept', async () => {
    await withBusiness(t.db, seeded.first, (scope) =>
      postEntry(scope, {
        kind: 'plan_fee',
        occurredAt: new Date('2020-04-03T10:00:00Z'),
        taxPoint: '2020-04-03',
        postings: [debit('provider_clearing', 6_000), credit('vat_control', 1_000), credit('sales', 5_000)],
        by: systemActor('test'),
        idempotencyKey: randomUUID(),
      }),
    );
    const vat = API_ROUTES.founderVatReturn.response.parse(
      await (await ask('/v1/founder/vat-returns/2020-04-01', { as: 'owner' })).json(),
    );
    expect([vat.boxes.salesPence, vat.boxes.vatDueOnSalesPence, vat.scheme]).toEqual([
      null,
      1_000,
      'unknown',
    ]);
    expect(vat.unprovenBoxes.map((u) => u.box)).toEqual(['Box 6']);
  });

  // Intent: HAO-611 piece 8, the founder reads the measuring agent, locks a test and is refused an
  // undo where the agent changed nothing; Ben may not.
  it('lets the owner read the agent, lock a test and be refused an undo of nothing, and refuses Ben', async () => {
    const view = await read('measuringAgent', { as: 'owner' });
    expect(view).toMatchObject({ mode: 'shift', locked: [], log: [] });
    expect(view.tests.map((test) => [test.test, test.running])).toEqual([
      ['page', false],
      ['defaultDay', false],
      ['barTheme', false],
      ['giftCard', false],
    ]);
    const lock = await ask('/v1/founder/measuring-agent', {
      as: 'owner',
      method: 'POST',
      body: { action: 'lock', test: 'barTheme' },
    });
    expect(lock.status).toBe(200);
    expect(API_ROUTES.measuringAgentEdit.response.parse(await lock.json()).locked).toEqual(['barTheme']);
    const undo = await ask('/v1/founder/measuring-agent', {
      as: 'owner',
      method: 'POST',
      body: { action: 'undo', test: 'page' },
    });
    expect(undo.status).toBe(409);
    const ben = await ask('/v1/founder/measuring-agent', {
      as: 'operator',
      method: 'POST',
      body: { action: 'unlock', test: 'barTheme' },
    });
    expect(ben.status).toBe(403);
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
    expect(view.week.funnel.map((row) => row.count)).toEqual([1, 0, 0, 0, 0, 0, 0]);
    expect(view.week.largestDrop).toMatchObject({ from: 'Enquiries', to: 'Scoped', count: 1 });
    expect(view.week.quoteToBooking.rate).toBeNull();
    expect(view.week.funnel.map((row) => row.label)).toEqual([
      'Enquiries',
      'Scoped',
      'Quote sent',
      'Opened',
      'Book tapped',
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

describe('customer timeframe on job APIs, and offering a job round', () => {
  it('leaves a job with nothing booked with Ben when he offers it round: there is nothing to put on the Feed', async () => {
    const key = `unassigned:${fixtures.first.jobs.window}`;
    const response = await ask(API_ROUTES.reassignException.path.replace(':exceptionId', key), {
      as: 'operator',
      method: 'POST',
      body: { reoffer: true },
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ outcome: 'escalated' });
    expect(await t.admin('select id from job_claims where job_id=$1', [fixtures.first.jobs.window])).toEqual(
      [],
    );
  });

  it("shows the customer's preference to Ben on the job sheet", async () => {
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

describe('What I can do (HAO-869 part 4)', () => {
  const call = (path: string, body: unknown | null, as: Person) =>
    createApp({ auth }).request(`${ORIGIN}${path}`, {
      method: body === null ? 'GET' : 'POST',
      headers: {
        authorization: `Bearer ${as}`,
        [BUSINESS_HEADER]: seeded.first.businessId,
        'content-type': 'application/json',
      },
      ...(body === null ? {} : { body: JSON.stringify(body) }),
    });

  it('lets a handyman answer for himself, lists every sub-category, and lets Ben take a yes away, nobody else', async () => {
    const handyman = seeded.first.parties.contractor;
    expect(
      (await call('/v1/handyman/abilities', { subcategory: 'shelves', answer: 'yes' }, 'customer')).status,
    ).toBe(403);
    expect(
      (await call('/v1/handyman/abilities', { subcategory: 'nothing', answer: 'yes' }, 'handyman')).status,
    ).toBe(400);
    const saved = await call('/v1/handyman/abilities', { subcategory: 'shelves', answer: 'yes' }, 'handyman');
    expect(saved.status).toBe(200);
    const listed = (await (await call('/v1/handyman/abilities', null, 'handyman')).json()) as {
      abilities: { subcategory: string; answer: string | null }[];
    };
    expect(listed.abilities).toHaveLength(JOB_SUBCATEGORIES.length);
    expect(listed.abilities.find((a) => a.subcategory === 'shelves')?.answer).toBe('yes');
    expect(listed.abilities.find((a) => a.subcategory === 'taps')?.answer).toBeNull();

    const remove = (as: Person) =>
      call(`/v1/desk/handymen/${handyman}/abilities/remove`, { subcategory: 'shelves' }, as);
    expect((await remove('handyman')).status).toBe(403);
    expect((await remove('operator')).status).toBe(200);
    const after = (await (await call('/v1/handyman/abilities', null, 'handyman')).json()) as typeof listed;
    expect(after.abilities.find((a) => a.subcategory === 'shelves')?.answer).toBe('no');
  });
});
