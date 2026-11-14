// @vitest-environment node
/**
 * Allocation walkthrough: who a job is offered to, and in what order, for a small invented team.
 *
 * Each scenario builds handymen and jobs through the same helpers the other matcher tests use, runs
 * the order the offer chain actually uses (`routedDayMatch`), checks it, and prints the order with the
 * reasons the system keeps on each offer. Run it on its own to read the printout:
 *
 *   pnpm exec vitest run packages/orchestration/src/allocation-walkthrough.test.ts
 *
 * Every person, place and job here is invented. Each scenario uses a skill of its own, so the
 * handymen of one scenario never qualify for another's job.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness, writeSetting, type BusinessScope } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { routedDayMatch } from './day';
import type { MatchCandidate } from './matcher';
import { addTestHandyman, addTestJob, milesNorth, type TestHandyman, type TestJob } from './testing';

let t: TestDatabase;
let seeded: SeededBusinesses;
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
});
afterAll(() => t.close());

/** Tuesday 6 October 2026, 10:00 in the UK. */
const NOW = new Date('2026-10-06T09:00:00Z');
const FIXTURE = systemActor('test');

let n = 0;
const newSkill = () => `walkthrough_skill_${++n}`;
const names = new Map<string, string>();

const inFirst = <T>(work: (scope: BusinessScope) => Promise<T>) => withBusiness(t.db, seeded.first, work);
async function handyman(name: string, h: Omit<TestHandyman, 'now' | 'displayName'>): Promise<string> {
  const id = await addTestHandyman(t.db, seeded.first, { ...h, now: NOW, displayName: name });
  names.set(id, name);
  return id;
}
const job = (j: Omit<TestJob, 'customerPartyId'>) =>
  addTestJob(t.db, seeded.first, { ...j, customerPartyId: seeded.first.parties.customer });

/** He holds a job: today (it is on his day) or, with `daysAgo`, one he was given and has let go. */
async function given(jobId: string, contractorPartyId: string, daysAgo?: number): Promise<void> {
  await inFirst(async (scope) => {
    const id = randomUUID();
    const assignedAt = daysAgo === undefined ? NOW : new Date(NOW.getTime() - daysAgo * 86_400_000);
    await scope.tx.insert(schema.assignments).values({
      id,
      businessId: scope.businessId,
      jobId,
      contractorPartyId,
      offerId: null,
      role: 'lead',
      assignedAt,
      ...(daysAgo === undefined ? {} : { releasedAt: assignedAt, releasedReason: 'reassigned' }),
    });
    await appendEvent(scope, {
      type: 'assignment.made',
      actor: FIXTURE,
      subjectId: id,
      payload: { jobId, contractorPartyId, role: 'lead' },
      idempotencyKey: `test:assignment.made:${id}`,
      occurredAt: NOW,
      jobId,
      partyId: contractorPartyId,
    });
  });
}

/** He was offered another job so many days ago and answered it: declined, or let it lapse. */
async function offered(contractorPartyId: string, daysAgo: number, response: 'declined' | 'timed_out') {
  const other = await job({ skills: ['walkthrough_past'], minutes: 60, priced: true });
  await inFirst(async (scope) => {
    const id = randomUUID();
    const offeredAt = new Date(NOW.getTime() - daysAgo * 86_400_000);
    await scope.tx.insert(schema.offers).values({
      id,
      businessId: scope.businessId,
      jobId: other,
      contractorPartyId,
      rank: 1,
      offeredAt,
      expiresAt: new Date(offeredAt.getTime() + 30 * 60_000),
      response,
      respondedAt: offeredAt,
    });
    await appendEvent(scope, {
      type: 'offer.responded',
      actor: FIXTURE,
      subjectId: id,
      payload: { response },
      idempotencyKey: `test:offer.responded:${id}`,
      occurredAt: offeredAt,
      jobId: other,
      partyId: contractorPartyId,
    });
  });
}

/** Fairness weighs nothing while the diaries are less full than this; 0 means always shared. */
const fillFirstBelow = (percent: number) =>
  inFirst((scope) =>
    writeSetting(scope, { key: 'matching.fill_first_below_percent', value: percent, by: FIXTURE }),
  );

/** The order the offer chain uses, by name, printed with the reasons kept on each offer. */
async function order(title: string, jobId: string): Promise<string[]> {
  const ranked = await inFirst((scope) => routedDayMatch(scope, { jobId }, NOW));
  print(title, ranked);
  return ranked.map((candidate) => names.get(candidate.contractorPartyId) ?? candidate.contractorPartyId);
}

function print(title: string, ranked: readonly MatchCandidate[]): void {
  const rows = ranked.map((c, index) => ({
    asked: index + 1,
    handyman: names.get(c.contractorPartyId) ?? c.contractorPartyId,
    miles: c.distanceMiles === null ? '?' : c.distanceMiles.toFixed(1),
    'past his area': c.outsideRadiusMiles ? `${c.outsideRadiusMiles.toFixed(1)} mi` : '',
    'first free day': c.firstFreeDay,
    rating: c.rating ?? 'unrated',
    'days since last job':
      c.daysSinceLastJob === null || c.daysSinceLastJob === undefined
        ? 'never'
        : Math.round(c.daysSinceLastJob),
  }));
  console.log(`\n${title}`);
  if (rows.length) console.table(rows);
  else console.log('  nobody qualifies: the job goes to Ben');
}

describe('allocation walkthrough', () => {
  it('1. who qualifies: every skill, inside his area (or just past it, asked last), placed on the map', async () => {
    const skill = newSkill();
    await handyman('Ada (all skills, close)', {
      skills: [skill, 'tiling'],
      base: milesNorth(2),
      radiusMiles: 10,
    });
    await handyman('Bo (missing a skill)', { skills: ['tiling'], base: milesNorth(1), radiusMiles: 10 });
    await handyman('Cy (2 miles past his area)', {
      skills: [skill, 'tiling'],
      base: milesNorth(12),
      radiusMiles: 10,
    });
    await handyman('Dee (8 miles past his area)', {
      skills: [skill, 'tiling'],
      base: milesNorth(18),
      radiusMiles: 10,
    });
    await handyman('Eli (no base set)', { skills: [skill, 'tiling'], base: null });
    const jobId = await job({ skills: [skill, 'tiling'], minutes: 120 });
    expect(await order('1. Who qualifies (job needs two skills, at the centre)', jobId)).toEqual([
      'Ada (all skills, close)',
      'Cy (2 miles past his area)',
    ]);
  });

  it('2. nobody qualifies: an empty list, which sends the job to Ben', async () => {
    const skill = newSkill();
    await handyman('Fen (wrong trade)', { skills: ['plastering'], base: milesNorth(1) });
    const jobId = await job({ skills: [skill], minutes: 60 });
    expect(await order('2. Nobody has the skill', jobId)).toEqual([]);
  });

  it('3. a quiet week: the job goes to whoever it fills a day for, even over someone who waited longer', async () => {
    const skill = newSkill();
    const gus = await handyman('Gus (already working next door today)', {
      skills: [skill],
      base: milesNorth(1),
    });
    await handyman('Hal (never had a job)', { skills: [skill], base: milesNorth(1) });
    const nextDoor = await job({ skills: [skill], minutes: 90, location: milesNorth(0.1) });
    await given(nextDoor, gus);
    const jobId = await job({ skills: [skill], minutes: 60 });
    expect(await order('3. Quiet week: fill the day first', jobId)).toEqual([
      'Gus (already working next door today)',
      'Hal (never had a job)',
    ]);
  });

  it('4. a busy week: when days fit about as well, the one who waited longer for work is asked first', async () => {
    const skill = newSkill();
    const ivy = await handyman('Ivy (last job 1 day ago)', { skills: [skill], base: milesNorth(1) });
    const jon = await handyman('Jon (last job 10 days ago)', { skills: [skill], base: milesNorth(1) });
    const past = await job({ skills: [skill], minutes: 60 });
    await given(past, ivy, 1);
    await given(past, jon, 10);
    await fillFirstBelow(0);
    try {
      const jobId = await job({ skills: [skill], minutes: 60 });
      expect(await order('4. Busy week: fairness separates equal days', jobId)).toEqual([
        'Jon (last job 10 days ago)',
        'Ivy (last job 1 day ago)',
      ]);
    } finally {
      await fillFirstBelow(60);
    }
  });

  it('5. rating: of two whose days take it equally, the better rated is asked first', async () => {
    const skill = newSkill();
    await handyman('Kit (rated 2)', { skills: [skill], base: milesNorth(1), rating: 2 });
    await handyman('Lou (rated 5)', { skills: [skill], base: milesNorth(1), rating: 5 });
    await handyman('Max (unrated)', { skills: [skill], base: milesNorth(1) });
    const jobId = await job({ skills: [skill], minutes: 60 });
    expect(await order('5. Rating breaks a tie (unrated counts as average)', jobId)).toEqual([
      'Lou (rated 5)',
      'Max (unrated)',
      'Kit (rated 2)',
    ]);
  });

  it('6. the week floor: someone offered nothing for over a week is asked first, though another day fits better', async () => {
    const skill = newSkill();
    const ned = await handyman('Ned (working nearby, offered work 2 days ago)', {
      skills: [skill],
      base: milesNorth(8),
      radiusMiles: 20,
    });
    const ola = await handyman('Ola (offered nothing for 8 days)', {
      skills: [skill],
      base: milesNorth(1),
      radiusMiles: 15,
    });
    const nearby = await job({ skills: [skill], minutes: 300, location: milesNorth(0.2) });
    await given(nearby, ned);
    await offered(ned, 2, 'declined');
    await offered(ola, 8, 'declined');
    const jobId = await job({ skills: [skill], minutes: 60 });
    expect(await order('6. Nobody goes a week without an offer', jobId)).toEqual([
      'Ola (offered nothing for 8 days)',
      'Ned (working nearby, offered work 2 days ago)',
    ]);
  });

  it('7. declining costs nothing: turning offers down or letting them lapse never moves him down', async () => {
    const skill = newSkill();
    const pip = await handyman('Pip (rated 5, declined 3 this week)', {
      skills: [skill],
      base: milesNorth(1),
      rating: 5,
    });
    const quin = await handyman('Quin (rated 3, declined once)', {
      skills: [skill],
      base: milesNorth(1),
      rating: 3,
    });
    for (const days of [1, 2, 3]) await offered(pip, days, days === 2 ? 'timed_out' : 'declined');
    await offered(quin, 1, 'declined');
    const jobId = await job({ skills: [skill], minutes: 60 });
    expect(await order('7. Declining is never held against him', jobId)).toEqual([
      'Pip (rated 5, declined 3 this week)',
      'Quin (rated 3, declined once)',
    ]);
  });

  it('8. the same job is never put to the same handyman twice', async () => {
    const skill = newSkill();
    const rae = await handyman('Rae (already asked, declined)', {
      skills: [skill],
      base: milesNorth(1),
      rating: 5,
    });
    await handyman('Sam (not yet asked)', { skills: [skill], base: milesNorth(1) });
    const jobId = await job({ skills: [skill], minutes: 60 });
    const ranked = await inFirst((scope) => routedDayMatch(scope, { jobId, exclude: [rae] }, NOW));
    print('8. After Rae declines, the chain moves on', ranked);
    expect(ranked.map((c) => names.get(c.contractorPartyId))).toEqual(['Sam (not yet asked)']);
  });
});
