/**
 * How a played month's drives are read (`Drives`), and the real road table a road-times run reads
 * them from.
 *
 * Without a road table, the diary's belief and the van's real drive are both the app's straight-line
 * estimate, walked in booking order, as the bench has always read them. With one (`--roads`, our own
 * OSRM image), every variant's days really run on the table's road times, asked at each place's own
 * coordinates, so a variant booked on the estimate meets the roads it did not see. The belief is then
 * the app's own: each day as the handyman's Day returned it, and each drive as the app's own reader
 * gives it under the variant's strategy (the play reads both; `Itinerary` in score.ts).
 */
import { get as httpGet, type IncomingMessage } from 'node:http';
import { get as httpsGet } from 'node:https';
import { estimateTravelTime } from '@handy-os/orchestration';
import type { LatLng } from '@handy-os/scheduling';
import { placeKey, type Drive } from './day-walk';
import type { RoutingCall, TableCall } from './road-quote';

export interface Drives {
  /**
   * What the diary believes each drive takes, with no road table: the estimate, in booking order.
   * Null with a road table, where each day is believed as the app plans it.
   */
  planned: ((places: readonly LatLng[]) => Promise<Drive>) | null;
  /** What each drive really takes, before traffic. */
  real(places: readonly LatLng[]): Promise<Drive>;
}

/**
 * How long one of the bench's reads may take, in milliseconds. The table answers a block in well
 * under a second; a table that took the connection and went silent must fail the month with the
 * read named, long before the job's own time limit stops it with nothing said.
 */
const TABLE_READ_DEADLINE_MS = 30_000;

/**
 * The bench's own request to the table: its status and its body read as JSON, null when it is not.
 * Each goes on a connection of its own, never a pooled one. osrm-routed closes a connection left idle
 * five seconds, while the platform fetch keeps one three seconds by timers a busy month's play
 * starves, so a read could go out on a connection the table was closing and fail with "other side
 * closed". Node's own client, not the fetch `withRoadTable` counts, so the bench's reads are never
 * counted as the app's. Past `deadlineMs` the connection is dropped and the read fails, naming it.
 */
function benchGet(url: string, deadlineMs: number): Promise<{ status: number; body: unknown }> {
  const get = url.startsWith('https:') ? httpsGet : httpGet;
  const signal = AbortSignal.timeout(deadlineMs);
  return new Promise((resolve, reject) => {
    const failed = (error: Error) =>
      reject(
        signal.aborted
          ? new Error(`the road table did not answer within ${deadlineMs} ms: ${url}`, { cause: error })
          : error,
      );
    const answer = (response: IncomingMessage) => {
      let text = '';
      response.setEncoding('utf8');
      response.on('data', (chunk: string) => (text += chunk));
      response.on('error', failed);
      response.on('end', () => {
        let body: unknown = null;
        try {
          body = JSON.parse(text);
        } catch {
          // A body that is not JSON is reported below with the status and the request.
        }
        resolve({ status: response.statusCode ?? 0, body });
      });
    };
    get(url, { agent: false, signal }, answer).on('error', failed);
  });
}
/** OSRM answers a table of up to 100 places a side (`--max-table-size` in deploy/osrm); blocks of 50 keep a request to 100. */
const BLOCK = 50;

const uniqueOf = (places: readonly LatLng[]) => [...new Map(places.map((p) => [placeKey(p), p])).values()];

function lookup(unique: readonly LatLng[], minutes: ReadonlyArray<ReadonlyArray<number>>): Drive {
  const at = new Map(unique.map((p, i) => [placeKey(p), i]));
  return (from, to) => {
    const row = at.get(placeKey(from));
    const column = at.get(placeKey(to));
    if (row === undefined || column === undefined)
      throw new Error(`no drive was read for ${placeKey(from)} to ${placeKey(to)}`);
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
async function tableSeconds(
  base: string,
  places: readonly LatLng[],
  deadlineMs: number,
): Promise<number[][]> {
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
      const answered = await benchGet(url, deadlineMs);
      const body = answered.body as { code?: string; durations?: Array<Array<number | null>> } | null;
      if (answered.status !== 200 || body?.code !== 'Ok' || !body.durations)
        throw new Error(`the road table answered ${answered.status} ${body?.code ?? ''} for ${url}`);
      body.durations.forEach((row, i) =>
        row.forEach((value, j) => {
          if (value === null)
            throw new Error(
              `the road table knows no road from ${placeKey(sources[i]!)} to ${placeKey(destinations[j]!)}`,
            );
          seconds[from + i]![to + j] = value;
        }),
      );
    }
  }
  return seconds;
}

/** The real drive: the table's road time between the places' own coordinates, in minutes. */
export async function roadDrive(
  base: string,
  places: readonly LatLng[],
  deadlineMs = TABLE_READ_DEADLINE_MS,
): Promise<Drive> {
  const unique = uniqueOf(places);
  const seconds = await tableSeconds(base, unique, deadlineMs);
  return lookup(
    unique,
    seconds.map((row) => row.map((value) => value / 60)),
  );
}

/** The drives a variant's month is read with: see the file's head. */
export function benchDrives(roads: string | undefined): Drives {
  if (!roads) return { planned: estimateDrive, real: estimateDrive };
  return { planned: null, real: (places) => roadDrive(roads, places) };
}

/** What the app asked of a road table while a month played: requests, those answered, and those that failed. */
export interface TableWatch {
  asks: number;
  answered: number;
  failed: number;
  /**
   * While a quote's tier read is watched, each routing call it makes, in order (`roadBackedRead`):
   * the play sets a list and records its VROOM calls, and each table request is added as it is sent.
   * Null when no read is watched.
   */
  calls: RoutingCall[] | null;
}

/**
 * Run `work` with the app's road table set to `roads` (`HANDY_OSRM_URL`), or to none at all when
 * `roads` is undefined, and put the environment back after. A month booked on the estimate must
 * not inherit a table from the shell it runs in, so none is not the same as leaving it alone. Every
 * table request the app sends, to whatever address, is counted in the watch as it goes; the bench's
 * own reads of the table (`benchGet`) are not.
 */
export async function withRoadTable<T>(
  roads: string | undefined,
  work: (watch: TableWatch) => Promise<T>,
): Promise<{ result: T; watch: TableWatch }> {
  const before = process.env.HANDY_OSRM_URL;
  const appFetch = globalThis.fetch;
  const watch: TableWatch = { asks: 0, answered: 0, failed: 0, calls: null };
  if (roads) process.env.HANDY_OSRM_URL = roads;
  else delete process.env.HANDY_OSRM_URL;
  globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const url = input instanceof Request ? input.url : String(input);
    if (!url.includes('/table/v1/')) return appFetch(input, init);
    watch.asks += 1;
    const call: TableCall = {
      kind: 'table',
      coords: decodeURIComponent(url.split('/table/v1/driving/')[1]?.split('?')[0] ?? '').split(';'),
      durations: null,
    };
    watch.calls?.push(call);
    try {
      const response = await appFetch(input, init);
      if (response.ok) watch.answered += 1;
      else watch.failed += 1;
      // Read from a copy before the app reads its own, so the answer is kept before the app goes on.
      if (response.ok && watch.calls) {
        const body = (await response
          .clone()
          .json()
          .catch(() => null)) as { code?: string; durations?: Array<Array<number | null>> } | null;
        if (body?.code === 'Ok' && Array.isArray(body.durations)) call.durations = body.durations;
      }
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
