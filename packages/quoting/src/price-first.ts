/**
 * The price-first test (the captain, HAO-846), recording only. Beside the count of questions, each
 * quote draft's open questions are recorded with how far the total would move if the assumption were
 * wrong, priced as an either-or option is under the same inputs and written nowhere (`testAlternatives` in the price writer), so 5%, 10% and 20% lines can be compared afterwards (`priceFirstComparison` in
 * @handy-os/domain). Nothing here changes a quote or sends a message.
 */
import type { Actor } from '@handy-os/contracts';
import { appendEvent, type BusinessScope } from '@handy-os/db';

export interface PriceFirstReading {
  impact: 'high' | 'medium' | 'low';
  swingPct: number | null;
  twoAnswers: boolean;
  /** The desk really asked it: its question reopened the gate on a draft held for the customer's answers. */
  asked: boolean;
}

export async function recordPriceFirst(
  scope: BusinessScope,
  input: {
    quoteId: string;
    versionId: string;
    jobId: string;
    questions: readonly PriceFirstReading[];
    by: Actor;
    now?: Date;
  },
): Promise<void> {
  if (!input.questions.length) return;
  await appendEvent(scope, {
    type: 'quote.price_first_recorded',
    actor: input.by,
    subjectId: input.versionId,
    payload: {
      quoteId: input.quoteId,
      questions: input.questions.map((q) => ({
        impact: q.impact,
        swingBp: q.swingPct === null ? null : Math.round(Math.min(100, Math.max(0, q.swingPct)) * 100),
        twoAnswers: q.twoAnswers,
        asked: q.asked,
      })),
    },
    idempotencyKey: `quote.price_first_recorded:${input.versionId}`,
    occurredAt: input.now,
    jobId: input.jobId,
  });
}
