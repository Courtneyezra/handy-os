/**
 * An unverified diagnostic: whether a quote's tier read looks priced on road times, read from the
 * routing calls the read made, in the order it made them. It claims nothing about the quote's prices:
 * it does not follow the candidate the quote returned from its own measured drives to the VROOM
 * answer that was accepted, so the bench prints it as `unverifiedRoadTrace` and stops on nothing it
 * says. Nothing here reads a database, a clock or the network.
 *
 * The quote's days come from VROOM (`suggestSlots` in packages/orchestration), which is sent a
 * matrix the app builds from one drive read over the handyman's base, the quote's job and the
 * handyman's other jobs. That read is the last table request before the VROOM call: the requests
 * before it read each day's own work, and those after it (the placer's) feed no matrix. So a VROOM
 * call is on road times only when that request was answered for the quote's own job and its matrix
 * holds the minutes the table answered; a read of its days from the drive cache, or any other
 * request in the same read, is not traced.
 */
import type { VroomSolution, VroomSolver } from '@handy-os/orchestration';
import type { LatLng } from '@handy-os/scheduling';

/** A table request the app sent, by the coordinates it asked; `durations` once answered `Ok`. */
export interface TableCall {
  kind: 'table';
  /** Each place as the request named it, `longitude,latitude`. */
  coords: string[];
  /** Seconds from each place to each other; null until the table answered `Ok`. */
  durations: Array<Array<number | null>> | null;
}

/** A call to VROOM, with the matrix it was sent in seconds; `solution` once it answered. */
export interface VroomCall {
  kind: 'vroom';
  matrix: number[][];
  solution: VroomSolution | null;
}

export type RoutingCall = TableCall | VroomCall;

/** One VROOM call placed on road times: the drives it was sent beside the table's, and what it answered. */
export interface RoadBackedCall {
  /** The table's seconds from the base to the quote's job and back. */
  roadSeconds: [number, number];
  /** The same two drives as VROOM was sent them, in seconds. */
  matrixSeconds: [number, number];
  /** What VROOM answered: each route's vehicle and seconds, and the jobs it could not place. */
  solution: { routes: Array<{ vehicle: number; duration: number }>; unassigned: number[] };
}

/**
 * A place as the app's table request names it (`tableUrl` in packages/orchestration/src/travel.ts):
 * rounded to a cell of about a kilometre, longitude first.
 */
export const tableCell = (place: LatLng) =>
  [place.longitude, place.latitude].map((degrees) => (Math.round(degrees * 100) / 100).toFixed(2)).join(',');

/** The app's minutes from the table's seconds, as VROOM is sent them (`driveMinutes`, then `* 60`). */
const sentAs = (seconds: number) => Math.round(seconds / 60) * 60;

/**
 * The read's VROOM calls that answered, each with its evidence, when every one of them was placed on
 * road times (see the file's head) for the job at `jobCell`; null when any was not, or none answered.
 */
export function roadBackedRead(calls: readonly RoutingCall[], jobCell: string): RoadBackedCall[] | null {
  const backed: RoadBackedCall[] = [];
  let own: TableCall | null = null;
  for (const call of calls) {
    if (call.kind === 'table') {
      own = call;
      continue;
    }
    const asked = own;
    own = null;
    if (!call.solution) continue;
    const there = asked?.durations?.[0]?.[1];
    const back = asked?.durations?.[1]?.[0];
    if (asked?.coords[1] !== jobCell || typeof there !== 'number' || typeof back !== 'number') return null;
    const sent: [number, number] = [call.matrix[0]?.[1] ?? NaN, call.matrix[1]?.[0] ?? NaN];
    if (sent[0] !== sentAs(there) || sent[1] !== sentAs(back)) return null;
    backed.push({
      roadSeconds: [there, back],
      matrixSeconds: sent,
      solution: {
        routes: call.solution.routes.map((route) => ({ vehicle: route.vehicle, duration: route.duration })),
        unassigned: call.solution.unassigned.map((job) => job.id),
      },
    });
  }
  return backed.length ? backed : null;
}

/**
 * `solver` with each call added to `watch.calls` while a read is watched: as it is sent, so the table
 * requests before it are read as its own, and with its answer once it comes.
 */
export function watchedVroom(
  solver: VroomSolver | null,
  watch: { calls: RoutingCall[] | null },
): VroomSolver | null {
  if (!solver) return null;
  return {
    async solve(problem, deadline) {
      const call: VroomCall = { kind: 'vroom', matrix: problem.matrices.car.durations, solution: null };
      watch.calls?.push(call);
      call.solution = await solver.solve(problem, deadline);
      return call.solution;
    },
  };
}
