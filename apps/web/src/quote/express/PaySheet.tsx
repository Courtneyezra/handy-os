/**
 * The older quote page's way to pay: its own sheet over the page, with what is taken today and the
 * ways to pay in place (`PayPanel`). She never leaves the page, as on the Express page.
 */
import { X } from 'lucide-react';
import { useEffect, type ComponentProps } from 'react';
import { PrivacyLink } from '../../privacy/PrivacyLink';
import { pounds } from '../format';
import './express.css';
import { PayPanel } from './PayPanel';

export function PaySheet({
  what,
  onClose,
  ...pay
}: ComponentProps<typeof PayPanel> & {
  /** What she is booking, in a line. */
  what: string;
  onClose: () => void;
}) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="ex-sheet">
      <div className="ex-sheet-body" role="dialog" aria-modal="true" aria-labelledby="ex-pay-title">
        <header className="ex-sheet-head">
          <h1 id="ex-pay-title">Pay {pounds(pay.amountPence)}</h1>
          <button
            type="button"
            className="ex-icon-btn"
            aria-label="Close and go back to your quote"
            onClick={onClose}
          >
            <X size={22} strokeWidth={2.4} aria-hidden="true" />
          </button>
        </header>
        <div className="ex-sheet-main">
          <p className="ex-note">{what}</p>
          <PayPanel {...pay} />
          <p className="ex-note">
            You pay here, securely. We hold your date while you pay, and payment confirms it. <PrivacyLink />
          </p>
        </div>
      </div>
    </div>
  );
}
