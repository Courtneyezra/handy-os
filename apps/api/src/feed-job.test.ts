/**
 * A job's Feed post carries what a handyman prices it from: for each part its sizes, what it
 * involves, who brings the materials, what is and is not included and what is still to check on
 * arrival; a one-line summary; and a caption and a part on each picture. Read from the job each
 * time the post is shown (@handy-os/orchestration, `feed-job.ts`), over an invented three-part job
 * (`seedFeedJobFixture`).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FeedPostView, systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import {
  FeedError,
  feedPostView,
  vetHandyman,
  memoryObjectStore,
  readFeed,
  setFeedGuess,
  setFeedPass,
} from '@handy-os/orchestration';
import { addTestHandyman } from '@handy-os/orchestration/testing';
import { and, eq } from 'drizzle-orm';
import {
  FEED_JOB_FLOOR_QUESTION,
  FEED_JOB_PATIO_QUESTION,
  seedFeedJobFixture,
  type FeedJobFixture,
} from './fixtures';

const NOW = new Date('2026-11-24T10:00:00Z');
const TEST = systemActor('test');
const files = { store: memoryObjectStore() };

let t: TestDatabase;
let business: SeededBusiness;
let fixture: FeedJobFixture;
let dev: string;
beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
  fixture = await seedFeedJobFixture(t.db, business, NOW);
  dev = await addTestHandyman(t.db, business, { skills: ['flooring', 'door_fitting'], now: NOW });
  await withBusiness(t.db, business, (scope) =>
    vetHandyman(scope, { partyId: dev, approved: true, insuredUntil: '2099-11-24', by: TEST }, NOW),
  );
}, 120_000);
afterAll(() => t?.close());

const handyman = () => ({ partyId: dev, plays: true });
/** The job is unbooked, so its pictures are the desk's alone to see. */
const desk = () => ({ partyId: business.parties.operator, plays: false });
const seen = (reader = handyman()) =>
  withBusiness(t.db, business, async (scope) =>
    FeedPostView.parse(await feedPostView(scope, fixture.postId, reader, files)),
  );

describe("a job's Feed post", () => {
  it('says what each part is, in the sizes and the words the job was scoped with', async () => {
    const post = await seen();
    expect(post.parts.map((part) => [part.title, part.detail, part.description])).toEqual([
      [
        'Lay decking tiles on the patio',
        '330 x 242 cm, about 99 tiles',
        'Clip-together tiles laid over the existing slabs.',
      ],
      // The scope gives sizes only: the quote's own steps say what the part involves.
      [
        'Hang an internal door',
        'One door, 762 x 1981 mm',
        'Hang the door on three hinges. Fit the latch and handles.',
      ],
      [
        'Sand the hallway floor',
        'Pine boards, about 6 m2',
        'Sand back to bare wood and leave ready to seal.',
      ],
    ]);
  });

  it('says who brings the materials for each part, and sums the job up in one line', async () => {
    const post = await seen();
    expect(post.parts.map((part) => part.supply)).toEqual([
      // Said by the customer, stated by the scope and on the quote at no charge: named once.
      { by: 'customer', note: 'Customer supplies tiles' },
      { by: 'handyman', note: 'You bring door hinges 75mm; customer supplies door' },
      { by: 'none', note: 'No materials on the quote for this part' },
    ]);
    expect(post.summary).toBe('3 parts, customer supplies tiles and door');
  });

  it('says what the price covers for each part and what it does not', async () => {
    const post = await seen();
    expect(post.parts.map((part) => part.included)).toEqual([
      [
        'Sweep and check the slabs',
        'Lay the tiles from the house wall out',
        'Cut the edge tiles to fit',
        'Slabs are level and sound',
      ],
      // Its first two steps are its description, and are not said twice.
      ['Ease it to close cleanly'],
      [
        'Punch down nails',
        'Sand in three grades',
        'Vacuum and wipe down',
        'Hallway is cleared before the visit',
      ],
    ]);
    expect(post.parts.map((part) => part.notIncluded)).toEqual([
      ['Levelling or replacing slabs'],
      ['Painting the door'],
      ['Sealing or varnishing'],
    ]);
  });

  it('puts each open question on the part it is about, even one the quote wrote on another line', async () => {
    const post = await seen();
    // The door's quote line carries the floor's question as an assumption, as production had it.
    expect(post.parts.map((part) => part.checkOnArrival)).toEqual([
      [FEED_JOB_PATIO_QUESTION],
      ['Does the door frame need trimming?'],
      [FEED_JOB_FLOOR_QUESTION],
    ]);
    for (const part of post.parts)
      expect([...part.included!, part.supply!.note].join(' ')).not.toMatch(/Still to confirm/);
  });

  it('captions each picture and says which part it is of, and withholds a caption that could identify', async () => {
    const post = await seen(desk());
    const by = new Map(post.media.map((item) => [item.documentId, item]));
    expect(by.get(fixture.photos.patio)).toMatchObject({
      caption: 'Bare concrete patio with a drain',
      part: 0,
    });
    expect(by.get(fixture.photos.door)).toMatchObject({
      caption: 'Unpainted internal door leaning against a wall',
      part: 1,
    });
    // Its description names a house on a street: no caption, though the part it shows is still known.
    expect(by.get(fixture.photos.hallway)).toMatchObject({ caption: null, part: 2 });
    expect(JSON.stringify(post)).not.toMatch(/Example Road|Fixture Yard|Test Customer|NG7 1AA/);
  });

  it("never shows Handy's estimate before he has timed every part, nor a price at any time", async () => {
    const blind = await seen();
    expect(blind.revealed).toBe(false);
    expect(blind.parts.map((part) => part.estimateMinutes)).toEqual([null, null, null]);
    // What customer picks adds to the post (`picks`) is not this change's: its figures are its own rules.
    expect(JSON.stringify({ ...blind, picks: null })).not.toMatch(
      /£|pence|\b\d+\s?(?:hours?|hrs?|minutes?|mins?)\b/i,
    );

    await withBusiness(t.db, business, async (scope) => {
      for (const part of [0, 1, 2])
        await setFeedGuess(scope, {
          postId: fixture.postId,
          partyId: dev,
          part,
          minutes: 120,
        });
    });
    const revealed = await seen();
    expect(revealed.parts.map((part) => part.estimateMinutes)).toEqual([180, 120, 240]);
    expect(JSON.stringify({ ...revealed, picks: null })).not.toMatch(/£|pence/i);
    // The words are the same blind or revealed: only the times change.
    expect(revealed.parts.map((part) => part.detail)).toEqual(blind.parts.map((part) => part.detail));
  });

  it('is in the Feed with the same fields, and shows the desk the same words', async () => {
    const feed = await withBusiness(t.db, business, (scope) => readFeed(scope, handyman(), {}, files));
    const post = feed.posts.find((item) => item.id === fixture.postId)!;
    expect(post.summary).toBe('3 parts, customer supplies tiles and door');
    expect(post.parts[2]!.checkOnArrival).toEqual([FEED_JOB_FLOOR_QUESTION]);
    // A tip or a staged job has none of this.
    const staged = feed.posts.find((item) => item.kind === 'staged')!;
    expect(staged.summary).toBeUndefined();
    expect(staged.parts[0]!.supply).toBeUndefined();
    const atDesk = await seen(desk());
    expect(atDesk.parts.map((part) => part.supply)).toEqual(post.parts.map((part) => part.supply));
  });

  it('counts, on its first page only, the jobs booked for him or his to claim: the posts that ask him to', async () => {
    const feed = await withBusiness(t.db, business, (scope) =>
      readFeed(scope, handyman(), { limit: 20 }, files),
    );
    expect(feed.next).toBeNull();
    const asking = feed.posts.filter(
      (post) =>
        post.kind === 'job' &&
        post.parts.length > 0 &&
        post.picks &&
        (post.picks.action === 'hand_back' ||
          !!post.picks.gap ||
          (!post.passed &&
            ((post.picks.action === 'claim' && !!post.picks.day) ||
              (post.picks.action === 'pick' && !!post.picks.flexible?.days.length)))),
    );
    expect(feed.toAct).toBe(asking.length);
    // The next pages and Ben's view carry no count.
    const desk = await withBusiness(t.db, business, (scope) =>
      readFeed(scope, { partyId: business.parties.operator, plays: false }, {}, files),
    );
    expect(desk.toAct).toBeUndefined();
  });

  it('follows the scope when it is revised, with nothing on the post to bring up to date', async () => {
    await withBusiness(t.db, business, async (scope) => {
      const where = and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, fixture.jobId));
      const [job] = await scope.tx.select({ scope: schema.jobs.scope }).from(schema.jobs).where(where);
      const held = job!.scope as { lines: Array<Record<string, unknown>> };
      const lines = held.lines.map((line) =>
        line.lineId === 'floor' ? { ...line, detail: 'Pine boards, about 9 m2. Hallway and landing.' } : line,
      );
      await scope.tx
        .update(schema.jobs)
        .set({ scope: { ...held, lines }, scopeVersion: 2 })
        .where(where);
      await appendEvent(scope, {
        type: 'job.enquiry_projected',
        actor: TEST,
        subjectId: fixture.jobId,
        payload: { scopeVersion: 2 },
        idempotencyKey: `test:scope:${fixture.jobId}:2`,
        jobId: fixture.jobId,
      });
    });
    const post = await seen();
    expect(post.parts[2]).toMatchObject({
      title: 'Sand the hallway floor',
      detail: 'Pine boards, about 9 m2',
      description: 'Hallway and landing.',
    });
  });

  it('says nothing more once erasure has removed the customer’s words from the post', async () => {
    await withBusiness(t.db, business, async (scope) => {
      await scope.tx
        .update(schema.feedPosts)
        .set({ redactedAt: NOW })
        .where(
          and(eq(schema.feedPosts.businessId, scope.businessId), eq(schema.feedPosts.id, fixture.postId)),
        );
      await appendEvent(scope, {
        type: 'feed_post.revised',
        actor: TEST,
        subjectId: fixture.postId,
        payload: { parts: 3 },
        idempotencyKey: `test:redacted:${fixture.postId}`,
      });
    });
    const post = await seen(desk());
    expect(post.summary).toBeUndefined();
    expect(post.parts.map((part) => part.detail)).toEqual([undefined, undefined, undefined]);
    expect(post.media).not.toHaveLength(0);
    expect(post.media.every((item) => item.caption === undefined)).toBe(true);
  });
});

// "Not for me" (the founder, 27 Nov 2026): the job leaves his Feed and its count; Undo brings it back.
describe('a handyman passing on a job', () => {
  const pass = (passed: boolean, reason: 'too_far' | 'no_time' | null, at: Date) =>
    withBusiness(t.db, business, (scope) =>
      setFeedPass(scope, { postId: fixture.postId, reader: handyman(), passed, reason, now: at }),
    );
  const counted = async () =>
    (await withBusiness(t.db, business, (scope) => readFeed(scope, handyman(), { limit: 20 }, files))).toAct!;
  const passEvents = () =>
    withBusiness(t.db, business, (scope) =>
      scope.tx
        .select({ payload: schema.events.payload })
        .from(schema.events)
        .where(and(eq(schema.events.businessId, scope.businessId), eq(schema.events.type, 'feed_pass.set')))
        .orderBy(schema.events.occurredAt),
    );

  it('takes the job off his Feed and its count, keeps the reason he gives, and Undo brings it back', async () => {
    const before = await counted();
    // Counted only while it still asks him: a paid job that is his to claim.
    const post = await seen();
    const asking =
      !post.picks?.gap &&
      ((post.picks?.action === 'claim' && !!post.picks.day) ||
        (post.picks?.action === 'pick' && !!post.picks.flexible?.days.length));
    const already = (await passEvents()).length;

    await pass(true, null, new Date(NOW.getTime() + 1_000));
    expect((await seen()).passed).toEqual({ reason: null });
    expect(await counted()).toBe(before - (asking ? 1 : 0));

    // The reason comes after, on the same pass; sent again without one, it is kept.
    await pass(true, 'too_far', new Date(NOW.getTime() + 2_000));
    await pass(true, null, new Date(NOW.getTime() + 3_000));
    expect((await seen()).passed).toEqual({ reason: 'too_far' });

    await pass(false, 'no_time', new Date(NOW.getTime() + 4_000));
    expect((await seen()).passed).toBeNull();
    expect(await counted()).toBe(before);

    // Each change is one event, carrying ids and state only; the unchanged resend wrote none.
    expect((await passEvents()).slice(already).map((row) => row.payload)).toEqual([
      { postId: fixture.postId, passed: true, reason: null },
      { postId: fixture.postId, passed: true, reason: 'too_far' },
      { postId: fixture.postId, passed: false, reason: null },
    ]);
  });

  it('is only his: Ben cannot pass, and nobody else sees it', async () => {
    await expect(
      withBusiness(t.db, business, (scope) =>
        setFeedPass(scope, {
          postId: fixture.postId,
          reader: { partyId: business.parties.operator, plays: false },
          passed: true,
          reason: null,
          now: NOW,
        }),
      ),
    ).rejects.toBeInstanceOf(FeedError);
    expect((await seen({ partyId: business.parties.operator, plays: false })).passed ?? null).toBeNull();
  });
});

// An empty Feed says what is in his way (the founder, 24 Nov 2026): the post carries why he may not take it.
describe('a handyman who may not take the job', () => {
  it('is told which part of the rule he falls at, and one who may is told nothing', async () => {
    const reader = { partyId: business.parties.contractor, plays: true };
    const picks = (await seen(reader)).picks!;
    expect([picks.why, picks.action]).toEqual(['not_eligible', 'none']);
    // He is approved and insured; the job wants trades he is not matched on.
    expect(picks.notEligible?.reason).toBe('trade');
    expect(picks.notEligible?.trades.length).toBeGreaterThan(0);
    const his = (await seen()).picks!;
    expect(his.why).not.toBe('not_eligible');
    expect(his.notEligible ?? null).toBeNull();
  });
});
