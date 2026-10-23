/**
 * The priced service options the customer may add while they book (the pricing-strategy calls of
 * 22 Oct 2026): a photo report, tenant liaison, a guaranteed arrival window, key collection. Each
 * is the business's one price for it, the same for everyone, shown here before booking; the page
 * prices nothing. A percentage is on the work, so its figure is the API's for the choice
 * (`QuoteChoicePrice.serviceOptions`), and until it has one the rule is shown in words.
 */
import type { ServiceOption, ServiceOptionOffer } from '@handy-os/contracts';
import { pounds } from './format';

export interface ServiceOptionsProps {
  offered: readonly ServiceOptionOffer[];
  chosen: readonly ServiceOption[];
  /** What each would add for the choice as it stands, once the API has priced it. */
  prices?: ReadonlyArray<{ option: ServiceOption; pricePence: number }>;
  onChange: (chosen: ServiceOption[]) => void;
  disabled?: boolean;
}

/** The price in words: the API's figure for this choice, else the rule. */
export function optionPriceWords(offer: ServiceOptionOffer, pricePence?: number): string {
  if (pricePence !== undefined) return `+${pounds(pricePence)}`;
  const percent = offer.percentBps ? `${offer.percentBps / 100}% of the work` : '';
  if (!offer.fixedPence) return `+${percent}`;
  return percent ? `+${pounds(offer.fixedPence)} and ${percent}` : `+${pounds(offer.fixedPence)}`;
}

export function ServiceOptions({ offered, chosen, prices, onChange, disabled }: ServiceOptionsProps) {
  const toggle = (option: ServiceOption, on: boolean) =>
    onChange(on ? [...chosen.filter((o) => o !== option), option] : chosen.filter((o) => o !== option));
  return (
    <div className="hs-stack">
      <p className="cq-tiny cq-mut">
        The same price for everyone. Add any you want: they are booked with your visit.
      </p>
      <ul className="cq-lines" aria-label="Add to your visit">
        {offered.map((offer) => {
          const on = chosen.includes(offer.option);
          const price = prices?.find((p) => p.option === offer.option)?.pricePence;
          return (
            <li key={offer.option} className={on ? 'cq-option cq-option-on' : 'cq-option'}>
              <label>
                <input
                  type="checkbox"
                  checked={on}
                  disabled={disabled}
                  onChange={(event) => toggle(offer.option, event.target.checked)}
                />
                <span className="cq-line-title">
                  {offer.label}
                  <span className="cq-tiny cq-mut">{offer.summary}</span>
                </span>
                <span className="cq-line-price">{optionPriceWords(offer, price)}</span>
              </label>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
