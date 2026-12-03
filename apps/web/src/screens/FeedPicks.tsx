/**
 * Where a handyman stands on a job on the Feed under customer picks: a paid job he may claim, one he
 * claimed and may drop, one another took, or a bar on claiming.
 *
 * A job he can time or claim is the job card's (`feed/JobCard.tsx`): he times its parts, and claims a
 * paid one from the card's last slide. What is here is everything after that: the one bar that says
 * where his claim stands, the drop warning as a sheet over the post, and the materials at cost, which
 * the card uses too. Only a handyman eligible for the job has a `picks` on his post, so for everyone
 * else this renders nothing and the post is the timing post it always was. The answers and refusals
 * come from the API; nothing here decides who wins.
 *
 * Routes and the `picks` block are the contract's (`api-picks.ts`, `feedClaim`, `feedDrop`). A paid
 * job shows his pay, never the job's price (the founder's decision).
 */
import type { FeedPostView, PicksMaterialItem, PicksMaterials } from '@handy-os/contracts';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { ApiFailure } from '../api/client';
import { useApiClient } from '../api/hooks';
import { dayTimeLabel, dayWords } from '../lib/format';

export const pounds = (pence: number) => `£${(pence / 100).toFixed(pence % 100 ? 2 : 0)}`;
/** A day and the part of it: "Thu 3 Dec, morning". */
export const SLOT_WORDS = { am: 'morning', pm: 'afternoon', full_day: 'all day' } as const;
export const dayOf = (date: string) => dayWords(new Date(`${date}T12:00:00Z`));

/** He gives a claimed job back; the Feed and his own list are read again whatever the answer. */
function useDrop(postId: string) {
  const client = useApiClient();
  const queries = useQueryClient();
  const run = useMutation({
    mutationFn: () => client.post('feedDrop', { postId }, {}),
    // Done, or the job moved on: read what is true now.
    onSettled: () =>
      Promise.all([
        queries.invalidateQueries({ queryKey: ['feed'] }),
        queries.invalidateQueries({ queryKey: ['feedMine'] }),
      ]),
  });
  const refused = run.error instanceof ApiFailure ? run.error.code : null;
  return { run, refused };
}

function Sheet({
  label,
  onClose,
  children,
}: {
  label: string;
  onClose: () => void;
  children: React.ReactNode;
}) {
  const close = useRef<HTMLButtonElement>(null);
  useEffect(() => close.current?.focus(), []);
  return (
    <div
      className="hf-sheetwrap"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape') onClose();
      }}
    >
      <div className="hf-sheet hp-sheet" role="dialog" aria-modal="true" aria-label={label}>
        <header>
          <span>{label}</span>
          <button ref={close} type="button" aria-label={`Close ${label.toLowerCase()}`} onClick={onClose}>
            ×
          </button>
        </header>
        {children}
      </div>
    </div>
  );
}

/** One material, read only: quantity and cost, or the customer's own. Never a price to the customer. */
function MaterialRow({ item }: { item: PicksMaterialItem }) {
  return (
    <li className="hp-line">
      {item.quantity} × {item.name}
      {item.estimate && <span> (estimate)</span>}{' '}
      {item.customerSupplies ? (
        <span>Customer supplies</span>
      ) : (
        <b>{pounds(item.unitCostPence * item.quantity)}</b>
      )}
    </li>
  );
}

/** The job's materials at cost, on every post that has them. Cost only: no charged figure is ever worked here. */
export function MaterialsBlock({ materials, paid }: { materials: PicksMaterials; paid: boolean }) {
  if (materials.lines.length === 0) return null;
  return (
    <section className="hp-bar quiet" aria-label="Materials">
      <p className="hp-cap">Materials</p>
      {materials.lines.map((line) => (
        <div key={line.lineKey}>
          <p className="hp-note">{line.description}</p>
          <ul>
            {line.items.map((item, i) => (
              <MaterialRow key={`${item.ref ?? item.name}-${i}`} item={item} />
            ))}
          </ul>
        </div>
      ))}
      <p className="hp-line">
        Total at cost <b>{pounds(materials.costPence)}</b>
      </p>
      {paid && <p className="hp-note">You buy these and are repaid at cost from your receipt.</p>}
    </section>
  );
}

function DropSheet({
  postId,
  dropBars = true,
  onClose,
}: {
  postId: string;
  dropBars?: boolean;
  onClose: () => void;
}) {
  const { run, refused } = useDrop(postId);
  return (
    <Sheet label="Drop this job" onClose={onClose}>
      <div className="hp-form">
        <p className="hp-warn" role="note">
          {dropBars
            ? 'Drop this job within 48 hours of the visit and you cannot claim jobs for a week. The job goes back up as urgent.'
            : 'The job goes back up as urgent. Dropping within 48 hours of the visit would bar you from claiming for a week.'}
        </p>
        <button
          type="button"
          className="hp-go danger"
          disabled={run.isPending}
          onClick={() => run.mutate(undefined, { onSuccess: onClose })}
        >
          Drop it
        </button>
        <button type="button" className="hp-keep" onClick={onClose}>
          Keep the job
        </button>
        {refused && (
          <p className="hp-err" role="alert">
            That did not go through. Try again.
          </p>
        )}
      </div>
    </Sheet>
  );
}

function PicksBar({ post }: { post: FeedPostView }) {
  const picks = post.picks;
  const [sheet, setSheet] = useState<'drop' | null>(null);
  // Not eligible, or nothing to do with picks: the post is the timing post it always was.
  if (!picks || picks.why === 'not_eligible') return null;

  if (picks.barredUntil)
    return (
      <div className="hp-bar quiet" role="status">
        <p>You can claim jobs again from {dayTimeLabel(picks.barredUntil)}.</p>
      </div>
    );

  if (picks.state === 'claimed' && picks.yourClaim)
    return (
      <div className="hp-bar won" role="status" aria-label="Booked">
        <p>
          {picks.priority && <span className="hp-paid">Priority</span>}
          <b>You claimed it.</b> Booked for {dayOf(picks.yourClaim.day)}, {SLOT_WORDS[picks.yourClaim.slot]} ·{' '}
          {pounds(picks.handyPayPence)} for you
        </p>
        <button type="button" className="hp-drop" onClick={() => setSheet('drop')}>
          Drop this job
        </button>
        {sheet === 'drop' && <DropSheet postId={post.id} onClose={() => setSheet(null)} />}
      </div>
    );

  if (picks.state === 'taken')
    return (
      <div className="hp-bar quiet" role="status">
        <p>
          <b>Taken</b> · another handyman has it
        </p>
      </div>
    );

  return null;
}

/**
 * "Drop this job" for a job he claimed, with the same warning wherever it is: on the Feed card and on
 * the job's own page. `postId` is the Feed post the claim was made on.
 */
export function DropClaim({ postId, dropBars }: { postId: string; dropBars: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className="hp-drop" onClick={() => setOpen(true)}>
        Drop this job
      </button>
      {open && <DropSheet postId={postId} dropBars={dropBars} onClose={() => setOpen(false)} />}
    </>
  );
}

/** The bar for his state, with the job's materials at cost beneath it. */
export function FeedPicksBar({ post }: { post: FeedPostView }) {
  const picks = post.picks;
  if (!picks || picks.why === 'not_eligible') return null;
  return (
    <>
      <PicksBar post={post} />
      <MaterialsBlock
        materials={picks.materials}
        paid={picks.action === 'claim' || picks.state === 'claimed'}
      />
    </>
  );
}
