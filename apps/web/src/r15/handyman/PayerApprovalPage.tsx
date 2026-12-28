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
}: PayerApprovalProps) {
  return (
    <main className="r15p-page" data-screen="payer-approval" data-outcome={outcome}>
      <header className="r15p-head">
        <span className="r15p-mark">Handy Services</span>
        <h1>{heading}</h1>
        <p>{intro}</p>
      </header>
      <section className="r15p-card" aria-label="Lines">
        <ul>
          {lines.map((l) => (
            <li key={l.id} className={`r15p-${l.kind}`}>
              <div>
                <b>{l.title}</b>
                {l.detail ? <span>{l.detail}</span> : null}
                {l.kind === 'new' ? <em>New</em> : l.kind === 'removed' ? <em>Taken off</em> : null}
              </div>
              <span className="r15p-price">{l.kind === 'removed' ? `−${l.price}` : l.price}</span>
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
      </section>
      {outcome === 'ask' ? (
        <div className="r15p-actions">
          <button type="button" className="r15p-yes">
            Approve the change
          </button>
          <button type="button" className="r15p-no">
            Not now
          </button>
        </div>
      ) : (
        <p className="r15p-done" role="status">
          {outcome === 'approved'
            ? 'Thank you. The extra work is approved and your total is updated.'
            : 'No problem. The extra work is left out and your total stays as it was.'}
        </p>
      )}
      <footer className="r15p-foot">Questions? {contact} looks after your job.</footer>
    </main>
  );
}
