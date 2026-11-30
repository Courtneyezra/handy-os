/**
 * The either-or lines of a quote not yet answered: two lines, of which the customer keeps one.
 *
 * What the page sends the API as `declined` is the jobs crossed off, and the counted option of a
 * pair when the customer keeps the other one. Nothing is sent for a pair left as quoted, so the
 * quote's own prices stand until the customer changes something. The API reads the same declines the
 * same way, so what the page shows is what a choice charges.
 */
import type { QuotePageLine, QuotePageView } from '@handy-os/contracts';

type QuoteOnPage = NonNullable<QuotePageView['quote']>;

/** The counted line of the pair a line belongs to. */
const countedOf = (lines: readonly QuotePageLine[], line: QuotePageLine) =>
  lines.find((other) => other.eitherOr?.group === line.eitherOr?.group && other.eitherOr?.counted);

/** The keys of the lines the visit does not hold: those declined, and each pair's option not picked. */
export function leftOut(lines: readonly QuotePageLine[], declined: readonly string[]): ReadonlySet<string> {
  const out = new Set(declined);
  for (const line of lines) {
    if (!line.eitherOr || line.eitherOr.counted) continue;
    const counted = countedOf(lines, line);
    if (counted && !declined.includes(counted.key)) out.add(line.key);
  }
  return out;
}

/** The lines the visit holds. */
export function visitLines(lines: readonly QuotePageLine[], declined: readonly string[]): QuotePageLine[] {
  const out = leftOut(lines, declined);
  return lines.filter((line) => !out.has(line.key));
}

/**
 * What a choice sends as `declined`: the lines answered as declined, the first offered line of each
 * pair already answered with the other one, and, while the quote can be answered, the lines left out
 * on the page.
 */
export function declinedKeys(quote: QuoteOnPage, chosen: readonly string[]): string[] {
  const named = quote.lines.filter(
    (line) =>
      line.answer === 'declined' || (quote.answerable && line.answer === null && chosen.includes(line.key)),
  );
  return [...(quote.declinedOptions ?? []), ...named.map((line) => line.key)];
}

/** The declines once the customer keeps this option of a pair. */
export function keepOption(
  lines: readonly QuotePageLine[],
  declined: readonly string[],
  line: QuotePageLine,
): string[] {
  const counted = countedOf(lines, line);
  if (!counted) return [...declined];
  const rest = declined.filter((key) => key !== counted.key);
  return line.eitherOr?.counted ? rest : [...rest, counted.key];
}
