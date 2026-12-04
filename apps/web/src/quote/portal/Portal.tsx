/**
 * Her paid link as her portal (the founder's decision of 23 Nov 2026), in the quote page's dark
 * design: her booking at a glance (who, when or that the day is still to be confirmed, what she paid and has left to pay,
 * her invoice, what is included); where we are coming, with her access notes, to change until the
 * handyman sets off; changing the day (the page's own date picker, given in `changeDate`); cancelling
 * on the terms shown before she confirms; adding photos or videos for the handyman; and messaging
 * the team. Nothing here is worked out on the page: every rule is the API's answer on the view.
 */
import type { QuotePageView } from '@handy-os/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { Camera, Check, ChevronDown, MapPin, MessageCircle, X } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { QuoteFailure, type QuoteClient } from '../api';
import { AddressForm } from '../express/AddressForm';
import type { Track } from '../express/track';
import { QUOTE_QUERY_KEY } from '../express/useQuoteView';
import { YourPhotos } from '../express/YourPhotos';
import { bookingLabel, pounds, whatsappLink } from '../format';
import '../tailwind.css';
import '../express/express.css';
import './portal.css';

export function Portal({
  view,
  client,
  onChanged,
  who,
  changeDate = null,
  glance = true,
  where = true,
  whoAndWhen = true,
}: {
  view: QuotePageView;
  client: QuoteClient;
  onChanged: () => void;
  /** Who is doing the job, when the page knows better than the view (customer picks). */
  who?: string | null;
  /** The page's own date picker, when the booking can be moved here. */
  changeDate?: ReactNode;
  /** Her booking at a glance; off where the screen above already says it. */
  glance?: boolean;
  /** Where we're coming; off where the screen above already asks it. */
  where?: boolean;
  /** Who and when in the glance; off where the screen above already says them (Handy AI's booked screen). */
  whoAndWhen?: boolean;
}) {
  const queries = useQueryClient();
  const took = (next: QuotePageView) => {
    queries.setQueryData(QUOTE_QUERY_KEY, next);
    onChanged();
  };
  return (
    <section className="ex ex-portal" aria-label="Manage this booking">
      {glance && <Glance view={view} who={who ?? view.handymanName} whoAndWhen={whoAndWhen} />}
      {where && <Where view={view} client={client} onSaved={took} />}
      <Photos view={view} client={client} onAdded={took} />
      {changeDate}
      {view.business.whatsapp && (
        <a
          className="ex-outline"
          href={whatsappLink(view.business.whatsapp, 'Hi, I have a question about my booking')}
          target="_blank"
          rel="noopener noreferrer"
        >
          <MessageCircle size={16} strokeWidth={2.2} aria-hidden="true" />
          Message the team
        </a>
      )}
      <Cancel view={view} client={client} onCancelled={took} />
    </section>
  );
}

/** Who, when, what she paid and has left to pay, her invoice, and what is included. */
function Glance({ view, who, whoAndWhen }: { view: QuotePageView; who: string | null; whoAndWhen: boolean }) {
  const [open, setOpen] = useState(false);
  const booking = view.booking;
  const when =
    booking?.slot && booking.days.length > 0
      ? bookingLabel(booking.days, booking.slot)
      : // No day booked yet: the page promises no week (the quote page names only its earliest start).
        'Day to be confirmed';
  const jobs = view.quote?.lines.filter((line) => line.answer !== 'declined') ?? [];
  return (
    <section className="pt-card" aria-labelledby="pt-glance">
      <h2 id="pt-glance">At a glance</h2>
      <dl className="pt-rows">
        {whoAndWhen && (
          <>
            <div>
              <dt>Who</dt>
              <dd>{who ?? 'Your handyman, confirmed soon'}</dd>
            </div>
            <div>
              <dt>When</dt>
              <dd>{when}</dd>
            </div>
          </>
        )}
        {booking && (
          <>
            <div>
              <dt>Paid</dt>
              <dd>{pounds(booking.paidPence)}</dd>
            </div>
            <div>
              <dt>Left to pay</dt>
              <dd>
                {booking.balancePence > 0 ? `${pounds(booking.balancePence)} after the job` : 'Nothing'}
              </dd>
            </div>
          </>
        )}
      </dl>
      {booking?.invoiceUrl && (
        <a className="pt-link" href={booking.invoiceUrl} target="_blank" rel="noopener noreferrer">
          Your receipt and invoice
        </a>
      )}
      {jobs.length > 0 && (
        <>
          <button
            type="button"
            className="pt-fold"
            aria-expanded={open}
            onClick={() => setOpen((was) => !was)}
          >
            What’s included
            <ChevronDown size={16} aria-hidden="true" data-open={open ? 'true' : undefined} />
          </button>
          {open && (
            <ul className="pt-included">
              {jobs.map((line) => (
                <li key={line.key}>
                  <Check size={14} strokeWidth={3} aria-hidden="true" />
                  {line.description}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </section>
  );
}

/** Where are we coming: asked while there is none, shown back to change until he sets off. */
export function Where({
  view,
  client,
  onSaved,
  track,
}: {
  view: QuotePageView;
  client: QuoteClient;
  onSaved: (next: QuotePageView) => void;
  /** The page's own record of what she did: the address asked, sent back and saved. */
  track?: Track | undefined;
}) {
  const [editing, setEditing] = useState(false);
  const held = view.visitAddress;
  const asking = Boolean(held && !held.address && held.editable && client.serviceAddress);
  useEffect(() => {
    if (asking) track?.({ name: 'address_asked' });
  }, [asking, track]);
  if (!held || !client.serviceAddress) return null;
  if (!held.address || editing)
    return held.editable ? (
      <AddressForm
        view={view}
        client={client}
        {...(track ? { track } : {})}
        onSaved={(next) => {
          setEditing(false);
          onSaved(next);
        }}
        {...(held.address ? { onCancel: () => setEditing(false) } : {})}
      />
    ) : null;
  const { address } = held;
  return (
    <section className="pt-card" aria-labelledby="pt-where">
      <h2 id="pt-where">Where we’re coming</h2>
      <p className="pt-address">
        <MapPin size={16} aria-hidden="true" />
        <span>
          {[address.line1, address.line2, address.town, address.postcode].filter(Boolean).join(', ')}
        </span>
      </p>
      {held.accessNotes && <p className="pt-notes">{held.accessNotes}</p>}
      {held.editable ? (
        <button type="button" className="pt-link" onClick={() => setEditing(true)}>
          Change address or notes
        </button>
      ) : (
        <p className="pt-mut">Your handyman is on his way. To change anything now, message the team.</p>
      )}
    </section>
  );
}

const COULD_NOT_ADD = 'We could not add that. Photos up to 5 MB and videos up to 16 MB work best.';

/** Her photos and videos for the handyman, and a way to add more. */
function Photos({
  view,
  client,
  onAdded,
}: {
  view: QuotePageView;
  client: QuoteClient;
  onAdded: (next: QuotePageView) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  if (!client.uploadMedia || view.visit === 'done') return null;
  const add = async (files: FileList | null) => {
    if (!files?.length || !client.uploadMedia) return;
    setBusy(true);
    setProblem(null);
    try {
      let last: QuotePageView | null = null;
      for (const file of Array.from(files)) last = await client.uploadMedia(file);
      if (last) onAdded(last);
    } catch {
      setProblem(COULD_NOT_ADD);
    } finally {
      setBusy(false);
      if (input.current) input.current.value = '';
    }
  };
  return (
    <section className="pt-card" aria-labelledby="pt-photos">
      <h2 id="pt-photos">Photos for your handyman</h2>
      <p className="pt-mut">Anything that helps him see the job before he comes.</p>
      <YourPhotos media={view.customerMedia} />
      <label className="ex-outline pt-add">
        <Camera size={16} strokeWidth={2.2} aria-hidden="true" />
        {busy ? 'Adding…' : 'Add photos or videos'}
        <input
          ref={input}
          type="file"
          accept="image/*,video/*"
          multiple
          disabled={busy}
          className="pt-file"
          onChange={(event) => void add(event.target.files)}
        />
      </label>
      {problem && (
        <p className="ex-bar-alert" role="alert">
          {problem}
        </p>
      )}
    </section>
  );
}

const CANCEL_REFUSED: Record<string, string> = {
  terms_changed: 'The terms have just changed. Please check them again before you confirm.',
  not_cancellable: 'This booking can no longer be cancelled here. Please message the team.',
};

/** Cancel on the terms shown, after she has read them. */
function Cancel({
  view,
  client,
  onCancelled,
}: {
  view: QuotePageView;
  client: QuoteClient;
  onCancelled: (next: QuotePageView) => void;
}) {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const terms = view.cancellation;
  if (!terms) return null;
  if (terms.requested)
    return (
      <section className="pt-card" aria-labelledby="pt-cancel" role="status">
        <h2 id="pt-cancel">Booking cancelled</h2>
        <p className="pt-mut">
          {terms.refundPence > 0
            ? `Your ${pounds(terms.refundPence)} refund is on its way to your card. We’ll message you once it’s sent.`
            : 'We’ve got your cancellation and will message you to confirm.'}
        </p>
      </section>
    );
  if (!terms.allowed) return <p className="pt-mut pt-center">To cancel now, please message the team.</p>;
  if (!asking)
    return (
      <button type="button" className="ex-quiet" onClick={() => setAsking(true)}>
        Cancel booking
      </button>
    );
  const confirm = async () => {
    if (!client.cancelBooking) return;
    setBusy(true);
    setProblem(null);
    try {
      onCancelled(await client.cancelBooking({ refundPence: terms.refundPence }));
    } catch (error) {
      const code = error instanceof QuoteFailure ? error.code : '';
      setProblem(
        CANCEL_REFUSED[code] ?? 'We could not cancel just now. Please try again or message the team.',
      );
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="pt-card pt-cancel" aria-labelledby="pt-cancel">
      <h2 id="pt-cancel">Cancel this booking?</h2>
      <p>{terms.terms}</p>
      {problem && (
        <p className="ex-bar-alert" role="alert">
          {problem}
        </p>
      )}
      <button type="button" className="ex-outline" disabled={busy} onClick={() => void confirm()}>
        <X size={16} strokeWidth={2.4} aria-hidden="true" />
        {busy ? 'Cancelling…' : 'Yes, cancel my booking'}
      </button>
      <button type="button" className="ex-quiet" onClick={() => setAsking(false)}>
        Keep my booking
      </button>
    </section>
  );
}
