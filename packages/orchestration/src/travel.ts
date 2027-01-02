/**
 * Travel time for the suggested day. A customer's location stays here: the only provider that may
 * be asked is a self-hosted OSRM, on this machine, a private network, or a host the operator names
 * in `HANDY_OSRM_ALLOWED_HOSTS` (none by default). Anything else is refused. It is asked only with
 * coordinates rounded to a cell of about a kilometre, never a door or a postcode. With no base URL
 * configured, the drive is estimated on this machine and nothing is asked at all.
 *
 * The road table is part of the booking engine's road-times step, so it is asked only while
 * `allocation.strategy` names a packer strategy. The drive cache is read first whatever the strategy;
 * under `as_built` the table is never asked, and a drive the cache does not hold is estimated
 * whatever `HANDY_OSRM_URL` names. What the table answered while a strategy was on was never kept,
 * so switching back to `as_built` leaves the cache as it was: drives cached before are still read.
 *
 * Measured drives are kept by postcode sector (`NG1 1`) or a coordinate cell of about a kilometre.
 * The same sector is never stored as a pair, and the ten-minute same-district assumption is never
 * stored as if it had been measured.
 */
import { randomUUID } from 'node:crypto';
import { systemActor, type TravelTimeSource } from '@handy-os/contracts';
import { appendEvent, schema, type BusinessScope } from '@handy-os/db';
import { locationKey, postcodeDistrict, type DriveTable } from '@handy-os/domain';
import { distanceMiles, type LatLng } from '@handy-os/scheduling';
import { and, eq, inArray } from 'drizzle-orm';
import { readAllocationSettings } from './settings';

const { travelTimes } = schema;

/** A local stand-in for a town drive, miles per hour, when no self-hosted table is configured. */
const ESTIMATE_SPEED_MPH = 22;
const METRES_PER_MILE = 1609.344;
/** Two stops in one postcode district, with nothing measured and no coordinates to estimate from. */
const SAME_AREA_DRIVE_MINUTES = 10;
/** How long the self-hosted table is waited for before the drive is estimated instead. */
const OSRM_TIMEOUT_MS = 3000;

/** One wait for the self-hosted table, shared by every drive asked for under it. */
export const routingDeadline = (): AbortSignal => AbortSignal.timeout(OSRM_TIMEOUT_MS);

const ROUTING = systemActor('routing');

export class OutsideRoutingError extends Error {
  constructor(
    readonly host: string,
    message = `routing host ${host} is not ours; a customer's location is not sent there`,
  ) {
    super(message);
    this.name = 'OutsideRoutingError';
  }
}

/** The hosts the operator has named as our own routing table, from `HANDY_OSRM_ALLOWED_HOSTS`. */
function allowedRoutingHosts(): string[] {
  return (process.env.HANDY_OSRM_ALLOWED_HOSTS ?? '')
    .split(',')
    .map((host) => host.trim().toLowerCase().replace(/\.$/, ''))
    .filter(Boolean);
}

const octets = (host: string): number[] | null => {
  const parts = host.split('.');
  if (parts.length !== 4 || !parts.every((part) => /^\d{1,3}$/.test(part))) return null;
  const numbers = parts.map(Number);
  return numbers.every((n) => n <= 255) ? numbers : null;
};

/** Loopback, a private network (RFC 1918), or the shared space a tailnet uses (100.64.0.0/10). */
const privateHost = (host: string): boolean => {
  if (host === 'localhost' || host.endsWith('.localhost')) return true;
  const v4 = octets(host);
  if (v4) {
    const [a = -1, b = -1] = v4;
    return (
      a === 127 ||
      a === 10 ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127)
    );
  }
  if (!host.startsWith('[') || !host.endsWith(']')) return false;
  const v6 = host.slice(1, -1);
  return v6 === '::1' || /^f[cd][0-9a-f]{0,2}:/.test(v6) || /^fe[89ab][0-9a-f]?:/.test(v6);
};

/**
 * Refuse anything but our own OSRM: a host on this machine or a private network, or one the
 * operator has named. Runs before a request is made, so a refused host is never asked.
 */
export function assertSelfHosted(baseUrl: string, allowed: readonly string[] = allowedRoutingHosts()): URL {
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    throw new OutsideRoutingError(baseUrl);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new OutsideRoutingError(url.protocol);
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  if (!privateHost(host) && !allowed.includes(host)) throw new OutsideRoutingError(host);
  return url;
}

export interface TravelLeg {
  minutes: number;
  metres: number;
}

export interface TravelTimeProvider {
  readonly source: TravelTimeSource;
  /** Row i to column j. Null when that drive is not known. Gives up when `deadline` passes. */
  legs(
    points: readonly LatLng[],
    deadline?: AbortSignal,
  ): Promise<ReadonlyArray<ReadonlyArray<TravelLeg | null>>>;
}

type TravelFetch = (
  url: string,
  init: { signal: AbortSignal },
) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>;

const estimateLeg = (from: LatLng, to: LatLng): TravelLeg => {
  const miles = distanceMiles(from, to);
  return {
    minutes: Math.round((miles / ESTIMATE_SPEED_MPH) * 60),
    metres: Math.max(0, Math.round(miles * METRES_PER_MILE)),
  };
};

/** The stand-in used in tests, and whenever no self-hosted table is configured. It asks nothing. */
export function estimateTravelTime(): TravelTimeProvider {
  return {
    source: 'estimate',
    async legs(points) {
      return points.map((from, row) =>
        points.map((to, column) => (row === column ? { minutes: 0, metres: 0 } : estimateLeg(from, to))),
      );
    },
  };
}

interface TableBody {
  code?: string;
  durations?: Array<Array<number | null>>;
  distances?: Array<Array<number | null>>;
}

/** About a kilometre: the cell a drive is kept by. A door is never sent. */
const cell = (degrees: number): string => (Math.round(degrees * 100) / 100).toFixed(2);

const tableUrl = (baseUrl: string, points: readonly LatLng[]): string => {
  const root = assertSelfHosted(baseUrl);
  const prefix = root.href.endsWith('/') ? root.href : `${root.href}/`;
  const coords = points.map((point) => `${cell(point.longitude)},${cell(point.latitude)}`).join(';');
  return `${prefix}table/v1/driving/${coords}?annotations=duration,distance`;
};

/**
 * A self-hosted OSRM table. A host that is not ours is refused on every call, before any request.
 * `fetchImpl` is the tests' fake; production uses the platform fetch.
 */
export function osrmTravelTime(
  baseUrl: string,
  fetchImpl: TravelFetch = globalThis.fetch,
): TravelTimeProvider {
  return {
    source: 'osrm',
    async legs(points, deadline) {
      if (points.length === 0) return [];
      const response = await fetchImpl(tableUrl(baseUrl, points), { signal: deadline ?? routingDeadline() });
      if (!response.ok) throw new Error(`the routing table answered ${response.status}`);
      const body = (await response.json()) as TableBody;
      if (body.code !== 'Ok' || !body.durations) throw new Error('the routing table did not answer');
      return body.durations.map((row, i) =>
        row.map((seconds, j) => {
          if (seconds === null || !Number.isFinite(seconds) || seconds < 0) return null;
          const metres = body.distances?.[i]?.[j];
          return {
            minutes: Math.round(seconds / 60),
            metres:
              typeof metres === 'number' && Number.isFinite(metres) && metres >= 0 ? Math.round(metres) : 0,
          };
        }),
      );
    },
  };
}

/**
 * Checked once when a process starts: a `HANDY_OSRM_URL` that is not ours stops the api or the
 * worker from starting at all, rather than leaving every drive to the estimate unnoticed.
 */
export function assertRoutingConfigured(): void {
  const base = process.env.HANDY_OSRM_URL?.trim();
  if (!base) return;
  try {
    assertSelfHosted(base);
  } catch (error) {
    if (!(error instanceof OutsideRoutingError)) throw error;
    throw new OutsideRoutingError(
      error.host,
      `HANDY_OSRM_URL names ${error.host}, which is not a routing table of ours: use localhost, a private network address, or a host listed in HANDY_OSRM_ALLOWED_HOSTS`,
    );
  }
}

/**
 * The table `HANDY_OSRM_URL` names while a packer strategy is on, otherwise the local estimate.
 * Nothing is asked until a drive is. Reads the strategy only when a table is named.
 */
export async function configuredTravelTime(scope: BusinessScope): Promise<TravelTimeProvider> {
  const base = process.env.HANDY_OSRM_URL?.trim();
  if (!base) return estimateTravelTime();
  const { strategy } = await readAllocationSettings(scope);
  return strategy === 'as_built' ? estimateTravelTime() : osrmTravelTime(base);
}

export interface TravelPlace {
  id: string;
  postcode?: string | null;
  latitude?: number | null;
  longitude?: number | null;
}

interface Cell {
  id: string;
  key: string | null;
  district: string | null;
  point: LatLng | null;
}

const pairKey = (from: string, to: string) => `${from}\0${to}`;

const pointOf = (place: TravelPlace): LatLng | null =>
  place.latitude != null &&
  place.longitude != null &&
  Number.isFinite(place.latitude) &&
  Number.isFinite(place.longitude)
    ? { latitude: place.latitude, longitude: place.longitude }
    : null;

const canStore = (leg: TravelLeg): boolean =>
  leg.minutes >= 0 && leg.minutes <= 24 * 60 && leg.metres >= 0 && leg.metres <= 2_000_000_000;

/**
 * Directed minutes between the places, from the cache, then a provider, then a same-district
 * assumption. A provider that fails or is refused, or a `deadline` that has passed, leaves the drive to the
 * estimate. With no `provider` named, it is the configured one (`configuredTravelTime`). `persist`
 * writes a pair a named provider measured that was not already cached; an estimate is never stored,
 * so it never stands in for a measured drive, and neither is the configured road table's answer, so
 * switching the strategy off leaves the cache as it was. A read passes false.
 */
export async function driveMinutes(
  scope: BusinessScope,
  places: readonly TravelPlace[],
  options: { provider?: TravelTimeProvider; persist?: boolean; deadline?: AbortSignal } = {},
): Promise<DriveTable> {
  const provider = options.provider ?? (await configuredTravelTime(scope));
  const cells = new Map<string, Cell>();
  for (const place of places) {
    const point = pointOf(place);
    cells.set(place.id, {
      id: place.id,
      key: locationKey(place.postcode, point),
      district: place.postcode ? postcodeDistrict(place.postcode) : null,
      point,
    });
  }

  const cache = new Map<string, TravelLeg>();
  const keys = [
    ...new Set([...cells.values()].map((cell) => cell.key).filter((key): key is string => key !== null)),
  ];
  if (keys.length) {
    const rows = await scope.tx
      .select({
        fromKey: travelTimes.fromKey,
        toKey: travelTimes.toKey,
        minutes: travelTimes.minutes,
        metres: travelTimes.metres,
      })
      .from(travelTimes)
      .where(
        and(
          eq(travelTimes.businessId, scope.businessId),
          inArray(travelTimes.fromKey, keys),
          inArray(travelTimes.toKey, keys),
        ),
      );
    for (const row of rows)
      cache.set(pairKey(row.fromKey, row.toKey), { minutes: row.minutes, metres: row.metres });
  }

  const reps = new Map<string, LatLng>();
  for (const cell of cells.values())
    if (cell.key && cell.point && !reps.has(cell.key)) reps.set(cell.key, cell.point);
  const measured = new Map<string, TravelLeg | null>();
  const located = [...reps.keys()];
  const missing = located.some((from) => located.some((to) => from !== to && !cache.has(pairKey(from, to))));
  if (missing && located.length >= 2 && !options.deadline?.aborted) {
    const matrix = await provider
      .legs(
        located.map((key) => reps.get(key)!),
        options.deadline,
      )
      .catch(() => []);
    located.forEach((from, row) => {
      located.forEach((to, column) => {
        if (row === column || cache.has(pairKey(from, to))) return;
        const leg = matrix[row]?.[column];
        if (leg !== undefined) measured.set(pairKey(from, to), leg);
      });
    });
  }

  if (options.persist && options.provider && provider.source !== 'estimate') {
    for (const [key, leg] of measured) {
      if (!leg || !canStore(leg)) continue;
      const split = key.indexOf('\0');
      const fromKey = key.slice(0, split);
      const toKey = key.slice(split + 1);
      if (!fromKey || !toKey || fromKey === toKey || cache.has(key)) continue;
      await remember(scope, fromKey, toKey, leg, provider.source);
      cache.set(key, leg);
    }
  }

  return {
    minutes(fromId, toId) {
      if (fromId === toId) return 0;
      const from = cells.get(fromId);
      const to = cells.get(toId);
      if (!from || !to) return null;
      if (from.key && to.key && from.key !== to.key) {
        const stored = cache.get(pairKey(from.key, to.key));
        if (stored) return stored.minutes;
        const asked = measured.get(pairKey(from.key, to.key));
        if (asked !== undefined) return asked ? asked.minutes : null;
      }
      if (from.point && to.point) return estimateLeg(from.point, to.point).minutes;
      if (from.key && to.key && (from.key === to.key || (from.district && from.district === to.district)))
        return SAME_AREA_DRIVE_MINUTES;
      return null;
    },
  };
}

async function remember(
  scope: BusinessScope,
  fromKey: string,
  toKey: string,
  leg: TravelLeg,
  source: TravelTimeSource,
): Promise<void> {
  const id = randomUUID();
  const [row] = await scope.tx
    .insert(travelTimes)
    .values({
      id,
      businessId: scope.businessId,
      fromKey,
      toKey,
      minutes: leg.minutes,
      metres: leg.metres,
      source,
    })
    .onConflictDoNothing({ target: [travelTimes.businessId, travelTimes.fromKey, travelTimes.toKey] })
    .returning({ id: travelTimes.id });
  if (!row) return;
  await appendEvent(scope, {
    type: 'travel.recorded',
    actor: ROUTING,
    subjectId: row.id,
    payload: { fromKey, toKey, minutes: leg.minutes, source },
    idempotencyKey: `travel.recorded:${fromKey}:${toKey}:${leg.minutes}`,
  });
}
