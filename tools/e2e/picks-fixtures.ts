/**
 * Customer picks on the handymen's Feed, for the iPhone journey: invented jobs nobody holds, posted
 * to the Feed and put to the handymen the way the worker does it, and the customer's side played
 * through the price page's own routes and the payment webhook.
 *
 *   open        open for offers (an unsure scope, Handy AI checked first): he puts himself forward
 *   claimFeed   paid at Handy's price and waiting to be claimed, dropped from the Feed card
 *   claimPage   the same, dropped from the job's own page
 *   notPicked   he and a rival have both offered; the customer picks the rival through the real route
 *   priced      a job of three parts open for offers, with everything a handyman prices it from: each
 *               part's sizes, description, materials and what is still to check, and captioned
 *               pictures (`seedFeedJobFixture` in apps/api). No journey acts on it: it is there so
 *               the job card shows a whole job in the fixture server.
 *
 * Nobody here is real: the handymen and the customer are invented, the photos are the free-licence
 * journey media (packages/evals/journeys/media/README.md). Only the fake payment provider is
 * involved, and no model is called. Everything that changes state goes through the services.
 */
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { PAYMENT_SIGNATURE_HEADER, type createApp } from '@handy-os/api';
import { seedFeedJobFixture, seedFixtureCustomer, seedQuoteFixture } from '@handy-os/api/testing';
import {
  API_ROUTES,
  BUSINESS_HEADER,
  FeedView,
  QUOTE_PAGE_ROUTES,
  QuoteCheckoutStarted,
  QuotePicksView,
  systemActor,
  type FeedPostView,
} from '@handy-os/contracts';
import { appendEvent, schema, withBusiness, type Database } from '@handy-os/db';
import type { SeededBusiness } from '@handy-os/db/testing';
import type { FakePaymentProvider, memoryObjectStore } from '@handy-os/money';
import { postJobToFeed, startPicksClocks, vetHandyman } from '@handy-os/orchestration';
import { addTestHandyman } from '@handy-os/orchestration/testing';
import { judgeInstantPrice } from '@handy-os/quoting';
import { and, eq } from 'drizzle-orm';
import { syntheticTiles } from './portrait';

type MemoryStore = ReturnType<typeof memoryObjectStore>;

const BY = systemActor('e2e-picks-fixtures');
/** Sherwood, NG5: about two miles north of the middle of Nottingham, where both handymen start out. */
const SHERWOOD = { latitude: 52.9842, longitude: -1.1497 };
/** Plumbing and shelving for the tap-and-shelves jobs; flooring and doors for the three-part job. */
const SKILLS = ['plumbing', 'shelving', 'flooring', 'door_fitting'];
const APPROVED_ON = new Date('2026-10-01T09:00:00Z');

/** The login each handyman signs in with: the fixture server's stub provider reads the token as a name. */
export const PICKS_LOGINS = { me: 'picks', rival: 'picksRival' } as const;

export interface PicksHandymen {
  /** The handyman the journey signs in as: eligible for every job below, with a free diary. */
  me: string;
  /** A second eligible handyman, whose sooner date wins the job both have offered for. */
  rival: string;
}

export interface PicksJob {
  jobId: string;
  postId: string;
  title: string;
  token: string;
}

export interface PicksFixtures {
  jobs: { open: PicksJob; claimFeed: PicksJob; claimPage: PicksJob; notPicked: PicksJob };
  /** What each paid job cost the customer, so a journey can check it never shows on his card. */
  paidPence: { claimFeed: number; claimPage: number };
  /** The three-part job with every field of its post filled, open for offers. */
  priced: { jobId: string; postId: string; title: string };
}

/**
 * Two invented handymen, approved by Ben and insured, covering plumbing and shelving within fifteen
 * miles, working every day: eligible for the jobs below, the way `eligibleHandymen` reads it. Made
 * before the fixture server links logins, so each can sign in.
 */
export async function seedPicksHandymen(
  db: Database,
  business: SeededBusiness,
  now: Date,
): Promise<PicksHandymen> {
  const make = async (displayName: string, rating: number) => {
    const partyId = await addTestHandyman(db, business, {
      displayName,
      skills: SKILLS,
      base: SHERWOOD,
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
  return { me: await make('Ravi Example', 4.7), rival: await make('Dev Example', 4.9) };
}

export interface PicksContext {
  db: Database;
  business: SeededBusiness;
  /** The fixture server's API. */
  app: Pick<ReturnType<typeof createApp>, 'fetch'>;
  origin: string;
  now: () => Date;
  photos: MemoryStore;
  payments: FakePaymentProvider;
  paymentSecret: string;
}

const json = { 'content-type': 'application/json' };

/** The price page's own routes and the Feed's, called as the customer's phone and the handymen's call them. */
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
  const putForward = (login: string, params: Record<string, string>, body: unknown) => {
    let path: string = API_ROUTES.feedPutForward.path;
    for (const [name, value] of Object.entries(params)) path = path.replace(`:${name}`, value);
    return ctx.app.fetch(
      new Request(`${ctx.origin}${path}`, {
        method: 'POST',
        headers: { authorization: `Bearer ${login}`, [BUSINESS_HEADER]: ctx.business.businessId, ...json },
        body: JSON.stringify(body),
      }),
    );
  };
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
  /** The job's post as this handyman's Feed shows it, over every page. */
  const feedPost = async (login: string, postId: string): Promise<FeedPostView> => {
    let before: string | null = null;
    do {
      const response = await ctx.app.fetch(
        new Request(
          `${ctx.origin}${API_ROUTES.feed.path}?limit=20${before ? `&before=${encodeURIComponent(before)}` : ''}`,
          { headers: { authorization: `Bearer ${login}`, [BUSINESS_HEADER]: ctx.business.businessId } },
        ),
      );
      const page = FeedView.parse(await response.json());
      const found = page.posts.find((post) => post.id === postId);
      if (found) return found;
      before = page.next;
    } while (before);
    throw new Error(`post ${postId} is not on ${login}'s Feed`);
  };
  return { publicCall, quotePath, putForward, pay, feedPost };
}

/**
 * The customer picks one of the named offers on her price page and pays the deposit: the real
 * `bookOffer` route and payment webhook, so the real `pickOffer` closes the other offers and tells
 * each handyman why in a word. The journey's loopback door (`/__e2e/picks/pick`) calls this.
 */
export async function customerPicks(
  ctx: PicksContext,
  input: { token: string; firstName: string },
): Promise<{ picked: string; offers: string[] }> {
  const { publicCall, quotePath, pay } = doors(ctx);
  const view = QuotePicksView.parse(await (await publicCall(quotePath(input.token, 'picks'))).json());
  const offer = view.offers.find((o) => o.handyman.firstName.toLowerCase() === input.firstName.toLowerCase());
  if (!offer)
    throw new Error(
      `${input.firstName} has no offer on the page: ${view.offers.map((o) => o.handyman.firstName)}`,
    );
  await pay(
    await publicCall(quotePath(input.token, 'bookOffer', { offerId: offer.offerId }), {
      paymentOption: 'deposit_then_balance',
    }),
  );
  return { picked: offer.handyman.firstName, offers: view.offers.map((o) => o.handyman.firstName) };
}

/**
 * Four jobs nobody holds, each posted to the Feed and put to the handymen as the worker does it. They
 * are posted well before every other post, so the first journey's newest post stays the newest. With
 * customer picks always on, the system approves each draft as it would for a job nobody holds.
 */
export async function seedPicksJobs(ctx: PicksContext): Promise<PicksFixtures> {
  const { db, business } = ctx;
  const { publicCall, quotePath, putForward, pay, feedPost } = doors(ctx);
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
    // The worker's `feed.post_job`: the job is a post, and its clocks start.
    const postedAt = ago(spec.postedMinutesAgo);
    const postId = await withBusiness(db, business, async (scope) => {
      if ((await postJobToFeed(scope, fixture.jobId, postedAt)) !== 'posted')
        throw new Error(`${spec.title} was not posted to the Feed`);
      await startPicksClocks(scope, fixture.jobId, postedAt);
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

  /**
   * The customer books Handy's price and pays: no day is chosen, and the job goes up to claim with a
   * seven-day window. Answers what she paid.
   */
  async function bookInstant(job: PicksJob): Promise<number> {
    await publicCall(quotePath(job.token, 'open'), {});
    const view = QuotePicksView.parse(await (await publicCall(quotePath(job.token, 'picks'))).json());
    await pay(
      await publicCall(quotePath(job.token, 'bookInstant'), {
        paymentOption: 'deposit_then_balance',
      }),
    );
    return view.instant!.totalPence;
  }

  const open = await seedJob({
    title: 'Tap and shelves (open to offers)',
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
  const notPicked = await seedJob({
    title: 'Tap and shelves (two offers in)',
    postcode: 'NG6 2AA',
    house: 14,
    confident: false,
    postedMinutesAgo: 430,
  });

  // The customers of the two paid jobs book Handy's price with no day: each goes up to claim with the
  // window from tomorrow to Wednesday 14 October (the fixture clock is Wednesday 7 October, 10:00), and
  // a claim books him on his soonest free slot inside it, which is within 48 hours of the clock, so
  // dropping either bars him.
  const paidPence = {
    claimFeed: await bookInstant(claimFeed),
    claimPage: await bookInstant(claimPage),
  };

  // Both handymen put themselves forward on the last job, the rival for the sooner date, through the
  // Feed's own route at Handy's price in whole pounds.
  const handyPrice = (await feedPost(PICKS_LOGINS.me, notPicked.postId)).picks!.handyPricePence!;
  const pricePence = Math.round(handyPrice / 100) * 100;
  for (const [login, day] of [
    [PICKS_LOGINS.me, '2026-10-14'],
    [PICKS_LOGINS.rival, '2026-10-13'],
  ] as const) {
    const answer = await putForward(
      login,
      { postId: notPicked.postId },
      {
        pricePence,
        day,
        slot: 'am',
        extra: (await feedPost(login, notPicked.postId)).picks!.extras[0]!,
      },
    );
    if (!answer.ok)
      throw new Error(`${login} could not put himself forward: ${answer.status} ${await answer.text()}`);
  }

  // The three-part job, older than the rest so every journey's posts stay where they were. Its
  // pictures are the drawn tiles and the free-licence journey media, never a customer's.
  // In a preview of the job cards alone it is the newest, so the fullest job is the first one seen.
  const pricedJob = await seedFeedJobFixture(
    db,
    business,
    ago(process.env.HANDY_E2E_JOBS_ONLY === '1' ? 1 : 440),
  );
  const hole = await readFile(
    new URL('../../packages/evals/journeys/media/hole-in-wall.png', import.meta.url),
  );
  const pictures = {
    patio: { bytes: syntheticTiles([214, 196, 170], [120, 84, 52]), contentType: 'image/png' },
    door: { bytes: new Uint8Array(hole), contentType: 'image/png' },
    hallway: { bytes: tiles, contentType: 'image/png' },
  };
  for (const [name, file] of Object.entries(pictures))
    await ctx.photos.put(
      `fixtures/${business.businessId}/${pricedJob.jobId}/${name}.jpg`,
      file.bytes,
      file.contentType,
    );
  const priced = {
    jobId: pricedJob.jobId,
    postId: pricedJob.postId,
    title: (await feedPost(PICKS_LOGINS.me, pricedJob.postId)).title,
  };

  return { jobs: { open, claimFeed, claimPage, notPicked }, paidPence, priced };
}
