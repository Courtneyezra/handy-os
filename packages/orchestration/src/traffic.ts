/**
 * Google's traffic times for one booked day (HAO-1822 part 6, under the captain's answer on HAO-876:
 * our own road table chooses, Google's traffic check runs on each booked day).
 *
 * This is the only code that sends a job's position to a company outside our network. It runs only
 * when `routing.outside_provider` is `google_traffic` and an allocation strategy is on, and it sends
 * the day's stops and the handyman's base as coordinates rounded to a cell of 0.01 degrees (about a
 * kilometre), the day's first departure time and a field mask: no door, postcode, name, job or
 * customer reference. Google's answer is never stored: a traffic time belongs to one departure.
 *
 * The check can only slow a drive. Each pair keeps the larger of our table's minutes and Google's, so
 * a quiet-road answer never promises a customer a tighter day than our own table does. A key that is
 * missing, a day that is not ahead, more stops than one matrix holds, a wait past the deadline or any
 * failure leaves the day on our own table.
 */
import type { DriveTable } from '@handy-os/domain';
import { ukInstant } from '@handy-os/scheduling';
import type { TravelPlace } from './travel';

/** The one address this module will ask. */
export const ROUTES_MATRIX_URL = 'https://routes.googleapis.com/distanceMatrix/v2:computeRouteMatrix';
/** A traffic-aware matrix holds at most 625 elements: 25 origins by 25 destinations. */
export const MAX_TRAFFIC_STOPS = 25;
/** The first drive of the day leaves at this UK wall time: the morning peak, the slowest the day is asked at. */
export const TRAFFIC_DEPARTURE = '08:00';
/** Google answers a departure time only a little way ahead. */
const MAX_DAYS_AHEAD = 90;
/** One wait for every traffic call of one locked booking operation, however many days it weighs. */
export const TRAFFIC_BUDGET_MS = 4000;

export interface TrafficCheck {
  /** Row i to column j, in whole minutes. Null when Google has no route. Rejects when the check fails. */
  legs(
    points: ReadonlyArray<{ latitude: number; longitude: number }>,
    departAt: Date,
    deadline?: AbortSignal,
  ): Promise<ReadonlyArray<ReadonlyArray<number | null>>>;
}

type RoutesFetch = (
  url: string,
  init: { method: 'POST'; headers: Record<string, string>; body: string; signal: AbortSignal },
) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>;

/** About a kilometre: the same cell the road table is asked with. */
const cellOf = (degrees: number): number => Math.round(degrees * 100) / 100;

interface MatrixElement {
  originIndex?: number;
  destinationIndex?: number;
  duration?: string;
  condition?: string;
}

/** Google's Routes API, asked with the key address search already uses. `fetchImpl` is the tests' fake. */
export function googleTrafficCheck(apiKey: string, fetchImpl: RoutesFetch = globalThis.fetch): TrafficCheck {
  return {
    async legs(points, departAt, deadline) {
      if (points.length === 0) return [];
      const waypoints = points.map((point) => ({
        waypoint: {
          location: { latLng: { latitude: cellOf(point.latitude), longitude: cellOf(point.longitude) } },
        },
      }));
      const response = await fetchImpl(ROUTES_MATRIX_URL, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-goog-api-key': apiKey,
          'x-goog-fieldmask': 'originIndex,destinationIndex,duration,condition',
        },
        body: JSON.stringify({
          origins: waypoints,
          destinations: waypoints,
          travelMode: 'DRIVE',
          routingPreference: 'TRAFFIC_AWARE',
          departureTime: departAt.toISOString(),
        }),
        signal: deadline ?? AbortSignal.timeout(TRAFFIC_BUDGET_MS),
      });
      if (!response.ok) throw new Error(`the traffic check answered ${response.status}`);
      const body = (await response.json()) as unknown;
      if (!Array.isArray(body)) throw new Error('the traffic check did not answer');
      const grid: Array<Array<number | null>> = points.map(() => points.map(() => null));
      for (const element of body as MatrixElement[]) {
        const { originIndex: i, destinationIndex: j } = element;
        if (i === undefined || j === undefined || !grid[i] || element.condition !== 'ROUTE_EXISTS') continue;
        const seconds = Number.parseFloat(element.duration ?? '');
        if (Number.isFinite(seconds) && seconds >= 0) grid[i]![j] = Math.ceil(seconds / 60);
      }
      return grid;
    },
  };
}

/** The check, when the host has the Google Maps key; otherwise none, and nothing is ever asked. */
export function configuredTrafficCheck(): TrafficCheck | null {
  const key = process.env.GOOGLE_MAPS_API_KEY?.trim();
  return key ? googleTrafficCheck(key) : null;
}

/**
 * What one booking operation (one locked transaction) may spend on Google: one wait, shared by every
 * day it weighs, and each distinct day asked once. The days are weighed one after another, so
 * without it a slow answer costs a wait for every day in turn.
 */
export interface TrafficBudget {
  signal: AbortSignal;
  answers: Map<string, Promise<ReadonlyArray<ReadonlyArray<number | null>> | null>>;
}

const budgets = new WeakMap<object, TrafficBudget>();

/** The operation's budget, started by its first traffic call. `operation` is its transaction scope. */
export function trafficBudgetOf(operation: object): TrafficBudget {
  let budget = budgets.get(operation);
  if (!budget) {
    budget = { signal: AbortSignal.timeout(TRAFFIC_BUDGET_MS), answers: new Map() };
    budgets.set(operation, budget);
  }
  return budget;
}

const located = (place: TravelPlace): place is TravelPlace & { latitude: number; longitude: number } =>
  place.latitude != null &&
  place.longitude != null &&
  Number.isFinite(place.latitude) &&
  Number.isFinite(place.longitude);

/**
 * `own`, with each drive between this day's stops raised to Google's traffic time where that is
 * longer. `places` is the day's stops, his base and the candidate: nothing of another day is sent.
 */
export async function trafficCheckedDrive(
  own: DriveTable,
  places: readonly TravelPlace[],
  day: string,
  now: Date,
  check: TrafficCheck | null,
  budget?: TrafficBudget,
): Promise<DriveTable> {
  if (!check || budget?.signal.aborted) return own;
  const departAt = ukInstant(day, TRAFFIC_DEPARTURE);
  const ahead = (departAt.getTime() - now.getTime()) / 86_400_000;
  if (ahead <= 0 || ahead > MAX_DAYS_AHEAD) return own;

  // One row for each distinct cell: two stops in the same cell share a drive of nothing.
  const cells = new Map<string, { latitude: number; longitude: number }>();
  const cellKey = new Map<string, string>();
  for (const place of places) {
    if (!located(place)) continue;
    const key = `${cellOf(place.latitude).toFixed(2)},${cellOf(place.longitude).toFixed(2)}`;
    cellKey.set(place.id, key);
    if (!cells.has(key))
      cells.set(key, { latitude: cellOf(place.latitude), longitude: cellOf(place.longitude) });
  }
  const keys = [...cells.keys()];
  if (keys.length < 2 || keys.length > MAX_TRAFFIC_STOPS) return own;

  const ask = () =>
    check
      .legs(
        keys.map((key) => cells.get(key)!),
        departAt,
        budget?.signal,
      )
      .catch(() => null);
  const answerKey = `${day}|${keys.join(';')}`;
  let answer = budget?.answers.get(answerKey);
  if (!answer) {
    answer = ask();
    budget?.answers.set(answerKey, answer);
  }
  const grid = await answer;
  if (!grid) return own;
  const at = new Map(keys.map((key, index) => [key, index]));
  return {
    minutes(fromId, toId) {
      const base = own.minutes(fromId, toId);
      const from = at.get(cellKey.get(fromId) ?? '');
      const to = at.get(cellKey.get(toId) ?? '');
      const traffic =
        from === undefined || to === undefined || from === to ? null : (grid[from]?.[to] ?? null);
      if (traffic === null) return base;
      return base === null ? traffic : Math.max(base, traffic);
    },
  };
}
