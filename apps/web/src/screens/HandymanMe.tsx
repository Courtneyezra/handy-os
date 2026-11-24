/**
 * Me: the few things that are his to set or look up, one tap from the bar. His diary for this week
 * and next, the free extra his quotes carry, and his pay. Sign out sits beside the title. His
 * standing week stays one tap away on the calendar in the top bar.
 */
import { OutlineIcon } from '@handy-os/ui';
import type { ReactNode } from 'react';
import { Link } from 'wouter';
import { usePost, useRoute } from '../api/hooks';
import { MyDiary } from './MyDiary';

/**
 * The free extra he adds to every quote he sends from the Feed (the founder, 24 Nov 2026): chosen
 * here once, from Handy's list, and saved on the tap. Until he chooses, the first on the list goes,
 * and it is the one marked. Nothing is drawn until the list is read.
 */
function FreeExtra() {
  const extra = useRoute('feedFreeExtra');
  const save = usePost('feedFreeExtraSet', {}, ['feedFreeExtra', 'feed']);
  if (!extra.data || extra.data.extras.length === 0) return null;
  const { extras, chosen } = extra.data;
  // The line just tapped is his until the answer comes back; a refusal puts the mark back.
  const asked =
    save.isPending && typeof save.variables === 'object' ? (save.variables as { extra: string }).extra : null;
  const marked = asked ?? chosen ?? extras[0]!;
  return (
    <section className="hs-extra" aria-labelledby="hs-extra-title">
      <header>
        <b id="hs-extra-title">Free extra</b>
        <small>Added free to every quote you send</small>
      </header>
      <div role="radiogroup" aria-labelledby="hs-extra-title">
        {extras.map((line) => (
          <button
            key={line}
            type="button"
            role="radio"
            aria-checked={line === marked}
            disabled={save.isPending}
            onClick={() => line !== chosen && save.mutate({ extra: line })}
          >
            <i aria-hidden="true" />
            {line}
          </button>
        ))}
      </div>
      {save.isSuccess && (
        <p className="hs-extra-note" role="status">
          Saved
        </p>
      )}
      {save.isError && (
        <p className="hs-extra-note bad" role="alert">
          That did not save. Try again.
        </p>
      )}
    </section>
  );
}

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
  extra = false,
  onSignOut,
}: {
  partyId: string;
  /** Whether he takes part in the Feed: the free extra his quotes carry is his to choose then. */
  extra?: boolean;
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
      {extra && <FreeExtra />}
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
