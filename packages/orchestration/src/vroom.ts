/**
 * The routing sidecar's client: VROOM behind vroom-express (TECHNICAL-DECISIONS.md decision 15,
 * `deploy/vroom`). It orders a handyman's day; it never looks a road up. Every problem carries its
 * own duration matrix, built from the travel provider in `./travel.ts`, so the sidecar is sent
 * matrix indices and seconds, never a coordinate, a postcode or a door.
 *
 * Like the OSRM table, only a sidecar of ours may be asked: a host on this machine or a private
 * network (Railway's `*.railway.internal` included), or one the operator names in
 * `HANDY_VROOM_ALLOWED_HOSTS` (none by default). Anything else is refused before a request is
 * made. With no `HANDY_VROOM_URL` there is no solver, and the suggested days are estimated on this
 * machine (`./suggest-slots.ts`).
 */
import { assertSelfHosted, routingDeadline } from './travel';

/** One handyman's day as VROOM reads it: he leaves his base and comes back to it. */
export interface VroomVehicle {
  id: number;
  start_index: number;
  end_index: number;
  skills?: number[];
  /** Seconds from the start of the day. */
  time_window?: [number, number];
}

/** A visit: where in the matrix it is, and how long it takes on site, in seconds. */
export interface VroomJob {
  time_windows?: Array<[number, number]>;
  id: number;
  location_index: number;
  service: number;
  skills?: number[];
}

export interface VroomProblem {
  vehicles: VroomVehicle[];
  jobs: VroomJob[];
  /** Seconds from row to column. */
  matrices: { car: { durations: number[][] } };
}

export interface VroomStep {
  type: string;
  job?: number;
  arrival: number;
  duration: number;
}

export interface VroomRouteResult {
  vehicle: number;
  cost: number;
  /** Travel only, in seconds: time on site is `service`, which this reader does not need. */
  duration: number;
  steps: VroomStep[];
}

export interface VroomSolution {
  code: number;
  summary?: { cost: number; duration: number; unassigned: number };
  routes: VroomRouteResult[];
  unassigned: Array<{ id: number }>;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const isNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const isInt = (value: unknown): value is number => Number.isInteger(value);

function readStep(value: unknown): VroomStep | null {
  if (!isRecord(value) || typeof value.type !== 'string') return null;
  if (!isNumber(value.arrival) || !isNumber(value.duration)) return null;
  if (value.job !== undefined && !isInt(value.job)) return null;
  return {
    type: value.type,
    arrival: value.arrival,
    duration: value.duration,
    ...(value.job !== undefined ? { job: value.job as number } : {}),
  };
}

function readRoute(value: unknown): VroomRouteResult | null {
  if (!isRecord(value) || !isInt(value.vehicle) || !isNumber(value.cost) || !isNumber(value.duration))
    return null;
  if (!Array.isArray(value.steps)) return null;
  const steps = value.steps.map(readStep);
  if (steps.some((step) => step === null)) return null;
  return { vehicle: value.vehicle, cost: value.cost, duration: value.duration, steps: steps as VroomStep[] };
}

/** What vroom-express answered, read field by field; null when it is not a solution. */
export function readVroomSolution(body: unknown): VroomSolution | null {
  if (!isRecord(body) || !isInt(body.code)) return null;
  const routes = (Array.isArray(body.routes) ? body.routes : []).map(readRoute);
  if (routes.some((route) => route === null)) return null;
  const unassignedRaw = Array.isArray(body.unassigned) ? body.unassigned : [];
  if (!unassignedRaw.every((item) => isRecord(item) && isInt(item.id))) return null;
  const summary = body.summary;
  return {
    code: body.code,
    ...(isRecord(summary) && isNumber(summary.cost) && isNumber(summary.duration) && isInt(summary.unassigned)
      ? { summary: { cost: summary.cost, duration: summary.duration, unassigned: summary.unassigned } }
      : {}),
    routes: routes as VroomRouteResult[],
    unassigned: unassignedRaw.map((item) => ({ id: (item as { id: number }).id })),
  };
}

export class VroomError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'VroomError';
  }
}

export interface VroomSolver {
  solve(problem: VroomProblem, deadline?: AbortSignal): Promise<VroomSolution>;
}

export type VroomFetch = (
  url: string,
  init: { method: 'POST'; headers: Record<string, string>; body: string; signal: AbortSignal },
) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>;

/** Railway's private network: a name under it resolves only inside the project (decision 19). */
const RAILWAY_PRIVATE = '.railway.internal';

/**
 * The hosts the operator has named as our own sidecar, from `HANDY_VROOM_ALLOWED_HOSTS`, and the
 * sidecar's own name on Railway's private network, which nothing outside the project can resolve.
 */
function allowedVroomHosts(baseUrl: string): string[] {
  const named = (process.env.HANDY_VROOM_ALLOWED_HOSTS ?? '')
    .split(',')
    .map((host) => host.trim().toLowerCase().replace(/\.$/, ''))
    .filter(Boolean);
  let host = '';
  try {
    host = new URL(baseUrl).hostname.toLowerCase().replace(/\.$/, '');
  } catch {
    // assertSelfHosted refuses it.
  }
  return host.endsWith(RAILWAY_PRIVATE) ? [...named, host] : named;
}

/**
 * A self-hosted vroom-express. A host that is not ours is refused on every call, before any
 * request. `fetchImpl` is the tests' fake, answering from a recorded solution; production uses the
 * platform fetch.
 */
export function vroomRouting(baseUrl: string, fetchImpl: VroomFetch = globalThis.fetch): VroomSolver {
  return {
    async solve(problem, deadline) {
      const root = assertSelfHosted(baseUrl, allowedVroomHosts(baseUrl));
      const response = await fetchImpl(root.href, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(problem),
        signal: deadline ?? routingDeadline(),
      });
      if (!response.ok) throw new VroomError(`the routing sidecar answered ${response.status}`);
      const solution = readVroomSolution(await response.json());
      if (!solution) throw new VroomError('the routing sidecar answered something that is not a solution');
      if (solution.code !== 0)
        throw new VroomError(`the routing sidecar could not solve the day (code ${solution.code})`);
      return solution;
    },
  };
}

/** `HANDY_VROOM_URL` when it is set; otherwise no solver, and the days are estimated. */
export function configuredVroom(): VroomSolver | null {
  const base = process.env.HANDY_VROOM_URL?.trim();
  return base ? vroomRouting(base) : null;
}
