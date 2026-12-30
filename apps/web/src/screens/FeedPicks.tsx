/**
 * What a handyman does with a paid job beyond the job card (`feed/JobCard.tsx`): hand back or drop
 * one he holds, with its warning as a sheet, and the materials at cost, which the card uses too. The
 * answers and refusals come from the API; nothing here decides who wins.
 *
 * Routes and the `picks` block are the contract's (`api-picks.ts`, `feedDrop`). A paid job shows his
 * pay, never the job's price (the founder's decision).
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
export const SLOT_WORDS = {
  am: 'morning',
  pm: 'afternoon',
  full_day: 'all day',
  evening: 'evening',
} as const;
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
export function useHandBack(until: string | null) {
  const now = useNow(1000);
  const clock = useClock();
  const open = (at: Date) => until !== null && at <= new Date(until);
  return { open: open(now), openNow: () => open(clock()) };
}

export function DropSheet({
  postId,
  dropBars = true,
  lateHandback,
  handBackUntil,
  onClose,
}: {
  postId: string;
  dropBars?: boolean;
  lateHandback?: 'last_in_line' | 'bar';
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
            : lateHandback === 'last_in_line'
              ? dropBars
                ? 'Drop this job within 48 hours of the visit and you go last in line for new jobs for 7 days; you can still claim them. The job goes back up as urgent.'
                : 'The job goes back up as urgent. Dropping within 48 hours of the visit would put you last in line for new jobs for 7 days.'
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
            {refused === 'finished'
              ? 'You have marked this job complete, so it stays with you. If anything needs putting right, you go back.'
              : 'That did not go through. Try again.'}
          </p>
        )}
      </div>
    </Sheet>
  );
}

type YourClaim = NonNullable<NonNullable<FeedPostView['picks']>['yourClaim']>;

/** Until when a job a payment booked him goes back free. */
export function HandBackNote({ until }: { until: string }) {
  return <p className="hp-note">No penalty if you hand it back by {dayTimeLabel(until)}.</p>;
}

/**
 * The way to give back a job he holds from the Feed, for the job's own page: free while his hand-back
 * time runs and a drop after it, with the same warning as the Feed card. `postId` is the Feed post the
 * job was claimed or booked from.
 */
export function DropClaim({ postId, claim }: { postId: string; claim: YourClaim }) {
  const [open, setOpen] = useState(false);
  const handBack = useHandBack(claim.handBackUntil);
  return (
    <>
      {handBack.open && <HandBackNote until={claim.handBackUntil!} />}
      <button type="button" className="hp-drop" onClick={() => setOpen(true)}>
        {handBack.open ? 'Hand it back' : 'Drop this job'}
      </button>
      {open && (
        <DropSheet
          postId={postId}
          dropBars={claim.dropBars}
          lateHandback={claim.lateHandback}
          handBackUntil={claim.handBackUntil}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}
