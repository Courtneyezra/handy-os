/**
 * R12: a turn read as nothing but a change of details or a question about the business does not
 * drop the job the conversation is still scoping.
 *
 * The router names the subjects it reads, and a reading that names only one leaves the other half
 * of a mixed turn with no lane and no record either, since `fitLanes` can only hold a subject the
 * reading named: the half nobody labelled is not held, it is gone. Nothing in the route can tell a
 * dropped half from a turn that only had one - that is what the reading was for - so this fires on
 * the one shape where the reading says nothing about the job either way: every subject it named is
 * one that is never about a job (`NOT_ABOUT_THE_JOB`), while the conversation's own intent says a
 * job is still being scoped. A turn read as a chase, an after-quote question, a booking or a
 * payment is itself about a job and is left alone.
 *
 * The lane goes on last, inside the two-lane cap, so every hook's lane and R8's "Scoping never
 * first" keep their places and no subject becomes a third lane (X31). It only ever adds a lane: it
 * never silences a turn, it never makes the desk speak on a turn no lane was answering, and it
 * changes nothing about what any lane may say - a fact's speakability is the fact's (case-file.ts
 * `contextSpeakable`), not the lane's, so a carried detail is no more sayable with Scoping routed
 * than it is on the reading that named both halves in the first place.
 *
 * Authority: answer 139, "with new work in the same message, carry on quoting"; answer 155, "a
 * hold should take the single item to a person, not stop the whole conversation"; answer 14. It
 * is the rule R1 already keeps for gas beside work we do, applied to the half a single label
 * drops. Found by the live drive of 25 Sep 2026: a turn that both probed for the address we hold
 * and carried job content had its job half left unscoped, because one classification was applied
 * to everything. The page (`§nets`) lists R1 to R11 and does not name this one; the name R12 is
 * the build's, and is reported as such.
 *
 * A turn that routed no lane at all (a call asked for, which no lane answers) keeps no lane here:
 * whether the job half is then answered is not this net's to decide. It is still recorded and
 * held, since a half nobody answered and nobody can see is the fault this net exists for. A turn
 * that stops the conversation or takes a fixed line is left to that path entirely.
 */
import {
  lanesFor,
  MAX_LANES,
  SEND_NOTHING,
  type CaseFile,
  type HeldAsk,
  type Intent,
  type RouteContinuity,
} from '@handy-os/desk';
import { FIXED_LINE_OF_INTENT, netLine, type Route, type Subject } from '../types';
import type { NetContext } from './context';

/**
 * The two subjects in the catalogue that are never about the person's job: a change to a detail on
 * their record, and a question about the business (areas, hours, insurance, the guarantee). Every
 * other subject names a job of theirs - the one in hand, an earlier one, a quote, an invoice, a
 * booking - so a turn read as one of those is a turn the desk is already answering about a job.
 *
 * That is what makes R12 safe to key on. A turn whose reading names nothing but these two carries no
 * reading about the job at all, so on a conversation whose job is still being scoped there is no
 * reading to say whether the job half was there or not - which is exactly the turn the live drive of
 * 25 Sep 2026 found: an address probe beside job content, labelled `change_of_details` entire.
 */
const NOT_ABOUT_THE_JOB: ReadonlySet<Intent> = new Set<Intent>(['change_of_details', 'general_question']);

/**
 * R12: the lane the job in hand is with, when a single label would drop it.
 *
 * Of the desk's four lanes, Scoping is the only one a route can switch off outright: the desk runs
 * Quoting on every turn (`quoteGather`) and Service on every turn too, answering only where the
 * route names it (`serve`'s `routed`), and Scheduling runs on the route or on its own date-change
 * belt, while Scoping runs on `route.subjects.includes('scoping')` and nothing else (desk.ts). So
 * the job half of a mixed turn is lost exactly when the conversation's own intent is one Scoping
 * serves now and the turn's route does not carry it.
 *
 * Null once the conversation's intent is served by another lane: a chase, an after-quote question or
 * a booking is itself about the job, and answer 186's "once their own message names the job, a chase
 * is Quoting's alone" is not undone here.
 */
export function jobLaneInHand(file: CaseFile): Subject | null {
  if (!file.intent) return null;
  return lanesFor(file.intent, file.stage).includes('scoping') ? 'scoping' : null;
}

/**
 * A subject that stops the conversation or takes a fixed line: a complaint, refund or trust doubt and
 * regulated work (Ben's fixed line; answer 254), a supplier, a wrong number or a sales pitch (nothing
 * sent), and a request to stop messaging (tier one). R12 stands down on a turn carrying any of them,
 * since keeping or recording the job half beside a stop would put a card on Ben's board for a
 * conversation the desk has already handed to him or stopped.
 */
function stopsTheConversation(intent: Intent): boolean {
  return !!FIXED_LINE_OF_INTENT[intent] || SEND_NOTHING.has(intent) || intent === 'stop_messaging';
}

/** What a `not_routed` item was asked about: the desk's own words, since the customer asked for nothing on this turn and their words belong to the subject they did name. */
export const THE_JOB_IN_HAND = 'the job in hand';

/** R12 on one turn: `subjects` may gain the job lane and `held` the job half. What it did, for the route. */
export function jobInHandNet(
  ctx: NetContext,
  continuity: RouteContinuity,
  intent: Intent | null,
  out: { subjects: Subject[] },
  held: HeldAsk[],
): Route['unnamed'] {
  const { file, asks } = ctx;
  const jobLane =
    !ctx.portal &&
    !ctx.sendNothing &&
    continuity === 'shift' &&
    asks.length &&
    !asks.some((a) => stopsTheConversation(a.intent))
      ? jobLaneInHand(file)
      : null;
  const unnamedHalf =
    jobLane && !out.subjects.includes(jobLane) ? { intent: file.intent!, lane: jobLane } : null;
  const shifted =
    unnamedHalf &&
    `the turn shifts to ${intent} while the conversation's ${unnamedHalf.intent} is still ${unnamedHalf.lane}'s`;
  if (unnamedHalf && out.subjects.length && asks.every((a) => NOT_ABOUT_THE_JOB.has(a.intent))) {
    if (out.subjects.length < MAX_LANES) {
      out.subjects = [...out.subjects, unnamedHalf.lane];
      ctx.nets.push(
        netLine(
          'R12',
          `${shifted}: ${unnamedHalf.lane} kept beside ${out.subjects.slice(0, -1).join(' and ')}, last, so the job half is still answered, and the conversation's intent stays with the job`,
        ),
      );
      return { ...unnamedHalf, what: 'kept' };
    }
    // Not recovered, so it is a held item as any unanswered subject is (X31): the only turn on
    // which the class still costs the customer an answer is the one that leaves a card saying so.
    held.push({ intent: unnamedHalf.intent, asked: THE_JOB_IN_HAND, why: 'not_routed' });
    ctx.nets.push(
      netLine(
        'R12',
        `${shifted}: both lanes are taken by ${out.subjects.join(' and ')}, so the job half is held rather than routed (X31)`,
      ),
    );
    return { ...unnamedHalf, what: 'not_routed' };
  }
  if (unnamedHalf && !out.subjects.length) {
    held.push({ intent: unnamedHalf.intent, asked: THE_JOB_IN_HAND, why: 'not_routed' });
    ctx.nets.push(
      netLine(
        'R12',
        `${shifted}: the turn routes no lane, so the job half is held rather than routed, and no lane is added`,
      ),
    );
    return { ...unnamedHalf, what: 'not_routed' };
  }
  return undefined;
}
