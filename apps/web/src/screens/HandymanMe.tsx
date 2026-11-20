/**
 * Me: the few things that are his to set or look up, one tap from the bar. His diary for this week
 * and next, and his pay. Sign out sits beside the title. His standing week stays one tap away on the
 * calendar in the top bar.
 */
import { OutlineIcon } from '@handy-os/ui';
import type { ReactNode } from 'react';
import { Link } from 'wouter';
import { MyDiary } from './MyDiary';

function Row({ href, label, children }: { href: string; label: string; children: ReactNode }) {
  return (
    <li>
      <Link href={href} className="hs-me-row">
        <OutlineIcon>{children}</OutlineIcon>
        <b>{label}</b>
        <OutlineIcon>
          <path d="M9 6l6 6-6 6" />
        </OutlineIcon>
      </Link>
    </li>
  );
}

export function HandymanMe({
  partyId,
  days,
  onSignOut,
}: {
  partyId: string;
  /** Whether he keeps his own diary: the diary panel is his then. */
  days: boolean;
  onSignOut: () => void;
}) {
  return (
    <div className="hs-stack">
      <header className="hs-me-head">
        <h1 className="hs-big">Me</h1>
        <button type="button" onClick={onSignOut}>
          Sign out
        </button>
      </header>
      {days && <MyDiary partyId={partyId} />}
      <ul className="hs-me-list">
        {days && (
          <Row href="/days" label="My working days">
            <rect x="3" y="5" width="18" height="16" rx="2" />
            <path d="M3 10h18M8 3v4M16 3v4" />
          </Row>
        )}
        <Row href="/statements" label="My pay">
          <rect x="3" y="6" width="18" height="13" rx="2" />
          <path d="M3 10h18M7 15h4" />
        </Row>
      </ul>
    </div>
  );
}
