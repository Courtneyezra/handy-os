/**
 * "Move this job": Ben moves a booked job to another handyman on the same day, or asks the customer
 * to choose another day. One action, kept apart from the job page so the same control can sit on
 * any card that has the job's id and its booking.
 *
 * He says where it goes and why, reads what will happen, and confirms. Nothing is decided here: the
 * rule is the API's, and the words below only repeat it. The day and the price never change on the
 * way to another handyman, and nothing at all changes on the way to another day until the customer
 * picks one.
 */
import type {
  ApiRouteKey,
  BookingMoveKind,
  DeskMoveReason,
  JobBookingView,
  MoveJobOutcome,
} from '@handy-os/contracts';
import { Button, Card } from '@handy-os/ui';
import { useState } from 'react';
import { refusalOf, usePost } from '../api/hooks';
import { timeLabel } from '../lib/format';
import { Muted, Section } from '../ui/chrome';

const DAY = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'UTC',
  weekday: 'short',
  day: 'numeric',
  month: 'short',
});
const SLOT_WORDS: Record<JobBookingView['slot'], string> = {
  am: 'morning',
  pm: 'afternoon',
  full_day: 'full day',
};

/** A booked place as Ben reads it: "Tue 10 Nov, morning", or its first and last day when it takes several. */
export function bookedWords(booking: Pick<JobBookingView, 'days' | 'slot'>): string {
  const label = (day: string) => DAY.format(new Date(`${day}T12:00:00Z`)).replace(',', '');
  const [first, last] = [booking.days[0]!, booking.days.at(-1)!];
  const days = first === last ? label(first) : `${label(first)} to ${label(last)}`;
  return `${days}, ${SLOT_WORDS[booking.slot]}`;
}

/** What the move did, as Ben is told. */
const DONE: Record<MoveJobOutcome, string> = {
  offered: 'Offered to the next handyman at its fixed pay. The customer is told once somebody takes it.',
  with_ben: 'Nobody is free to take it that day. It is on your queue to place.',
  link_sent: 'The customer has the link to choose another day.',
  link_held: 'The link could not be sent. It is on your queue: ring the customer.',
};

/** Why the move was refused, by the API's word. */
const REFUSED: Record<string, string> = {
  not_booked: 'There is no booking still ahead of this job to move.',
  offer_open: 'It is with another handyman to answer, or waiting to be placed. Settle that first.',
  not_paid_online:
    'This booking was not paid through its quote page, so the customer has no date picker. Agree a day with them directly.',
  link_held:
    'The quote link is held for review or belongs to someone else, so it cannot be sent. Agree a day with the customer directly.',
  notices_not_configured: 'Messages are not set up here, so the link cannot be sent.',
};

/** What an open move is waiting on. */
const OPEN: Record<BookingMoveKind, string> = {
  handyman: 'Being moved to another handyman. The day and the price stay the same.',
  day: 'The customer has been asked to choose another day. Nothing changes until they pick.',
};

const REASONS: ReadonlyArray<{ value: DeskMoveReason; label: (name: string | null) => string }> = [
  { value: 'desk', label: () => 'We are moving it' },
  { value: 'handyman_notice', label: (name) => `${name ?? 'The handyman'} gave notice` },
];

export function MoveJob({
  jobId,
  booking,
  handymanName,
  now,
  changes = ['jobSheet', 'deskExceptions', 'deskJobs'],
}: {
  jobId: string;
  booking: JobBookingView;
  /** Who holds the job now; null when nobody does. */
  handymanName: string | null;
  now: Date;
  /** The reads to refresh once it has moved: whatever the card it sits on is drawn from. */
  changes?: readonly ApiRouteKey[];
}) {
  const move = usePost('deskMoveJob', { jobId }, changes);
  const [reason, setReason] = useState<DeskMoveReason>('desk');
  const [to, setTo] = useState<BookingMoveKind | null>(null);
  const who = handymanName ?? 'The handyman';
  const refused = move.isError
    ? (REFUSED[refusalOf(move.error) ?? ''] ?? 'That did not go through. Try again.')
    : null;

  const ask = (kind: BookingMoveKind) => {
    move.reset();
    setTo(kind);
  };
  const confirm = () => {
    if (!to || move.isPending) return;
    move.mutate({ to, reason }, { onSettled: () => setTo(null) });
  };

  return (
    <Section title="Move this job">
      <Card className="hs-stack">
        <p>
          Booked for <b>{bookedWords(booking)}</b>
          {handymanName ? ` with ${handymanName}` : ', with nobody holding it'}.
        </p>
        {booking.move && (
          <p role="status">
            {OPEN[booking.move.kind]}{' '}
            <span className="hs-tiny hs-mut">Asked {timeLabel(booking.move.requestedAt, now)}.</span>
          </p>
        )}
        {!booking.movable ? (
          <Muted>
            {booking.move?.kind === 'handyman'
              ? 'It is in front of a handyman now. It can be moved again once he has answered.'
              : 'It cannot be moved now: the visit has started, or the job is no longer booked.'}
          </Muted>
        ) : to ? (
          <div className="hs-stack" role="group" aria-label="Confirm the move">
            {to === 'handyman' ? (
              <>
                {handymanName && (
                  <p>
                    {who} comes off the job now. His pay for it is released, with no penalty. He is not
                    messaged about it: tell him yourself.
                  </p>
                )}
                <p>
                  The job is offered to the other handymen for {bookedWords(booking)} at its fixed pay. If
                  nobody takes it, it comes to your queue. The customer keeps their day and their price, and
                  is told the new name once somebody has it.
                </p>
              </>
            ) : (
              <p>
                The customer is sent a link to choose another day. Their price and their deposit stay the same
                and there is no fee. Nothing changes until they pick.
              </p>
            )}
            <div className="hs-row">
              <Button variant="dark" block={false} busy={move.isPending} onClick={confirm}>
                {to === 'handyman' ? 'Move it to another handyman' : 'Send the customer the link'}
              </Button>
              <Button variant="ghost" block={false} disabled={move.isPending} onClick={() => setTo(null)}>
                Leave it
              </Button>
            </div>
          </div>
        ) : (
          <>
            <fieldset className="hs-stack">
              <legend>Why it is moving</legend>
              {REASONS.map((option) => (
                <label key={option.value} className="hs-row">
                  <input
                    type="radio"
                    name={`move-reason-${jobId}`}
                    checked={reason === option.value}
                    onChange={() => setReason(option.value)}
                  />
                  <span>{option.label(handymanName)}</span>
                </label>
              ))}
            </fieldset>
            <div className="hs-row">
              <Button variant="ghost" block={false} onClick={() => ask('handyman')}>
                {booking.move?.kind === 'handyman' ? 'Offer it round again' : 'To another handyman, same day'}
              </Button>
              <Button variant="ghost" block={false} disabled={!booking.dayMovable} onClick={() => ask('day')}>
                {booking.move?.kind === 'day' ? 'Send the link again' : 'To another day'}
              </Button>
            </div>
            {!booking.dayMovable && (
              <Muted>
                Another day needs the customer to choose it on their quote page: the job must be with its
                handyman and paid for through that page.
              </Muted>
            )}
          </>
        )}
        {move.isSuccess && <p role="status">{DONE[move.data.outcome]}</p>}
        {refused && <p role="alert">{refused}</p>}
      </Card>
    </Section>
  );
}
