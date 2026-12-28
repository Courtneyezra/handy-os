/**
 * What the 8am brief says of who can take work (asked for on 30 Nov 2026): that no handyman is
 * approved and insured today, or whose insurance runs out within 30 days. And, since a usual week
 * stops selling when nobody has confirmed it in 14 days (the founder's ask for live availability),
 * whose usual days are closed for that. And that nobody is told on WhatsApp when a customer is kept
 * waiting, found live on 4 Dec 2026: both of a card's notices had been skipped and nothing said so.
 * Invented people only.
 */
import { setTestSetting } from '@handy-os/comms/testing';
import { systemActor } from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  snapshotTestDatabase,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { recordAgentDecision } from '@handy-os/desk';
import { vetHandyman } from '@handy-os/orchestration';
import { addTestHandyman } from '@handy-os/orchestration/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setOnCallNight } from '@handy-os/scheduling';
import { deskBrief } from './views/brief';

/** Tuesday 6 October 2026, 08:30 in the UK. */
const NOW = new Date('2026-10-06T07:30:00Z');
const BY = systemActor('brief-cover-test');
const BEN = '+447700900801';
const OWNER = '+447700900802';

let t: TestDatabase;
let business: SeededBusiness;
let reset: () => Promise<void>;
beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
  await phones(BEN, OWNER);
  reset = await snapshotTestDatabase(t);
}, 300_000);
beforeEach(() => reset());
afterAll(() => t?.close());

/** Give Ben's phone and the owner's a number, or none: the two phones a waiting customer's notice goes to. */
const phones = async (ben: string, owner: string) => {
  await setTestSetting(t.db, business, 'call.ben_e164', ben, NOW);
  await setTestSetting(t.db, business, 'desk.waiting_notice.owner_e164', owner, NOW);
};

const vet = (partyId: string, insuredUntil: string | null) =>
  withBusiness(t.db, business, (scope) =>
    vetHandyman(scope, { partyId, approved: insuredUntil !== null, insuredUntil, by: BY }, NOW),
  );

/** The brief's lines after the four it always has: greeting, what needs him, overnight and today. */
const cover = async () =>
  (
    await withBusiness(t.db, business, (scope) => deskBrief(scope, NOW, business.parties.operator))
  ).lines.slice(4);

describe("the brief's lines on who can take work", () => {
  it('says nothing while every vetted handyman has more than 30 days of insurance left', async () => {
    // The seeded handyman is insured to October 2027.
    expect(await cover()).toEqual([]);
  });

  it('names whose insurance runs out within 30 days, soonest first', async () => {
    for (const [displayName, insuredUntil] of [
      ['Ravi Sample', '2026-11-05'],
      ['Dee Sample', '2026-11-06'],
      ['Cal Sample', '2026-10-07'],
      ['Bea Sample', '2026-10-06'],
      ['Gone Sample', '2026-10-05'],
    ] as const)
      await vet(
        await addTestHandyman(t.db, business, { skills: ['plumbing'], now: NOW, displayName }),
        insuredUntil,
      );
    expect(await cover()).toEqual([
      'Insurance runs out within 30 days: Bea Sample today, Cal Sample tomorrow and Ravi Sample on 5 November.',
    ]);
  });

  it('says that no handyman can take work when none is approved and insured today', async () => {
    await vet(business.parties.contractor, null);
    expect(await cover()).toEqual(['No handyman can take work: none is approved and insured today.']);
  });

  it('names the vetted handymen whose usual days nobody has confirmed in 14 days', async () => {
    for (const [displayName, confirmed] of [
      ['Zed Sample', '2026-09-16T09:00:00Z'],
      ['Amy Sample', '2026-09-01T09:00:00Z'],
      ['Cal Sample', '2026-09-30T09:00:00Z'],
    ] as const)
      await vet(
        await addTestHandyman(t.db, business, {
          skills: ['plumbing'],
          now: new Date(confirmed),
          displayName,
        }),
        '2027-10-01',
      );
    expect(await cover()).toEqual([
      'Usual days not confirmed in the last 14 days, so closed to customers: Amy Sample and Zed Sample.',
    ]);
  });
});

describe("the brief's line on who is told that a customer is waiting", () => {
  it.each([
    [
      'neither phone',
      '',
      '',
      'Nobody gets a WhatsApp when a customer is waiting on you: no phone is set up for you or the owner.',
    ],
    [
      "the owner's phone only",
      '',
      OWNER,
      'You get no WhatsApp when a customer is waiting on you: no phone is set up for you.',
    ],
    [
      "Ben's phone only",
      BEN,
      '',
      'The owner gets no WhatsApp when a customer is still waiting on you: no phone is set up for the owner.',
    ],
  ])('says whose phone is missing with %s set up', async (_, ben, owner, line) => {
    await phones(ben, owner);
    expect(await cover()).toEqual([line]);
  });
});

describe('the brief on tonight’s cover (HAO-765, the on-call rota)', () => {
  const mark = (partyId: string, night: string, at = NOW) =>
    withBusiness(t.db, business, (scope) => setOnCallNight(scope, { partyId, night, by: BY }, at));

  it('says nothing before any night has been marked', async () => {
    expect(await cover()).toEqual([]);
  });

  it('names who is on call tonight', async () => {
    const ana = await addTestHandyman(t.db, business, {
      skills: ['plumbing'],
      now: NOW,
      displayName: 'Ana Sample',
    });
    const bo = await addTestHandyman(t.db, business, {
      skills: ['plumbing'],
      now: NOW,
      displayName: 'Bo Sample',
    });
    // The rota lists a night's handymen by when they marked it. Marks at one instant would tie, and
    // the tie falls to the party ids, which are random here: so Bo marks the evening before.
    await mark(bo, '2026-10-06', new Date('2026-10-05T19:00:00Z'));
    await mark(ana, '2026-10-06');
    await mark(ana, '2026-10-07');
    expect(await cover()).toEqual(['On call tonight: Bo Sample and Ana Sample.']);
  });

  it('says nobody is on call once the rota is in use and tonight is empty', async () => {
    const ana = await addTestHandyman(t.db, business, {
      skills: ['plumbing'],
      now: NOW,
      displayName: 'Ana Sample',
    });
    await mark(ana, '2026-10-07');
    expect(await cover()).toEqual(['Nobody is on call tonight.']);
  });
});

describe("the brief's line on what the watch did", () => {
  const decide = (tool: 'close_quiet_chat' | 'clear_moot_hold', at: Date, key: string) =>
    withBusiness(t.db, business, (scope) =>
      recordAgentDecision(scope, {
        agent: 'lead',
        skill: 'watch',
        action: tool,
        tool,
        arguments: {},
        rationale: 'the work it asks about is over',
        autonomy: 'approve',
        caseFileId: business.caseFileId,
        jobId: business.jobId,
        at,
        idempotencyKey: `brief-watch:${key}`,
      }),
    );

  it('says nothing when the watch did nothing since the last brief', async () => {
    expect(await cover()).toEqual([]);
  });

  it('counts what the watch closed and cleared since the last brief, and not before it', async () => {
    await decide('close_quiet_chat', new Date('2026-10-05T12:00:00Z'), 'closed');
    await decide('clear_moot_hold', new Date('2026-10-05T13:00:00Z'), 'cleared');
    await decide('clear_moot_hold', new Date('2026-10-03T13:00:00Z'), 'old');
    expect(await cover()).toEqual([
      'The watch closed 1 quiet chat and cleared 1 held card whose job had ended.',
    ]);
  });
});
