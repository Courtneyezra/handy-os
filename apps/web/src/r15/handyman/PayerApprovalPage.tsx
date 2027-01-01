import './handyman.css';
import type { PayerApprovalProps } from './types';

/**
 * The payer's approval page, in the customer look of the earlier quote page: the lines and the new
 * total, and a yes or no. It never says how the price was reached and carries no Handy AI card.
 */
export function PayerApprovalPage({
  heading,
  intro,
  lines,
  newTotal,
  previousTotal,
  outcome,
  contact,
  live,
}: PayerApprovalProps) {
  const removed = lines.filter((l) => l.kind === 'removed');
  const Root = live ? 'section' : 'main';
  return (
    <Root
      className="r15p-page"
      data-screen="payer-approval"
      data-outcome={outcome}
      {...(live ? { 'aria-label': live.label } : {})}
    >
      <header className="r15p-head">
        <span className="r15p-mark">Handy Services</span>
        <h1>{heading}</h1>
        <p>{intro}</p>
      </header>
      {live?.media}
      <section className="r15p-card" aria-label="Lines">
        <ul>
          {lines
            .filter((l) => l.kind !== 'removed')
            .map((l) => (
              <li key={l.id} className={`r15p-${l.kind}`}>
                <div>
                  <b>{l.title}</b>
                  {l.detail ? <span>{l.detail}</span> : null}
                  {l.kind === 'new' ? <em>New</em> : l.kind === 'changed' ? <em>Changed</em> : null}
                </div>
                <span className="r15p-price">{l.price}</span>
              </li>
            ))}
        </ul>
        <div className="r15p-total">
          <span>
            New total
            <small>Was {previousTotal}</small>
          </span>
          <b>{newTotal}</b>
        </div>
        {removed.length > 0 ? (
          <div className="r15p-off">
            <p>Taken off your original quote, already out of the new total</p>
            <ul>
              {removed.map((l) => (
                <li key={l.id} className="r15p-removed">
                  <div>
                    <b>{l.title}</b>
                  </div>
                  <span className="r15p-price">−{l.price}</span>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </section>
      {live?.notes}
      {outcome === 'ask' ? (
        <div className="r15p-actions">
          <button
            type="button"
            className="r15p-yes"
            disabled={live?.busy || live?.approveBlocked}
            onClick={live?.onApprove}
          >
            {live?.approveLabel ?? 'Approve the change'}
          </button>
          <button type="button" className="r15p-no" disabled={live?.busy} onClick={live?.onDecline}>
            {live?.declineLabel ?? 'Not now'}
          </button>
        </div>
      ) : (
        <p className="r15p-done" role="status">
          {outcome === 'approved'
            ? 'Thank you. The extra work is approved and your total is updated.'
            : 'No problem. The extra work is left out and your total stays as it was.'}
        </p>
      )}
      {live?.after}
      <footer className="r15p-foot">Questions? {contact} looks after your job.</footer>
    </Root>
  );
}
