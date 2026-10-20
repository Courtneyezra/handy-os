/**
 * The quote's lines, each one the customer approves or declines (PRD requirement 20). The lines they
 * approve are the job; a declined one is struck through and left for another visit, and the last
 * line cannot be declined. Once their answers are recorded, each line says how they answered.
 *
 * Ported from the old app's line split (handyservices-app `QuoteLineRow`: cross a line off, the
 * total re-prices, the last line stays). The page decides no price: what the lines kept come to is
 * the API's answer, shown by the page around this list.
 */
import type { QuotePageLine } from '@handy-os/contracts';
import { pounds } from './format';

export interface QuoteLinesProps {
  lines: QuotePageLine[];
  /** The keys the customer has declined so far. */
  declined: readonly string[];
  /** Whether the customer may still answer here. */
  answerable: boolean;
  onChange?: (declined: string[]) => void;
}

export function QuoteLines({ lines, declined, answerable, onChange }: QuoteLinesProps) {
  const kept = lines.filter((line) => !isDeclined(line, declined, answerable));
  const left = lines.length - kept.length;
  const set = (key: string, decline: boolean) =>
    onChange?.(decline ? [...declined.filter((k) => k !== key), key] : declined.filter((k) => k !== key));
  return (
    <div className="hs-stack">
      {answerable && lines.length > 1 && (
        <p className="hs-tiny hs-mut">
          Approve the jobs you want done. Decline any you want to leave for now.
        </p>
      )}
      <ul className="hs-stack" aria-label="The jobs on your quote">
        {lines.map((line) => {
          const off = isDeclined(line, declined, answerable);
          const last = !off && kept.length === 1;
          return (
            <li key={line.key} className={off ? 'hs-line hs-line-off' : 'hs-line'}>
              <div className="hs-row hs-sp">
                <span className="hs-line-text">{line.description}</span>
                <span className="hs-line-text">{pounds(line.pricePence)}</span>
              </div>
              {line.includesMaterials && <span className="hs-tiny hs-mut">Materials included</span>}
              {line.notIncluded.length > 0 && (
                <span className="hs-tiny hs-mut">Not included: {line.notIncluded.join(', ')}</span>
              )}
              {answerable && line.answer === null ? (
                <div className="hs-seg" role="group" aria-label={`${line.description}: approve or decline`}>
                  <button type="button" aria-pressed={!off} onClick={() => set(line.key, false)}>
                    Approve
                  </button>
                  <button
                    type="button"
                    aria-pressed={off}
                    disabled={last}
                    title={last ? 'Keep at least one job' : undefined}
                    onClick={() => set(line.key, true)}
                  >
                    Decline
                  </button>
                </div>
              ) : (
                line.answer && (
                  <span className={line.answer === 'accepted' ? 'hs-chip hs-chip-g' : 'hs-chip hs-chip-s'}>
                    {line.answer === 'accepted' ? 'Approved' : 'Declined: left for another visit'}
                  </span>
                )
              )}
              {answerable && line.answer === null && off && (
                <span className="hs-tiny hs-mut">Left for another visit</span>
              )}
            </li>
          );
        })}
      </ul>
      {answerable && left > 0 && (
        <p className="hs-tiny" role="status">
          {left === 1 ? 'One job' : `${left} jobs`} left for another visit. Full quote{' '}
          {pounds(lines.reduce((sum, line) => sum + line.pricePence, 0))}.
        </p>
      )}
    </div>
  );
}

const isDeclined = (line: QuotePageLine, declined: readonly string[], answerable: boolean) =>
  line.answer !== null ? line.answer === 'declined' : answerable && declined.includes(line.key);
