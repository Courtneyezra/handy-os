/**
 * The Team tab's reads (`deskTeamList` and the `deskTeam…` routes), as the approved plan for the tab
 * sets them: a job picked up, one given by Ben, one given back, one another handyman took and one
 * from before Handy's pricing each read correctly; the five numbers match the rows; one business
 * never sees another's handymen; a long history comes a page at a time; no customer contact is shown.
 * A job he has finished is not his to give back, so its row stays his.
 *
 * Jobs are picked up, handed back, placed, travelled to and finished by the real commands, on the
 * embedded test Postgres with the fake channel providers. Everyone is invented, on Ofcom's drama
 * numbers.
 */
import { createHash, randomUUID } from 'node:crypto';
import { createFakeProviders } from '@handy-os/comms/testing';
import {
  API_ROUTES,
  BUSINESS_HEADER,
  partyActor,
  systemActor,
  TEAM_PAGE,
  type ApiResponse,
  type ApiRouteKey,
} from '@handy-os/contracts';
import { appendEvent, schema, withBusiness, type BusinessScope } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import {
  raiseComplaint,
  raiseComplaintWithHandyman,
  resolveException,
  transitionJobStage,
} from '@handy-os/desk';
import { exceptionKey } from '@handy-os/contracts';
import { createStubAuthProvider, linkLogin, loadPrincipal } from '@handy-os/identity';
import {
  acceptContractorAgreement,
  issueInvoice,
  setContractorTaxProfile,
  signOffJob,
} from '@handy-os/money';
import { pay, BLINDS_LINES } from '@handy-os/money/testing';
import {
  assignByOperator,
  choosePicksAlerts,
  claimJob,
  completeJob,
  dropClaim,
  memoryObjectStore,
  reportProgress,
  vetHandyman,
} from '@handy-os/orchestration';
import { addTestHandyman, addTestJob } from '@handy-os/orchestration/testing';
import { approveForPicks, loadQuoteForJob } from '@handy-os/quoting';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp } from './app';
import type { Auth } from './auth';

const BY = systemActor('desk-team-test');
/** Monday 30 November 2026, 10:00 in the UK (GMT). */
const NOW = new Date('2026-11-30T10:00:00Z');
const CUSTOMER = { name: 'Grace Okafor', phone: '+447700900741' };
const APP_ORIGIN = 'https://api.handy.example.invalid';

let t: TestDatabase;
let seeded: SeededBusinesses;
let business: SeededBusiness;
let auth: Auth;
let customer: string;
let ravi: string;
let dev: string;
const jobs: Record<string, string> = {};
const files = memoryObjectStore({ durability: 'stored' });
const providers = createFakeProviders();
const notices = { providers, now: () => new Date() };

const at = (iso: string) => {
  const moment = new Date(iso);
  vi.setSystemTime(moment);
  return moment;
};
const write = <T>(run: (scope: BusinessScope) => Promise<T>) => withBusiness(t.db, business, run);

async function addCustomer(): Promise<string> {
  const partyId = randomUUID();
  await write(async (scope) => {
    await scope.tx.insert(schema.parties).values({
      id: partyId,
      businessId: scope.businessId,
      kind: 'person',
      displayName: CUSTOMER.name,
      createdFrom: 'staff',
    });
    await appendEvent(scope, {
      type: 'party.created',
      actor: BY,
      subjectId: partyId,
      payload: { kind: 'person', createdFrom: 'staff' },
      idempotencyKey: `desk-team-test:party:${partyId}`,
    });
  });
  return partyId;
}

/** A priced, accepted job with this title: the work paid for, with nobody on it yet. */
async function acceptedJob(title: string): Promise<string> {
  const jobId = await addTestJob(t.db, business, {
    customerPartyId: customer,
    skills: ['plumbing'],
    postcode: 'NG5 1AA',
    priced: true,
    title,
  });
  await write(async (scope) => {
    const quote = (await loadQuoteForJob(scope, jobId))!.current!;
    if (!(await approveForPicks(scope, quote.id, new Date()))) throw new Error('not approved');
    for (const to of ['quoted', 'accepted'] as const)
      await transitionJobStage(scope, { jobId, to, by: BY, evidence: 'fixture', at: new Date() });
  });
  return jobId;
}

/** The paid job goes up for grabs and the handymen who fit it are alerted. */
async function putUp(title: string, day: string): Promise<string> {
  const jobId = await acceptedJob(title);
  const claimId = randomUUID();
  const now = new Date();
  await write(async (scope) => {
    await scope.tx.insert(schema.jobClaims).values({
      id: claimId,
      businessId: scope.businessId,
      jobId,
      status: 'open',
      day,
      slot: 'am',
      minutes: 120,
      openedAt: now,
      createdAt: now,
    });
    await appendEvent(scope, {
      type: 'job_claim.opened',
      actor: BY,
      subjectId: claimId,
      payload: { jobId, urgent: false, status: 'open' },
      idempotencyKey: `desk-team-test:claim:${claimId}`,
    });
    await choosePicksAlerts(scope, { jobId, kind: 'claimable', subjectId: claimId }, now);
  });
  return jobId;
}

const pickUp = (jobId: string, partyId: string) =>
  write((scope) => claimJob(scope, { jobId, contractorPartyId: partyId }, new Date()));

/** He sets off, arrives, and finishes with the customer's answer, each at the time given. */
async function doJob(
  jobId: string,
  times: { off: string; there: string; done: string },
  said: { verdict: 'happy' | 'not_happy'; reason: string | null },
) {
  at(times.off);
  await reportProgress(t.db, business, { jobId, byPartyId: ravi, step: 'on_my_way' }, notices);
  at(times.there);
  await reportProgress(t.db, business, { jobId, byPartyId: ravi, step: 'arrived' }, notices);
  at(times.done);
  await write(async (scope) => {
    const tasks = await scope.tx
      .select({ id: schema.tasks.id })
      .from(schema.tasks)
      .where(and(eq(schema.tasks.businessId, scope.businessId), eq(schema.tasks.jobId, jobId)));
    for (const task of tasks)
      for (const kind of ['before', 'after'] as const) {
        const id = randomUUID();
        const bytes = new TextEncoder().encode(`${kind} ${id}`);
        await scope.tx.insert(schema.documents).values({
          id,
          businessId: scope.businessId,
          kind,
          storageKey: `test/${id}.jpg`,
          contentHash: createHash('sha256').update(bytes).digest('hex'),
          durability: 'stored',
          retentionClass: 'job_record',
          jobId,
          taskId: task.id,
        });
        await appendEvent(scope, {
          type: 'document.recorded',
          actor: BY,
          subjectId: id,
          payload: { kind },
          idempotencyKey: `desk-team-test:document:${id}`,
          jobId,
        });
      }
  });
  await completeJob(
    t.db,
    business,
    {
      jobId,
      byPartyId: ravi,
      verdict: said.verdict,
      reason: said.reason,
      signature: null,
      nothingToReport: true,
      snags: null,
      extras: null,
      accessNotes: null,
    },
    files,
    notices,
  );
}

/** A job from the one-at-a-time offers: offered to him, accepted, finished long ago. */
async function offeredJob(title: string, when: Date): Promise<string> {
  const jobId = await addTestJob(t.db, business, {
    customerPartyId: customer,
    skills: ['plumbing'],
    title,
    priced: true,
  });
  const offerId = randomUUID();
  const assignmentId = randomUUID();
  await write(async (scope) => {
    await scope.tx.insert(schema.offers).values({
      id: offerId,
      businessId: scope.businessId,
      jobId,
      contractorPartyId: ravi,
      rank: 1,
      offeredAt: when,
      expiresAt: new Date(when.getTime() + 86_400_000),
      response: 'accepted',
      respondedAt: when,
    });
    await appendEvent(scope, {
      type: 'offer.made',
      actor: BY,
      subjectId: offerId,
      payload: { jobId, contractorPartyId: ravi, rank: 1 },
      idempotencyKey: `desk-team-test:offer:${offerId}`,
      jobId,
    });
    await scope.tx.insert(schema.assignments).values({
      id: assignmentId,
      businessId: scope.businessId,
      jobId,
      contractorPartyId: ravi,
      role: 'lead',
      offerId,
      assignedAt: when,
    });
    await appendEvent(scope, {
      type: 'assignment.made',
      actor: BY,
      subjectId: assignmentId,
      payload: { jobId, contractorPartyId: ravi, role: 'lead' },
      idempotencyKey: `desk-team-test:assignment:${assignmentId}`,
      jobId,
    });
    for (const to of ['quoted', 'accepted', 'scheduled', 'in_progress', 'verifying', 'done'] as const)
      await transitionJobStage(scope, { jobId, to, by: BY, evidence: 'fixture', at: when });
  });
  return jobId;
}

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  // A standing week goes stale, so theirs is vouched for the week the story begins.
  at('2026-11-17T09:00:00Z');
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  business = seeded.first;
  customer = await addCustomer();
  const handyman = async (displayName: string) => {
    const partyId = await addTestHandyman(t.db, business, {
      displayName,
      skills: ['plumbing'],
      days: [0, 1, 2, 3, 4, 5, 6],
      now: new Date(),
    });
    await write((scope) =>
      vetHandyman(scope, { partyId, approved: true, insuredUntil: '2027-10-01', by: BY }, new Date()),
    );
    return partyId;
  };
  ravi = await handyman('Ravi Example');
  dev = await handyman('Dev Example');

  jobs.old = await offeredJob('Gutter clear', new Date('2026-09-09T09:00:00Z'));

  at('2026-11-18T09:00:00Z');
  jobs.givenBack = await putUp('Blind to hang', '2026-11-27');
  at('2026-11-18T09:10:00Z');
  await pickUp(jobs.givenBack, ravi);
  at('2026-11-21T09:00:00Z');
  await write((scope) => dropClaim(scope, { jobId: jobs.givenBack!, contractorPartyId: ravi }, new Date()));

  at('2026-11-22T09:00:00Z');
  jobs.late = await putUp('Fence panel', '2026-11-24');
  at('2026-11-22T09:04:00Z');
  await pickUp(jobs.late, ravi);

  at('2026-11-22T11:00:00Z');
  jobs.happy = await putUp('Leaking tap', '2026-11-25');
  at('2026-11-22T11:30:00Z');
  await pickUp(jobs.happy, ravi);

  at('2026-11-23T09:00:00Z');
  jobs.another = await putUp('Door lock', '2026-12-02');
  at('2026-11-23T09:02:00Z');
  await pickUp(jobs.another, dev);

  at('2026-11-23T12:00:00Z');
  jobs.given = await putUp('Wardrobe', '2026-12-04');
  at('2026-11-23T14:00:00Z');
  await write(async (scope) => {
    const operator = (await loadPrincipal(scope, business.parties.operator))!;
    await assignByOperator(scope, { jobId: jobs.given!, contractorPartyId: ravi, by: operator }, new Date());
  });

  // The day starts at 09:00 in the UK: he sets off twenty minutes after it.
  await doJob(
    jobs.late,
    { off: '2026-11-24T09:20:00Z', there: '2026-11-24T09:40:00Z', done: '2026-11-24T11:50:00Z' },
    { verdict: 'not_happy', reason: `One side is not level. Ring Grace on ${CUSTOMER.phone}.` },
  );
  await doJob(
    jobs.happy,
    { off: '2026-11-25T08:00:00Z', there: '2026-11-25T08:50:00Z', done: '2026-11-25T10:20:00Z' },
    { verdict: 'happy', reason: null },
  );

  // A complaint about the finished fence, settled with a note that names her; one still open.
  at('2026-11-26T09:00:00Z');
  const settled = randomUUID();
  await write(async (scope) => {
    await raiseComplaint(scope, { jobId: jobs.late!, subjectId: settled, by: BY, at: new Date() });
    await resolveException(scope, {
      key: exceptionKey.complaint(settled),
      resolution: 'checked',
      note: 'Put right free. Grace is at grace@example.invalid.',
      by: BY,
      at: new Date(),
    });
    await raiseComplaint(scope, { jobId: jobs.given!, subjectId: randomUUID(), by: BY, at: new Date() });
    // Passed to the handyman: a note, which asks nothing of Ben (HAO-269, "notes are activity").
    await raiseComplaintWithHandyman(scope, {
      turnId: randomUUID(),
      conversationId: null,
      jobId: jobs.happy!,
      by: BY,
      at: new Date(),
    });
  });

  at('2026-11-29T09:00:00Z');
  jobs.unpicked = await putUp('Coat hooks', '2026-12-08');

  auth = {
    db: t.db,
    provider: createStubAuthProvider({
      operator: { provider: 'clerk', subject: 'user_operator', expiresAt: new Date('2027-01-01T00:00:00Z') },
      handyman: { provider: 'clerk', subject: 'user_handyman', expiresAt: new Date('2027-01-01T00:00:00Z') },
    }),
    clerkWebhookSigningSecret: null,
    now: () => NOW,
  };
  for (const side of [seeded.first, seeded.second])
    await withBusiness(t.db, side, async (scope) => {
      await linkLogin(scope, {
        partyId: side.parties.operator,
        provider: 'clerk',
        subject: 'user_operator',
        by: BY,
      });
      await linkLogin(scope, {
        partyId: side === seeded.first ? ravi : side.parties.contractor,
        provider: 'clerk',
        subject: 'user_handyman',
        by: BY,
      });
    });
  at(NOW.toISOString());
}, 300_000);
afterAll(async () => {
  try {
    await t?.close();
  } finally {
    vi.useRealTimers();
  }
});

const ask = (
  key: ApiRouteKey,
  options: { partyId?: string; after?: string; as?: 'operator' | 'handyman'; in?: SeededBusiness } = {},
) => {
  const path = API_ROUTES[key].path.replace(':partyId', options.partyId ?? ravi);
  const query = options.after ? `?after=${encodeURIComponent(options.after)}` : '';
  return createApp({ auth, photos: files }).request(`${APP_ORIGIN}${path}${query}`, {
    headers: {
      authorization: `Bearer ${options.as ?? 'operator'}`,
      [BUSINESS_HEADER]: (options.in ?? business).businessId,
    },
  });
};

async function read<K extends ApiRouteKey>(key: K, options: Parameters<typeof ask>[1] = {}) {
  const response = await ask(key, options);
  expect(response.status, key).toBe(200);
  return API_ROUTES[key].response.parse(await response.json()) as ApiResponse<K>;
}

const TABS = [
  'deskTeamRecord',
  'deskTeamNow',
  'deskTeamJobs',
  'deskTeamPickups',
  'deskTeamFeedback',
  'deskTeamPay',
] as const;

const byJob = <T extends { jobId: string }>(rows: readonly T[], jobId: string | undefined) =>
  rows.find((row) => row.jobId === jobId);

describe('Jobs', () => {
  it('says how each job came to him, how it went, and the time it took', async () => {
    const { rows } = await read('deskTeamJobs');
    expect(byJob(rows, jobs.late)).toMatchObject({
      title: 'Fence panel',
      district: 'NG5',
      day: '2026-11-24',
      how: 'picked_up',
      outcome: 'done',
      allowedMinutes: 120,
      takenMinutes: 130,
      beforeHandyPricing: false,
    });
    expect(byJob(rows, jobs.given)).toMatchObject({ how: 'given', outcome: 'booked', day: '2026-12-04' });
    expect(byJob(rows, jobs.givenBack)).toMatchObject({
      how: 'picked_up',
      outcome: 'given_back',
      day: '2026-11-21',
      payPence: null,
    });
    expect(byJob(rows, jobs.another)).toBeUndefined();
    expect(byJob(rows, jobs.old)).toMatchObject({
      how: 'offered',
      outcome: 'done',
      beforeHandyPricing: true,
    });
    // Jobs from before Handy priced them come after every other.
    expect(rows.at(-1)?.jobId).toBe(jobs.old);
  });
});

describe('Pick-ups', () => {
  it('says what came of each paid job he was told about', async () => {
    const { rows } = await read('deskTeamPickups');
    expect(byJob(rows, jobs.late)).toMatchObject({ outcome: 'picked_up', pickedUpInMinutes: 4 });
    expect(byJob(rows, jobs.givenBack)).toMatchObject({ outcome: 'given_back', daysBefore: 6 });
    expect(byJob(rows, jobs.another)).toMatchObject({ outcome: 'another_first', pickedUpInMinutes: null });
    expect(byJob(rows, jobs.given)).toMatchObject({ outcome: 'given', pickedUpInMinutes: null });
    expect(byJob(rows, jobs.unpicked)).toMatchObject({ outcome: 'up_for_grabs' });
    expect(byJob(rows, jobs.old)).toBeUndefined();
    expect(rows[0]?.jobId).toBe(jobs.unpicked);
  });
});

describe('Feedback', () => {
  it('shows each sign-off, complaint and late start, with the customer’s contact taken out', async () => {
    const { rows } = await read('deskTeamFeedback');
    const of = (jobId: string | undefined) =>
      rows
        .filter((row) => row.jobId === jobId)
        .map(({ kind, words, resolution, minutesLate }) => ({ kind, words, resolution, minutesLate }));
    expect(of(jobs.late)).toEqual([
      {
        kind: 'complaint',
        words: 'Put right free. the customer is at [email removed].',
        resolution: 'checked',
        minutesLate: null,
      },
      {
        kind: 'not_happy',
        words: 'One side is not level. Ring the customer on [number removed].',
        resolution: null,
        minutesLate: null,
      },
      { kind: 'late_start', words: null, resolution: null, minutesLate: 20 },
    ]);
    expect(of(jobs.happy)).toEqual([
      { kind: 'complaint', words: null, resolution: null, minutesLate: null },
      { kind: 'happy', words: null, resolution: null, minutesLate: null },
    ]);
    expect(of(jobs.given)).toEqual([{ kind: 'complaint', words: null, resolution: null, minutesLate: null }]);
  });
});

describe('Now', () => {
  it('puts a job with a card of Ben’s apart from the rest of his jobs', async () => {
    const view = await read('deskTeamNow');
    expect(view.needsYou.map((job) => [job.jobId, job.card?.kind])).toEqual([[jobs.given, 'complaint']]);
    expect(view.withHim.map((job) => [job.jobId, job.standing]).sort()).toEqual(
      [
        [jobs.late, 'checking'],
        [jobs.happy, 'checking'],
      ].sort(),
    );
  });
});

describe('Pay', () => {
  it('lists finished jobs with no statement, then his statement once Ben approves one', async () => {
    const before = await read('deskTeamPay');
    // The offered job from September is finished and was never paid for either.
    expect(before.toCome.map((job) => job.jobId).sort()).toEqual([jobs.old, jobs.late, jobs.happy].sort());
    expect(before.goingOut).toEqual([]);

    await write(async (scope) => {
      await transitionJobStage(scope, {
        jobId: jobs.happy!,
        to: 'done',
        by: BY,
        evidence: 'fixture',
        at: NOW,
      });
      const invoice = await issueInvoice(scope, {
        jobId: jobs.happy!,
        lines: BLINDS_LINES,
        paymentOption: 'deposit_then_balance',
        by: BY,
      });
      await pay(scope, invoice.invoiceId, invoice.dueOnAcceptancePence, NOW);
      await pay(scope, invoice.invoiceId, invoice.balancePence, NOW);
      await setContractorTaxProfile(scope, {
        partyId: ravi,
        legalName: 'Ravi Example',
        address: { line1: '3 Test Street', town: 'Nottingham', postcode: 'NG5 2BB' },
        cisStatus: 'registered_net',
        utr: '1234567890',
        cisVerificationReference: 'V0000000001',
        cisVerifiedAt: NOW,
        by: BY,
      });
      await acceptContractorAgreement(scope, { partyId: ravi, acceptedAt: NOW, by: partyActor(ravi) });
      await signOffJob(scope, {
        jobId: jobs.happy!,
        contractorPartyId: ravi,
        labourPence: 5200,
        materialsPence: 0,
        signedOffAt: NOW,
        by: BY,
      });
    });
    const after = await read('deskTeamPay');
    expect(after.toCome.map((job) => job.jobId).sort()).toEqual([jobs.old, jobs.late].sort());
    expect(after.goingOut).toMatchObject([
      { jobId: jobs.happy, title: 'Leaking tap', netPence: 5200, day: '2026-11-30' },
    ]);
    expect(after.statements).toEqual({ rows: [], next: null, more: 0 });
  });
});

describe('the five numbers', () => {
  it('count the last 30 days as the tabs’ rows show them', async () => {
    const { numbers } = await read('deskTeamRecord');
    const rows = (await read('deskTeamJobs')).rows;
    const done = rows.filter((row) => row.outcome === 'done' && row.day >= '2026-10-31');
    expect(done.map((row) => row.jobId).sort()).toEqual([jobs.late, jobs.happy].sort());
    const pay = done.reduce((sum, row) => sum + (row.payPence ?? 0), 0);
    expect(pay).toBeGreaterThan(0);
    // Told about: given back, fence, tap, door lock, wardrobe, coat hooks. Picked up: the first three.
    expect(numbers).toEqual({
      days: 30,
      jobsDone: 2,
      pickedUp: 3,
      toldAbout: 6,
      givenBack: 1,
      happy: 1,
      answered: 2,
      payPence: pay,
    });
  });
});

describe('the list', () => {
  it('names the handymen and the paid jobs nobody has picked up', async () => {
    const view = await read('deskTeamList');
    expect(view.handymen.map((handyman) => handyman.name)).toEqual(
      expect.arrayContaining(['Dev Example', 'Ravi Example']),
    );
    // The longest waiting first: the one he gave back has been up again since then.
    expect(view.unpicked).toEqual([
      { jobId: jobs.givenBack, title: 'Blind to hang', district: 'NG5', since: '2026-11-21T09:00:00.000Z' },
      { jobId: jobs.unpicked, title: 'Coat hooks', district: 'NG5', since: '2026-11-29T09:00:00.000Z' },
    ]);
  });
});

describe('who may read it', () => {
  it('shows no customer name, number, address or full postcode in any answer', async () => {
    for (const key of ['deskTeamList', ...TABS] as const) {
      const body = JSON.stringify(await read(key));
      expect(body, key).not.toMatch(/Grace|Okafor|900741|@example|Test Street|NG5 1AA/);
    }
  });

  it('is closed to a handyman, to a bad id, and to another business', async () => {
    for (const key of ['deskTeamList', ...TABS] as const)
      expect((await ask(key, { as: 'handyman' })).status, key).toBe(403);
    for (const key of TABS) {
      expect((await ask(key, { partyId: 'not-a-uuid' })).status, key).toBe(404);
      expect((await ask(key, { in: seeded.second })).status, key).toBe(404);
    }
    const other = await read('deskTeamList', { in: seeded.second });
    expect(other.handymen.map((handyman) => handyman.partyId)).not.toContain(ravi);
    expect(other.unpicked).toEqual([]);
  });
});

describe('a long history', () => {
  it('comes a page at a time, with nothing repeated or missed', async () => {
    const older: string[] = [];
    for (let day = 1; day <= TEAM_PAGE; day += 1)
      older.push(await offeredJob(`Old job ${day}`, new Date(Date.UTC(2026, 6, day, 9))));
    const first = await read('deskTeamJobs');
    expect(first.rows).toHaveLength(TEAM_PAGE);
    // The twenty added here, and the six jobs from before them.
    expect(first.more).toBe(5);
    const second = await read('deskTeamJobs', { after: first.next! });
    expect(second.rows).toHaveLength(5);
    expect(second).toMatchObject({ next: null, more: 0 });
    const seen = [...first.rows, ...second.rows].map((row) => row.jobId);
    expect(new Set(seen).size).toBe(TEAM_PAGE + 5);
    expect(seen).toEqual(expect.arrayContaining(older));
    expect(second.rows.at(-1)?.title).toBe('Old job 1');
  });
});

describe('a finished job', () => {
  // The guarantee sends the handyman who did the work back to put it right, so a job he has marked
  // complete is refused when he gives it back, and stays his.
  it('is refused when he gives it back, as finished', async () => {
    await expect(
      write((scope) => dropClaim(scope, { jobId: jobs.happy!, contractorPartyId: ravi }, new Date())),
    ).rejects.toMatchObject({ refusal: 'finished' });
    expect(byJob((await read('deskTeamJobs')).rows, jobs.happy)).toMatchObject({ outcome: 'done' });
  });
});
