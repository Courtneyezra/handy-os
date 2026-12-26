import { projectEnquiry, recordFact } from '@handy-os/desk';
import { openConversation } from '@handy-os/desk/testing';
import { eq } from 'drizzle-orm';
/**
 * Who a job is put to: skills, area and availability decide it, nearest first, and nothing a
 * handyman said to an earlier offer comes into it.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { subcategoriesOf, systemActor } from '@handy-os/contracts';
import { openEnquiryJob } from '@handy-os/desk';
import { draftQuoteFromIntake, loadQuoteVersion, onSiteMinutes } from '@handy-os/quoting';
import { createFakeModel, createFakeRunner } from '@handy-os/quoting/testing';
import { partyActor, TREE_WORK_ACCREDITATION, TREE_WORK_SCOPE_KEY } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness, writeSetting, type BusinessScope } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { revokeRole } from '@handy-os/identity';
import {
  answerAbility,
  addDays,
  distanceMiles,
  loadJobBooking,
  recordImportedBooking,
  setStandingDay,
  setTypedDay,
} from '@handy-os/scheduling';
import { JobNotFoundError, jobNeeds, matchJob, rankCandidates, type MatchCandidate } from './matcher';
import { setContractorProfile } from './profiles';
import {
  addTestHandyman,
  addTestJob,
  milesNorth,
  TEST_CENTRE,
  type TestHandyman,
  type TestJob,
} from './testing';

let t: TestDatabase;
let seeded: SeededBusinesses;
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
});
afterAll(() => t.close());

/** Tuesday 6 October 2026, 10:00 in the UK. */
const NOW = new Date('2026-10-06T09:00:00Z');

let n = 0;
/** A skill no other test names, so each test matches only the handymen it made. */
const newSkill = () => `skill_${++n}`;

const inFirst = <T>(work: (scope: BusinessScope) => Promise<T>) => withBusiness(t.db, seeded.first, work);
const handyman = (h: Omit<TestHandyman, 'now'>) => addTestHandyman(t.db, seeded.first, { ...h, now: NOW });
const job = (j: Omit<TestJob, 'customerPartyId'>) =>
  addTestJob(t.db, seeded.first, { ...j, customerPartyId: seeded.first.parties.customer });
const match = (jobId: string, exclude: string[] = [], now: Date = NOW) =>
  inFirst((scope) => matchJob(scope, { jobId, exclude }, now));
const ids = async (jobId: string) => (await match(jobId)).map((c) => c.contractorPartyId);

it('matches an imported booking on its exact days beyond the normal horizon', async () => {
  const skill = newSkill();
  const original = await handyman({ skills: [skill] });
  const replacement = await handyman({ skills: [skill], accreditations: ['part_p'] });
  const jobId = await job({ skills: [skill], accreditations: ['part_p'], minutes: 600 });
  const days = ['2026-11-18', '2026-11-20'];
  const by = systemActor('test');
  await inFirst(async (scope) => {
    for (const dayOfWeek of [1, 2, 3, 4, 5])
      await setStandingDay(
        scope,
        { partyId: replacement, dayOfWeek, startTime: '09:00', endTime: '18:00', isActive: false, by },
        new Date(NOW.getTime() + 1),
      );
    for (const day of days)
      await setTypedDay(scope, { partyId: replacement, day, isAvailable: true, by }, NOW);
    expect(
      await recordImportedBooking(
        scope,
        {
          jobId,
          contractorPartyId: original,
          days,
          slot: 'full_day',
          minutes: 600,
          by,
        },
        NOW,
      ),
    ).toMatchObject({ created: true });
  });
  expect(await ids(jobId)).toEqual([]);
  const booking = (await inFirst((scope) => loadJobBooking(scope, jobId)))!;
  const candidates = await inFirst((scope) => matchJob(scope, { jobId, booking }, NOW));
  expect(candidates.map((candidate) => candidate.contractorPartyId)).toEqual([replacement]);
  await inFirst((scope) =>
    setTypedDay(
      scope,
      {
        partyId: replacement,
        day: days[1]!,
        isAvailable: false,
        by,
      },
      new Date(NOW.getTime() + 1),
    ),
  );
  expect(await inFirst((scope) => matchJob(scope, { jobId, booking }, NOW))).toEqual([]);
});

describe('skills', () => {
  it('offers a job only to a handyman with every skill and accreditation it names', async () => {
    const [tiling, plastering] = [newSkill(), newSkill()];
    const both = await handyman({ skills: [tiling, plastering] });
    await handyman({ skills: [tiling] });
    const certified = await handyman({ skills: [tiling, plastering], accreditations: ['part_p'] });

    expect((await ids(await job({ skills: [tiling, plastering] }))).sort()).toEqual([both, certified].sort());
    expect(await ids(await job({ skills: [tiling, plastering], accreditations: ['part_p'] }))).toEqual([
      certified,
    ]);
  });

  it('offers a job marked as tree work only to a handyman holding the tree surgery accreditation', async () => {
    const skill = newSkill();
    await handyman({ skills: [skill] });
    const tree = await handyman({ skills: [skill], accreditations: [TREE_WORK_ACCREDITATION] });

    expect(await ids(await job({ skills: [skill], scope: { [TREE_WORK_SCOPE_KEY]: true } }))).toEqual([tree]);
  });

  it('compares skills as written loosely: case and stray spaces do not hide a match', async () => {
    const skill = newSkill();
    const who = await handyman({ skills: [` ${skill.toUpperCase()} `] });
    expect(await ids(await job({ skills: [skill] }))).toEqual([who]);
  });

  it('offers a quoted job in a trade added later to a handyman holding the old Other tick, never one in an older trade', async () => {
    const oldOther = await handyman({ skills: ['other'] });
    const ticked = await handyman({ skills: ['windows'] });
    expect((await ids(await job({ skills: [], priced: 'windows' }))).sort()).toEqual(
      [oldOther, ticked].sort(),
    );
    expect(await ids(await job({ skills: [], priced: 'plumbing_minor' }))).not.toContain(oldOther);
  });

  it('keeps a trade a task names to the handyman who ticked it, the old Other tick not covering it', async () => {
    const oldOther = await handyman({ skills: ['other'] });
    const ticked = await handyman({ skills: ['windows'] });
    const named = await ids(await job({ skills: ['windows'], priced: 'windows' }));
    expect(named).toContain(ticked);
    expect(named).not.toContain(oldOther);
  });

  describe('answers to What I can do (HAO-869 part 4)', () => {
    const by = systemActor('test-fixture');
    const answer = (partyId: string, subcategory: string, value: 'yes' | 'no') =>
      inFirst((scope) =>
        answerAbility(scope, { partyId, subcategory, answer: value, by: 'handyman', actor: by }, NOW),
      );
    const tiling = { category: 'tiling', subcategories: ['tile_floors', 'tile_repairs'] } as const;

    it('offers a line to a handyman with a yes for each of its sub-categories, not one with a no or no answer', async () => {
      const yes = await handyman({ skills: ['tiling'] });
      const oneMissing = await handyman({ skills: ['tiling'] });
      const no = await handyman({ skills: ['tiling'] });
      for (const key of tiling.subcategories) await answer(yes, key, 'yes');
      await answer(oneMissing, 'tile_floors', 'yes');
      await answer(no, 'tile_floors', 'yes');
      await answer(no, 'tile_repairs', 'no');
      const found = await ids(
        await job({ skills: [], priced: { ...tiling, subcategories: [...tiling.subcategories] } }),
      );
      expect(found).toContain(yes);
      expect(found).not.toContain(oneMissing);
      expect(found).not.toContain(no);
    });

    it('needs a yes to every sub-category of the category for a line that names none', async () => {
      const some = await handyman({ skills: ['tiling'] });
      const all = await handyman({ skills: ['tiling'] });
      for (const entry of subcategoriesOf('tiling')) await answer(all, entry.key, 'yes');
      await answer(some, 'tile_floors', 'yes');
      const found = await ids(await job({ skills: [], priced: 'tiling' }));
      expect(found).toContain(all);
      expect(found).not.toContain(some);
    });

    it('matches a handyman who has answered nothing on his old ticks, and retires his Other tick once he answers', async () => {
      const unanswered = await handyman({ skills: ['tiling'] });
      const oldOther = await handyman({ skills: ['other'] });
      const answered = await handyman({ skills: ['other'] });
      await answer(answered, 'hang_pictures', 'yes');
      const found = await ids(await job({ skills: [], priced: 'windows' }));
      expect(found).toContain(oldOther);
      expect(found).not.toContain(answered);
      expect(await ids(await job({ skills: [], priced: 'tiling' }))).toContain(unanswered);
    });

    it('offers a hand-priced pruning line filed to hedges and shrubs to an accredited specialist who answered only that, and not when the line names no skill', async () => {
      const treeScope = { [TREE_WORK_SCOPE_KEY]: true };
      const specialist = await handyman({
        skills: ['garden_maintenance'],
        accreditations: [TREE_WORK_ACCREDITATION],
      });
      await answer(specialist, 'hedges_shrubs', 'yes');
      const filed = await job({
        skills: [],
        scope: treeScope,
        priced: { category: 'garden_maintenance', subcategories: ['hedges_shrubs'] },
      });
      const unfiled = await job({ skills: [], scope: treeScope, priced: 'garden_maintenance' });
      expect(await ids(filed)).toContain(specialist);
      expect(await ids(unfiled)).not.toContain(specialist);
    });

    it('reads the sub-categories a quoted job needs from its lines', async () => {
      const jobId = await job({
        skills: [],
        priced: { ...tiling, subcategories: [...tiling.subcategories] },
      });
      const needs = await inFirst((scope) => jobNeeds(scope, jobId));
      expect(needs.subcategories).toEqual(['tile_floors', 'tile_repairs']);
      expect(needs.subcategorySkills).toEqual(['tiling']);
    });
  });

  it('matches nobody to a job whose tasks name no skill', async () => {
    await handyman({ skills: [newSkill()] });
    expect(await match(await job({ skills: [] }))).toEqual([]);
  });

  it('reads what a job needs from its tasks and its property', async () => {
    const skill = newSkill();
    const jobId = await job({ skills: [skill], minutes: 90, location: milesNorth(2) });
    expect(await inFirst((scope) => jobNeeds(scope, jobId))).toEqual({
      customerTimeframe: null,
      skills: [skill],
      quoteSkills: [],
      accreditations: [],
      subcategories: [],
      subcategorySkills: [],
      minutes: 90,
      // Either-or booking: tasks leave no choice open, so the most it may come to is what it comes to.
      longestMinutes: 90,
      location: milesNorth(2),
      locationFromDistrict: false,
    });
    await expect(inFirst((scope) => jobNeeds(scope, seeded.second.jobId))).rejects.toThrow(JobNotFoundError);
  });
});

it('uses draft on-site time for matching without tasks', async () => {
  const by = systemActor('test-fixture');
  const who = await handyman({ skills: ['plumbing'] });
  await inFirst(async (scope) => {
    for (const dayOfWeek of [1, 2, 3, 4, 5])
      await setStandingDay(
        scope,
        {
          partyId: who,
          dayOfWeek,
          startTime: '09:00',
          endTime: '09:30',
          isActive: true,
          by,
        },
        new Date(NOW.getTime() + 1),
      );
  });
  const { jobId } = await inFirst((scope) =>
    openEnquiryJob(scope, {
      customerPartyId: seeded.first.parties.customer,
      by,
    }),
  );
  const { file, turn } = openConversation({
    personId: seeded.first.parties.customer,
    text: 'Repair tap at NG1 1AA',
  });
  for (const [key, value] of [
    ['job_type', 'Repair tap'],
    ['location', 'NG1 1AA'],
  ])
    recordFact(file, {
      key: key!,
      value: value!,
      source: { kind: 'thread', turnId: turn.id },
      by: 'scoping',
    });
  await inFirst((scope) => projectEnquiry(scope, { jobId, file, by, location: TEST_CENTRE }));
  const draft = await draftQuoteFromIntake(
    t.db,
    seeded.first,
    {
      jobId,
      intakeLines: [{ lineId: 'tap', title: 'Repair tap', category: 'plumbing_minor' }],
    },
    {
      llm: createFakeModel(),
      runner: createFakeRunner(async (call) => {
        await call('submit_build', { lines: [{ lineIndex: 0, time: { minutes: 60, confidence: 'high' } }] });
      }),
      retryDelayMs: 0,
    },
  );
  const view = await inFirst((scope) => loadQuoteVersion(scope, draft.versionId));
  const minutes = onSiteMinutes(view!.lines);
  expect(minutes).toBeGreaterThanOrEqual(60);
  expect((await inFirst((scope) => jobNeeds(scope, jobId))).minutes).toBe(minutes);
  expect(await ids(jobId)).not.toContain(who);
});

it.each([false, true])(
  'retains matching after a same-postcode door correction (reuse: %s)',
  async (reuse) => {
    const by = systemActor('test-fixture');
    const skill = newSkill();
    const who = await handyman({ skills: [skill], radiusMiles: 5 });
    const jobId = await job({ skills: [skill], priced: true });
    const { file, turn } = openConversation({
      personId: seeded.first.parties.customer,
      text: 'Repair at the confirmed service address',
    });
    const fact = (key: string, value: string) =>
      recordFact(file, {
        key,
        value,
        source: { kind: 'thread', turnId: turn.id },
        by: 'scoping',
      });
    const address = (line1: string, postcode = 'NG1 1AA') =>
      JSON.stringify({ line1, town: 'Nottingham', postcode });
    fact('job_type', 'Repair tap');
    fact('location', 'NG1 1AA');
    fact('service_address', address(`24 Fiction Lane ${skill}`));
    await inFirst((scope) => projectEnquiry(scope, { jobId, file, by, location: TEST_CENTRE }));
    const propertyId = () =>
      inFirst(async (scope) => {
        const [row] = await scope.tx
          .select({ id: schema.jobs.propertyId })
          .from(schema.jobs)
          .where(eq(schema.jobs.id, jobId));
        return row!.id;
      });
    const previousId = await propertyId();
    expect(await ids(jobId)).toEqual([who]);
    fact('service_address', address(`26 Fiction Lane ${skill}`));
    let reusedId: string | null = null;
    if (reuse) {
      const otherJobId = await job({ skills: [skill], location: null });
      await inFirst((scope) => projectEnquiry(scope, { jobId: otherJobId, file, by }));
      reusedId = await inFirst(async (scope) => {
        const [row] = await scope.tx
          .select({ id: schema.jobs.propertyId })
          .from(schema.jobs)
          .where(eq(schema.jobs.id, otherJobId));
        return row!.id;
      });
      expect((await inFirst((scope) => jobNeeds(scope, otherJobId))).location).toBeNull();
    }
    await inFirst((scope) => projectEnquiry(scope, { jobId, file, by }));
    expect(await propertyId()).not.toBe(previousId);
    if (reuse) expect(await propertyId()).toBe(reusedId);
    expect((await inFirst((scope) => jobNeeds(scope, jobId))).location).toEqual(TEST_CENTRE);
    expect(await ids(jobId)).toEqual([who]);
    fact('location', 'NG2 2AA');
    fact('service_address', address(`28 Fiction Lane ${skill}`, 'NG2 2AA'));
    await inFirst((scope) => projectEnquiry(scope, { jobId, file, by }));
    expect((await inFirst((scope) => jobNeeds(scope, jobId))).location).toBeNull();
    expect(await ids(jobId)).toEqual([]);
  },
);

describe('area', () => {
  it('offers a job inside his radius, or up to three miles past it, and not one further out', async () => {
    const skill = newSkill();
    const who = await handyman({ skills: [skill], radiusMiles: 5 });
    expect(await ids(await job({ skills: [skill], location: milesNorth(4.9) }))).toEqual([who]);
    expect(await ids(await job({ skills: [skill], location: milesNorth(7.9) }))).toEqual([who]);
    expect(await ids(await job({ skills: [skill], location: milesNorth(8.2) }))).toEqual([]);
  });

  it('asks a handyman past his radius only after everyone inside theirs, and says how far past it is', async () => {
    const skill = newSkill();
    // Nearer, but the job is two miles past his three-mile area; further, but inside his own.
    const stretched = await handyman({ skills: [skill], base: milesNorth(0), radiusMiles: 3 });
    const inside = await handyman({ skills: [skill], base: milesNorth(9), radiusMiles: 6 });
    const jobId = await job({ skills: [skill], location: milesNorth(5) });
    const ranked = await inFirst((scope) => matchJob(scope, { jobId }, NOW));
    expect(ranked.map((c) => c.contractorPartyId)).toEqual([inside, stretched]);
    expect(ranked[0]?.outsideRadiusMiles).toBeNull();
    expect(ranked[1]?.outsideRadiusMiles).toBeCloseTo(2, 1);
  });

  it('keeps to the radius exactly when the business sets no soft radius', async () => {
    const skill = newSkill();
    await handyman({ skills: [skill], radiusMiles: 5 });
    await inFirst((scope) =>
      writeSetting(scope, { key: 'matching.soft_radius_miles', value: 0, by: systemActor('test') }),
    );
    try {
      expect(await ids(await job({ skills: [skill], location: milesNorth(5.2) }))).toEqual([]);
    } finally {
      await inFirst((scope) =>
        writeSetting(scope, { key: 'matching.soft_radius_miles', value: 3, by: systemActor('test') }),
      );
    }
  });

  it('puts the nearest first, and offers nothing to a handyman nobody has placed on the map', async () => {
    const skill = newSkill();
    const far = await handyman({ skills: [skill], base: milesNorth(8), radiusMiles: 20 });
    await handyman({ skills: [skill], base: null, radiusMiles: 500 });
    const near = await handyman({ skills: [skill], base: milesNorth(1), radiusMiles: 20 });
    const candidates = await match(await job({ skills: [skill], location: TEST_CENTRE }));
    expect(candidates.map((c) => c.contractorPartyId)).toEqual([near, far]);
    expect(candidates[0]?.distanceMiles).toBeCloseTo(1, 1);
  });

  it('matches a job placed at its district centre, and marks the distance as from the district', async () => {
    const skill = newSkill();
    const who = await handyman({ skills: [skill], base: milesNorth(2), radiusMiles: 10 });
    // The full postcode was not in the directory, so the property holds its district's centre.
    const approximate = await job({ skills: [skill], location: TEST_CENTRE, locationSource: 'district' });
    expect((await inFirst((scope) => jobNeeds(scope, approximate))).locationFromDistrict).toBe(true);
    const [candidate] = await match(approximate);
    expect(candidate).toMatchObject({ contractorPartyId: who, distanceFromDistrict: true });
    expect(candidate?.distanceMiles).toBeCloseTo(2, 1);
    // A job at its own postcode's point carries no such mark.
    const [exact] = await match(await job({ skills: [skill], location: TEST_CENTRE }));
    expect(exact).toMatchObject({ contractorPartyId: who });
    expect(exact).not.toHaveProperty('distanceFromDistrict');
  });

  it('leaves an unplaced service location for Ben instead of guessing an area fit', async () => {
    const skill = newSkill();
    await handyman({ skills: [skill], base: milesNorth(40), radiusMiles: 1 });
    expect(await match(await job({ skills: [skill], location: null }))).toEqual([]);
  });

  it('measures in a straight line, in miles', () => {
    // Nottingham to Derby: about thirteen miles.
    const derby = { latitude: 52.9225, longitude: -1.4746 };
    expect(distanceMiles(TEST_CENTRE, derby)).toBeGreaterThan(12.5);
    expect(distanceMiles(TEST_CENTRE, derby)).toBeLessThan(14);
    expect(distanceMiles(TEST_CENTRE, TEST_CENTRE)).toBe(0);
  });
});

describe('availability, through the one resolver', () => {
  it('does not offer a job to a handyman whose diary is shut', async () => {
    const skill = newSkill();
    const free = await handyman({ skills: [skill] });
    await handyman({ skills: [skill], days: [] });
    const candidates = await match(await job({ skills: [skill] }));
    expect(candidates).toMatchObject([{ contractorPartyId: free, firstFreeDay: '2026-10-06' }]);
    // Thirty days from a Tuesday: twenty-two weekdays.
    expect(candidates[0]?.freeDays).toBe(22);
  });

  it('reads his typed days: a handyman away for the whole horizon is not offered the job', async () => {
    const skill = newSkill();
    const who = await handyman({ skills: [skill], days: [3] });
    const jobId = await job({ skills: [skill] });
    expect(await match(jobId)).toMatchObject([
      { contractorPartyId: who, firstFreeDay: '2026-10-07', freeDays: 5 },
    ]);

    await inFirst(async (scope) => {
      for (let week = 0; week < 5; week++)
        await setTypedDay(
          scope,
          { partyId: who, day: addDays('2026-10-07', week * 7), isAvailable: false, by: partyActor(who) },
          NOW,
        );
    });
    expect(await match(jobId)).toEqual([]);
  });

  it('a job longer than a half day needs a whole free day, and one of several days needs them all', async () => {
    const skill = newSkill();
    const mornings = await handyman({ skills: [skill], days: [] });
    await inFirst((scope) =>
      setStandingDay(scope, {
        partyId: mornings,
        dayOfWeek: 3,
        startTime: '09:00',
        endTime: '13:00',
        isActive: true,
        by: partyActor(mornings),
      }),
    );
    const oneDayAWeek = await handyman({ skills: [skill], days: [4] });
    const allWeek = await handyman({ skills: [skill] });
    const who = async (minutes: number) => (await ids(await job({ skills: [skill], minutes }))).sort();

    expect(await who(180)).toEqual([mornings, oneDayAWeek, allWeek].sort());
    expect(await who(300)).toEqual([oneDayAWeek, allWeek].sort());
    // Two days of work: one day a week cannot take it within the stretch a job may run over.
    expect(await who(900)).toEqual([allWeek]);
  });

  it('between two equally near, the one free sooner comes first', async () => {
    const skill = newSkill();
    const thursdays = await handyman({ skills: [skill], days: [4] });
    const wednesdays = await handyman({ skills: [skill], days: [3] });
    expect(await ids(await job({ skills: [skill] }))).toEqual([wednesdays, thursdays]);
  });

  it('does not offer work to somebody who no longer works with the business', async () => {
    const skill = newSkill();
    const who = await handyman({ skills: [skill] });
    const jobId = await job({ skills: [skill] });
    expect(await ids(jobId)).toEqual([who]);
    await inFirst((scope) =>
      revokeRole(scope, { partyId: who, role: 'contractor', by: partyActor(seeded.first.parties.owner) }),
    );
    expect(await ids(jobId)).toEqual([]);
  });
});

describe('a handyman who has opened no working days', () => {
  const chain = (jobId: string) =>
    inFirst((scope) => matchJob(scope, { jobId, includeAwaitingDays: true }, NOW));

  it('is left out for everyone but the offer chain, which is given him marked as waiting on his days', async () => {
    const skill = newSkill();
    const noDays = await handyman({ skills: [skill], days: [] });
    const jobId = await job({ skills: [skill] });
    // Nobody who suggests a date or a price from the matcher sees a handyman with no vouched day.
    expect(await ids(jobId)).toEqual([]);
    expect(await chain(jobId)).toEqual([
      expect.objectContaining({
        contractorPartyId: noDays,
        awaitingDays: true,
        firstFreeDay: '',
        freeDays: 0,
      }),
    ]);
  });

  it('comes after a handyman with a free day, however much nearer he is', async () => {
    const skill = newSkill();
    const nearNoDays = await handyman({ skills: [skill], days: [], base: milesNorth(1) });
    const farWithDays = await handyman({ skills: [skill], base: milesNorth(8) });
    const jobId = await job({ skills: [skill] });
    const found = await chain(jobId);
    expect(found.map((c) => c.contractorPartyId)).toEqual([farWithDays, nearNoDays]);
    expect(found.map((c) => !!c.awaitingDays)).toEqual([false, true]);
  });

  it('still has to pass every other test: skills, area, and working with the business', async () => {
    const skill = newSkill();
    await handyman({ skills: ['another_trade'], days: [] });
    await handyman({ skills: [skill], days: [], base: milesNorth(40) });
    await handyman({ skills: [skill], days: [], base: null });
    const left = await handyman({ skills: [skill], days: [] });
    await inFirst((scope) =>
      revokeRole(scope, { partyId: left, role: 'contractor', by: systemActor('test') }),
    );
    const jobId = await job({ skills: [skill] });
    expect(await chain(jobId)).toEqual([]);
  });

  it('is not a handyman who has opened days with none free for the job: he is skipped, as before', async () => {
    const skill = newSkill();
    const shortDays = await handyman({ skills: [skill], days: [] });
    // He works an hour each weekday: his days are open, and a five-hour job fits none of them.
    await inFirst(async (scope) => {
      for (const dayOfWeek of [1, 2, 3, 4, 5])
        await setStandingDay(
          scope,
          {
            partyId: shortDays,
            dayOfWeek,
            startTime: '09:00',
            endTime: '10:00',
            isActive: true,
            by: systemActor('test'),
          },
          NOW,
        );
    });
    const jobId = await job({ skills: [skill], minutes: 300 });
    expect(await chain(jobId)).toEqual([]);
    // The same handyman takes a job his hour can hold.
    const small = await job({ skills: [skill], minutes: 45 });
    expect((await chain(small)).map((c) => [c.contractorPartyId, !!c.awaitingDays])).toEqual([
      [shortDays, false],
    ]);
  });
});

describe('the order, and what is left out of it', () => {
  it('leaves out the handymen it is told the job has already been put to', async () => {
    const skill = newSkill();
    const near = await handyman({ skills: [skill], base: milesNorth(1) });
    const far = await handyman({ skills: [skill], base: milesNorth(3) });
    const jobId = await job({ skills: [skill] });
    expect((await match(jobId)).map((c) => c.contractorPartyId)).toEqual([near, far]);
    expect((await match(jobId, [near])).map((c) => c.contractorPartyId)).toEqual([far]);
  });

  it('is the same however the candidates arrive', () => {
    const candidate = (id: string, distance: number | null, firstFreeDay: string): MatchCandidate => ({
      contractorPartyId: id,
      skills: [],
      distanceMiles: distance,
      firstFreeDay,
      freeDays: 1,
    });
    const set = [
      candidate('d', null, '2026-10-06'),
      candidate('c', 2, '2026-10-08'),
      candidate('b', 2, '2026-10-07'),
      candidate('a', 5, '2026-10-06'),
      candidate('e', 2, '2026-10-07'),
    ];
    const order = (list: MatchCandidate[]) => rankCandidates(list).map((c) => c.contractorPartyId);
    expect(order(set)).toEqual(['b', 'e', 'c', 'a', 'd']);
    expect(order([...set].reverse())).toEqual(['b', 'e', 'c', 'a', 'd']);
  });

  it('matches only within the business: the same skill held in another business is nobody here', async () => {
    const skill = newSkill();
    await addTestHandyman(t.db, seeded.second, { skills: [skill], now: NOW });
    expect(await match(await job({ skills: [skill] }))).toEqual([]);
  });

  it('a changed profile is the one matched on', async () => {
    const [was, is] = [newSkill(), newSkill()];
    const who = await handyman({ skills: [was] });
    await inFirst((scope) =>
      setContractorProfile(scope, {
        partyId: who,
        skills: [is],
        base: TEST_CENTRE,
        radiusMiles: 10,
        by: partyActor(who),
      }),
    );
    expect(await ids(await job({ skills: [was] }))).toEqual([]);
    expect(await ids(await job({ skills: [is] }))).toEqual([who]);
    await expect(
      inFirst((scope) =>
        setContractorProfile(scope, { partyId: who, skills: [is], radiusMiles: 0, by: partyActor(who) }),
      ),
    ).rejects.toThrow(/radiusMiles/);
  });

  it('carries his rating, 1 to 5, to the candidate, and refuses one outside it (PRD 15)', async () => {
    const skill = newSkill();
    const who = await handyman({ skills: [skill], rating: 4.5 });
    expect((await match(await job({ skills: [skill] })))[0]).toMatchObject({
      contractorPartyId: who,
      rating: 4.5,
      daysSinceLastJob: null,
    });
    await expect(
      inFirst((scope) =>
        setContractorProfile(scope, {
          partyId: who,
          skills: [skill],
          radiusMiles: 10,
          rating: 6,
          by: partyActor(who),
        }),
      ),
    ).rejects.toThrow(/rating/);
  });
});

describe('timeframe matching', () => {
  it('prefers urgent and by-date availability without excluding later handymen', async () => {
    const skill = newSkill();
    const near = await handyman({ skills: [skill], base: milesNorth(1), days: [3] });
    const soon = await handyman({ skills: [skill], base: milesNorth(3), days: [2] });
    const jobId = await job({ skills: [skill] });
    expect(await ids(jobId)).toEqual([near, soon]);
    const change = async (urgency: 'urgent' | 'by_date' | 'flexible', byDate: string | null) =>
      inFirst(async (scope) => {
        await scope.tx
          .update(schema.jobs)
          .set({ customerTimeframe: { urgency, byDate, label: 'invented timing' } })
          .where(eq(schema.jobs.id, jobId));
        await appendEvent(scope, {
          type: 'job.customer_timeframe_recorded',
          actor: systemActor('test'),
          subjectId: jobId,
          payload: {},
          idempotencyKey: `test:timeframe:${jobId}:${urgency}:${byDate}`,
        });
      });
    await change('urgent', null);
    expect(await ids(jobId)).toEqual([soon, near]);
    await change('by_date', '2026-10-06');
    expect(await ids(jobId)).toEqual([soon, near]);
    await change('by_date', '2026-10-05');
    expect(await ids(jobId)).toEqual([near, soon]);
    await change('flexible', null);
    expect(await ids(jobId)).toEqual([near, soon]);
  });
});
