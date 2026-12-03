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
import { useClock, useNow } from '../lib/clock';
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

/**
 * Whether a job a payment booked him can still be handed back with no penalty. Kept to the second, so
 * a screen left open past his time stops promising it.
 */
function useHandBack(until: string | null) {
  const now = useNow(1000);
  const clock = useClock();
  const open = (at: Date) => until !== null && at <= new Date(until);
  return { open: open(now), openNow: () => open(clock()) };
}

function DropSheet({
  postId,
  dropBars = true,
  handBackUntil,
  onClose,
}: {
  postId: string;
  dropBars?: boolean;
  handBackUntil: string | null;
  onClose: () => void;
}) {
  const { run, refused } = useDrop(postId);
  const handBack = useHandBack(handBackUntil);
  const give = () => {
    // His time ran out since the sheet last drew: it redraws with the penalty before he can send.
    if (handBack.open && !handBack.openNow()) return;
    run.mutate(undefined, { onSuccess: onClose });
  };
  return (
    <Sheet label={handBack.open ? 'Hand it back' : 'Drop this job'} onClose={onClose}>
      <div className="hp-form">
        <p className="hp-warn" role="note">
          {handBack.open
            ? `Hand it back by ${dayTimeLabel(handBackUntil!)} and there is no penalty. The job goes back up for another handyman.`
            : dropBars
              ? 'Drop this job within 48 hours of the visit and you cannot claim jobs for a week. The job goes back up as urgent.'
              : 'The job goes back up as urgent. Dropping within 48 hours of the visit would bar you from claiming for a week.'}
        </p>
        <button type="button" className="hp-go danger" disabled={run.isPending} onClick={give}>
          {handBack.open ? 'Hand it back' : 'Drop it'}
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

type YourClaim = NonNullable<NonNullable<FeedPostView['picks']>['yourClaim']>;

/** The way to give a job back: free while his hand-back time runs, a drop after it. */
function GiveBack({ postId, claim, dropBars }: { postId: string; claim: YourClaim; dropBars?: boolean }) {
  const [open, setOpen] = useState(false);
  const handBack = useHandBack(claim.handBackUntil);
  return (
    <>
      {handBack.open && (
        <p className="hp-note">No penalty if you hand it back by {dayTimeLabel(claim.handBackUntil!)}.</p>
      )}
      <button type="button" className="hp-drop" onClick={() => setOpen(true)}>
        {handBack.open ? 'Hand it back' : 'Drop this job'}
      </button>
      {open && (
        <DropSheet
          postId={postId}
          dropBars={dropBars}
          handBackUntil={claim.handBackUntil}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}

function PicksBar({ post }: { post: FeedPostView }) {
  const picks = post.picks;
  // Not eligible, or nothing to do with picks: the post is the timing post it always was.
  if (!picks || picks.why === 'not_eligible') return null;
  // Paid, but no handyman goes before the customer's full address is in (23 Nov 2026).
  if (picks.why === 'awaiting_address')
    return (
      <div className="hp-bar" role="status" aria-label="Claim this job">
        <p>
          <span className="hp-paid">Paid</span>
          <b>{pounds(picks.handyPayPence)}</b> for you
          {picks.day ? ` · ${dayOf(picks.day)}` : ''}
        </p>
        <small>Waiting for the customer&apos;s address</small>
      </div>
    );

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
          <b>{picks.yourClaim.handBackUntil ? 'Booked into your diary.' : 'You claimed it.'}</b>{' '}
          {picks.yourClaim.handBackUntil ? '' : 'Booked for '}
          {dayOf(picks.yourClaim.day)}, {SLOT_WORDS[picks.yourClaim.slot]} · {pounds(picks.handyPayPence)} for
          you
        </p>
        <GiveBack postId={post.id} claim={picks.yourClaim} />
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
 * The way to give back a job he holds from the Feed, for the job's own page, with the same warning as
 * the Feed card. `postId` is the Feed post the job was claimed or booked from.
 */
export function DropClaim({ postId, claim }: { postId: string; claim: YourClaim }) {
  return <GiveBack postId={postId} claim={claim} dropBars={claim.dropBars} />;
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
