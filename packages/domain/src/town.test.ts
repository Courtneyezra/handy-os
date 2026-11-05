/**
 * The town's engine and reducer (Handy Street, phase 1): the layout rules held on a replayed day at
 * 10, 200 and 1,000 jobs, and each rule of the picture on its own.
 */
import { describe, expect, it } from 'vitest';
import { answersOf, at, DAY_START, makeTownDay, TODAY } from './town-day.fixture';
import {
  alongRoute,
  assignPlots,
  buildTown,
  cellAt,
  cellBox,
  fitTown,
  groupVans,
  lodFor,
  TOWN_LOD,
  TOWN_PLOTS_PER_CELL,
  TOWN_PRESSING_RANK,
  townRoute,
  visibleCells,
  type TownConfig,
  type WantedHouse,
} from './town-layout';
import {
  driveShare,
  emptyTown,
  foldTown,
  homesOf,
  pictureAt,
  streetNameOf,
  TOWN_BOOKED_LINGER_MS,
  TOWN_PAID_LINGER_MS,
  townCounts,
  townStageOf,
  vansAt,
  type TownAnswer,
  type TownClock,
  type TownJobFacts,
} from './town-picture';

const ONE: TownConfig = { cells: [['TOWN']] };
const FOURTEEN: TownConfig = {
  cells: [
    ['NG16', 'NG6', 'NG5', 'NG3', 'NG14'],
    ['NG8', 'NG7', '', 'NG1', 'NG4'],
    ['NG9', 'NG10', 'NG11', 'NG2', 'NG12'],
  ],
};

const clockAt = (minute: number): TownClock => ({ now: at(minute), today: TODAY, dayStart: DAY_START });

/**
 * Replay a whole made-up day through the reducer and the layout engine, a minute at a time, and
 * check the layout rules after every minute. Returns what the day put the rules through.
 */
function replay(config: TownConfig, nJobs: number, nHandymen: number) {
  const town = buildTown(config);
  const single = town.districts.length === 1;
  const codes = town.districts.map((cell) => cell.code);
  // In the one-cell town the handymen are still based in the districts they really work from.
  const bases = single ? ['NG1', 'NG5', 'NG7'] : codes;
  const day = makeTownDay(bases, nJobs, nHandymen);
  const cellOf = (district: string | null) => (single ? codes[0]! : (district ?? ''));
  let state = emptyTown();
  let plots = new Map<string, number>();
  const seen = { houses: 0, overflow: 0, pressing: 0, moved: 0, evicted: 0, minutes: 0 };
  const broken: string[] = [];
  for (const { minute, answer } of answersOf(day)) {
    state = foldTown(state, answer);
    const houses = pictureAt(state, clockAt(minute));
    const rankOf = new Map(houses.map((house) => [house.jobId, house.rank]));
    const wanted: WantedHouse[] = houses.flatMap((house) =>
      house.rank === null
        ? []
        : [{ id: house.jobId, code: cellOf(house.district), rank: house.rank, since: house.since }],
    );
    const next = assignPlots(town, plots, wanted);

    // No two houses on one plot, and never on a handymen's home.
    const taken = new Set<string>();
    for (const w of wanted) {
      const plot = next.plot.get(w.id);
      if (plot === undefined) continue;
      const key = `${w.code}:${plot}`;
      if (taken.has(key)) broken.push(`two houses on ${key} at minute ${minute}`);
      taken.add(key);
      if (plot < 0 || plot >= TOWN_PLOTS_PER_CELL) broken.push(`${w.id} is off the cell at minute ${minute}`);
    }
    // No house ever moves: a job with a plot before and after has the same one.
    for (const [id, plot] of next.plot) {
      const had = plots.get(id);
      if (had !== undefined && had !== plot) seen.moved++;
    }
    // Every job that earned a house has a plot or is counted on its district's signpost.
    const over = new Set([...next.over.values()].flat());
    for (const w of wanted)
      if (next.plot.has(w.id) === over.has(w.id)) broken.push(`${w.id} is lost at minute ${minute}`);
    // Nothing that needs a person or is at risk is left off while a calmer house has a plot.
    for (const [code, ids] of next.over) {
      for (const id of ids) {
        const rank = rankOf.get(id)!;
        if (rank > TOWN_PRESSING_RANK) continue;
        if (wanted.some((w) => w.code === code && next.plot.has(w.id) && w.rank > rank))
          broken.push(`a calmer house kept its plot in ${code} at minute ${minute}`);
      }
    }
    for (const id of plots.keys())
      if (!next.plot.has(id) && over.has(id) && rankOf.get(id) !== null) seen.evicted++;

    seen.houses = Math.max(seen.houses, next.plot.size);
    seen.overflow = Math.max(seen.overflow, over.size);
    seen.pressing = Math.max(seen.pressing, wanted.filter((w) => w.rank <= TOWN_PRESSING_RANK).length);
    seen.minutes++;
    plots = next.plot;
  }
  expect(broken).toEqual([]);
  return seen;
}

describe('the layout rules on a replayed day', () => {
  it.each([
    [10, 3],
    [200, 15],
    [1000, 50],
  ])('hold at %i jobs and %i handymen across fourteen districts', (nJobs, nHandymen) => {
    const seen = replay(FOURTEEN, nJobs, nHandymen);
    expect(seen.minutes).toBe(661);
    expect(seen.moved).toBe(0);
    expect(seen.houses).toBeGreaterThan(0);
    expect(seen.pressing).toBeGreaterThan(0);
  });

  it.each([
    [10, 3],
    [200, 15],
    [1000, 50],
  ])('hold at %i jobs and %i handymen in one district, as phase 1 draws it', (nJobs, nHandymen) => {
    const seen = replay(ONE, nJobs, nHandymen);
    expect(seen.moved).toBe(0);
    // One cell has sixteen plots and four of them are kept for homes.
    expect(seen.houses).toBeLessThanOrEqual(TOWN_PLOTS_PER_CELL);
    if (nJobs >= 200) {
      // The cell fills, so the rest wait on the signpost and a pressing job takes a calmer house's plot.
      expect(seen.houses).toBe(TOWN_PLOTS_PER_CELL);
      expect(seen.overflow).toBeGreaterThan(0);
      expect(seen.evicted).toBeGreaterThan(0);
    }
  });

  it('plays the same day the same way every time', () => {
    const plotsOf = () => {
      const town = buildTown(FOURTEEN);
      const day = makeTownDay(
        town.districts.map((cell) => cell.code),
        200,
        15,
      );
      let state = emptyTown();
      let plots = new Map<string, number>();
      for (const { minute, answer } of answersOf(day, 450, 780)) {
        state = foldTown(state, answer);
        const wanted = pictureAt(state, clockAt(minute)).flatMap((house) =>
          house.rank === null
            ? []
            : [{ id: house.jobId, code: house.district!, rank: house.rank, since: house.since }],
        );
        plots = assignPlots(town, plots, wanted).plot;
      }
      return [...plots].sort();
    };
    expect(plotsOf()).toEqual(plotsOf());
  });

  it('folds the day and places it within the budget at 1,000 jobs', () => {
    const town = buildTown(FOURTEEN);
    const day = makeTownDay(
      town.districts.map((cell) => cell.code),
      1000,
      50,
    );
    let state = emptyTown();
    for (const { answer } of answersOf(day, 450, 750)) state = foldTown(state, answer);
    const started = performance.now();
    const rounds = 20;
    for (let i = 0; i < rounds; i++) {
      const wanted = pictureAt(state, clockAt(750)).flatMap((house) =>
        house.rank === null
          ? []
          : [{ id: house.jobId, code: house.district!, rank: house.rank, since: house.since }],
      );
      assignPlots(town, new Map(), wanted);
    }
    // The budget is under a millisecond on a laptop; the bound here leaves room for a loaded CI machine.
    expect((performance.now() - started) / rounds).toBeLessThan(25);
  });
});

describe('priority on a full district', () => {
  it.each([
    [0, 1, true],
    [0, 0, false],
    [1, 0, false],
    [1, 1, false],
    [1, 5, true],
    [2, 5, false],
  ])('new rank %i against incumbent rank %i displaces: %s', (rank, incumbentRank, displaces) => {
    const town = buildTown(ONE);
    const incumbents = Array.from({ length: TOWN_PLOTS_PER_CELL }, (_, i) => ({
      id: `job:${i}`,
      code: 'TOWN',
      rank: incumbentRank,
      since: i,
    }));
    const before = assignPlots(town, new Map(), incumbents).plot;
    const newcomer = { id: 'new', code: 'TOWN', rank, since: 100 };
    const after = assignPlots(town, before, [...incumbents, newcomer]);
    const leastPressing = incumbents[incumbents.length - 1]!;
    expect(after.plot.size).toBe(TOWN_PLOTS_PER_CELL);
    expect(after.plot.has(newcomer.id)).toBe(displaces);
    expect(after.over.get('TOWN')).toEqual([displaces ? leastPressing.id : newcomer.id]);
    if (displaces) expect(after.plot.get(newcomer.id)).toBe(before.get(leastPressing.id));
    for (const incumbent of incumbents) {
      if (displaces && incumbent.id === leastPressing.id) continue;
      expect(after.plot.get(incumbent.id)).toBe(before.get(incumbent.id));
    }
  });

  it('protects existing exceptions and chooses the least urgent at-risk incumbent', () => {
    const town = buildTown(ONE);
    const incumbents = Array.from({ length: TOWN_PLOTS_PER_CELL }, (_, i) => ({
      id: `job:${i}`,
      code: 'TOWN',
      rank: i < 8 ? 0 : 1,
      since: i,
    }));
    const before = assignPlots(town, new Map(), incumbents).plot;
    const after = assignPlots(town, before, [
      ...incumbents,
      { id: 'complaint', code: 'TOWN', rank: 0, since: 100 },
    ]);
    expect(after.plot.get('complaint')).toBe(before.get('job:15'));
    expect(after.over.get('TOWN')).toEqual(['job:15']);
    for (const incumbent of incumbents.slice(0, -1))
      expect(after.plot.get(incumbent.id)).toBe(before.get(incumbent.id));
  });
});

describe('the town a config describes', () => {
  it('gives each district sixteen plots, each with a stop on a road or a lane', () => {
    const town = buildTown(FOURTEEN);
    expect(town.districts).toHaveLength(14);
    expect(town.cells).toHaveLength(15);
    for (const cell of town.districts) {
      expect(cell.plots).toHaveLength(TOWN_PLOTS_PER_CELL);
      for (const plot of cell.plots) {
        const onLine = (v: number) => Math.abs(v / 7 - Math.round(v / 7)) < 1e-9;
        expect(onLine(plot.stop[0]) || onLine(plot.stop[1])).toBe(true);
        expect(cellAt(town, plot.gx, plot.gy)).toBe(cell);
      }
    }
  });

  it('refuses a config with no cells, a ragged row or a district named twice', () => {
    expect(() => buildTown({ cells: [] })).toThrow(RangeError);
    expect(() => buildTown({ cells: [['A', 'B'], ['C']] })).toThrow(RangeError);
    expect(() => buildTown({ cells: [['A', 'A']] })).toThrow(RangeError);
  });

  it('gives a job in a district the town does not have no plot and no place on a signpost', () => {
    const town = buildTown(ONE);
    const answer = assignPlots(town, new Map(), [{ id: 'a', code: 'ELSEWHERE', rank: 0, since: 0 }]);
    expect(answer.plot.size).toBe(0);
    expect(answer.over.size).toBe(0);
  });
});

describe('the level of detail', () => {
  it('follows the zoom, and does not flicker at a boundary', () => {
    expect(lodFor(0.2)).toBe(TOWN_LOD.town);
    expect(lodFor(0.5)).toBe(TOWN_LOD.district);
    expect(lodFor(1)).toBe(TOWN_LOD.street);
    // Just under the way up, a picture already at district level stays there.
    expect(lodFor(0.34, TOWN_LOD.district)).toBe(TOWN_LOD.district);
    expect(lodFor(0.34, TOWN_LOD.town)).toBe(TOWN_LOD.town);
    expect(lodFor(0.3, TOWN_LOD.street)).toBe(TOWN_LOD.town);
  });

  it('draws only the cells on screen', () => {
    const town = buildTown(FOURTEEN);
    const whole = fitTown(town.bounds, 1440, 900);
    expect(visibleCells(town, whole, 1440, 900)).toHaveLength(town.cells.length);
    const one = town.byCode.get('NG7')!;
    const close = fitTown(cellBox(one), 1440, 900);
    const seen = visibleCells(town, close, 1440, 900);
    expect(seen).toContain(one);
    expect(seen.length).toBeLessThan(town.cells.length);
  });
});

describe('vans', () => {
  it('drive the lattice of roads and lanes between two stops', () => {
    const town = buildTown(FOURTEEN);
    const from = town.byCode.get('NG16')!.plots[0]!.stop;
    const to = town.byCode.get('NG12')!.plots[15]!.stop;
    const route = townRoute(from, to);
    expect(route.pts[0]).toEqual(from);
    expect(route.pts[route.pts.length - 1]).toEqual(to);
    // Every leg runs along one axis.
    for (let i = 1; i < route.pts.length; i++) {
      const [x0, y0] = route.pts[i - 1]!;
      const [x1, y1] = route.pts[i]!;
      expect(x0 === x1 || y0 === y1).toBe(true);
    }
    expect(alongRoute(route, 0)).toMatchObject({ x: from[0], y: from[1] });
    expect(alongRoute(route, 1)).toMatchObject({ x: to[0], y: to[1] });
    expect(alongRoute(townRoute(from, from), 0.5)).toMatchObject({ x: from[0], y: from[1] });
  });

  it('are drawn one each while an area holds few, and as one with a count when it holds many', () => {
    const vans = [
      ...Array.from({ length: 3 }, (_, i) => ({ id: `a${i}`, area: 'NG1' })),
      ...Array.from({ length: 5 }, (_, i) => ({ id: `b${i}`, area: 'NG2' })),
    ];
    const near = groupVans(vans, TOWN_LOD.district);
    expect(near.single.map((van) => van.id)).toEqual(['a0', 'a1', 'a2']);
    expect(near.groups).toEqual([{ area: 'NG2', vans: vans.slice(3) }]);
    expect(groupVans(vans, TOWN_LOD.town).single).toEqual([]);
  });
});

const facts = (over: Partial<TownJobFacts> = {}): TownJobFacts => ({
  jobId: 'job',
  district: 'NG7',
  street: 'Larkspur Lane',
  stage: 'quoted',
  progress: null,
  handymanId: null,
  slot: null,
  quote: 'none',
  offerExpiresAt: null,
  exceptions: [],
  balanceOverdueAt: null,
  paidAt: null,
  waitingForPerson: false,
  ...over,
});
const iso = (minute: number) => new Date(at(minute)).toISOString();
const whole = (jobs: TownJobFacts[], over: Partial<TownAnswer> = {}): TownAnswer => ({
  cursor: '1',
  full: true,
  jobs,
  gone: [],
  events: [],
  handymen: [],
  ...over,
});
const touched = (jobId: string, minute: number, type = 'job.stage_changed', id = `${jobId}@${minute}`) => ({
  id,
  jobId,
  type,
  at: iso(minute),
});
const houseOf = (job: TownJobFacts, minute: number, events = [touched(job.jobId, 500)]) =>
  pictureAt(foldTown(emptyTown(), whole([job], { events })), clockAt(minute))[0]!;

describe('folding the read', () => {
  it('replaces the town on a whole answer and changes only what a cursor answer names', () => {
    let state = foldTown(
      emptyTown(),
      whole([facts({ jobId: 'a' }), facts({ jobId: 'b' }), facts({ jobId: 'c' })], {
        events: [touched('a', 500), touched('b', 501)],
      }),
    );
    state = foldTown(state, {
      cursor: '9',
      full: false,
      jobs: [facts({ jobId: 'a', quote: 'sent' }), facts({ jobId: 'd' })],
      gone: ['b'],
      events: [touched('a', 500), touched('a', 520), touched('b', 521), touched('zz', 522)],
      handymen: [],
    });
    expect(state.cursor).toBe('9');
    expect([...state.jobs.keys()].sort()).toEqual(['a', 'c', 'd']);
    expect(state.jobs.get('a')!.quote).toBe('sent');
    // The event already held is kept once; events of a job that has gone, or was never here, are dropped.
    expect(state.events.get('a')!.map((event) => event.id)).toEqual(['a@500', 'a@520']);
    expect(state.events.has('b')).toBe(false);
    expect(state.events.has('zz')).toBe(false);

    state = foldTown(state, whole([facts({ jobId: 'c' })]));
    expect([...state.jobs.keys()]).toEqual(['c']);
    expect(state.events.size).toBe(0);
  });
});

describe('the stage the picture shows', () => {
  it.each([
    [facts({ stage: 'enquiry' }), 'enquiry'],
    [facts({ stage: 'chat_scoping' }), 'scoping'],
    [facts({ stage: 'quoted' }), 'quoting'],
    [facts({ stage: 'scoping', quote: 'drafted' }), 'quoting'],
    [facts({ quote: 'drafted', offerExpiresAt: iso(600) }), 'matching'],
    [facts({ quote: 'drafted', handymanId: 'h1' }), 'checking'],
    [facts({ quote: 'sent', handymanId: 'h1' }), 'sent'],
    [facts({ quote: 'viewed' }), 'viewed'],
    [facts({ stage: 'accepted', quote: 'viewed' }), 'accepted'],
    [facts({ stage: 'scheduled', slot: { days: [TODAY], startsAt: iso(540), bookedAt: null } }), 'booked'],
    [
      facts({ stage: 'scheduled', slot: { days: ['2026-11-09'], startsAt: null, bookedAt: null } }),
      'booked_later',
    ],
    [
      facts({ stage: 'scheduled', slot: { days: ['2026-11-04', TODAY], startsAt: null, bookedAt: null } }),
      'booked',
    ],
    [facts({ stage: 'in_progress', progress: 'on_my_way' }), 'en_route'],
    [facts({ stage: 'in_progress', progress: 'arrived' }), 'on_site'],
    [facts({ stage: 'verifying', progress: 'complete' }), 'finished'],
    [facts({ stage: 'done' }), 'finished'],
    [facts({ stage: 'done', paidAt: iso(700) }), 'paid'],
    [facts({ stage: 'closed' }), 'paid'],
    [facts({ stage: 'cancelled' }), null],
    [facts({ stage: 'not_serviceable' }), null],
  ] as const)('%#', (job, stage) => {
    expect(townStageOf(job, TODAY)).toBe(stage);
  });
});

describe('who gets a house', () => {
  it('ranks an open exception first, whatever else is true of the job', () => {
    const house = houseOf(
      facts({
        stage: 'in_progress',
        progress: 'arrived',
        exceptions: [
          { id: 'complaint:job', kind: 'complaint', since: iso(400) },
          { id: 'receipt_to_check:x', kind: 'receipt_to_check', since: iso(300) },
        ],
      }),
      600,
    );
    expect(house).toMatchObject({ rank: 0, risk: null, stage: 'on_site', since: at(400) });
    expect(house.needs?.kind).toBe('complaint');
  });

  it('ranks on site, then on the way, then an enquiry in flight, then what else is live today', () => {
    expect(houseOf(facts({ stage: 'in_progress', progress: 'arrived' }), 600).rank).toBe(2);
    expect(houseOf(facts({ stage: 'in_progress', progress: 'on_my_way' }), 600).rank).toBe(3);
    expect(houseOf(facts({ stage: 'scoping' }), 600).rank).toBe(4);
    expect(houseOf(facts({ quote: 'sent' }), 600).rank).toBe(5);
    expect(
      houseOf(
        facts({ stage: 'scheduled', slot: { days: [TODAY], startsAt: iso(900), bookedAt: null } }),
        600,
        [],
      ).rank,
    ).toBe(5);
    expect(houseOf(facts({ stage: 'done' }), 600, [touched('job', 500, 'job.completed')]).rank).toBe(6);
  });

  it('gives no house to a quote gone quiet or a job booked for another day', () => {
    expect(houseOf(facts({ quote: 'sent' }), 600, []).rank).toBeNull();
    expect(houseOf(facts({ quote: 'sent' }), 600, [touched('job', -500)]).rank).toBeNull();
    expect(houseOf(facts({ stage: 'scoping' }), 600, []).rank).toBeNull();
    const later = facts({
      stage: 'scheduled',
      slot: { days: ['2026-11-09'], startsAt: null, bookedAt: iso(-900) },
    });
    expect(houseOf(later, 600, []).rank).toBeNull();
    expect(houseOf(facts({ stage: 'done' }), 600, []).rank).toBeNull();
  });

  it('keeps a job booked today for half an hour, and a paid one for twenty-five minutes', () => {
    const booked = facts({
      stage: 'scheduled',
      slot: { days: ['2026-11-09'], startsAt: null, bookedAt: iso(600) },
    });
    expect(houseOf(booked, 600 + TOWN_BOOKED_LINGER_MS / 60_000 - 1).rank).toBe(5);
    expect(houseOf(booked, 600 + TOWN_BOOKED_LINGER_MS / 60_000).rank).toBeNull();
    const paid = facts({ stage: 'done', paidAt: iso(700) });
    expect(houseOf(paid, 700 + TOWN_PAID_LINGER_MS / 60_000 - 1).rank).toBe(6);
    expect(houseOf(paid, 700 + TOWN_PAID_LINGER_MS / 60_000).rank).toBeNull();
    // Paid in full when it was booked, finished today: it lingers from when the work was done.
    const upfront = facts({ stage: 'done', paidAt: iso(-3000) });
    expect(houseOf(upfront, 710, [touched('job', 700, 'job.completed')]).rank).toBe(6);
    expect(houseOf(upfront, 700 + TOWN_PAID_LINGER_MS / 60_000, [touched('job', 700)]).rank).toBeNull();
    expect(houseOf(upfront, 710, []).rank).toBeNull();
  });

  it.each(['done', 'verifying', 'closed'] as const)(
    'does not revive an old %s job on an unrelated touch',
    (stage) => {
      const job = facts({
        stage,
        finishedAt: iso(-500),
        lastTownEventAt: iso(600),
        ...(stage === 'closed' ? { paidAt: iso(-400) } : {}),
      });
      expect(houseOf(job, 610, [touched('job', 600, 'exception.resolved')]).rank).toBeNull();
      expect(houseOf(job, 610, []).rank).toBeNull();
      expect(houseOf({ ...job, finishedAt: iso(600) }, 610, []).rank).toBe(6);
      expect(houseOf({ ...job, paymentReceivedAt: iso(600) }, 610, []).rank).toBe(6);
    },
  );

  it('does not restart paid retention when a later event touches the job', () => {
    const job = facts({ stage: 'done', paidAt: iso(-400), finishedAt: iso(500), lastTownEventAt: iso(600) });
    expect(houseOf(job, 610, [touched('job', 600, 'exception.resolved')]).rank).toBeNull();
    expect(houseOf(job, 610, []).rank).toBeNull();
  });

  it('counts what is on the board', () => {
    const state = foldTown(
      emptyTown(),
      whole(
        [
          facts({ jobId: 'a', exceptions: [{ id: 'held:a', kind: 'held', since: iso(500) }] }),
          facts({ jobId: 'b', stage: 'scoping', waitingForPerson: true }),
          facts({ jobId: 'c', stage: 'in_progress', progress: 'arrived' }),
          facts({ jobId: 'd', quote: 'sent' }),
        ],
        { events: [] },
      ),
    );
    expect(townCounts(pictureAt(state, clockAt(600)))).toEqual({ live: 3, needs: 1, risk: 1 });
  });
});

describe('at risk, each from a limit the business already keeps', () => {
  it('an offer past its own expiry with nobody holding the job', () => {
    const job = facts({ quote: 'drafted', offerExpiresAt: iso(600) });
    expect(houseOf(job, 600).risk).toBeNull();
    expect(houseOf(job, 601)).toMatchObject({ rank: 1, risk: { kind: 'unassigned', since: at(600) } });
    expect(houseOf({ ...job, handymanId: 'h1' }, 601).risk).toBeNull();
  });

  it("today's visit past its booked start with the handyman not set off", () => {
    const job = facts({
      stage: 'scheduled',
      handymanId: 'h1',
      slot: { days: [TODAY], startsAt: iso(540), bookedAt: null },
    });
    expect(houseOf(job, 540).risk).toBeNull();
    expect(houseOf(job, 541)).toMatchObject({ rank: 1, risk: { kind: 'late', since: at(540) } });
    expect(houseOf({ ...job, progress: 'on_my_way' }, 541)).toMatchObject({ rank: 3, risk: null });
    const second = { ...job, slot: { days: ['2026-11-04', TODAY], startsAt: iso(-900), bookedAt: null } };
    expect(houseOf(second, 541)).toMatchObject({ rank: 1, risk: { kind: 'late', since: at(-900) } });
  });

  it('is late even while the handyman is out on another job', () => {
    const waiting = facts({
      jobId: 'next',
      stage: 'scheduled',
      handymanId: 'h1',
      slot: { days: [TODAY], startsAt: iso(540), bookedAt: null },
    });
    const state = foldTown(
      emptyTown(),
      whole([waiting, facts({ jobId: 'now', stage: 'in_progress', progress: 'arrived', handymanId: 'h1' })]),
    );
    const houses = pictureAt(state, clockAt(600));
    expect(houses.find((house) => house.jobId === 'next')).toMatchObject({
      rank: 1,
      risk: { kind: 'late', since: at(540) },
    });
  });

  it('keeps yesterday’s unstarted visit late until it is resolved', () => {
    const job = facts({
      stage: 'scheduled',
      handymanId: 'h1',
      slot: { days: ['2026-11-04'], startsAt: iso(-900), bookedAt: iso(-1000) },
    });
    expect(houseOf(job, 600, [])).toMatchObject({ rank: 1, risk: { kind: 'late', since: at(-900) } });
    for (const progress of ['on_my_way', 'arrived', 'complete'] as const)
      expect(houseOf({ ...job, progress }, 600, []).risk).toBeNull();
    for (const stage of ['done', 'closed', 'verifying'] as const)
      expect(houseOf({ ...job, stage }, 600, []).risk).toBeNull();
    const state = foldTown(emptyTown(), whole([{ ...job, stage: 'cancelled' }]));
    expect(pictureAt(state, clockAt(600))).toEqual([]);
  });

  it("the desk's speed-to-lead flag, while the enquiry is still in flight", () => {
    expect(houseOf(facts({ stage: 'scoping', waitingForPerson: true }), 600)).toMatchObject({
      rank: 1,
      risk: { kind: 'waiting', since: null },
    });
    expect(houseOf(facts({ quote: 'sent', waitingForPerson: true }), 600).risk).toBeNull();
  });

  it('a balance past the day it fell due and still unpaid', () => {
    const job = facts({ stage: 'done', balanceOverdueAt: iso(600) });
    expect(houseOf(job, 599, []).rank).toBeNull();
    expect(houseOf(job, 600, [])).toMatchObject({ rank: 1, risk: { kind: 'unpaid', since: at(600) } });
    expect(houseOf({ ...job, paidAt: iso(590) }, 700, []).risk).toBeNull();
  });
});

describe('where the vans are', () => {
  const handymen = [
    { handymanId: 'h1', van: 1, baseDistrict: 'NG7' },
    { handymanId: 'h2', van: 2, baseDistrict: 'NG7' },
    { handymanId: 'h3', van: 3, baseDistrict: null },
  ];

  it('at home until he taps on my way, driving until he taps arrived, home again when done', () => {
    const job = facts({ stage: 'in_progress', handymanId: 'h1' });
    const vans = (over: Partial<TownJobFacts>, events = [touched('job', 560, 'job.progress_reported')]) =>
      vansAt(foldTown(emptyTown(), whole([{ ...job, ...over }], { events, handymen })), clockAt(600));
    expect(vans({ stage: 'scheduled' })[0]).toMatchObject({ van: 1, mode: 'home', jobId: null });
    expect(vans({ progress: 'on_my_way' })[0]).toMatchObject({
      mode: 'drive',
      jobId: 'job',
      setOffAt: at(560),
    });
    expect(vans({ progress: 'on_my_way' }, [])[0]).toMatchObject({ mode: 'drive', setOffAt: null });
    expect(vans({ progress: 'arrived' })[0]).toMatchObject({ mode: 'site', jobId: 'job' });
    expect(vans({ stage: 'verifying', progress: 'complete' })[0]).toMatchObject({ mode: 'home' });
    expect(vans({ progress: 'arrived' }).map((van) => van.van)).toEqual([1, 2, 3]);
  });

  it('closes on the house without arriving before he says so', () => {
    expect(driveShare(at(600), at(600))).toBe(0);
    expect(driveShare(at(600), at(610))).toBeCloseTo(0.5);
    expect(driveShare(at(600), at(1200))).toBeLessThan(1);
    expect(driveShare(null, at(600))).toBe(0.5);
  });

  it('have one home for each district a handyman is based in, at district level only', () => {
    expect(homesOf(handymen, 4)).toEqual([
      { districts: ['NG7'], unset: false, vans: [1, 2] },
      { districts: [], unset: true, vans: [3] },
    ]);
    const spread = ['NG1', 'NG2', 'NG3', 'NG4', 'NG5'].map((baseDistrict, i) => ({
      handymanId: `h${i}`,
      van: i + 1,
      baseDistrict,
    }));
    expect(homesOf(spread, 4)).toEqual([
      { districts: ['NG1'], unset: false, vans: [1] },
      { districts: ['NG2'], unset: false, vans: [2] },
      { districts: ['NG3'], unset: false, vans: [3] },
      { districts: ['NG4', 'NG5'], unset: false, vans: [4, 5] },
    ]);
    expect(homesOf(spread, 0)).toEqual([]);
  });
});

it('keeps touch evidence when the event detail was clipped', () => {
  expect(houseOf(facts({ quote: 'sent', lastTownEventAt: iso(500) }), 600, []).rank).toBe(5);
  expect(houseOf(facts({ quote: 'sent', lastTownEventAt: iso(-500) }), 600, []).rank).toBeNull();
});

describe('the street name', () => {
  it.each([
    ['12 Larkspur Lane', 'Larkspur Lane'],
    ['12a Quarry Hill', 'Quarry Hill'],
    ['12-14 Tannery Row', 'Tannery Row'],
    ['Flat 3, 12 Mill Race', 'Mill Race'],
    ['Flat 3 12 Coppice Close', 'Coppice Close'],
    ['Rose Cottage, 12 Foundry Street', 'Foundry Street'],
    ["7 St Mary's Walk", "St Mary's Walk"],
  ])('of %s is %s', (line, street) => {
    expect(streetNameOf(line)).toBe(street);
  });

  it.each([
    [null],
    [''],
    ['Rose Cottage'],
    ['Meadow View'],
    ['Orchard Rise'],
    ['Rose Cottage, Foundry Street'],
    ['The Old Forge'],
    ['Flat 2 Block 3'],
    ['12'],
    ['Unit 4'],
  ])('is not shown when the line holds no plain street: %s', (line) => {
    expect(streetNameOf(line)).toBeNull();
  });
});
