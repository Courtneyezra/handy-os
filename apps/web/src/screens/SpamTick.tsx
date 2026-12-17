/** The one tick for a sender tagged as spam, on the check card and on their own card. */
import type { ReactNode } from 'react';
import { usePost } from '../api/hooks';

export function SpamTick({
  partyId,
  ticked,
  label,
  children,
}: {
  partyId: string;
  ticked: boolean;
  /** What a screen reader hears for the box; `children` is what is drawn beside it. */
  label: string;
  children: ReactNode;
}) {
  const changes = ['deskSpamTags', 'deskCustomer', 'deskJobCustomer', 'deskHome', 'deskExceptions'] as const;
  const untick = usePost('stopIgnoringSender', { partyId }, changes);
  const tick = usePost('tagSender', { partyId }, changes);
  return (
    <>
      <label className="dk-tick">
        <input
          type="checkbox"
          aria-label={label}
          checked={ticked}
          disabled={untick.isPending || tick.isPending}
          onChange={() => (ticked ? untick : tick).mutate({})}
        />
        <span>{children}</span>
      </label>
      {(untick.isError || tick.isError) && (
        <p role="alert" className="hs-alert">
          That did not go through. Try again.
        </p>
      )}
    </>
  );
}
