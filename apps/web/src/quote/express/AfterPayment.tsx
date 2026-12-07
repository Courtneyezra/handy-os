/**
 * What a customer who has paid is offered: the extras not yet on the job, added to what is paid
 * after it (nothing is charged when she adds them), and "Add another job", which opens her chat
 * with the business. It sits under the address step on every booked page.
 *
 * The extras are the page's own list (`extrasToAdd`): it carries each price and drops the list once
 * the day before the visit has passed, so the page never offers what the API would refuse.
 */
import type { QuotePageView, ServiceOption } from '@handy-os/contracts';
import { Check, MessageCircle } from 'lucide-react';
import { useState } from 'react';
import { QuoteFailure, type QuoteClient } from '../api';
import { pounds } from '../format';
import { REFUSALS } from '../QuoteCard';
import '../tailwind.css';
import './express.css';

const COULD_NOT_ADD = 'We could not add that. Please try again.';

export function AfterPayment({
  view,
  client,
  onSaved,
}: {
  view: QuotePageView;
  client: QuoteClient;
  /** The extras are on the job: the page reads itself again. */
  onSaved: () => void;
}) {
  const [picked, setPicked] = useState<ServiceOption[]>([]);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [added, setAdded] = useState<number | null>(null);
  if (view.state !== 'accepted') return null;
  const offers = client.addExtras ? (view.extrasToAdd ?? []) : [];
  const toggle = (option: ServiceOption) =>
    setPicked((now) => (now.includes(option) ? now.filter((o) => o !== option) : [...now, option]));
  // Display only: every extra on offer stays one tap away, at its own price, under More extras.
  const listed = view.quote?.presentation.extrasAfterPayment ?? [];
  const upFront = listed.length
    ? listed.flatMap((option) => offers.filter((o) => o.option === option))
    : offers;
  const more = offers.filter((o) => !upFront.includes(o));
  const total = offers.filter((o) => picked.includes(o.option)).reduce((sum, o) => sum + o.pricePence, 0);

  const renderList = (list: typeof offers) => (
    <ul className="ex-extras">
      {list.map((offer) => {
        const on = picked.includes(offer.option);
        return (
          <li key={offer.option} data-on={on || undefined}>
            <span className="ex-extra-words">
              <b>
                {offer.label} <em>+{pounds(offer.pricePence)}</em>
              </b>
              <span>{offer.summary}</span>
            </span>
            <button
              type="button"
              className="ex-add"
              aria-pressed={on}
              aria-label={`${on ? 'Remove' : 'Add'} ${offer.label}`}
              onClick={() => toggle(offer.option)}
            >
              {on ? (
                <>
                  <Check size={14} strokeWidth={3} aria-hidden="true" /> Added
                </>
              ) : (
                '+ Add'
              )}
            </button>
          </li>
        );
      })}
    </ul>
  );

  const add = async () => {
    if (busy || picked.length === 0 || !client.addExtras) return;
    setBusy(true);
    setProblem(null);
    try {
      await client.addExtras({ options: picked });
      setAdded(total);
      setPicked([]);
      onSaved();
    } catch (error) {
      setProblem(REFUSALS[error instanceof QuoteFailure ? error.code : ''] ?? COULD_NOT_ADD);
    } finally {
      setBusy(false);
    }
  };

  if (offers.length === 0 && added === null && !view.addJobPath) return null;
  return (
    <div className="ex ex-after-payment">
      {added !== null && (
        <p className="ex-address-saved" role="status">
          <Check size={18} strokeWidth={3} aria-hidden="true" />
          Added. You pay {pounds(added)} more after the job.
        </p>
      )}
      {offers.length > 0 && (
        <section className="ex-sec" aria-labelledby="ex-after-extras">
          <h2 id="ex-after-extras">Add to your visit · optional</h2>
          <p className="ex-after-lead">Added to what you pay after the job. Nothing more to pay now.</p>
          {upFront.length > 0 && renderList(upFront)}
          {more.length > 0 && (
            <details className="ex-more-extras">
              <summary>More extras</summary>
              {renderList(more)}
            </details>
          )}
          {problem && (
            <p className="ex-bar-alert" role="alert">
              {problem}
            </p>
          )}
          <button
            type="button"
            className="ex-outline"
            disabled={busy || picked.length === 0}
            onClick={() => void add()}
          >
            {busy
              ? 'Adding…'
              : picked.length
                ? `Add to my visit · +${pounds(total)} after the job`
                : 'Pick an extra to add'}
          </button>
        </section>
      )}
      {view.addJobPath && (
        <section className="ex-sec ex-another" aria-labelledby="ex-another-job">
          <h2 id="ex-another-job">Got another job?</h2>
          <p className="ex-after-lead">Tell us what you need and we will price it.</p>
          <a className="ex-outline" href={view.addJobPath} target="_blank" rel="noopener noreferrer">
            <MessageCircle size={16} strokeWidth={2.2} aria-hidden="true" />
            Add another job
          </a>
        </section>
      )}
    </div>
  );
}
