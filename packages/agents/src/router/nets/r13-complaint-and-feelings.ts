/**
 * R13: a complaint, a refund request, a trust doubt, anger or stress in the customer's words (answers
 * 212, 238): each a belt beside the model's own field, so a reading that misses one still holds the
 * item, and a complaint, a refund or a trust doubt still gets Ben's line.
 */
import { partFor, R13_BELTS, type Exception, type R13Belt } from '@handy-os/desk';
import { COMPLAINT_FAMILY, netLine, quoted } from '../types';
import { netAsk, type NetContext } from './context';

/** The page's own name for each R13 belt, for the stored net line and the hold's reason. */
const R13_WHAT: Record<R13Belt, string> = {
  complaint: 'complaint',
  refund: 'refund',
  trust_doubt: 'trust-doubt',
  anger: 'anger',
  stress: 'stress',
};

/** Which of the complaint family the model named, and which the belts read, the most specific first. */
export interface Families {
  modelFamily: Exception | null;
  beltFamily: Exception | null;
}

export function familiesOf(ctx: NetContext): Families {
  const { reading, belts } = ctx;
  return {
    modelFamily: reading?.exception && COMPLAINT_FAMILY.has(reading.exception) ? reading.exception : null,
    // A refund is a complaint with its remedy named.
    beltFamily: belts.refund
      ? 'refund'
      : belts.complaint
        ? 'complaint'
        : belts.trust_doubt
          ? 'trust_doubt'
          : null,
  };
}

/**
 * The belt is a floor under the reading, never over it: where the model named one of the complaint
 * family itself, that reading stands (the words of a refund request carry complaint words as often as
 * not, and his refund line is the one that answers it), and where it named none the belts raise one,
 * the most specific first (`familiesOf`). The family is then also the subject `complaint_refund_trust`,
 * added where the reading left it out, so the rest of the turn is answered beside his line as it is when
 * the model read the complaint (answer 247); anger and stress are the held part alone, the rest answered
 * (open question CF10's stated default), and are a subject of nothing. Each firing is stored with the
 * route, whether the model had read it or not, so a belt that fires routinely on plain intent shows up
 * as such.
 */
export function feelingsNet(ctx: NetContext, { modelFamily, beltFamily }: Families): void {
  const { belts, turn } = ctx;
  for (const belt of R13_BELTS) {
    const words = belts[belt];
    if (!words || ctx.portal || ctx.sendNothing) continue;
    const family = COMPLAINT_FAMILY.has(belt);
    const part = partFor(turn.body, words) ?? words;
    if (family && modelFamily)
      ctx.nets.push(
        netLine(
          'R13',
          `${R13_WHAT[belt]} words in the turn (${quoted(words)}): the router read it as ${modelFamily}, which stands`,
        ),
      );
    else if (family && beltFamily !== belt)
      ctx.nets.push(
        netLine(
          'R13',
          `${R13_WHAT[belt]} words in the turn (${quoted(words)}): beside ${beltFamily} words, which take Ben's line`,
        ),
      );
    else if (family)
      netAsk(
        ctx,
        'R13',
        `${R13_WHAT[belt]} words in the turn (${quoted(words)}): Ben's ${R13_WHAT[belt]} line and one held item, the rest answered, the model cannot unsay it`,
        'complaint_refund_trust',
        part,
      );
    else
      ctx.nets.push(
        netLine(
          'R13',
          `${R13_WHAT[belt]} words in the turn (${quoted(words)}): one held item, the rest answered, the model cannot unsay it${ctx.reading?.exception === belt ? '; the router read it too' : '; the router did not read it'}`,
        ),
      );
  }
}

/**
 * Stress is the customer saying how they feel, in their own words (ruling 238). A reading that names it on a
 * turn whose words carry none ("water is pouring out and I can't stop it", "things are hectic") has read the
 * job's urgency or their day as stress, and holding that part leaves a plain enquiry unanswered (the journey
 * catalogue of 4 Oct 2026, ranked fix 2). So stress is held on the customer's words, which the belt reads, and
 * a reading that names it alone is kept on the route as what it was and holds nothing. True when that is so.
 */
export function stressUnsaidNet(ctx: NetContext, modelException: Exception | null): boolean {
  const unsaid = modelException === 'stress' && !ctx.belts.stress;
  if (unsaid)
    ctx.nets.push(
      netLine(
        'R13',
        `the router read stress in words that carry none (${quoted(ctx.turn.body)}): the job's urgency is not stress, so nothing is held`,
      ),
    );
  return unsaid;
}

/** R13 (answers 212, 238): the belts' complaint family only where the model named none of it, and anger and stress whatever it named. */
export function raiseFeelings(
  ctx: NetContext,
  { modelFamily, beltFamily }: Families,
  raised: Set<Exception>,
): void {
  if (beltFamily && !modelFamily) raised.add(beltFamily);
  if (ctx.belts.anger) raised.add('anger');
  if (ctx.belts.stress) raised.add('stress');
}
