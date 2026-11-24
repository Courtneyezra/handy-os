/**
 * Me: the few things that are his to set or look up, one tap from the bar. His diary for this week
 * and next, the free extra his quotes carry, and his pay for the week in three cards at the top. Sign
 * out sits beside the title. His standing week is a tap on the arrow of his diary.
 */
import { OutlineIcon } from '@handy-os/ui';
import { useState } from 'react';
import { Link } from 'wouter';
import { formatPence } from '@handy-os/domain';
import { LIVE_REFRESH_MS, usePost, useRoute } from '../api/hooks';
import { ukDayOf } from '../quote/format';
import { weekGlance } from './WeekStrip';
import { MyDiary } from './MyDiary';

/**
 * The free extra he adds to every quote he sends from the Feed (the founder, 24 Nov 2026): chosen
 * here once, from Handy's list, and saved on the tap. Until he chooses, the first on the list goes,
 * and it is the one marked. Nothing is drawn until the list is read.
 */
function FreeExtra() {
  const extra = useRoute('feedFreeExtra');
  const save = usePost('feedFreeExtraSet', {}, ['feedFreeExtra', 'feed']);
  // Small until he wants to change it: the card names his extra, and a tap opens the list out.
  const [open, setOpen] = useState(false);
  if (!extra.data || extra.data.extras.length === 0) return null;
  const { extras, chosen } = extra.data;
  // The line just tapped is his until the answer comes back; a refusal puts the mark back.
  const asked =
    save.isPending && typeof save.variables === 'object' ? (save.variables as { extra: string }).extra : null;
  const marked = asked ?? chosen ?? extras[0]!;
  return (
    <section className="hs-extra" aria-labelledby="hs-extra-title">
      <button type="button" className="hs-extra-head" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="hs-extra-icon" aria-hidden="true">
          <OutlineIcon>
            <path d="M4 11h16v9H4zM3 7h18v4H3zM12 7v13M12 7c-1.5 0-4-.6-4-2.5S10.500 2.500 12 7zM12 7c1.500 0 4-.6 4-2.500S13.500 2.500 12 7z" />
          </OutlineIcon>
        </span>
        <b id="hs-extra-title">Free extra</b>
        <small>{marked}</small>
        <span className="hs-extra-more" aria-hidden="true">
          <OutlineIcon>
            <path d="M6 9l6 6 6-6" />
          </OutlineIcon>
        </span>
      </button>
      {open && (
        <>
          <p className="hs-extra-about">Added free to every quote you send</p>
          <div role="radiogroup" aria-labelledby="hs-extra-title">
            {extras.map((line) => (
              <button
                key={line}
                type="button"
                role="radio"
                aria-checked={line === marked}
                disabled={save.isPending}
                onClick={() =>
                  line === chosen
                    ? setOpen(false)
                    : save.mutate({ extra: line }, { onSuccess: () => setOpen(false) })
                }
              >
                <i aria-hidden="true" />
                {line}
              </button>
            ))}
          </div>
        </>
      )}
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

/**
 * His pay at the top of Me (the founder, 24 Nov 2026): one wallet card holding three figures for this
 * week, and a tap on it opens his pay in full. His pay only: what has been paid, what is owed, and what the
 * work booked this week will pay. A job counts in the week its first booked day falls in.
 */
function PayCards() {
  const work = useRoute('handymanWork', undefined, { refetchInterval: LIVE_REFRESH_MS });
  if (!work.data) return null;
  const { booked, verifying = [], completed = [] } = work.data;
  const glance = weekGlance(ukDayOf(new Date()), booked, [...verifying, ...completed]);
  const cards = [
    { cap: 'Paid', pence: glance.paidPence },
    { cap: 'Owed', pence: glance.owedPence },
    { cap: 'Booked', pence: glance.bookedPence },
  ];
  return (
    <Link href="/statements" className="hs-wallet" aria-label="My pay">
      <span className="hs-wallet-head">
        <span className="hs-extra-icon" aria-hidden="true">
          <OutlineIcon>
            <path d="M3 7.500A2.500 2.500 0 0 1 5.500 5H18v3M3 7.500V17a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7a2 2 0 0 0-2-2H5.500A2.500 2.500 0 0 1 3 7.500zM16.500 13.500h.01" />
          </OutlineIcon>
        </span>
        <b>My pay</b>
        <small>this week</small>
        <OutlineIcon>
          <path d="M9 6l6 6-6 6" />
        </OutlineIcon>
      </span>
      <span className="hs-wallet-row">
        {cards.map((card) => (
          <span key={card.cap} className={card.pence > 0 ? 'has' : undefined}>
            <small>{card.cap}</small>
            <b>{formatPence(card.pence)}</b>
          </span>
        ))}
      </span>
    </Link>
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
      <PayCards />
      {days && <MyDiary partyId={partyId} />}
      {extra && <FreeExtra />}
    </div>
  );
}
