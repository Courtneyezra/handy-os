/**
 * How a played month's drives are read (`Drives`), and the real road table a road-times run reads
 * them from.
 *
 * Without a road table, the diary's belief and the van's real drive are both the app's straight-line
 * estimate, as the bench has always read them. With one (`--roads`, our own OSRM image), every
 * variant's days really run on the table's road times, asked at each place's own coordinates, so a
 * variant booked on the estimate meets the roads it did not see. A variant that books with the table
 * believes it much as the app reads it: whole minutes between one-kilometre cells, and the estimate
 * inside one cell. The app keys a drive by postcode sector and asks at one of its places' cells; the
 * bench sees only coordinates, so it asks at each place's own cell, a kilometre or so apart at most.
 */
import { estimateTravelTime } from '@handy-os/orchestration';
import type { LatLng } from '@handy-os/scheduling';
import type { Drive } from './day-walk';

export interface Drives {
  /** What the diary believes each drive takes: the drive the app booked this variant with. */
  planned(places: readonly LatLng[]): Promise<Drive>;
  /** What each drive really takes, before traffic. */
  real(places: readonly LatLng[]): Promise<Drive>;
}

/** The bench's own requests to the table, taken before any play counts the app's (`withRoadTable`). */
const benchFetch = globalThis.fetch.bind(globalThis);
/** OSRM answers a table of up to 100 places a side (`--max-table-size` in deploy/osrm); blocks of 50 keep a request to 100. */
const BLOCK = 50;

const keyOf = (p: LatLng) => `${p.latitude},${p.longitude}`;
const uniqueOf = (places: readonly LatLng[]) => [...new Map(places.map((p) => [keyOf(p), p])).values()];
/** The app's cell (packages/orchestration/src/travel.ts): two decimal places, about a kilometre. */
const cellOf = (p: LatLng): LatLng => ({
  latitude: Math.round(p.latitude * 100) / 100,
  longitude: Math.round(p.longitude * 100) / 100,
});

function lookup(unique: readonly LatLng[], minutes: ReadonlyArray<ReadonlyArray<number>>): Drive {
  const at = new Map(unique.map((p, i) => [keyOf(p), i]));
  return (from, to) => {
    const row = at.get(keyOf(from));
    const column = at.get(keyOf(to));
    if (row === undefined || column === undefined)
      throw new Error(`no drive was read for ${keyOf(from)} to ${keyOf(to)}`);
    return minutes[row]![column]!;
  };
}

/** The app's straight-line estimate, whole minutes, as it falls back to with no road table. */
export async function estimateDrive(places: readonly LatLng[]): Promise<Drive> {
  const unique = uniqueOf(places);
  const legs = await estimateTravelTime().legs(unique);
  return lookup(
    unique,
    legs.map((row) => row.map((leg) => leg!.minutes)),
  );
}

/** Seconds from each place to each other, from the table at `base`, in blocks of at most 100 places. */
async function tableSeconds(base: string, places: readonly LatLng[]): Promise<number[][]> {
  const seconds = places.map(() => places.map(() => 0));
  for (let from = 0; from < places.length; from += BLOCK) {
    for (let to = 0; to < places.length; to += BLOCK) {
      const sources = places.slice(from, from + BLOCK);
      const destinations = places.slice(to, to + BLOCK);
      const coordinates = [...sources, ...destinations].map((p) => `${p.longitude},${p.latitude}`).join(';');
      const indices = (start: number, count: number) =>
        Array.from({ length: count }, (_, i) => start + i).join(';');
      const url =
        `${base.replace(/\/$/, '')}/table/v1/driving/${coordinates}?annotations=duration` +
        `&sources=${indices(0, sources.length)}&destinations=${indices(sources.length, destinations.length)}`;
      const response = await benchFetch(url);
      const body = (await response.json()) as { code?: string; durations?: Array<Array<number | null>> };
      if (!response.ok || body.code !== 'Ok' || !body.durations)
        throw new Error(`the road table answered ${response.status} ${body.code ?? ''} for ${url}`);
      body.durations.forEach((row, i) =>
        row.forEach((value, j) => {
          if (value === null)
            throw new Error(
              `the road table knows no road from ${keyOf(sources[i]!)} to ${keyOf(destinations[j]!)}`,
            );
          seconds[from + i]![to + j] = value;
        }),
      );
    }
  }
  return seconds;
}

/** The real drive: the table's road time between the places' own coordinates, in minutes. */
export async function roadDrive(base: string, places: readonly LatLng[]): Promise<Drive> {
  const unique = uniqueOf(places);
  const seconds = await tableSeconds(base, unique);
  return lookup(
    unique,
    seconds.map((row) => row.map((value) => value / 60)),
  );
}

/** The table as the app reads it: asked in cells, whole minutes, and the estimate inside one cell. */
export async function cellRoadDrive(base: string, places: readonly LatLng[]): Promise<Drive> {
  const unique = uniqueOf(places);
  const cells = uniqueOf(unique.map(cellOf));
  const road = lookup(
    cells,
    (await tableSeconds(base, cells)).map((row) => row.map((value) => Math.round(value / 60))),
  );
  const estimate = await estimateDrive(unique);
  return (from, to) => {
    const a = cellOf(from);
    const b = cellOf(to);
    return keyOf(a) === keyOf(b) ? estimate(from, to) : road(a, b);
  };
}

/** The drives a variant's month is read with: see the file's head. */
export function benchDrives(roads: string | undefined, booksWithRoads: boolean): Drives {
  if (!roads) return { planned: estimateDrive, real: estimateDrive };
  return {
    planned: (places) => (booksWithRoads ? cellRoadDrive(roads, places) : estimateDrive(places)),
    real: (places) => roadDrive(roads, places),
  };
}

/** What the app asked of a road table while a month played: requests, those answered, and those that failed. */
export interface TableWatch {
  asks: number;
  answered: number;
  failed: number;
}

/**
 * Run `work` with the app's road table set to `roads` (`HANDY_OSRM_URL`), or to none at all when
 * `roads` is undefined, and put the environment back after. A month booked on the estimate must
 * not inherit a table from the shell it runs in, so none is not the same as leaving it alone. Every
 * table request the app sends, to whatever address, is counted in the watch as it goes; the bench's
 * own reads of the table (`benchFetch`) are not.
 */
export async function withRoadTable<T>(
  roads: string | undefined,
  work: (watch: TableWatch) => Promise<T>,
): Promise<{ result: T; watch: TableWatch }> {
  const before = process.env.HANDY_OSRM_URL;
  const appFetch = globalThis.fetch;
  const watch: TableWatch = { asks: 0, answered: 0, failed: 0 };
  if (roads) process.env.HANDY_OSRM_URL = roads;
  else delete process.env.HANDY_OSRM_URL;
  globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const url = input instanceof Request ? input.url : String(input);
    if (!url.includes('/table/v1/')) return appFetch(input, init);
    watch.asks += 1;
    try {
      const response = await appFetch(input, init);
      if (response.ok) watch.answered += 1;
      else watch.failed += 1;
      return response;
    } catch (error) {
      watch.failed += 1;
      throw error;
    }
  }) as typeof fetch;
  try {
    return { result: await work(watch), watch };
  } finally {
    globalThis.fetch = appFetch;
    if (before === undefined) delete process.env.HANDY_OSRM_URL;
    else process.env.HANDY_OSRM_URL = before;
  }
}
