/**
 * Intent (the road-times step, STRATEGY.md booking engine step 6): the bench's unverified road trace,
 * a diagnostic, follows a quote read only when each VROOM call it made was sent the road times of the
 * table request made for that call, and keeps the call's answer. Other answered requests in the same
 * read, a day's own work before it or the placer's after it, never count. Requests go through the
 * app's own table client; the table and VROOM answer as stand-ins, in their real shapes, with no
 * network.
 */
import { afterEach, expect, it, vi } from 'vitest';
import { osrmTravelTime, vroomIds, type VroomProblem, type VroomSolution } from '@handy-os/orchestration';
import type { LatLng } from '@handy-os/scheduling';
import { roadBackedRead, tableCell, watchedVroom } from './road-quote';
import { withRoadTable, type TableWatch } from './road-table';

afterEach(() => vi.unstubAllGlobals());

const base: LatLng = { latitude: 52.9548, longitude: -1.1581 };
const job: LatLng = { latitude: 52.9702, longitude: -1.1213 };
const other: LatLng = { latitude: 52.9311, longitude: -1.1802 };
const another: LatLng = { latitude: 52.9893, longitude: -1.2017 };

/** The table's answers in seconds, by the coordinates the request names, as OSRM sends them. */
const ROAD: Record<string, number[][]> = {
  [[other, another].map(tableCell).join(';')]: [
    [0, 1322],
    [1307, 0],
  ],
  [[base, job, other].map(tableCell).join(';')]: [
    [0, 754, 1210],
    [740, 0, 1475],
    [1188, 1502, 0],
  ],
  [[other, job, base].map(tableCell).join(';')]: [
    [0, 1502, 1188],
    [1475, 0, 740],
    [1210, 754, 0],
  ],
};

/** What vroom-express answers for one candidate day: its route without the quote's job and with it. */
const SOLVED: VroomSolution = {
  code: 0,
  routes: [
    { vehicle: vroomIds.baseline(0), cost: 2398, duration: 2398, steps: [] },
    { vehicle: vroomIds.withJob(0), cost: 3214, duration: 3214, steps: [] },
  ],
  unassigned: [],
};

/** One candidate day's problem as `windowProblem` sends it: base 0, the quote's job 1, the day's job 2. */
const problem = (seconds: number[][]): VroomProblem => ({
  vehicles: [vroomIds.baseline(0), vroomIds.withJob(0)].map((id) => ({
    id,
    start_index: 0,
    end_index: 0,
    skills: [id],
  })),
  jobs: [
    {
      id: vroomIds.existing(vroomIds.baseline(0), 0),
      location_index: 2,
      service: 3600,
      skills: [vroomIds.baseline(0)],
    },
    {
      id: vroomIds.existing(vroomIds.withJob(0), 0),
      location_index: 2,
      service: 3600,
      skills: [vroomIds.withJob(0)],
    },
    { id: vroomIds.newJob(0), location_index: 1, service: 5400, skills: [vroomIds.withJob(0)] },
  ],
  matrices: { car: { durations: seconds } },
});

/** Plays `read` as a watched tier read on a stand-in table, as the bench watches one. */
async function watchRead(
  read: (table: ReturnType<typeof osrmTravelTime>, watch: TableWatch) => Promise<void>,
) {
  vi.stubGlobal('fetch', async (input: string) => {
    const coords = input.split('/table/v1/driving/')[1]!.split('?')[0]!;
    const durations = ROAD[coords];
    return durations
      ? Response.json({ code: 'Ok', durations })
      : Response.json({ code: 'InvalidQuery' }, { status: 400 });
  });
  const played = await withRoadTable('http://127.0.0.1:5000', async (watch) => {
    watch.calls = [];
    await read(osrmTravelTime(process.env.HANDY_OSRM_URL!), watch);
    const calls = watch.calls;
    watch.calls = null;
    return calls;
  });
  return { calls: played.result, watch: played.watch };
}

const vroom = (watch: TableWatch) => watchedVroom({ solve: async () => SOLVED }, watch)!;
/** The matrix the app sends VROOM from a drive read: its whole minutes, in seconds. */
const sent = (legs: Awaited<ReturnType<ReturnType<typeof osrmTravelTime>['legs']>>) =>
  legs.map((row) => row.map((leg) => (leg ? leg.minutes * 60 : 0)));

it("traces a read whose VROOM call was sent its own table request's road times, and keeps the answer", async () => {
  const { calls } = await watchRead(async (table, watch) => {
    await table.legs([other, another]);
    const own = await table.legs([base, job, other]);
    await vroom(watch).solve(problem(sent(own)));
    await table.legs([other, job, base]);
  });
  // 754 s is 12.6 minutes, sent as 13 (780 s); 740 s is 12.3, sent as 12 (720 s).
  expect(roadBackedRead(calls, tableCell(job))).toEqual([
    {
      roadSeconds: [754, 740],
      matrixSeconds: [780, 720],
      solution: {
        routes: [
          { vehicle: vroomIds.baseline(0), duration: 2398 },
          { vehicle: vroomIds.withJob(0), duration: 3214 },
        ],
        unassigned: [],
      },
    },
  ]);
});

it('does not trace a read whose VROOM call had no table request of its own, however many others were answered', async () => {
  const { calls, watch } = await watchRead(async (table, watch) => {
    await table.legs([other, another]);
    // The quote's own drives came from the drive cache: no request, and the minutes it held.
    await vroom(watch).solve(
      problem([
        [0, 1500, 1200],
        [1500, 0, 1440],
        [1200, 1500, 0],
      ]),
    );
    // The placer's read after it names the quote's job second and is answered, and its first two
    // drives (1502 s and 1475 s, both 25 minutes) are even the ones VROOM was sent: still not its own.
    await table.legs([other, job, base]);
  });
  // Every request the read sent was answered: counting answers alone would have traced it.
  expect(watch).toMatchObject({ asks: 2, answered: 2, failed: 0 });
  expect(roadBackedRead(calls, tableCell(job))).toBeNull();
});

it("does not trace a read when a second handyman's VROOM call was not on road times", async () => {
  const { calls } = await watchRead(async (table, watch) => {
    const own = await table.legs([base, job, other]);
    await vroom(watch).solve(problem(sent(own)));
    // The next handyman's matrix came from the drive cache, after the first one's answered request.
    await vroom(watch).solve(
      problem([
        [0, 900, 1320],
        [900, 0, 1380],
        [1320, 1380, 0],
      ]),
    );
  });
  expect(roadBackedRead(calls, tableCell(job))).toBeNull();
});
