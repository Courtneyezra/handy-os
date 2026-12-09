/**
 * The price-first test's comparison (the captain, HAO-846): against each line, the questions
 * price-first would ask (a swing at or above the line, or no estimate) set beside the ones the count-based desk asked, and
 * the questions it would skip, split by whether the skip was safe. Pure: the quoting package reads
 * the recorded draft questions and hands them here.
 */

/** A recorded open question of one quote draft. */
export interface PriceFirstQuestion {
  /** Basis points of the total the price would move if the assumption were wrong; null when none was given. */
  swingBp: number | null;
  twoAnswers: boolean;
  /** The count-based desk would ask it. */
  asked: boolean;
}

/** The lines the founder compares, as fractions of the total. */
export const PRICE_FIRST_LINES = [0.05, 0.1, 0.2] as const;

export interface PriceFirstTally {
  line: number;
  /** Questions in the sample. */
  questions: number;
  /** Price-first would ask it: its swing is at or above the line, with two clear answers priced both ways instead. */
  wouldAsk: number;
  /** The count-based desk asked it. */
  asked: number;
  /** Asked by the desk and skipped by price-first: the assumption stands. */
  skipped: number;
  /** Questions whose swing is at or above the line with two clear answers: priced both ways for the customer to pick, never asked. */
  pricedBothWays: number;
  /** Asked by price-first that the count-based desk did not ask. */
  addedByPriceFirst: number;
}

export function priceFirstComparison(
  questions: readonly PriceFirstQuestion[],
  lines: readonly number[] = PRICE_FIRST_LINES,
): PriceFirstTally[] {
  return lines.map((line) => {
    const tally: PriceFirstTally = {
      line,
      questions: questions.length,
      wouldAsk: 0,
      asked: 0,
      skipped: 0,
      pricedBothWays: 0,
      addedByPriceFirst: 0,
    };
    for (const q of questions) {
      // No estimate is treated as a swing worth asking about: unknown is never taken as small.
      const big = q.swingBp === null || q.swingBp / 10_000 >= line;
      const bothWays = big && q.twoAnswers;
      const ask = big && !q.twoAnswers;
      if (ask) tally.wouldAsk++;
      if (bothWays) tally.pricedBothWays++;
      if (q.asked) {
        tally.asked++;
        if (!ask) tally.skipped++;
      } else if (ask) tally.addedByPriceFirst++;
    }
    return tally;
  });
}
