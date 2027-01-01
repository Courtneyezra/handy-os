/**
 * A price waiting for Ben before it goes (`quote_review`): why it waits,
 * what it prices, and his changes to its lines. A change writes a new held price and sends nothing;
 * the card's own button sends the price it names.
 */
import type { ExceptionItem, QuoteReviewReason } from '@handy-os/contracts';
import { Button } from '@handy-os/ui';
import { useState } from 'react';
import { usePost } from '../api/hooks';
import { minutesLabel, poundsLabel } from '../lib/format';

export type HeldPriceReview = NonNullable<Extract<ExceptionItem, { kind: 'held' }>['review']>;

export const REVIEW_REASON_WORDS: Readonly<Record<QuoteReviewReason, string>> = {
  over_money_line: 'at or over the price check line',
  many_lines: 'five lines or more',
  two_days: 'more than a day on site',
  survey_needed: 'someone needs to see it first',
  many_jobs: 'five separate jobs or more',
  unmeasured_area: 'floor or tiling work with no measurements',
  tenant_home: "a tenant's home, where the landlord pays",
  restarted: 'Handy restarted it for a customer an earlier fault left waiting',
  site_quote: 'it was made from a recording on site and Handy would not send it unread',
};

export function HeldPriceFacts({ review }: { review: HeldPriceReview }) {
  return (
    <div className="hs-stack">
      <p>
        The customer would pay {poundsLabel(review.totalPence)}
        {review.dearestTotalPence !== undefined &&
          `, or up to ${poundsLabel(review.dearestTotalPence)} depending on the either-or choice`}
        . Why it is checked: {review.reasons.map((reason) => REVIEW_REASON_WORDS[reason]).join(', ')}.
      </p>
      {review.awaitingTenantDays && (
        <p>
          The tenant has not said when they are in. If you pass this price now, it waits and goes to the
          landlord once they do.
        </p>
      )}
      <ul aria-label="Lines on this price">
        {review.lines.map((line) => (
          <li key={line.lineKey}>
            {line.description}: {minutesLabel(line.minutes)}, {poundsLabel(line.pence)}
          </li>
        ))}
      </ul>
    </div>
  );
}

export function HeldPriceChange({ exceptionId, review }: { exceptionId: string; review: HeldPriceReview }) {
  const change = usePost('deskHeldPriceChange', { exceptionId }, ['deskExceptions']);
  const [minutes, setMinutes] = useState<Readonly<Record<string, string>>>({});
  const [removed, setRemoved] = useState<ReadonlySet<string>>(new Set());
  const edits = review.lines.flatMap((line): { lineKey: string; remove?: true; minutes?: number }[] => {
    if (removed.has(line.lineKey)) return [{ lineKey: line.lineKey, remove: true }];
    const typed = Number(minutes[line.lineKey]);
    return Number.isInteger(typed) && typed > 0 && typed !== line.minutes
      ? [{ lineKey: line.lineKey, minutes: typed }]
      : [];
  });
  return (
    <details className="dv-more">
      <summary>Change the price</summary>
      <div className="hs-stack">
        {review.lines.map((line) => (
          <fieldset key={line.lineKey} className="hs-stack">
            <legend>{line.description}</legend>
            <label className="hs-stack">
              Minutes for {line.description}
              <input
                type="number"
                min={1}
                inputMode="numeric"
                value={minutes[line.lineKey] ?? String(line.minutes)}
                disabled={removed.has(line.lineKey)}
                onChange={(event) => setMinutes((held) => ({ ...held, [line.lineKey]: event.target.value }))}
                className="hs-field"
              />
            </label>
            <label className="hs-row">
              <input
                type="checkbox"
                checked={removed.has(line.lineKey)}
                onChange={(event) =>
                  setRemoved((held) => {
                    const next = new Set(held);
                    if (event.target.checked) next.add(line.lineKey);
                    else next.delete(line.lineKey);
                    return next;
                  })
                }
              />
              Take off {line.description}
            </label>
          </fieldset>
        ))}
        <Button
          variant="ghost"
          block={false}
          disabled={change.isPending || !edits.length || removed.size === review.lines.length}
          onClick={() =>
            change.mutate(
              { versionId: review.versionId, lines: edits },
              {
                onSuccess: () => {
                  setMinutes({});
                  setRemoved(new Set());
                },
              },
            )
          }
        >
          Work out the new price
        </Button>
        {change.isError && (
          <p role="alert" className="hs-alert">
            That change was not accepted. Read the card again and check the times.
          </p>
        )}
      </div>
    </details>
  );
}
