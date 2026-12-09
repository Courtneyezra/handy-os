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

/** One recorded quote draft: its open questions, and how far a later version of the quote moved its total. */
export interface PriceFirstDraft {
  questions: readonly PriceFirstQuestion[];
  /**
   * The largest move, in basis points of the draft's total, of any later version of the same quote;
   * null while no later version exists, so no answer has yet had a chance to move the price.
   */
  movedBp: number | null;
}

export interface PriceFirstLineReport extends PriceFirstTally {
  /** Drafts with a question the desk asked and price-first would skip. */
  skippedDrafts: number;
  /** Of those, drafts a later version moved by at least the line: the skipped answer did matter. */
  skippedMoved: number;
  /** Of those, drafts with no later version yet, so unread. */
  skippedUnread: number;
}

/** The weekly comparison: question tallies across every draft, and what became of the skipped ones. */
export function priceFirstReport(
  drafts: readonly PriceFirstDraft[],
  lines: readonly number[] = PRICE_FIRST_LINES,
): PriceFirstLineReport[] {
  const tallies = priceFirstComparison(
    drafts.flatMap((d) => d.questions),
    lines,
  );
  return tallies.map((tally) => {
    const report: PriceFirstLineReport = { ...tally, skippedDrafts: 0, skippedMoved: 0, skippedUnread: 0 };
    for (const draft of drafts) {
      const skipped = priceFirstComparison(draft.questions, [tally.line])[0]!.skipped;
      if (!skipped) continue;
      report.skippedDrafts++;
      if (draft.movedBp === null) report.skippedUnread++;
      else if (draft.movedBp / 10_000 >= tally.line) report.skippedMoved++;
    }
    return report;
  });
}
