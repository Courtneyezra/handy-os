/**
 * R8: a person with an open booking or job. Scoping never runs first (answers 156, 183: a booked job
 * stays with the desk; the one open-job case went to Scoping and was quoted afresh). A turn nobody
 * classified is never scoped on that guess: Scheduling and Service take it. A turn read as new work
 * keeps the lanes it asked for: a lane beside Scoping leads, the new work is still scoped and quoted,
 * and Scheduling runs only where the turn asks about timing.
 */
import { carriedBooking, lanesFor, type CaseFile, type HeldAsk, type Intent } from '@handy-os/desk';
import { fitLanes } from '../lanes';
import { netLine, type Subject } from '../types';
import type { NetContext } from './context';

/**
 * A person with an open booking or job (R8): the conversation names a booking or is booked, or the
 * Person carried a booked job into it from an earlier conversation on the same number (X22; the
 * booked conversation closed and this one starts from the Person). What it is, for the route.
 */
export function openBookingOf(file: CaseFile): string | null {
  if (file.job.bookingRef) return `booking ${file.job.bookingRef}`;
  if (file.stage === 'booked') return 'the conversation is booked';
  const carried = carriedBooking(file);
  return carried ? `an earlier job on this number is booked (${carried.ref})` : null;
}

export interface FitInput {
  intent: Intent | null;
  /** A job read off an unconfirmed call waits for the conversation to confirm it: Scoping first. */
  awaitingConfirm: boolean;
  scoping: boolean;
  /** The fallback route's lane: Scoping before ready, Service after (X30). */
  unclassified: Subject;
}

/**
 * The turn's lanes with R8 applied: an unclassified turn from a person with an open booking goes to
 * the job-in-progress lanes, and Scoping never leads beside another lane. `guessed` is the lanes an
 * unclassified turn takes, which a hook's refit reuses.
 */
export function openBookingLanes(
  ctx: NetContext,
  { intent, awaitingConfirm, scoping, unclassified }: FitInput,
): { fitted: { lanes: Subject[]; held: HeldAsk[] }; guessed: Subject[] } {
  const { file, turn, asks } = ctx;
  const booking = !awaitingConfirm && !ctx.sendNothing && !ctx.portal ? openBookingOf(file) : null;
  const guessed: Subject[] =
    booking && unclassified === 'scoping' ? lanesFor('job_in_progress', file.stage) : [unclassified];
  let fitted = intent
    ? fitLanes(file, asks, awaitingConfirm ? ['scoping'] : [], scoping, turn.body)
    : fitLanes(file, asks, guessed, scoping, turn.body);
  if (booking && !intent && guessed[0] !== unclassified)
    ctx.nets.push(
      netLine('R8', `${booking}: an unclassified turn goes to ${guessed.join(' and ')}, never Scoping`),
    );
  if (booking && fitted.lanes[0] === 'scoping' && fitted.lanes.length > 1) {
    fitted = { ...fitted, lanes: [...fitted.lanes.slice(1), 'scoping'] };
    ctx.nets.push(
      netLine('R8', `${booking}: ${fitted.lanes[0]} leads, Scoping never first, the new work still scoped`),
    );
  }
  return { fitted, guessed };
}
