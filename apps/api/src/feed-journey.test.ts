/**
 * The journey `handyman-feed` on its door (fixture `feed`): a quoted job of two lines with the
 * customer's photo, any of the handymen's to take until Callum is booked on it, and finished through
 * the real taps and the completion route; the worker's posting
 * run as the queue runs it; then every handyman's and Ben's step through the Feed's own routes.
 * Fakes only: the memory object store and the fake channel providers, no model call.
 *
 * After each Feed beat the door reads the beat's handyman's Feed, as his screen would, and reports
 * the post the beat names: everything it shows him in words, and what it counts.
 */
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { createFakeProviders } from '@handy-os/comms/testing';
import {
  API_ROUTES,
  BUSINESS_HEADER,
  FeedView,
  FeedPostView,
  systemActor,
  WorkExampleUploadView,
  type ApiRouteKey,
} from '@handy-os/contracts';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { transitionJobStage } from '@handy-os/desk';
import {
  JOURNEY_MEDIA_DIR,
  loadJourneys,
  playJourney,
  type Beat,
  type BeatObservation,
  type Journey,
  type JourneyDoor,
  type ObservedFeedPost,
} from '@handy-os/evals';
import { createStubAuthProvider, linkLogin } from '@handy-os/identity';
import {
  assignLead,
  confirmJobFile,
  memoryObjectStore,
  postJobToFeed,
  prepareJobFile,
  reportProgress,
  vetHandyman,
} from '@handy-os/orchestration';
import { addTestHandyman } from '@handy-os/orchestration/testing';
import { confirmBooking, holdSlot } from '@handy-os/scheduling';
import { createApp } from './app';
import { seedFixtureCustomer, seedQuoteFixture } from './quote-fixtures';

const API = 'https://api.handy.example.invalid';
const NOW = new Date('2026-10-06T10:00:00Z');
const DAY = 86_400_000;
const BY = systemActor('feed-journey');

let t: TestDatabase;
let business: SeededBusiness;
beforeAll(async () => {
  // Booking and the taps read Date: the door's clock moves them.
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
}, 120_000);
afterAll(async () => {
  try {
    await t?.close();
  } finally {
    vi.useRealTimers();
  }
});

interface FeedSeed {
  handymen: string[];
  doneBy: string;
  customerPhoto: string;
}

const firstName = (name: string) => name.split(' ')[0]!;
const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

function feedDoor(): JourneyDoor {
  const store = memoryObjectStore();
  const providers = createFakeProviders();
  const notices = { providers, now: () => new Date() };
  /** Each handyman's party, by first name. */
  const handymen = new Map<string, string>();
  let doneBy = '';
  let doneByName = '';
  let jobId = '';
  let customer = '';
  let handyPostId: string | null = null;
  /** The Feed postings the door has already run, by their queue key. */
  const ran = new Set<string>();
  let jobBooked = false;
  let jobClosed = false;
  let app!: ReturnType<typeof createApp>;
  let stages: Journey['stages'] = [];

  const call = (key: ApiRouteKey, as: string, params: Record<string, string> = {}, body?: unknown) => {
    let path: string = API_ROUTES[key].path;
    for (const [name, value] of Object.entries(params)) path = path.replace(`:${name}`, value);
    return app.request(`${API}${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        authorization: `Bearer ${as}`,
        [BUSINESS_HEADER]: business.businessId,
        'content-type': 'application/json',
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  };

  /** The job's post, or Handy's latest, as this handyman's Feed shows it: every page, newest first. */
  async function seen(as: string, which: 'job' | 'handy' = 'job'): Promise<ObservedFeedPost | null> {
    const posts: FeedPostView[] = [];
    let before: string | null = null;
    do {
      const response = await app.request(
        `${API}${API_ROUTES.feed.path}?limit=2${before ? `&before=${encodeURIComponent(before)}` : ''}`,
        { headers: { authorization: `Bearer ${as}`, [BUSINESS_HEADER]: business.businessId } },
      );
      expect(response.status).toBe(200);
      const page = FeedView.parse(await response.json());
      posts.push(...page.posts);
      before = page.next;
    } while (before);
    const post =
      which === 'job' ? posts.find((p) => p.kind === 'job') : posts.find((p) => p.id === handyPostId);
    if (!post) return null;
    const shown = [
      post.title,
      post.body,
      post.district,
      ...post.parts.map((p) => p.title),
      ...post.parts.flatMap((p) => p.guesses.map((g) => g.firstName)),
      post.latestComment?.body,
      post.latestComment?.by.firstName,
    ]
      .filter((line): line is string => typeof line === 'string')
      .join('\n');
    return {
      shown,
      media: post.media.length,
      parts: post.parts.length,
      revealed: post.revealed,
      realMinutes: post.actualMinutes,
      guessesSeen: post.parts.reduce((n, p) => n + p.guesses.length, 0),
      reactions: post.reactions
        ? post.reactions.counts.laugh + post.reactions.counts.cowboy + post.reactions.counts.bullseye
        : 0,
      comments: post.commentCount,
    };
  }

  async function postIdFor(as: string, which: 'job' | 'handy' = 'job'): Promise<string> {
    if (which === 'handy') return handyPostId!;
    const [row] = await t.admin<{ id: string }>(
      'select id from feed_posts where business_id = $1 and job_id = $2',
      [business.businessId, jobId],
    );
    expect(row, `${as} needs the job's post`).toBeDefined();
    return row!.id;
  }

  async function photograph(): Promise<void> {
    const bytes = readFileSync(`${JOURNEY_MEDIA_DIR}/dripping-tap.jpg`);
    const tasks = await t.admin<{ id: string }>(
      'select id from tasks where business_id = $1 and job_id = $2',
      [business.businessId, jobId],
    );
    for (const task of tasks)
      for (const phase of ['before', 'after'] as const) {
        const prepared = await prepareJobFile(
          t.db,
          business,
          {
            jobId,
            byPartyId: doneBy,
            kind: phase,
            taskId: task.id,
            contentType: 'image/jpeg',
            byteLength: bytes.byteLength,
            sha256: sha256(bytes),
          },
          store,
        );
        if ('durability' in prepared) continue;
        expect(await store.receive(prepared.url.slice('/object-uploads/'.length), bytes, 'image/jpeg')).toBe(
          true,
        );
        await confirmJobFile(
          t.db,
          business,
          { jobId, byPartyId: doneBy, documentId: prepared.documentId },
          store,
        );
      }
  }

  /** The customer's own photo of the job, as their message would have filed it. */
  async function customerPhoto(file: string): Promise<void> {
    const bytes = readFileSync(`${JOURNEY_MEDIA_DIR}/${file}`);
    const storageKey = `${business.businessId}/job/${jobId}/customer_photo/${sha256(bytes)}`;
    await store.put(storageKey, bytes, 'image/jpeg');
    await withBusiness(t.db, business, async (scope) => {
      const documentId = randomUUID();
      await scope.tx.insert(schema.documents).values({
        id: documentId,
        businessId: scope.businessId,
        kind: 'customer_photo',
        storageKey,
        durability: store.durability,
        contentHash: sha256(bytes),
        retentionClass: 'conversation',
        jobId,
        partyId: customer,
      });
      await appendEvent(scope, {
        type: 'document.recorded',
        actor: BY,
        subjectId: documentId,
        payload: { kind: 'customer_photo' },
        idempotencyKey: `document.recorded:${storageKey}`,
        jobId,
      });
    });
  }

  /** Give the job to Callum, book its morning and move it to scheduled, as a paid deposit would. */
  async function book(): Promise<void> {
    if (jobBooked) return;
    jobBooked = true;
    await withBusiness(t.db, business, async (scope) => {
      await assignLead(scope, { jobId, contractorPartyId: doneBy, by: BY }, NOW);
      const held = await holdSlot(
        scope,
        { jobId, contractorPartyId: doneBy, day: '2026-10-12', slot: 'am', minutes: 180, by: BY },
        NOW,
      );
      await confirmBooking(scope, { bookingId: held.bookingId, by: BY }, NOW);
      await transitionJobStage(scope, {
        jobId,
        to: 'scheduled',
        by: BY,
        evidence: `booking:${held.bookingId}`,
      });
    });
  }

  /** The stage's seed asks for the job to be signed off and closed before its first beat. */
  async function closeJob(): Promise<void> {
    if (jobClosed) return;
    jobClosed = true;
    await withBusiness(t.db, business, (scope) =>
      transitionJobStage(scope, { jobId, to: 'done', by: BY, evidence: 'feed-journey:closed' }),
    );
  }

  async function uploadExample(file: string): Promise<string> {
    const bytes = readFileSync(`${JOURNEY_MEDIA_DIR}/${file}`);
    const contentType = file.endsWith('.png') ? 'image/png' : 'image/jpeg';
    const response = await call(
      'deskWorkExample',
      'operator',
      {},
      {
        contentType,
        byteLength: bytes.byteLength,
        sha256: sha256(bytes),
      },
    );
    expect(response.status).toBe(200);
    const asked = WorkExampleUploadView.parse(await response.json());
    const token = asked.uploadUrl.slice(
      asked.uploadUrl.indexOf('/object-uploads/') + '/object-uploads/'.length,
    );
    expect(await store.receive(token, bytes, contentType)).toBe(true);
    return asked.documentId;
  }

  const blank = (): BeatObservation => ({
    received: [],
    channel: null,
    template: null,
    elapsedMs: 0,
    quote: 'none',
    booked: false,
    forBen: false,
    notices: [],
    quoteLines: [],
    quoteAmounts: [],
    hasQuoteLink: false,
    recordedOnJob: false,
  });

  /** A handyman's request: refused with a reason (a 409 or 422 naming it), or done. */
  async function attempt(response: Response): Promise<boolean> {
    if (response.ok) return false;
    expect([409, 422]).toContain(response.status);
    expect((await response.json()) as { error: string }).toMatchObject({ error: expect.any(String) });
    return true;
  }

  return {
    async prepare(journey) {
      expect(journey.fixture).toBe('feed');
      stages = journey.stages;
      const seed = journey.stages[0]!.seed as unknown as FeedSeed;
      for (const displayName of seed.handymen) {
        const partyId = await addTestHandyman(t.db, business, {
          displayName,
          skills: ['plumbing', 'shelving'],
          now: NOW,
        });
        await withBusiness(t.db, business, (scope) =>
          vetHandyman(scope, { partyId, approved: true, insuredUntil: '2027-10-06', by: BY }, NOW),
        );
        handymen.set(firstName(displayName), partyId);
      }
      doneByName = seed.doneBy;
      doneBy = handymen.get(doneByName)!;
      customer = await seedFixtureCustomer(t.db, business, journey.persona.name);
      await withBusiness(t.db, business, async (scope) => {
        const identifierId = randomUUID();
        await scope.tx.insert(schema.partyIdentifiers).values({
          id: identifierId,
          businessId: scope.businessId,
          partyId: customer,
          kind: 'phone_e164',
          value: '+447700900555',
          source: 'seed',
          isPrimary: true,
        });
        await appendEvent(scope, {
          type: 'party.identifier_added',
          actor: BY,
          subjectId: identifierId,
          payload: { partyId: customer, kind: 'phone_e164' },
          idempotencyKey: `feed-journey:identifier:${identifierId}`,
          partyId: customer,
        });
        for (const [name, partyId] of handymen)
          await linkLogin(scope, { partyId, provider: 'clerk', subject: `feed_${name}`, by: BY });
      });
      jobId = (await seedQuoteFixture(t.db, business, { handyman: doneBy, customer, lead: false })).jobId;
      await customerPhoto(seed.customerPhoto);
      const expiresAt = new Date(NOW.getTime() + 400 * DAY);
      app = createApp({
        auth: {
          db: t.db,
          provider: createStubAuthProvider({
            ...Object.fromEntries(
              [...handymen.keys()].map((name) => [
                name,
                { provider: 'clerk' as const, subject: `feed_${name}`, expiresAt },
              ]),
            ),
            operator: { provider: 'clerk', subject: 'user_seedoperator', expiresAt },
          }),
          clerkWebhookSigningSecret: null,
          now: () => new Date(),
        },
        photos: store,
        notices,
      });
    },

    async play(beat: Beat): Promise<BeatObservation> {
      const stage = stages.find((s) => s.beats.includes(beat));
      if ((stage?.seed as { closeJob?: boolean } | undefined)?.closeJob) await closeJob();
      const observed = blank();
      const as = 'handyman' in beat ? beat.handyman : null;
      const which = 'post' in beat ? (beat.post ?? 'job') : 'job';
      switch (beat.do) {
        case 'handyman_progress':
          await book();
          if (beat.step === 'on_my_way' || beat.step === 'arrived')
            await reportProgress(t.db, business, { jobId, byPartyId: doneBy, step: beat.step }, notices);
          else if (beat.step === 'photo') await photograph();
          else {
            const response = await call(
              'jobComplete',
              doneByName,
              { jobId },
              {
                verdict: 'happy',
                nothingToReport: true,
              },
            );
            expect(response.status).toBe(200);
          }
          return observed;
        case 'clock':
          vi.setSystemTime(
            Date.now() + ((beat.days ?? 0) * 24 * 60 + (beat.hours ?? 0) * 60 + (beat.minutes ?? 0)) * 60_000,
          );
          return observed;
        case 'run': {
          // The worker's `feed.post_job` handler, for each posting queued since the last run: the one
          // the job's first quote version queued, then the one its completion queued.
          const queued = await t.admin<{ dedupe_key: string; payload: { jobId: string } }>(
            "select dedupe_key, payload from queue.jobs where business_id = $1 and type = 'feed.post_job' and payload->>'jobId' = $2 order by created_at",
            [business.businessId, jobId],
          );
          const fresh = queued.filter((work) => !ran.has(work.dedupe_key));
          expect(fresh).toHaveLength(1);
          for (const work of fresh) {
            ran.add(work.dedupe_key);
            await withBusiness(t.db, business, (scope) =>
              postJobToFeed(scope, work.payload.jobId, new Date()),
            );
          }
          return observed;
        }
        case 'handyman_feed':
          return { ...observed, feed: await seen(as!, which) };
        case 'handyman_guess': {
          const response = await call(
            'feedGuess',
            as!,
            { postId: await postIdFor(as!, which) },
            {
              part: beat.part,
              minutes: beat.minutes,
            },
          );
          return { ...observed, refusedWithReason: await attempt(response), feed: await seen(as!, which) };
        }
        case 'handyman_react': {
          const response = await call(
            'feedReact',
            as!,
            { postId: await postIdFor(as!, which) },
            {
              kind: beat.reaction,
            },
          );
          return { ...observed, refusedWithReason: await attempt(response), feed: await seen(as!, which) };
        }
        case 'handyman_comment': {
          const response = await call(
            'feedComment',
            as!,
            { postId: await postIdFor(as!, which) },
            {
              body: beat.text,
            },
          );
          return { ...observed, refusedWithReason: await attempt(response), feed: await seen(as!, which) };
        }
        case 'ben_feed_post': {
          const media = [];
          for (const file of beat.media ?? []) media.push(await uploadExample(file));
          const response = await call(
            'deskFeedPost',
            'operator',
            {},
            beat.kind === 'tip'
              ? { kind: 'tip', title: beat.title, body: beat.text, media }
              : { kind: 'staged', title: beat.title, actualMinutes: beat.minutes, media },
          );
          expect(response.status).toBe(200);
          handyPostId = FeedPostView.parse(await response.json()).id;
          return observed;
        }
        case 'ben_feed_take_down': {
          const response = await call(
            'deskFeedTakeDown',
            'operator',
            { postId: await postIdFor('Ben', which) },
            {},
          );
          expect(response.status).toBe(200);
          return observed;
        }
        case 'ben_erase': {
          const response = await call(
            'erasePerson',
            'operator',
            { partyId: customer },
            {
              verifiedBy: beat.verifiedBy,
            },
          );
          expect([response.status, await response.json()]).toEqual([200, expect.anything()]);
          return observed;
        }
        default:
          throw new Error(`the Feed door does not play ${beat.do}`);
      }
    },
  };
}

it('plays the handyman Feed journey through the completion, the worker and the Feed routes', async () => {
  const { journeys, problems } = loadJourneys();
  expect(problems).toEqual([]);
  const journey = journeys.find((j) => j.id === 'handyman-feed');
  expect(journey).toBeDefined();
  const report = await playJourney(feedDoor(), journey!);
  expect(report.failures).toEqual([]);

  // The guesses are kept, one row per handyman per part, and nothing priced from them.
  const guesses = await t.admin<{ n: number }>(
    'select count(*)::int as n from feed_guesses g join feed_posts p on p.id = g.post_id where p.job_id is not null and p.business_id = $1',
    [business.businessId],
  );
  expect(guesses[0]!.n).toBe(6);
  // The event record names posts, parts and minutes, never a comment's or a tip's words.
  const events = await t.admin<{ payload: unknown }>(
    "select payload from events where business_id = $1 and type like 'feed_%'",
    [business.businessId],
  );
  expect(JSON.stringify(events)).not.toMatch(/crumbly|hinge recesses|Old door frames/);
  // The erased customer's post kept nothing of theirs.
  const [post] = await t.admin<{ title: string; media: unknown[]; status: string }>(
    'select title, media, status from feed_posts where business_id = $1 and job_id is not null',
    [business.businessId],
  );
  expect(post).toMatchObject({ title: '[erased]', media: [], status: 'taken_down' });
}, 120_000);
