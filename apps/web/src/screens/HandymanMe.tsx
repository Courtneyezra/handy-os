/**
 * Me: the few things that are his to set or look up, one tap from the bar. His working days, and
 * his pay. Sign out stays on his name at the top.
 */
import { OutlineIcon } from '@handy-os/ui';
import type { ReactNode } from 'react';
import { Link } from 'wouter';
import { PageTitle } from '../ui/chrome';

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

export function HandymanMe({ days }: { days: boolean }) {
  return (
    <div className="hs-stack">
      <PageTitle title="Me" />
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
