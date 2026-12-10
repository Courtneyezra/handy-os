/**
 * Customer picks on the handymen's Feed, for the iPhone journey: invented jobs nobody holds, posted
 * to the Feed the way the worker does it, and the customer's side played through the price page's own
 * routes and the payment webhook.
 *
 *   open        not booked yet (an unsure scope, Handy's price checked first): on no handyman's screen
 *   booked      paid at Handy's price on the day the other handyman is off, so booked straight to the
 *               one who signs in, his to hand back from the Feed card. It is posted before every job
 *               above, so only being booked for him puts it first
 *   claimFeed   paid at Handy's price, handed back by the handyman it was booked to, and up for
 *               grabs: claimed on the Feed, dropped from its page
 *   claimPage   the same, on another day
 *
 * Nobody here is real: the handyman and the customer are invented, the photos are the free-licence
 * journey media (packages/evals/journeys/media/README.md). Only the fake payment provider is
 * involved, and no model is called. Everything that changes state goes through the services.
 */
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { PAYMENT_SIGNATURE_HEADER, type createApp } from '@handy-os/api';
import { seedFixtureCustomer, seedQuoteFixture } from '@handy-os/api/testing';
import {
  API_ROUTES,
  BUSINESS_HEADER,
  QUOTE_PAGE_ROUTES,
  QuoteCheckoutStarted,
  QuotePicksView,
  systemActor,
} from '@handy-os/contracts';
import { appendEvent, schema, withBusiness, type Database } from '@handy-os/db';
import type { SeededBusiness } from '@handy-os/db/testing';
import type { FakePaymentProvider, memoryObjectStore } from '@handy-os/money';
import { postJobToFeed, raiseIfNothingToBook, vetHandyman } from '@handy-os/orchestration';
import { addTestHandyman } from '@handy-os/orchestration/testing';
import { judgeInstantPrice } from '@handy-os/quoting';
import { setTypedDay } from '@handy-os/scheduling';
import { and, eq } from 'drizzle-orm';
import { syntheticTiles } from './portrait';

type MemoryStore = ReturnType<typeof memoryObjectStore>;

const BY = systemActor('e2e-picks-fixtures');
/** Sherwood, NG5: about two miles north of the middle of Nottingham, where both handymen start out. */
const SHERWOOD = { latitude: 52.9842, longitude: -1.1497 };
/**
 * About two thirds of a mile north of Sherwood. The rival starts nearer the jobs, so a paid job is
 * always booked to them first: with equal distances the holder would change from run to run.
 */
const UP_THE_ROAD = { latitude: 52.9942, longitude: -1.1497 };
/** Plumbing and shelving for the tap-and-shelves jobs; flooring and doors for the three-part job. */
const SKILLS = ['plumbing', 'shelving', 'flooring', 'door_fitting'];
const APPROVED_ON = new Date('2026-10-01T09:00:00Z');

/** The login the handyman signs in with: the fixture server's stub provider reads the token as a name. */
export const PICKS_LOGINS = { me: 'picks', rival: 'picksRival' } as const;

export interface PicksHandymen {
  /** The handyman the journey signs in as: eligible for every job below, with a free diary. */
  me: string;
  /** A second eligible handyman, nearer the jobs: a paid job is booked to them first. */
  rival: string;
}

export interface PicksJob {
  jobId: string;
  postId: string;
  title: string;
  token: string;
}

export interface PicksFixtures {
  jobs: { open: PicksJob; booked: PicksJob; claimFeed: PicksJob; claimPage: PicksJob };
  /** What each paid job cost the customer, so a journey can check it never shows on his card. */
  paidPence: { booked: number; claimFeed: number; claimPage: number };
}

/**
 * An invented handyman, approved by Ben and insured, covering plumbing and shelving within fifteen
 * miles, working every day: eligible for the jobs below, the way `eligibleHandymen` reads it. Made
 * before the fixture server links logins, so he can sign in.
 */
export async function seedPicksHandymen(
  db: Database,
  business: SeededBusiness,
  now: Date,
): Promise<PicksHandymen> {
  const make = async (displayName: string, rating: number, base: typeof SHERWOOD) => {
    const partyId = await addTestHandyman(db, business, {
      displayName,
      skills: SKILLS,
      base,
      radiusMiles: 15,
      rating,
      days: [0, 1, 2, 3, 4, 5, 6],
      now,
    });
    await withBusiness(db, business, (scope) =>
      // Approved a week before the fixture clock: the Feed reads the real, unticking clock, and a
      // handyman approved "later" than it is not yet eligible.
      vetHandyman(scope, { partyId, approved: true, insuredUntil: '2027-10-01', by: BY }, APPROVED_ON),
    );
    return partyId;
  };
  return {
    me: await make('Ravi Example', 4.7, UP_THE_ROAD),
    rival: await make('Dev Example', 4.9, SHERWOOD),
  };
}

export interface PicksContext {
  db: Database;
  business: SeededBusiness;
  /** The fixture server's API. */
  app: Pick<ReturnType<typeof createApp>, 'fetch'>;
  origin: string;
  now: () => Date;
  /** The second handyman's party (`seedPicksHandymen`). */
  rival: string;
  photos: MemoryStore;
  payments: FakePaymentProvider;
  paymentSecret: string;
}

const json = { 'content-type': 'application/json' };

/** The price page's own routes and the Feed's hand-back, called as the customer's phone and a handyman's call them. */
function doors(ctx: PicksContext) {
  const publicCall = (path: string, body?: unknown) =>
    ctx.app.fetch(
      new Request(`${ctx.origin}${path}`, {
        method: body === undefined ? 'GET' : 'POST',
        headers: json,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
    );
  const quotePath = (
    token: string,
    route: keyof typeof QUOTE_PAGE_ROUTES,
    extra: Record<string, string> = {},
  ) => {
    let path: string = QUOTE_PAGE_ROUTES[route].replace(':token', token);
    for (const [name, value] of Object.entries(extra)) path = path.replace(`:${name}`, value);
    return path;
  };
  const handBack = (login: string, postId: string) =>
    ctx.app.fetch(
      new Request(`${ctx.origin}${API_ROUTES.feedDrop.path.replace(':postId', postId)}`, {
        method: 'POST',
        headers: { authorization: `Bearer ${login}`, [BUSINESS_HEADER]: ctx.business.businessId, ...json },
        body: '{}',
      }),
    );
  /** The customer pays: the fake provider settles and delivers its signed webhook to the real API. */
  const pay = async (started: Response) => {
    if (started.status !== 200)
      throw new Error(`checkout was refused: ${started.status} ${await started.text()}`);
    const { payUrl } = QuoteCheckoutStarted.parse(await started.json());
    const reference = payUrl.split('/').at(-1)!;
    ctx.payments.settlePayment(reference, ctx.now());
    const delivery = ctx.payments.webhookFor(reference, ctx.paymentSecret, ctx.now());
    const answer = await ctx.app.fetch(
      new Request(`${ctx.origin}/webhooks/payments/${ctx.business.businessId}`, {
        method: 'POST',
        headers: { ...json, [PAYMENT_SIGNATURE_HEADER]: delivery.signature },
        body: delivery.rawBody,
      }),
    );
    if (!answer.ok) throw new Error(`the payment webhook was refused: ${answer.status}`);
  };
  return { publicCall, quotePath, handBack, pay };
}

/**
 * Jobs nobody holds, each posted to the Feed as the worker does it. They
 * are posted well before every other post, so the first journey's newest post stays the newest. With
 * customer picks always on, the system approves each draft as it would for a job nobody holds.
 */
export async function seedPicksJobs(ctx: PicksContext): Promise<PicksFixtures> {
  const { db, business } = ctx;
  const { publicCall, quotePath, handBack, pay } = doors(ctx);
  const t0 = ctx.now();
  const ago = (minutes: number) => new Date(t0.getTime() - minutes * 60_000);
  const customer = await seedFixtureCustomer(db, business, 'Picks Customer');
  const tap = await readFile(
    new URL('../../packages/evals/journeys/media/dripping-tap.jpg', import.meta.url),
  );
  const tiles = syntheticTiles([226, 232, 240], [14, 116, 144]);

  async function seedJob(spec: {
    title: string;
    postcode: string;
    house: number;
    confident: boolean;
    postedMinutesAgo: number;
  }): Promise<PicksJob> {
    const propertyId = randomUUID();
    await withBusiness(db, business, async (scope) => {
      await scope.tx.insert(schema.properties).values({
        id: propertyId,
        businessId: scope.businessId,
        address: { line1: `${spec.house} Example Grove`, town: 'Nottingham' },
        postcode: spec.postcode,
        latitude: SHERWOOD.latitude,
        longitude: SHERWOOD.longitude,
        locationSource: 'postcode',
        dedupeKey: `e2e-picks:${propertyId}`,
      });
      await appendEvent(scope, {
        type: 'property.created',
        actor: BY,
        subjectId: propertyId,
        payload: {},
        idempotencyKey: `e2e-picks:property.created:${propertyId}`,
      });
    });
    // The fixture puts every job at the business's one property: this job has its own, in Sherwood.
    const fixture = await seedQuoteFixture(
      db,
      { ...business, propertyId },
      {
        handyman: '',
        customer,
        lead: false,
        // A preview of the job cards alone shows each job under its plain name; the journeys find them by the label.
        title: process.env.HANDY_E2E_JOBS_ONLY === '1' ? spec.title.replace(/ \(.*\)$/, '') : spec.title,
      },
    );
    await withBusiness(db, business, async (scope) => {
      await judgeInstantPrice(scope, {
        quoteId: fixture.quoteId,
        jobId: fixture.jobId,
        scopeVersion: 1,
        modelConfident: spec.confident,
        note: null,
        lineConfidences: spec.confident ? [0.95, 0.95] : [0.6, 0.6],
        openQuestionImpacts: spec.confident ? [] : ['high'],
        by: BY,
        attemptKey: `e2e-picks:${fixture.jobId}`,
        now: t0,
      });
      // Her photos, as the customer sent them: the Feed's post shows them.
      for (const [index, file] of [
        { bytes: new Uint8Array(tap), contentType: 'image/jpeg' },
        { bytes: tiles, contentType: 'image/png' },
      ].entries()) {
        const documentId = randomUUID();
        const storageKey = `synthetic-picks/${fixture.jobId}/${index}`;
        await ctx.photos.put(storageKey, file.bytes, file.contentType);
        await scope.tx.insert(schema.documents).values({
          id: documentId,
          businessId: scope.businessId,
          jobId: fixture.jobId,
          partyId: customer,
          kind: 'customer_photo',
          storageKey,
          durability: 'local_only',
          retentionClass: 'job_record',
        });
        await appendEvent(scope, {
          type: 'document.recorded',
          subjectId: documentId,
          jobId: fixture.jobId,
          actor: BY,
          payload: { kind: 'customer_photo' },
          idempotencyKey: `e2e-picks:document:${documentId}`,
        });
      }
    });
    // The worker's `feed.post_job`: the job is a post.
    const postedAt = ago(spec.postedMinutesAgo);
    const postId = await withBusiness(db, business, async (scope) => {
      if ((await postJobToFeed(scope, fixture.jobId, postedAt)) !== 'posted')
        throw new Error(`${spec.title} was not posted to the Feed`);
      await raiseIfNothingToBook(scope, fixture.jobId, postedAt);
      const [post] = await scope.tx
        .select({ id: schema.feedPosts.id })
        .from(schema.feedPosts)
        .where(
          and(eq(schema.feedPosts.businessId, scope.businessId), eq(schema.feedPosts.jobId, fixture.jobId)),
        );
      return post!.id;
    });
    return { jobId: fixture.jobId, postId, title: spec.title, token: fixture.token };
  }

  /** The customer books Handy's price on a day and pays. Answers what she paid. */
  async function book(job: PicksJob, day: string, slot: 'am' | 'pm'): Promise<number> {
    await publicCall(quotePath(job.token, 'open'), {});
    const view = QuotePicksView.parse(await (await publicCall(quotePath(job.token, 'picks'))).json());
    await pay(
      await publicCall(quotePath(job.token, 'bookInstant'), {
        day,
        slot,
        paymentOption: 'deposit_then_balance',
        startWithinCancellationPeriod: true,
      }),
    );
    return view.instant!.totalPence;
  }

  /**
   * A paid job up for grabs: booked to the rival, the nearer, who hands it straight back through the
   * Feed's own route, so nobody is barred.
   */
  async function upForGrabs(job: PicksJob, day: string, slot: 'am' | 'pm'): Promise<number> {
    const paid = await book(job, day, slot);
    const answer = await handBack(PICKS_LOGINS.rival, job.postId);
    if (!answer.ok)
      throw new Error(`${job.title} was not handed back: ${answer.status} ${await answer.text()}`);
    return paid;
  }

  const open = await seedJob({
    title: 'Tap and shelves (not booked yet)',
    postcode: 'NG5 2AA',
    house: 11,
    confident: false,
    postedMinutesAgo: 400,
  });
  const claimFeed = await seedJob({
    title: 'Tap and shelves (paid, to claim)',
    postcode: 'NG5 3AA',
    house: 12,
    confident: true,
    postedMinutesAgo: 410,
  });
  const claimPage = await seedJob({
    title: 'Tap and shelves (paid, on its page)',
    postcode: 'NG6 1AA',
    house: 13,
    confident: true,
    postedMinutesAgo: 420,
  });
  const booked = await seedJob({
    title: 'Tap and shelves (booked for him)',
    postcode: 'NG5 4AA',
    house: 14,
    confident: true,
    postedMinutesAgo: 430,
  });
  // With the rival off that Saturday, the day's only free diary is the signed-in handyman's.
  await withBusiness(db, business, (scope) =>
    setTypedDay(scope, { partyId: ctx.rival, day: '2026-10-10', isAvailable: false, by: BY }, t0),
  );
  // The two jobs up for grabs start within 48 hours of the fixture clock (Wednesday 7 October,
  // 10:00): dropping either bars him.
  const paidPence = {
    claimFeed: await upForGrabs(claimFeed, '2026-10-09', 'am'),
    claimPage: await upForGrabs(claimPage, '2026-10-08', 'pm'),
    booked: await book(booked, '2026-10-10', 'am'),
  };

  return { jobs: { open, booked, claimFeed, claimPage }, paidPence };
}
