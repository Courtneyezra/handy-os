/** The visit to one home, on the landlord's own form: they pick its day, or move it. */
import type { OpenVisit, VisitDay } from '@handy-os/contracts';
import { DayPicker } from '../visits/DayPicker';
import { monthWords, whenWords } from '../visits/words';

export function HomeVisitBooking({
  visit,
  address,
  pending,
  said,
  onPick,
}: {
  visit: OpenVisit;
  address: string;
  pending: boolean;
  said: string | null;
  onPick: (picked: VisitDay) => void;
}) {
  const picker = (
    <DayPicker
      label={`Day for the visit to ${address}`}
      action={visit.status === 'booked' ? 'Move the visit' : 'Book the visit'}
      variant="navy"
      options={visit.options}
      pending={pending}
      onPick={onPick}
    />
  );
  return (
    <section aria-label={`Home visit to ${address}`} className="hs-stack">
      {visit.started ? (
        <p>Our visit is under way.</p>
      ) : visit.status === 'booked' ? (
        <>
          <p>Home visit booked: {whenWords({ day: visit.day!, slot: visit.slot! })}</p>
          <details>
            <summary>Change the day</summary>
            {picker}
          </details>
        </>
      ) : (
        <>
          <p>
            {visit.first
              ? 'Pick a day for the first home visit.'
              : `Next home visit due ${monthWords(visit.dueOn)}.`}
          </p>
          {picker}
        </>
      )}
      {said && <p role="status">{said}</p>}
    </section>
  );
}
