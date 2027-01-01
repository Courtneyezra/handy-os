/** Handyman primitives lifted from the approved Work, Offer, Quote and Today previews. */
import { useEffect, useRef, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

export function OutlineIcon({ children }: { children: ReactNode }) {
  return (
    <svg viewBox="0 0 24 24" className="hs-outline" aria-hidden="true">
      {children}
    </svg>
  );
}

export function RoundButton({ children, className = '', ...props }: ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button type="button" {...props} className={`hs-round ${className}`}>
      {children}
    </button>
  );
}

/** Accepts router links so navigation retains native link behaviour and the application's router. */
export function HandymanTabs({ children }: { children: ReactNode }) {
  return (
    <nav className="hs-handyman-tabs" aria-label="Your app">
      {children}
    </nav>
  );
}

/**
 * HandyCam's place in the middle of the bar: the tabs either side of it keep their own places. The
 * button is raised and round, and its menu opens upward from it.
 */
export function HandycamSlot({ children }: { children: ReactNode }) {
  return <div className="hs-handycam-slot">{children}</div>;
}

export function HandycamButton({ open, onClick }: { open: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      className="hs-handycam-button"
      aria-label="HandyCam"
      aria-haspopup="menu"
      aria-expanded={open}
      onClick={onClick}
    >
      <OutlineIcon>
        <path d="M3 8h4l1.5-2h7L17 8h4v11H3z" />
        <circle cx="12" cy="13" r="3.5" />
      </OutlineIcon>
    </button>
  );
}

/** The small menu over the button. Escape and a tap outside close it, and the first entry has focus. */
export function HandycamMenu({ children, onClose }: { children: ReactNode; onClose: () => void }) {
  const menu = useRef<HTMLDivElement>(null);
  useEffect(() => {
    menu.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    const away = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!menu.current?.contains(target) && !(target as HTMLElement).closest?.('.hs-handycam-button'))
        onClose();
    };
    document.addEventListener('keydown', key);
    document.addEventListener('pointerdown', away);
    return () => {
      document.removeEventListener('keydown', key);
      document.removeEventListener('pointerdown', away);
    };
  }, [onClose]);
  return (
    <div ref={menu} role="menu" aria-label="HandyCam" className="hs-handycam-menu">
      {children}
    </div>
  );
}

export function HandycamMenuItem({ children, onClick }: { children: ReactNode; onClick: () => void }) {
  return (
    <button type="button" role="menuitem" className="hs-handycam-menu-item" onClick={onClick}>
      {children}
    </button>
  );
}

export function WorkCard({ children, offer = false }: { children: ReactNode; offer?: boolean }) {
  return <div className={`hs-work-card${offer ? ' hs-work-offer' : ''}`}>{children}</div>;
}

export function HandymanChip({
  children,
  tone = 'plain',
}: {
  children: ReactNode;
  tone?: 'plain' | 'amber' | 'green';
}) {
  return <span className={`hs-handyman-chip hs-handyman-chip-${tone}`}>{children}</span>;
}

/** A real modal: the rest of the app is inert, focus is contained and restored by the browser. */
export function Sheet({
  title,
  children,
  onClose,
  full = false,
}: {
  title: string;
  children: ReactNode;
  onClose: () => void;
  /** Fills the screen instead of rising from the bottom: HandyCam's camera. */
  full?: boolean;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    dialog.current?.showModal();
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = previous;
      opener?.focus();
    };
  }, []);
  return createPortal(
    <dialog
      ref={dialog}
      className={`hs hs-int hs-dark hs-handyman-sheet${full ? ' hs-handyman-sheet-full' : ''}`}
      aria-label={title}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      <header className="hs-row hs-sp">
        <h2>{title}</h2>
        <RoundButton autoFocus aria-label="Close" onClick={onClose}>
          <OutlineIcon>
            <path d="M6 6l12 12M18 6L6 18" />
          </OutlineIcon>
        </RoundButton>
      </header>
      {children}
    </dialog>,
    document.body,
  );
}

/** Stage markers reflect existing progress only; they do not introduce new job states. */
export function ProgressBar({ steps, current }: { steps: string[]; current: number }) {
  return (
    <ol className="hs-handyman-progress" aria-label="Job progress">
      {steps.map((step, index) => (
        <li
          key={step}
          className={index < current ? 'done' : index === current ? 'now' : undefined}
          aria-current={index === current ? 'step' : undefined}
        >
          <span className="hs-sr">
            {step}
            {index < current ? ': done' : ''}
          </span>
        </li>
      ))}
    </ol>
  );
}

/** Success is shown only after the offer response succeeds; the parent then opens its real quote. */
export function OfferAccepted({ onContinue, jobTitle }: { onContinue: () => void; jobTitle?: string }) {
  useEffect(() => {
    const timer = window.setTimeout(onContinue, 2600);
    return () => window.clearTimeout(timer);
  }, [onContinue]);
  return (
    <div className="hs-offer-accepted" role="status" aria-live="polite">
      <OutlineIcon>
        <circle cx="12" cy="12" r="9" />
        <path d="M7 12l3 3 7-7" />
      </OutlineIcon>
      <b>It's yours</b>
      {jobTitle && <span className="hs-offer-accepted-job">{jobTitle}</span>}
      <span className="hs-offer-accepted-next">Next: check the quote</span>
    </div>
  );
}

export function WorkGroup({
  title,
  count,
  children,
  hot = false,
}: {
  title: string;
  count: number;
  children: ReactNode;
  hot?: boolean;
}) {
  const id = `work-${title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
  return (
    <section className={`hs-work-group${hot ? ' hot' : ''}`} aria-label={title}>
      <h2 id={id}>
        {title}
        <span>{count}</span>
      </h2>
      {children}
    </section>
  );
}
