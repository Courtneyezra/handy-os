/**
 * The quote's lines, each one the customer approves or declines (PRD requirement 20). The lines they
 * approve are the job; a declined one is struck through and left for another visit, and the last
 * line cannot be declined. Once their answers are recorded, each line says how they answered.
 *
 * Ported from the old app's line split (handyservices-app `QuoteLineRow`: cross a line off, the
 * total re-prices, the last line stays) and its row: the category tile, the title and the all-in
 * price, then the customer's materials charge, "Priced assuming" and "Not included" under it, and
 * the "Quality materials included" strip under the rows. Five or more lines fold; a folded row
 * still says it has conditions, so what the price assumes is never out of sight.
 *
 * The page decides no price: what the lines kept come to is the API's answer, shown by the page
 * around this list. The welcome gift is a £0 row with its list price struck through.
 */
import type { QuotePageLine, QuotePageView } from '@handy-os/contracts';
import { useState } from 'react';
import { CategoryIcon } from './CategoryIcon';
import { pounds } from './format';

type GiftOption = NonNullable<QuotePageView['welcomeGift']>['options'][number];

/** From this many lines, each row folds to its title and price until tapped. */
const FOLD_FROM = 5;

export interface QuoteLinesProps {
  lines: QuotePageLine[];
  /** The keys the customer has declined so far. */
  declined: readonly string[];
  /** Whether the customer may still answer here. */
  answerable: boolean;
  onChange?: (declined: string[]) => void;
  /** The welcome gift picked, shown as the visit's £0 line before it is booked. */
  gift?: { option: GiftOption; paused: boolean; minQuotePence: number } | null;
  onRemoveGift?: () => void;
}

export function QuoteLines({ lines, declined, answerable, onChange, gift, onRemoveGift }: QuoteLinesProps) {
  const kept = lines.filter((line) => !isDeclined(line, declined, answerable));
  const left = lines.length - kept.length;
  const fold = lines.length >= FOLD_FROM;
  const set = (key: string, decline: boolean) =>
    onChange?.(decline ? [...declined.filter((k) => k !== key), key] : declined.filter((k) => k !== key));
  const materials = kept.flatMap((line) => line.materials ?? []);
  return (
    <div className="cq-lines">
      {answerable && lines.length > 1 && (
        <p className="cq-tiny cq-mut">
          Approve the jobs you want done. Decline any you want to leave for now.
        </p>
      )}
      <ul className="cq-lines" aria-label="The jobs on your quote">
        {lines.map((line) => {
          const off = isDeclined(line, declined, answerable);
          const last = !off && kept.length === 1;
          return (
            <li key={line.key} className={off ? 'cq-line cq-line-off' : 'cq-line'}>
              <LineRow line={line} folds={fold} off={off} />
              {answerable && line.answer === null ? (
                <div className="cq-seg" role="group" aria-label={`${line.description}: approve or decline`}>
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
                  <span className={line.answer === 'accepted' ? 'cq-chip cq-chip-good' : 'cq-chip'}>
                    {line.answer === 'accepted'
                      ? line.serviceOption
                        ? 'Added to your visit'
                        : 'Approved'
                      : 'Declined: left for another visit'}
                  </span>
                )
              )}
              {answerable && line.answer === null && off && (
                <span className="cq-tiny cq-mut">Left for another visit</span>
              )}
            </li>
          );
        })}
        {gift && <GiftRow {...gift} onRemove={onRemoveGift} />}
      </ul>
      {answerable && left > 0 && (
        <p className="cq-tiny" role="status">
          {left === 1 ? 'One job' : `${left} jobs`} left for another visit. Full quote{' '}
          {pounds(lines.reduce((sum, line) => sum + line.pricePence, 0))}.
        </p>
      )}
      {materials.length > 0 && (
        <section aria-label="Quality materials included" className="cq-materials">
          <p className="cq-label">Quality materials included</p>
          <ul className="cq-materials-grid">
            {materials.map((material, index) => (
              <li key={`${material.name}-${index}`}>
                <span className="cq-material-thumb" aria-hidden="true" />
                <span>
                  {material.name}
                  {material.quantity !== 1 ? ` × ${material.quantity}` : ''}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

/** One line: the category tile, the title and price, and what the price stands on. */
function LineRow({ line, folds, off }: { line: QuotePageLine; folds: boolean; off: boolean }) {
  const [open, setOpen] = useState(false);
  const assumptions = line.assumptions ?? [];
  const conditions = assumptions.length + line.notIncluded.length;
  const materialsPence = line.materialsPence ?? 0;
  const workPence = line.pricePence - materialsPence;
  const shown = !folds || open;
  const header = (
    <>
      <span className="cq-line-icon" aria-hidden="true">
        <CategoryIcon category={line.category} />
      </span>
      {line.giftListPricePence !== undefined ? (
        <>
          <span className="cq-line-title">
            <span className="cq-eyebrow-green">Your welcome gift</span>
            {line.description}
          </span>
          <span className="cq-row">
            <s className="cq-mut">{pounds(line.giftListPricePence)}</s>
            <span className="cq-free">FREE</span>
          </span>
        </>
      ) : (
        <>
          <span className="cq-line-title">{line.description}</span>
          <span className="cq-line-price">{pounds(line.pricePence)}</span>
        </>
      )}
    </>
  );
  return (
    <div className={off ? 'cq-row-card cq-row-off' : 'cq-row-card'}>
      {folds ? (
        <button type="button" className="cq-line-head" aria-expanded={open} onClick={() => setOpen(!open)}>
          {header}
        </button>
      ) : (
        <div className="cq-line-head">{header}</div>
      )}
      {!shown && conditions > 0 && <p className="cq-tiny cq-mut">Priced with conditions: tap to read them</p>}
      {shown && (
        <div className="cq-line-body">
          {line.includesMaterials &&
            (materialsPence > 0 && workPence > 0 ? (
              <p className="cq-tiny">
                Materials included · Work {pounds(workPence)} · Materials {pounds(materialsPence)}
              </p>
            ) : (
              <p className="cq-tiny">Materials included</p>
            ))}
          {assumptions.length > 0 && (
            <div className="cq-cond">
              <p className="cq-label">Priced assuming</p>
              <ul>
                {assumptions.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            </div>
          )}
          {line.notIncluded.length > 0 && (
            <div className="cq-cond">
              <p className="cq-label">Not included</p>
              <ul aria-label={`Not included: ${line.notIncluded.join(', ')}`}>
                {line.notIncluded.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** The welcome gift as a line of the visit: its list price struck through, and FREE. */
function GiftRow({
  option,
  paused,
  minQuotePence,
  onRemove,
}: {
  option: GiftOption;
  paused: boolean;
  minQuotePence: number;
  onRemove?: () => void;
}) {
  return (
    <li
      className={paused ? 'cq-line cq-gift-row cq-gift-paused' : 'cq-line cq-gift-row'}
      aria-label="Your welcome gift"
    >
      <div className="cq-line-head">
        <span className="cq-line-icon cq-gift-icon-solid" aria-hidden="true">
          <CategoryIcon category={option.category} />
        </span>
        <span className="cq-line-title">
          <span className="cq-eyebrow-green">Your welcome gift</span>
          <b>{option.label}</b>
          <span className="cq-tiny cq-mut">Done on the same visit, on us.</span>
        </span>
        <span className="cq-row">
          <s className="cq-mut">{pounds(option.listPricePence)}</s>
          <span className="cq-free">FREE</span>
        </span>
      </div>
      {paused && (
        <p className="cq-tiny cq-gift-note" role="status">
          Gift paused: add a job back to keep it (visits {pounds(minQuotePence)} and over).
        </p>
      )}
      {onRemove && (
        <button type="button" className="cq-link" onClick={onRemove}>
          Remove my gift
        </button>
      )}
    </li>
  );
}

const isDeclined = (line: QuotePageLine, declined: readonly string[], answerable: boolean) =>
  line.answer !== null ? line.answer === 'declined' : answerable && declined.includes(line.key);
