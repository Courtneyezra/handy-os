/**
 * A page of the desk opened on the stage, in the middle of Today, with Close (ruling 290): Settings,
 * the payments due, a mail, a card in full. It is drawn as a card, so it wears the desk's look.
 */
import { OutlineIcon } from '@handy-os/ui';
import type { ReactNode } from 'react';

export function DeskSheet({
  label,
  onClose,
  closeWords = 'Close',
  className,
  children,
}: {
  label: string;
  onClose: () => void;
  /** What leaving is called, where Close would read as deciding what the sheet shows. */
  closeWords?: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <section
      aria-label={label}
      tabIndex={-1}
      className={`hb-card hb-sheet${className ? ` ${className}` : ''}`}
    >
      <div className="hb-card-meta">
        <span className="hb-mono">{label}</span>
        <button type="button" className="hb-icon" onClick={onClose} aria-label={closeWords}>
          <OutlineIcon>
            <path d="M18 6 6 18M6 6l12 12" />
          </OutlineIcon>
        </button>
      </div>
      <div className="hb-card-body hb-sheet-body">{children}</div>
    </section>
  );
}
