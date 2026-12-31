/**
 * The knowledge base's store: a new entry is a draft no agent reads; approving it puts its words in
 * front of the agents; an edit to an approved entry is a new draft beside the approved words, which
 * the agents keep until the draft is approved; a seeded draft is approved only once its facts are
 * checked; who signs is the topic's; a retired entry reaches no agent; each business reads its own;
 * and the repository's seed loads once.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { KNOWLEDGE_BASE_SEED, systemActor, type KbSigner } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness, writeSetting } from '@handy-os/db';
import { and, eq } from 'drizzle-orm';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import {
  approveKnowledgeEntry,
  approvedKnowledge,
  createKnowledgeEntry,
  knowledgeGapTopic,
  recordKnowledgeGap,
  KNOWLEDGE_GAP_SOURCE,
  editKnowledgeEntry,
  keyFor,
  KnowledgeBaseRefusedError,
  listKnowledgeBase,
  loadKnowledgeBaseSeed,
  knowledgeTokenValues,
  markKnowledgeFactChecked,
  retireKnowledgeEntry,
} from './knowledge-base';

const BEN = systemActor('ben_test');
const anyone = () => true;
const adminOnly = (signs: KbSigner) => signs === 'any_admin';

let t: TestDatabase;
let seeded: SeededBusinesses;

beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
});
afterAll(() => t.close());

const inFirst = <T>(fn: Parameters<typeof withBusiness<T>>[2]) => withBusiness(t.db, seeded.first, fn);

const refusal = (promise: Promise<unknown>) =>
  promise.then(
    () => null,
    (error: unknown) => (error instanceof KnowledgeBaseRefusedError ? error.code : String(error)),
  );

const NEW_YEAR_ENTRY =
  "Yes, we've got an offer on at the moment. New Year fix list: Book a job over £100 and pick one small job on us, done on the same visit. Start the year with the draughts, drips and damp sorted. It runs until 11:59 pm on Sunday 31 January, and it's one small job of up to 45 minutes from our small-jobs list, once per booking, on a booking of £100 or more.";

describe('the knowledge base store', () => {
  it('keeps a draft from the agents until it is approved, then hands them its words', async () => {
    const entry = await inFirst((scope) =>
      createKnowledgeEntry(
        scope,
        {
          topic: 'hours',
          question: 'Do you work Saturdays?',
          words: 'We work Saturday mornings by arrangement.',
        },
        BEN,
      ),
    );
    expect(entry).toMatchObject({ key: 'do_you_work_saturdays', status: 'draft', approved: null });
    expect(entry.draft).toMatchObject({ version: 1, status: 'draft' });
    expect((await inFirst(approvedKnowledge)).map((e) => e.key)).not.toContain(entry.key);

    const approved = await inFirst((scope) =>
      approveKnowledgeEntry(scope, entry.id, entry.draft!, BEN, anyone),
    );
    expect(approved).toMatchObject({ status: 'approved', draft: null });
    expect(approved.approved).toMatchObject({ version: 1, approvedBy: BEN });
    expect(await inFirst(approvedKnowledge)).toContainEqual({
      versionId: approved.approved!.versionId,
      key: entry.key,
      topic: 'hours',
      question: 'Do you work Saturdays?',
      words: 'We work Saturday mornings by arrangement.',
    });
  });

  it("puts a customer's unanswered question on the knowledge-gaps list once, keyed on its topic (ruling 277; the founder, 26 Nov 2026)", async () => {
    const question = 'Are your handymen qualified?';
    await inFirst((scope) => recordKnowledgeGap(scope, { question: 'are your guys fully qualified??' }, BEN));
    expect(
      await inFirst((scope) =>
        recordKnowledgeGap(scope, { question: 'Are they CERTIFIED or just blokes?' }, BEN),
      ),
    ).toEqual({ added: false });
    const gaps = (await inFirst(listKnowledgeBase)).filter((e) => e.question === question);
    expect(gaps).toHaveLength(1);
    expect(gaps[0]).toMatchObject({ status: 'draft', approved: null });
    expect((await inFirst(approvedKnowledge)).map((e) => e.question)).not.toContain(question);
  });

  it.each(['DE23 8QL', 'getting new vinyl put in', 'the panel should arrive Thursday'])(
    "never keys a gap on a postcode or the job's details: %s",
    async (words) => {
      const before = (await inFirst(listKnowledgeBase)).length;
      expect(
        await inFirst((scope) => recordKnowledgeGap(scope, { question: words, note: words }, BEN)),
      ).toEqual({ added: false });
      expect(await inFirst(listKnowledgeBase)).toHaveLength(before);
    },
  );

  // K4 of the desk rulebook (HAO-952 part 6): a business question the agent flagged goes on the list
  // even when no topic names it, in the agent's own note of it.
  it('drafts a flagged business question that names no topic, once, and never one with a postcode in it', async () => {
    const note = 'Asked whether we bring dust sheets';
    expect(
      await inFirst((scope) =>
        recordKnowledgeGap(scope, { question: 'dust sheets?', note, asked: true }, BEN),
      ),
    ).toEqual({
      added: true,
    });
    expect(
      await inFirst((scope) =>
        recordKnowledgeGap(scope, { question: 'dust sheets??', note, asked: true }, BEN),
      ),
    ).toEqual({
      added: false,
    });
    expect(
      await inFirst((scope) =>
        recordKnowledgeGap(
          scope,
          { question: 'x', note: 'Asked about the job at DE23 8QL', asked: true },
          BEN,
        ),
      ),
    ).toEqual({
      added: false,
    });
    const draft = (await inFirst(listKnowledgeBase)).filter((e) => e.question === note);
    expect(draft).toHaveLength(1);
    expect(draft[0]).toMatchObject({ topic: 'other', status: 'draft', approved: null });
  });

  it("reads the topic from the agent's note when the customer's words carry none", () => {
    expect(
      knowledgeGapTopic({ question: 'and Derby?', note: 'customer asks whether we cover Derby' }),
    ).toEqual({
      topic: 'coverage',
      question: 'Which areas do you cover?',
    });
    expect(knowledgeGapTopic({ question: 'do you cover Derby?' })).toEqual({
      topic: 'coverage',
      question: 'Which areas do you cover?',
    });
    expect(knowledgeGapTopic({ question: 'ok', note: 'asked about our guarantee on work' })).toMatchObject({
      topic: 'guarantee',
    });
  });

  it('keeps the approved words in front of the agents while an edit waits as a new draft', async () => {
    const entry = await inFirst(async (scope) => {
      const made = await createKnowledgeEntry(
        scope,
        {
          topic: 'materials',
          question: 'Do you take old parts away?',
          words: 'We take the old parts away with us.',
        },
        BEN,
      );
      return approveKnowledgeEntry(scope, made.id, made.draft!, BEN, anyone);
    });
    const edited = await inFirst((scope) =>
      editKnowledgeEntry(scope, entry.id, { words: 'We take the old parts away at no charge.' }, BEN),
    );
    expect(edited.status).toBe('approved');
    expect(edited.approved?.words).toBe('We take the old parts away with us.');
    expect(edited.draft).toMatchObject({ version: 2, words: 'We take the old parts away at no charge.' });
    const said = (await inFirst(approvedKnowledge)).find((e) => e.key === entry.key);
    expect(said?.words).toBe('We take the old parts away with us.');

    // A second edit rewrites the waiting draft rather than stacking another.
    const again = await inFirst((scope) =>
      editKnowledgeEntry(scope, entry.id, { words: 'We take the old parts away for free.' }, BEN),
    );
    expect(again.draft).toMatchObject({ version: 2, words: 'We take the old parts away for free.' });
    expect(again.history).toHaveLength(2);

    // The page showed the draft before it was rewritten: approving that version id is refused.
    expect(
      await refusal(inFirst((scope) => approveKnowledgeEntry(scope, entry.id, edited.draft!, BEN, anyone))),
    ).toBe('stale_draft');

    const reapproved = await inFirst((scope) =>
      approveKnowledgeEntry(scope, entry.id, again.draft!, BEN, anyone),
    );
    expect(reapproved.approved).toMatchObject({ version: 2, words: 'We take the old parts away for free.' });
    expect(reapproved.history.map((v) => [v.version, v.status])).toEqual([
      [2, 'approved'],
      [1, 'superseded'],
    ]);
    const now = (await inFirst(approvedKnowledge)).find((e) => e.key === entry.key);
    expect(now?.words).toBe('We take the old parts away for free.');
  });

  it('publishes the question and words together only after approval', async () => {
    const entry = await inFirst(async (scope) => {
      const made = await createKnowledgeEntry(
        scope,
        {
          topic: 'coverage',
          question: 'Do you cover Beeston?',
          words: 'Yes.',
        },
        BEN,
      );
      return approveKnowledgeEntry(scope, made.id, made.draft!, BEN, anyone);
    });
    const edited = await inFirst((scope) =>
      editKnowledgeEntry(scope, entry.id, { question: 'Do you cover London?' }, BEN),
    );
    expect(edited.draft).toMatchObject({ question: 'Do you cover London?', words: 'Yes.' });
    expect((await inFirst(approvedKnowledge)).find((e) => e.key === entry.key)).toMatchObject({
      question: 'Do you cover Beeston?',
      words: 'Yes.',
    });
    const revised = await inFirst((scope) => editKnowledgeEntry(scope, entry.id, { words: 'No.' }, BEN));
    expect(revised.draft).toMatchObject({ question: 'Do you cover London?', words: 'No.' });
    const approved = await inFirst((scope) =>
      approveKnowledgeEntry(scope, entry.id, revised.draft!, BEN, anyone),
    );
    expect(approved.history.find((v) => v.status === 'superseded')).toMatchObject({
      question: 'Do you cover Beeston?',
      words: 'Yes.',
    });
    expect((await inFirst(approvedKnowledge)).find((e) => e.key === entry.key)).toMatchObject({
      question: 'Do you cover London?',
      words: 'No.',
    });
  });

  it('lets only the topic’s signer approve: a reserved topic is Ben’s', async () => {
    const entry = await inFirst((scope) =>
      createKnowledgeEntry(
        scope,
        {
          topic: 'insurance',
          question: 'What is your insurance excess?',
          words: 'There is no excess for you to pay.',
        },
        BEN,
      ),
    );
    expect(
      await refusal(inFirst((scope) => approveKnowledgeEntry(scope, entry.id, entry.draft!, BEN, adminOnly))),
    ).toBe('not_signer');
    const ordinary = await inFirst((scope) =>
      createKnowledgeEntry(
        scope,
        { topic: 'coverage', question: 'Do you cover Ilkeston?', words: 'Yes.' },
        BEN,
      ),
    );
    await inFirst((scope) => approveKnowledgeEntry(scope, ordinary.id, ordinary.draft!, BEN, adminOnly));
    // Once approved, the topic (and so who signs) is fixed.
    expect(
      await refusal(inFirst((scope) => editKnowledgeEntry(scope, ordinary.id, { topic: 'payment' }, BEN))),
    ).toBe('topic_fixed');
  });

  it('refuses to approve a seeded draft until its facts are checked', async () => {
    const entry = await inFirst((scope) =>
      createKnowledgeEntry(
        scope,
        {
          topic: 'guarantee',
          question: 'How long is the guarantee?',
          words: 'Twelve months.',
          factCheck: 'needed',
          source: 'the website',
        },
        BEN,
      ),
    );
    expect(
      await refusal(inFirst((scope) => approveKnowledgeEntry(scope, entry.id, entry.draft!, BEN, anyone))),
    ).toBe('needs_fact_check');
    const checked = await inFirst((scope) => markKnowledgeFactChecked(scope, entry.id, BEN));
    expect(checked.factCheck).toBe('checked');
    const approved = await inFirst((scope) =>
      approveKnowledgeEntry(scope, entry.id, entry.draft!, BEN, anyone),
    );
    expect(approved.status).toBe('approved');
    expect(await refusal(inFirst((scope) => markKnowledgeFactChecked(scope, entry.id, BEN)))).toBe(
      'not_for_fact_check',
    );
  });

  it('takes a retired entry away from the agents', async () => {
    const entry = await inFirst(async (scope) => {
      const made = await createKnowledgeEntry(
        scope,
        {
          topic: 'coverage',
          question: 'Do you cover Long Eaton?',
          words: 'Yes, we cover Long Eaton.',
        },
        BEN,
      );
      return approveKnowledgeEntry(scope, made.id, made.draft!, BEN, anyone);
    });
    const retired = await inFirst((scope) => retireKnowledgeEntry(scope, entry.id, BEN));
    expect(retired.status).toBe('retired');
    expect((await inFirst(approvedKnowledge)).map((e) => e.key)).not.toContain(entry.key);
    expect(await refusal(inFirst((scope) => retireKnowledgeEntry(scope, entry.id, BEN)))).toBe(
      'already_retired',
    );
  });

  it('writes an event for each row it changes, carrying no words', async () => {
    const entry = await inFirst((scope) =>
      createKnowledgeEntry(
        scope,
        {
          topic: 'other',
          question: 'Do you wear shoe covers?',
          words: 'We always wear shoe covers.',
        },
        BEN,
      ),
    );
    const events = await inFirst((scope) =>
      scope.tx
        .select({ type: schema.events.type, payload: schema.events.payload })
        .from(schema.events)
        .where(and(eq(schema.events.businessId, scope.businessId), eq(schema.events.subjectId, entry.id))),
    );
    expect(events.map((e) => e.type)).toEqual(['knowledge_base_entry.created']);
    expect(JSON.stringify(events)).not.toMatch(/shoe/i);
  });

  it('refuses a key already in use, and keeps each business to its own entries', async () => {
    expect(
      await refusal(
        inFirst((scope) =>
          createKnowledgeEntry(
            scope,
            { key: 'insurance', topic: 'insurance', question: 'Q?', words: 'A.' },
            BEN,
          ),
        ),
      ),
    ).toBe('key_taken');
    const second = await withBusiness(t.db, seeded.second, listKnowledgeBase);
    expect(second.map((e) => e.question)).not.toContain('Do you work Saturdays?');
  });

  it('loads the repository seed once: drafts need fact checking and signed entries are approved', async () => {
    // The dev seed already wrote the repository seed: loading it over the seeded business adds nothing.
    expect(await inFirst((scope) => loadKnowledgeBaseSeed(scope, KNOWLEDGE_BASE_SEED))).toEqual({ added: 0 });
    const rows = await withBusiness(t.db, seeded.second, listKnowledgeBase);
    const fromSeed = rows.filter((r) => KNOWLEDGE_BASE_SEED.entries.some((e) => e.key === r.key));
    expect(fromSeed).toHaveLength(KNOWLEDGE_BASE_SEED.entries.length);
    for (const row of fromSeed) {
      const item = KNOWLEDGE_BASE_SEED.entries.find((e) => e.key === row.key)!;
      expect(row.status).toBe(item.approvedBy ? 'approved' : 'draft');
      if (!item.approvedBy) expect(row.factCheck).toBe('needed');
    }
    expect(KNOWLEDGE_BASE_SEED.entries.filter((e) => e.approvedBy).map((e) => e.key)).toEqual([
      'working_hours',
      'payment',
      'materials',
    ]);

    // A new key in the seed is added once, as a draft needing a check; a second load adds nothing.
    const grown = {
      ...KNOWLEDGE_BASE_SEED,
      entries: [
        ...KNOWLEDGE_BASE_SEED.entries,
        {
          key: 'parking',
          topic: 'other' as const,
          question: 'Do you need parking?',
          words: 'We need somewhere to park near the house.',
          source: 'test',
          factCheck: 'needed' as const,
        },
      ],
    };
    expect(await inFirst((scope) => loadKnowledgeBaseSeed(scope, grown))).toEqual({ added: 1 });
    expect(await inFirst((scope) => loadKnowledgeBaseSeed(scope, grown))).toEqual({ added: 0 });
    const parking = (await inFirst(listKnowledgeBase)).find((e) => e.key === 'parking');
    expect(parking).toMatchObject({ status: 'draft', factCheck: 'needed', source: 'test' });
  });

  // The Fixed-price guarantee was dropped (Dec 2026): a store seeded before that holds the seeded draft,
  // and a store where Ben approved it holds it approved. Both are retired on load and stay retired.
  describe.each([
    ['a seeded draft', false],
    ['an approved entry', true],
  ])('a held fixed_price_cover entry that is %s', (_, approved) => {
    it('is retired when the seed loads, and left retired by a second load', async () => {
      const run = <T>(fn: Parameters<typeof withBusiness<T>>[2]) =>
        withBusiness(t.db, approved ? seeded.first : seeded.second, fn);
      const entry = await run((scope) =>
        createKnowledgeEntry(
          scope,
          {
            key: 'fixed_price_cover',
            topic: 'other',
            question: 'What is the Fixed-price guarantee line?',
            words: 'Your quote carries a Fixed-price guarantee line on top of the standard price.',
            source: 'test',
            factCheck: 'needed',
          },
          BEN,
        ),
      );
      if (approved) {
        await run((scope) => markKnowledgeFactChecked(scope, entry.id, BEN));
        await run((scope) => approveKnowledgeEntry(scope, entry.id, entry.draft!, BEN, anyone));
        expect((await run(approvedKnowledge)).map((e) => e.key)).toContain('fixed_price_cover');
      }
      await run((scope) => loadKnowledgeBaseSeed(scope, KNOWLEDGE_BASE_SEED));
      expect((await run(listKnowledgeBase)).find((e) => e.id === entry.id)?.status).toBe('retired');
      expect((await run(approvedKnowledge)).map((e) => e.key)).not.toContain('fixed_price_cover');
      await run((scope) => loadKnowledgeBaseSeed(scope, KNOWLEDGE_BASE_SEED));
      expect((await run(listKnowledgeBase)).find((e) => e.id === entry.id)?.status).toBe('retired');
    });
  });

  it('fact-checks and approves the captain-signed payment answer through the seed loader', async () => {
    const payment = KNOWLEDGE_BASE_SEED.entries.find((e) => e.key === 'payment')!;
    const key = 'verified_payment_test';
    await inFirst((scope) =>
      loadKnowledgeBaseSeed(scope, {
        ...KNOWLEDGE_BASE_SEED,
        entries: [{ ...payment, key }],
      }),
    );
    const entry = (await inFirst(listKnowledgeBase)).find((e) => e.key === key)!;
    expect(entry).toMatchObject({ status: 'approved', factCheck: 'checked', draft: null });
    expect(await inFirst(approvedKnowledge)).toContainEqual(
      expect.objectContaining({ key, words: payment.words }),
    );
    const events = await inFirst((scope) =>
      scope.tx
        .select()
        .from(schema.events)
        .where(and(eq(schema.events.businessId, scope.businessId), eq(schema.events.subjectId, entry.id))),
    );
    expect(events.map((e) => e.type)).toContain('knowledge_base_entry.fact_checked');
  });

  it.each([false, true])('upgrades only an untouched payment seed (staff edit: %s)', async (edited) => {
    const businessId = randomUUID();
    const run = <T>(fn: Parameters<typeof withBusiness<T>>[2]) => withBusiness(t.db, { businessId }, fn);
    await run(async (scope) => {
      const slug = `payment-upgrade-${edited}`;
      await scope.tx
        .insert(schema.businesses)
        .values({ id: businessId, slug, tradingName: 'Invented upgrade test', isTest: true });
      await appendEvent(scope, {
        type: 'business.created',
        subjectId: businessId,
        actor: BEN,
        payload: { slug },
        idempotencyKey: `business.created:${businessId}`,
      });
    });
    const old = {
      key: 'payment',
      topic: 'payment' as const,
      question: 'How and when do I pay?',
      words:
        "You pay a deposit by card to book your day when you accept your quote, and the balance once the job's done. The deposit covers the materials and part of the labour, and the exact figure is on your quote.",
      source:
        "The quote page's book-and-pay (packages/money, packages/domain deposit.ts: the materials plus a share of the labour) and ruling 246 (the balance link).",
      factCheck: 'needed' as const,
      factCheckNote:
        'The website says the deposit is 30% of the quoted total; the quote page works it out as the materials plus a share of the labour.',
    };
    await run((scope) => loadKnowledgeBaseSeed(scope, { version: 1, note: 'test', entries: [old] }));
    const original = (await run(listKnowledgeBase))[0]!;
    if (edited)
      await run((scope) => editKnowledgeEntry(scope, original.id, { words: 'Staff payment wording.' }, BEN));
    const seed = {
      ...KNOWLEDGE_BASE_SEED,
      entries: KNOWLEDGE_BASE_SEED.entries.filter((entry) => entry.key === 'payment'),
    };
    await run((scope) => loadKnowledgeBaseSeed(scope, seed));
    const once = await run(listKnowledgeBase);
    await run((scope) => loadKnowledgeBaseSeed(scope, seed));
    expect(await run(listKnowledgeBase)).toEqual(once);
    const payment = once.find((entry) => entry.key === 'payment')!;
    if (edited) {
      expect(payment.draft?.words).toBe('Staff payment wording.');
      expect(payment.factCheck).toBe('needed');
      expect(once).toHaveLength(2);
      expect(once.find((entry) => entry.id !== payment.id)).toMatchObject({
        status: 'draft',
        source: KNOWLEDGE_GAP_SOURCE,
      });
      expect(await run(approvedKnowledge)).toEqual([]);
    } else {
      expect(payment).toMatchObject({ status: 'approved', factCheck: 'checked', draft: null });
      expect(await run(approvedKnowledge)).toContainEqual(
        expect.objectContaining({ key: 'payment', words: seed.entries[0]!.words }),
      );
      const events = await run((scope) =>
        scope.tx.select().from(schema.events).where(eq(schema.events.subjectId, payment.id)),
      );
      expect(events.map((event) => event.type)).toContain('knowledge_base_entry.fact_checked');
      const retired = await run((scope) => retireKnowledgeEntry(scope, payment.id, BEN));
      await run((scope) => loadKnowledgeBaseSeed(scope, seed));
      const afterRetirement = await run(listKnowledgeBase);
      expect(afterRetirement.find((entry) => entry.id === payment.id)).toEqual(retired);
      expect(afterRetirement).toHaveLength(2);
      expect(afterRetirement.find((entry) => entry.id !== payment.id)).toMatchObject({
        status: 'draft',
        source: KNOWLEDGE_GAP_SOURCE,
      });
      expect(await run(approvedKnowledge)).toEqual([]);
      await run((scope) => loadKnowledgeBaseSeed(scope, seed));
      expect(await run(listKnowledgeBase)).toEqual(afterRetirement);
    }
  });

  it('says the live offer through its seeded entry once Ben approves it, and nothing when no offer is live', async () => {
    const inSecond = <T>(fn: Parameters<typeof withBusiness<T>>[2]) => withBusiness(t.db, seeded.second, fn);
    const seededEntry = (await inSecond(listKnowledgeBase)).find((e) => e.key === 'current_offer_on')!;
    expect(seededEntry).toMatchObject({
      topic: 'pricing',
      question: 'Is there an offer on?',
      status: 'draft',
    });
    const live = new Date('2026-12-10T10:00:00Z');
    // A draft is no agent's: nothing is said until Ben approves it.
    expect((await inSecond((scope) => approvedKnowledge(scope, live))).map((e) => e.key)).not.toContain(
      'current_offer_on',
    );
    await inSecond((scope) => markKnowledgeFactChecked(scope, seededEntry.id, BEN));
    await inSecond((scope) => approveKnowledgeEntry(scope, seededEntry.id, seededEntry.draft!, BEN, anyone));
    const said = (await inSecond((scope) => approvedKnowledge(scope, live))).find(
      (e) => e.key === 'current_offer_on',
    );
    expect(said?.words).toBe(
      "Yes, we've got an offer on at the moment. Christmas offer: Book a job over £100 and get one small job on us, done on the same visit. It runs until 11:59 pm on Sunday 20 December, and it's one small job of up to 45 minutes from our small-jobs list, once per booking, on a booking of £100 or more.",
    );
    for (const closed of ['2026-11-30T10:00:00Z', '2026-12-21T10:00:00Z'])
      expect(
        (await inSecond((scope) => approvedKnowledge(scope, new Date(closed)))).map((e) => e.key),
      ).not.toContain('current_offer_on');
    expect(
      (await inSecond((scope) => knowledgeTokenValues(scope, new Date('2026-12-21T10:00:00Z'))))
        .current_offer,
    ).toBeNull();
    // HAO-1707: the same approved entry says the New Year offer from 28 December, from the default calendar.
    const january = (
      await inSecond((scope) => approvedKnowledge(scope, new Date('2027-01-10T10:00:00Z')))
    ).find((e) => e.key === 'current_offer_on');
    expect(january?.words).toBe(NEW_YEAR_ENTRY);
    expect(
      (await inSecond((scope) => approvedKnowledge(scope, new Date('2027-02-01T00:00:00Z')))).map(
        (e) => e.key,
      ),
    ).not.toContain('current_offer_on');
  });

  it('fills an entry’s tokens from the current values, and keeps it from the agents while one has none', async () => {
    const at = new Date('2026-10-25T10:00:00Z');
    const values = await inFirst((scope) => knowledgeTokenValues(scope, at));
    expect(values).toMatchObject({
      office_hours: 'Monday to Friday, 8am to 6pm',
      reschedule_terms:
        "free up to 24 hours before your booked day; inside 24 hours there's a £15 reschedule fee",
      reissue_uplift: '5%',
      insurance_cover: null,
    });
    const insured = await inFirst(async (scope) => {
      const made = await createKnowledgeEntry(
        scope,
        { topic: 'insurance', question: 'Who insures you?', words: 'We are covered: {insurance_cover}.' },
        BEN,
      );
      return approveKnowledgeEntry(scope, made.id, made.draft!, BEN, anyone);
    });
    expect(insured.tokens).toEqual({ insurance_cover: null });
    expect((await inFirst((scope) => approvedKnowledge(scope, at))).map((e) => e.key)).not.toContain(
      insured.key,
    );
    await inFirst(async (scope) => {
      await writeSetting(scope, {
        key: 'insurance.policy',
        value: {
          insurer: 'AXA',
          validFrom: '2026-01-01',
          validUntil: '2026-12-31',
          limits: ['£2M public liability'],
        },
        by: BEN,
      });
    });
    const said = (await inFirst((scope) => approvedKnowledge(scope, at))).find((e) => e.key === insured.key);
    expect(said?.words).toBe('We are covered: £2M public liability, underwritten by AXA.');
    // A lapsed policy is claimed by no one.
    const later = new Date('2027-02-01T10:00:00Z');
    expect((await inFirst((scope) => approvedKnowledge(scope, later))).map((e) => e.key)).not.toContain(
      insured.key,
    );
    expect(
      await refusal(
        inFirst((scope) =>
          createKnowledgeEntry(scope, { topic: 'other', question: 'Fee?', words: 'It is {made_up}.' }, BEN),
        ),
      ),
    ).toBe('unknown_token');
  });

  it('makes a key from the question', () => {
    expect(keyFor('Are you insured?')).toBe('are_you_insured');
    expect(keyFor('24 hour call-out?')).toBe('kb_24_hour_call_out');
  });
});
