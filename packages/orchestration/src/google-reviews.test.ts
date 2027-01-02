/**
 * Intent: HAO-2130, part review-drafts. While the founder's `growth.review_replies` is on, the daily read
 * asks treg (one caller, played by a fake with invented reviews) for the profile's reviews and keeps, of each
 * unanswered one, its id, stars, date, the reviewer's name and words and nothing else. A 4 or 5 star review
 * gets a drafted reply on the founder's growth drafts, held to the growth content checks on every save and
 * edit; a 1 to 3 star review goes to the complaints seat as a card with its draft and never to the growth
 * page. A read that fails keeps yesterday's list and tells nothing; a refused connection is told once.
 * Nothing posts.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cardOwner, partyActor } from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import { resolveException } from '@handy-os/desk';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import {
  approveGrowthDraft,
  changeGrowthDraft,
  countWaitingGrowthDrafts,
  GrowthDraftRefusedError,
  markTregStopsShown,
  readGrowth,
  readWaitingGrowthDrafts,
  rejectGrowthDraft,
  lapseGrowthDrafts,
  runGoogleReviewsRead,
  setGrowthReviewReplies,
  tregFromEnv,
  tregStopsToShow,
  TregProviderError,
  type GoogleReviewsConfig,
  readReviewsIncomplete,
} from './index';

let t: TestDatabase;
let seeded: SeededBusinesses;
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
}, 180_000);
afterAll(() => t.close());

type Business = SeededBusinesses['first'];
const founder = (business: Business) => partyActor(business.parties.owner);
const day = (date: string) => new Date(`${date}T07:00:00Z`);
let clock = day('2027-02-01');

/** Google's own review list as treg passes it on, with invented people. */
const review = (
  id: string,
  stars: 'ONE' | 'TWO' | 'THREE' | 'FOUR' | 'FIVE',
  name: string,
  comment: string,
  extra: Record<string, unknown> = {},
) => ({
  reviewId: id,
  reviewer: { displayName: name, profilePhotoUrl: 'https://photos.invalid/p.png', isAnonymous: false },
  starRating: stars,
  comment,
  createTime: '2027-01-30T09:30:00Z',
  updateTime: '2027-01-30T09:31:00Z',
  name: `accounts/1/locations/2/reviews/${id}`,
  ...extra,
});
const LIST = [
  review('rv-five', 'FIVE', 'Priya Example', 'Fixed our tap in one visit, only £45.'),
  review('rv-four', 'FOUR', 'Tom Example', 'Good job on the shelves.'),
  review('rv-two', 'TWO', 'Nia Example', 'Late, and the AI said a refund was coming.'),
  review('rv-done', 'FIVE', 'Sam Example', 'Great.', { reviewReply: { comment: 'Thanks Sam' } }),
];

const treg = (reply: () => Response, calls: string[] = []) =>
  tregFromEnv(
    { TREG_KEY: 'test-treg-key' },
    async (input, init) => {
      calls.push(`${init?.method} ${String(input)} ${String(init?.body)}`);
      return reply();
    },
    () => clock,
  )!;
const listing = (reviews: unknown[]) => () =>
  Response.json({ reviews }, { headers: { 'x-treg-call-id': 'call-r', 'x-treg-cost-micro': '0' } });
const config = (caller: GoogleReviewsConfig['caller']): GoogleReviewsConfig => ({
  caller,
  location: 'accounts/1/locations/2',
});
const read = (business: Business, caller: GoogleReviewsConfig['caller'], runOn: string) => {
  clock = day(runOn);
  return runGoogleReviewsRead(t.db, business, { config: config(caller), now: clock, runOn });
};
const switchOn = (business: Business, on = true) =>
  withBusiness(t.db, business, (scope) => setGrowthReviewReplies(scope, on, founder(business), clock));
const kept = (business: Business) =>
  t.admin<Record<string, unknown>>(
    `select review_key, stars, reviewed_on::text, reviewer_name, words, state, reply, growth_draft_id, closed_at, redacted_at
       from google_reviews where business_id = $1 and review_key not like 'seed-%' order by review_key`,
    [business.businessId],
  );
const stops = (business: Business) => withBusiness(t.db, business, (scope) => tregStopsToShow(scope));

describe('the daily Google reviews read', () => {
  it('reads nothing, and calls nobody, while the founder’s switch is off (its default)', async () => {
    const calls: string[] = [];
    const report = await read(seeded.second, treg(listing(LIST), calls), '2027-02-01');
    expect(report).toEqual({ status: 'off' });
    expect(calls).toEqual([]);
    expect(await kept(seeded.second)).toEqual([]);
  });

  it('keeps each unanswered review’s id, stars, date, name and words and nothing else, asking treg once for the profile', async () => {
    const business = seeded.first;
    await switchOn(business);
    const calls: string[] = [];
    const report = await read(business, treg(listing(LIST), calls), '2027-02-02');
    expect(report).toEqual({
      status: 'read',
      kept: 3,
      drafted: 2,
      toSeat: 1,
      waiting: 0,
      answered: 0,
      incomplete: false,
    });
    expect(calls).toEqual([
      'POST https://treg.to/call/google-business-profile.reviews {"location":"accounts/1/locations/2"}',
    ]);
    const rows = await kept(business);
    expect(rows.map((r) => [r.review_key, r.stars, r.reviewed_on, r.reviewer_name, r.words])).toEqual([
      ['rv-five', 5, '2027-01-30', 'Priya Example', 'Fixed our tap in one visit, only £45.'],
      ['rv-four', 4, '2027-01-30', 'Tom Example', 'Good job on the shelves.'],
      ['rv-two', 2, '2027-01-30', 'Nia Example', 'Late, and the AI said a refund was coming.'],
    ]);
    // The answered review, its photo link and Google's own path were not kept anywhere.
    expect(JSON.stringify(rows)).not.toMatch(/rv-done|Sam Example|photos\.invalid|accounts\/1/);
  });

  it('puts a drafted reply to each 4 or 5 star review on the founder’s growth drafts, outside the weekly three places', async () => {
    const business = seeded.first;
    const waiting = await withBusiness(t.db, business, (scope) => readWaitingGrowthDrafts(scope, clock));
    expect(waiting.map((d) => [d.kind, d.review?.stars, d.review?.reviewerName])).toEqual([
      ['review_reply', 5, 'Priya Example'],
      ['review_reply', 4, 'Tom Example'],
    ]);
    const first = waiting[0]!.fields as { reply: string };
    expect(first.reply.startsWith('Hi Priya, ')).toBe(true);
    expect(first.reply).not.toMatch(/£|\d|\bAI\b|refund|free/i);
    expect(waiting[0]!.reason.figures).toEqual([
      { source: 'google_review', label: 'A 5-star Google review', value: 5, jobIds: [] },
    ]);
    expect(await withBusiness(t.db, business, (scope) => countWaitingGrowthDrafts(scope, clock))).toBe(0);
  });

  it('sends a 1 to 3 star review to the complaints seat as a card with its draft, and to no growth page', async () => {
    const business = seeded.first;
    const [row] = (await kept(business)).filter((r) => r.review_key === 'rv-two');
    expect(row).toMatchObject({ state: 'with_seat', growth_draft_id: null });
    expect(String(row!.reply).startsWith('Hi Nia, ')).toBe(true);
    const cards = await t.admin<{ kind: string; reason: string; context: unknown; job_id: unknown }>(
      `select e.kind, e.reason, e.context, e.job_id from exceptions e
        join google_reviews g on g.business_id = e.business_id and g.id = e.google_review_id
       where e.business_id = $1 and g.review_key = 'rv-two' and e.resolved_at is null`,
      [business.businessId],
    );
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({ kind: 'held', reason: 'google_review_reply', job_id: null });
    expect(cardOwner({ kind: 'held', reason: cards[0]!.reason })).toEqual({ seat: 'complaints' });
    expect(JSON.stringify(cards[0]!.context)).not.toMatch(/Nia|Late|refund/);
    const drafts = await t.admin<{ n: number }>(
      `select count(*)::int n from growth_drafts where business_id = $1 and fields::text like '%Nia%'`,
      [business.businessId],
    );
    expect(drafts[0]!.n).toBe(0);
  });

  it('keeps only ids and state in the events', async () => {
    const events = await t.admin<{ type: string; payload: unknown }>(
      `select type, payload from events where business_id = $1 and type = 'google_review.kept' and subject_id in (select id from google_reviews where business_id = $1 and review_key not like 'seed-%') order by occurred_at, id`,
      [seeded.first.businessId],
    );
    expect(events.map((e) => e.type)).toEqual([
      'google_review.kept',
      'google_review.kept',
      'google_review.kept',
    ]);
    expect(JSON.stringify(events)).not.toMatch(/Priya|Tom|Nia|tap|shelves/);
  });

  it('keeps a review once: a second read drafts nothing new, and a review answered on Google is closed', async () => {
    const business = seeded.first;
    const answered = LIST.map((r) =>
      r.reviewId === 'rv-four' ? { ...r, reviewReply: { comment: 'Thanks' } } : r,
    );
    expect(await read(business, treg(listing(LIST)), '2027-02-03')).toMatchObject({
      status: 'read',
      kept: 0,
    });
    expect(await read(business, treg(listing(answered)), '2027-02-04')).toMatchObject({
      status: 'read',
      kept: 0,
      answered: 1,
    });
    expect((await kept(business)).map((r) => [r.review_key, r.state, r.closed_at !== null])).toEqual([
      ['rv-five', 'drafted', false],
      ['rv-four', 'answered', true],
      ['rv-two', 'with_seat', false],
    ]);
  });

  it('holds a founder’s edit to the growth checks, and moves the review with each verdict; nothing posts', async () => {
    const business = seeded.first;
    const [draft] = await withBusiness(t.db, business, (scope) => readWaitingGrowthDrafts(scope, clock));
    const reviewId = (draft!.fields as { reviewId: string }).reviewId;
    const edit = (reply: string) =>
      withBusiness(t.db, business, (scope) =>
        changeGrowthDraft(
          scope,
          draft!.id,
          { kind: 'review_reply', fields: { reviewId, reply } },
          founder(business),
          clock,
        ),
      );
    for (const reply of [
      'Hi Priya, thank you, and the repair was only £45.',
      'Hi Priya, thank you, our AI is glad.',
      'Hi Priya, thank you, and we promise to come back.',
      'Hi Priya, thank you, we will make sure it never happens again.',
      'Hi Priya, thank you, we will be back on Tuesday.',
    ])
      await expect(edit(reply)).rejects.toBeInstanceOf(GrowthDraftRefusedError);
    expect((await kept(business)).find((r) => r.review_key === 'rv-five')).toMatchObject({
      state: 'drafted',
    });
    await edit('Hi Priya, thank you for the kind words. We are glad the visit went well.');
    expect((await kept(business)).find((r) => r.review_key === 'rv-five')).toMatchObject({
      state: 'approved',
      closed_at: null,
    });
  });

  it('turns a rejected or lapsed reply down, which closes its review', async () => {
    const business = seeded.first;
    const extra = [
      review('rv-r', 'FIVE', 'Olu Example', 'Lovely.'),
      review('rv-l', 'FIVE', 'Aoife Example', 'Lovely.'),
    ];
    await read(business, treg(listing(extra)), '2027-02-05');
    const [toReject, toLapse] = await withBusiness(t.db, business, (scope) =>
      readWaitingGrowthDrafts(scope, clock),
    );
    await withBusiness(t.db, business, (scope) =>
      rejectGrowthDraft(scope, toReject!.id, 'Not needed', founder(business), clock),
    );
    await withBusiness(t.db, business, (scope) => lapseGrowthDrafts(scope, new Date('2027-03-01T00:00:00Z')));
    expect(toLapse!.id).not.toBe(toReject!.id);
    const states = (await kept(business)).filter((r) => ['rv-r', 'rv-l'].includes(String(r.review_key)));
    expect(states.map((r) => [r.state, r.closed_at !== null])).toEqual([
      ['declined', true],
      ['declined', true],
    ]);
  });

  it('approves an unedited reply as it was drafted', async () => {
    const business = seeded.first;
    await read(business, treg(listing([review('rv-ok', 'FIVE', 'Chen Example', 'Great.')])), '2027-03-02');
    const [draft] = await withBusiness(t.db, business, (scope) => readWaitingGrowthDrafts(scope, clock));
    await withBusiness(t.db, business, (scope) =>
      approveGrowthDraft(scope, draft!.id, founder(business), clock),
    );
    expect((await kept(business)).find((r) => r.review_key === 'rv-ok')).toMatchObject({ state: 'approved' });
  });
});

describe('a read that does not work', () => {
  const second = () => seeded.second;

  it('keeps yesterday’s list and tells nothing when treg fails, and the queue is told to try again', async () => {
    const business = second();
    await switchOn(business);
    await read(business, treg(listing(LIST)), '2027-04-01');
    const before = await kept(business);
    expect(before).toHaveLength(3);
    const failing = treg(() =>
      Response.json(
        { error: 'upstream' },
        { status: 503, headers: { 'x-treg-call-id': 'call-f', 'x-treg-cost-micro': '0' } },
      ),
    );
    await expect(read(business, failing, '2027-04-02')).rejects.toBeInstanceOf(TregProviderError);
    expect(await kept(business)).toEqual(before);
    expect(await stops(business)).toEqual([]);
  });

  it('keeps the list and ends quietly on an answer that is not a review list', async () => {
    const business = second();
    const before = await kept(business);
    expect(
      await read(
        business,
        treg(() => Response.json({ reviews: 'none' })),
        '2027-04-03',
      ),
    ).toEqual({
      status: 'unreadable',
    });
    expect(await kept(business)).toEqual(before);
    expect(await stops(business)).toEqual([]);
  });

  it('tells a refused connection once, however many days it is refused, and keeps the list', async () => {
    const business = second();
    const before = await kept(business);
    const refusing = () =>
      treg(() =>
        Response.json(
          { detail: { error: 'not_authenticated', reason: 'needs_connection' } },
          { status: 401, headers: { 'x-treg-error': '1' } },
        ),
      );
    expect(await read(business, refusing(), '2027-04-04')).toEqual({ status: 'stopped', reason: 'refused' });
    expect(await read(business, refusing(), '2027-04-05')).toEqual({ status: 'stopped', reason: 'refused' });
    expect(await kept(business)).toEqual(before);
    const told = await stops(business);
    expect(told).toHaveLength(1);
    expect(told[0]).toMatchObject({ reason: 'refused', refusal: 'unauthorized' });
    await withBusiness(t.db, business, (scope) =>
      markTregStopsShown(
        scope,
        told.flatMap((s) => s.ids),
        founder(business),
        clock,
      ),
    );
    expect(await stops(business)).toEqual([]);
  });
});

describe('a full queue of replies', () => {
  const many = Array.from({ length: 21 }, (_, i) =>
    review(
      `rv-full-${String(i).padStart(2, '0')}`,
      'FIVE',
      `Guest${'abcdefghijklmnopqrstu'[i]} Example`,
      'Lovely.',
    ),
  );
  const fullRows = async (business: Business) =>
    (await kept(business)).filter((r) => String(r.review_key).startsWith('rv-full-'));

  it('keeps the twenty-first review as kept and not yet drafted, rather than losing it', async () => {
    const business = seeded.second;
    await switchOn(business);
    const report = await read(business, treg(listing(many)), '2027-05-01');
    expect(report).toMatchObject({ status: 'read', kept: 21, drafted: 20, waiting: 1 });
    const rows = await fullRows(business);
    expect(rows).toHaveLength(21);
    expect(rows.filter((r) => r.state === 'new')).toHaveLength(1);
  });

  it('drafts it on a later read once the founder has cleared a place', async () => {
    const business = seeded.second;
    const [oldest] = await withBusiness(t.db, business, (scope) => readWaitingGrowthDrafts(scope, clock));
    await withBusiness(t.db, business, (scope) =>
      rejectGrowthDraft(scope, oldest!.id, 'Not needed', founder(business), clock),
    );
    expect(await read(business, treg(listing(many)), '2027-05-02')).toMatchObject({ kept: 1, drafted: 1 });
    expect((await fullRows(business)).filter((r) => r.state === 'new')).toHaveLength(0);
  });
});

describe('a review somebody already answered, or a complaint the seat closed', () => {
  const card = (business: Business, key: string) =>
    t.admin<{ resolved_at: Date | null; resolution: string | null }>(
      `select e.resolved_at, e.resolution from exceptions e join google_reviews g
         on g.business_id = e.business_id and g.id = e.google_review_id
        where e.business_id = $1 and g.review_key = $2`,
      [business.businessId, key],
    );
  const draftOf = (business: Business, key: string) =>
    t.admin<{ state: string }>(
      `select d.state from growth_drafts d join google_reviews g
         on g.business_id = d.business_id and g.growth_draft_id = d.id
        where d.business_id = $1 and g.review_key = $2`,
      [business.businessId, key],
    );

  it('retires its waiting draft and closes its seat card when Google shows it answered', async () => {
    const business = seeded.first;
    const fresh = [
      review('rv-ans-hi', 'FIVE', 'Ada Example', 'Lovely.'),
      review('rv-ans-lo', 'ONE', 'Bo Example', 'Poor.'),
    ];
    await read(business, treg(listing(fresh)), '2027-06-01');
    expect(await card(business, 'rv-ans-lo')).toMatchObject([{ resolved_at: null }]);
    const answered = fresh.map((r) => ({ ...r, reviewReply: { comment: 'Thanks' } }));
    await read(business, treg(listing(answered)), '2027-06-02');
    expect(await draftOf(business, 'rv-ans-hi')).toEqual([{ state: 'lapsed' }]);
    expect((await card(business, 'rv-ans-lo'))[0]!.resolved_at).not.toBeNull();
    const rows = await kept(business);
    expect(rows.filter((r) => String(r.review_key).startsWith('rv-ans-')).map((r) => r.state)).toEqual([
      'answered',
      'answered',
    ]);
  });

  it('starts the review’s ninety days when the seat closes its card, with the switch on or off', async () => {
    const business = seeded.second;
    await read(business, treg(listing([review('rv-seat', 'TWO', 'Cy Example', 'Slow.')])), '2027-06-03');
    const [row] = await kept(business).then((rows) => rows.filter((r) => r.review_key === 'rv-seat'));
    const [id] = await t.admin<{ id: string }>(
      "select id from google_reviews where business_id = $1 and review_key = 'rv-seat'",
      [business.businessId],
    );
    expect(row).toMatchObject({ state: 'with_seat' });
    await withBusiness(t.db, business, (scope) =>
      resolveException(scope, {
        key: `google_review:${id!.id}`,
        resolution: 'declined',
        by: founder(business),
        at: new Date('2027-06-04T09:00:00Z'),
      }),
    );
    await switchOn(business, false);
    expect(await read(business, treg(listing([])), '2027-06-05')).toEqual({ status: 'off' });
    expect((await kept(business)).find((r) => r.review_key === 'rv-seat')).toMatchObject({
      state: 'declined',
      closed_at: new Date('2027-06-04T09:00:00Z'),
    });
  });
});

describe('an edit and the weekly history', () => {
  it('refuses an edit that names another review, so a reply stays the answer to its own', async () => {
    const business = seeded.first;
    await read(
      business,
      treg(
        listing([
          review('rv-own', 'FIVE', 'Di Example', 'Lovely.'),
          review('rv-own-2', 'FIVE', 'Ed Example', 'Lovely.'),
        ]),
      ),
      '2027-07-01',
    );
    const drafts = await withBusiness(t.db, business, (scope) => readWaitingGrowthDrafts(scope, clock));
    const draft = drafts.find((d) => d.review?.reviewerName === 'Di Example')!;
    const other = drafts.find((d) => d.id !== draft.id)!;
    await expect(
      withBusiness(t.db, business, (scope) =>
        changeGrowthDraft(
          scope,
          draft.id,
          {
            kind: 'review_reply',
            fields: {
              reviewId: (other.fields as { reviewId: string }).reviewId,
              reply: 'Hi Di, thank you for the kind words.',
            },
          },
          founder(business),
          clock,
        ),
      ),
    ).rejects.toBeInstanceOf(GrowthDraftRefusedError);
  });

  it('keeps a reply’s verdict out of the weekly page and offer history', async () => {
    const business = seeded.first;
    const [draft] = await withBusiness(t.db, business, (scope) => readWaitingGrowthDrafts(scope, clock));
    await withBusiness(t.db, business, (scope) =>
      rejectGrowthDraft(scope, draft!.id, 'Not needed', founder(business), clock),
    );
    const read_ = await withBusiness(t.db, business, (scope) => readGrowth(scope, clock));
    expect(read_.verdicts.map((v) => v.draftId)).not.toContain(draft!.id);
  });
});

describe('a long list, and a refusal that goes on', () => {
  it('follows every page of the list', async () => {
    const business = seeded.first;
    const pages: Record<string, unknown> = {
      '': { reviews: [review('rv-p1', 'FIVE', 'Ed Example', 'Lovely.')], nextPageToken: 'page-2' },
      'page-2': { reviews: [review('rv-p2', 'FIVE', 'Flo Example', 'Lovely.')] },
    };
    const asked: string[] = [];
    const caller = tregFromEnv(
      { TREG_KEY: 'test-treg-key' },
      async (_input, init) => {
        const token = (JSON.parse(String(init?.body)) as { pageToken?: string }).pageToken ?? '';
        asked.push(token);
        return Response.json(pages[token], {
          headers: { 'x-treg-call-id': `c-${token}`, 'x-treg-cost-micro': '0' },
        });
      },
      () => clock,
    )!;
    expect(await read(business, caller, '2027-08-01')).toMatchObject({ status: 'read', kept: 2 });
    expect(asked).toEqual(['', 'page-2']);
    expect((await kept(business)).map((r) => r.review_key)).toEqual(
      expect.arrayContaining(['rv-p1', 'rv-p2']),
    );
  });

  it('tells a refusal once while it goes on, and again only after a read that worked', async () => {
    const business = seeded.second;
    const refusing = () =>
      treg(() =>
        Response.json(
          { detail: { error: 'not_authenticated', reason: 'needs_connection' } },
          { status: 401, headers: { 'x-treg-error': '1' } },
        ),
      );
    await switchOn(business);
    await read(business, refusing(), '2027-09-01');
    const told = await stops(business);
    expect(told).toHaveLength(1);
    await withBusiness(t.db, business, (scope) =>
      markTregStopsShown(
        scope,
        told.flatMap((s) => s.ids),
        founder(business),
        clock,
      ),
    );
    await read(business, refusing(), '2027-09-02');
    expect(await stops(business)).toEqual([]);
    await read(business, treg(listing([])), '2027-09-03');
    await read(business, refusing(), '2027-09-04');
    expect(await stops(business)).toHaveLength(1);
  });
  const pagedCaller = (
    respond: (token: string, call: number) => Response | Promise<Response>,
    asked: string[] = [],
  ) =>
    tregFromEnv(
      { TREG_KEY: 'test-treg-key' },
      async (_input, init) => {
        const token = (JSON.parse(String(init?.body)) as { pageToken?: string }).pageToken ?? '';
        asked.push(token);
        return respond(token, asked.length);
      },
      () => clock,
    )!;
  const page = (reviews: unknown[], next?: string) =>
    Response.json(
      { reviews, ...(next ? { nextPageToken: next } : {}) },
      { headers: { 'x-treg-call-id': `c-${Math.random()}`, 'x-treg-cost-micro': '0' } },
    );
  const incomplete = (business: Business) =>
    withBusiness(t.db, business, (scope) => readReviewsIncomplete(scope));

  it('records an incomplete read and tells the founder when the list runs past the page limit, until a read reaches the end', async () => {
    const business = seeded.first;
    const endless = pagedCaller((token) =>
      page([review(`rv-long-${token || 0}`, 'FIVE', 'Gus Example', 'Lovely.')], `t-${token}x`),
    );
    const report = await read(business, endless, '2027-10-01');
    expect(report).toMatchObject({ status: 'read', incomplete: true });
    expect(await incomplete(business)).toBe('2027-10-01');
    expect(await read(business, treg(listing([])), '2027-10-02')).toMatchObject({ incomplete: false });
    expect(await incomplete(business)).toBeNull();
  });

  it('asks for no further page once the founder has switched the replies off', async () => {
    const business = seeded.second;
    await switchOn(business);
    const asked: string[] = [];
    const caller = pagedCaller(async (token) => {
      await switchOn(business, false);
      return page([review(`rv-off-${token || 0}`, 'FIVE', 'Hal Example', 'Lovely.')], 'more');
    }, asked);
    expect(await read(business, caller, '2027-10-03')).toEqual({ status: 'off' });
    expect(asked).toEqual(['']);
    await switchOn(business);
  });

  it('tells a refusal that hits a later page once, not again each day, though the first page answered', async () => {
    const business = seeded.second;
    const refusedOnPageTwo = () =>
      pagedCaller((token) =>
        token
          ? Response.json(
              { detail: { error: 'not_authenticated', reason: 'needs_connection' } },
              { status: 401, headers: { 'x-treg-error': '1' } },
            )
          : page([review('rv-later', 'FIVE', 'Ivy Example', 'Lovely.')], 'page-2'),
      );
    await switchOn(business);
    await read(business, refusedOnPageTwo(), '2027-11-01');
    const told = await stops(business);
    expect(told).toHaveLength(1);
    await withBusiness(t.db, business, (scope) =>
      markTregStopsShown(
        scope,
        told.flatMap((s) => s.ids),
        founder(business),
        clock,
      ),
    );
    await read(business, refusedOnPageTwo(), '2027-11-02');
    await read(business, refusedOnPageTwo(), '2027-11-03');
    expect(await stops(business)).toEqual([]);
  });
});
