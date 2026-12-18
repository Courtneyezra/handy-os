/**
 * What a paid homeowner is offered on the booked page, on every page of the quote test: to keep the
 * job in Handy Home with one tap, and to say how to get in and where to park.
 *
 * Each card carries its own colours, so it reads the same on the dark and the light page. What the
 * API answers (the page as it then stands) replaces what the card was given: the card does not
 * depend on its parent reading the quote again.
 */
import {
  BOOK_AGAIN_NOTE_MAX,
  bookAgainWho,
  HANDY_HOME_PATH,
  QUOTE_ACCESS_NOTE_MAX,
  type QuotePageView,
} from '@handy-os/contracts';
import { useEffect, useId, useState, type FormEvent } from 'react';
import { trackPortal } from '../analytics/analytics';
import { QuoteFailure, type BookAgainOffer, type QuoteClient } from './api';
import './keep.css';

const COULD_NOT_KEEP = 'We could not do that just now. Please try again.';
const COULD_NOT_TEXT = 'We could not text your link just now. Please try again in a moment.';
const NO_NUMBER =
  'We could not tell which number to text, so nothing was sent. Ask for your link by your mobile number: ';
const COULD_NOT_SAVE = 'We could not save that. Please try again.';
const NOT_HERE = 'We could not save that here. Please message us instead.';

/** The tap that keeps a paid job in Handy Home. Nothing to type and no password. */
export function KeepJob({
  view,
  client,
  onSaved,
}: {
  view: QuotePageView;
  client: QuoteClient;
  onSaved?: () => void;
}) {
  const current = view.portal?.state;
  const [state, setState] = useState(current);
  // What the tap's own answer said; a page that is only read again says nothing of delivery.
  const [delivery, setDelivery] = useState<'sent' | 'unconfirmed' | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [recover, setRecover] = useState(false);
  const heading = useId();
  // The newest read of the page is the word: each new read replaces the tap's answer, even when it says
  // the same as before, so a page that offers the tap again is never left saying a link is on its way.
  const portal = view.portal;
  useEffect(() => {
    setState(portal?.state);
    if (portal?.state !== 'kept') setDelivery(null);
  }, [portal]);
  if (view.state !== 'accepted' || !client.keepInPortal || !current) return null;

  const keep = async () => {
    if (busy) return;
    setBusy(true);
    setProblem(null);
    setRecover(false);
    try {
      const page = await client.keepInPortal!();
      // The account is counted when it opens, whatever became of the text; a repeat tap changes nothing.
      if (page.portal?.joined) trackPortal('portal_joined');
      if (page.portal?.delivery === 'failed') {
        setProblem(COULD_NOT_TEXT);
        return;
      }
      if (page.portal?.delivery === 'no_number') {
        setProblem(NO_NUMBER);
        setRecover(true);
        return;
      }
      setDelivery(page.portal?.delivery === 'sent' ? 'sent' : 'unconfirmed');
      setState(page.portal?.state ?? 'kept');
      onSaved?.();
    } catch {
      setProblem(COULD_NOT_KEEP);
    } finally {
      setBusy(false);
    }
  };

  const kept = state === 'kept';

  return (
    <section className="kp" aria-labelledby={heading}>
      <h2 id={heading}>{kept ? 'Kept in Handy Home' : 'Keep this job in Handy Home'}</h2>
      {kept ? (
        <p role="status">
          {delivery === 'sent'
            ? 'We have texted a private link to the number you booked with. '
            : delivery === 'unconfirmed'
              ? 'We are sending a private link to the number you booked with. If it has not arrived in a few minutes, ask for a new one by number. '
              : ''}
          It works for 30 days, and you can ask for a new one by number any time.
        </p>
      ) : (
        <>
          <p>
            See your next visit, who is coming, your invoices and your jobs in one place. No password: we send
            a private link to your number.
          </p>
          <button type="button" className="kp-go" disabled={busy} onClick={() => void keep()}>
            {busy ? 'Keeping…' : 'Keep this job'}
          </button>
        </>
      )}
      {problem && (
        <p className="kp-alert" role="alert">
          {problem}
          {recover && <a href={HANDY_HOME_PATH}>Send me my link</a>}
        </p>
      )}
    </section>
  );
}

/**
 * The ask once a customer has paid: how to get in and where to park. What they write is saved for this
 * visit only, which the handyman's job sheet reads; the home's own words change only when they confirm
 * them in Handy Home. The API decides whether the page may ask (`access` on the view).
 */
export function GettingIn({
  view,
  client,
  onSaved,
}: {
  view: QuotePageView;
  client: QuoteClient;
  onSaved?: () => void;
}) {
  const ids = useId();
  const [held, setHeld] = useState(view.access);
  // The page's own read replaces what a save answered; between the two, the newest answer is the one shown.
  useEffect(() => setHeld(view.access), [view.access]);
  const [changing, setChanging] = useState(false);
  const [access, setAccess] = useState(view.access?.accessNotes ?? '');
  const [parking, setParking] = useState(view.access?.parkingNotes ?? '');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  // The address comes first: the home these words are kept on is the one it names.
  if (view.state !== 'accepted' || !client.access || view.serviceAddress?.needed) return null;
  const current = held;
  if (!current)
    return problem === NOT_HERE ? (
      <section className="kp" aria-labelledby={`${ids}-title`}>
        <h2 id={`${ids}-title`}>Getting in and parking</h2>
        <p className="kp-alert" role="alert">
          {NOT_HERE}
        </p>
      </section>
    ) : null;

  const who = view.handymanName ?? 'your handyman';
  const noted = Boolean(current.accessNotes || current.parkingNotes);
  if (noted && !changing)
    return (
      <section className="kp" aria-labelledby={`${ids}-title`}>
        <h2 id={`${ids}-title`}>Getting in and parking</h2>
        <p role="status">Saved for this visit. Confirm it in Handy Home to use it every time.</p>
        <dl className="kp-words">
          {current.accessNotes && (
            <div>
              <dt>Getting in</dt>
              <dd>{current.accessNotes}</dd>
            </div>
          )}
          {current.parkingNotes && (
            <div>
              <dt>Parking</dt>
              <dd>{current.parkingNotes}</dd>
            </div>
          )}
        </dl>
        <button
          type="button"
          className="kp-link"
          onClick={() => {
            setAccess(current.accessNotes ?? '');
            setParking(current.parkingNotes ?? '');
            setChanging(true);
          }}
        >
          Change
        </button>
      </section>
    );

  const nothingToSave = !noted && !access.trim() && !parking.trim();
  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || nothingToSave) return;
    setBusy(true);
    setProblem(null);
    try {
      const page = await client.access!({ accessNotes: access.trim(), parkingNotes: parking.trim() });
      setHeld(page.access);
      setChanging(false);
      onSaved?.();
    } catch (error) {
      const refused = error instanceof QuoteFailure && error.code === 'not_available';
      setProblem(refused ? NOT_HERE : COULD_NOT_SAVE);
      if (refused) {
        setHeld(undefined);
        onSaved?.();
      }
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="kp" noValidate aria-labelledby={`${ids}-title`} onSubmit={(event) => void save(event)}>
      <h2 id={`${ids}-title`}>Getting in and parking</h2>
      <p>
        Keys, a gate code, where {who} can park. Saved for this visit. Confirm it in Handy Home to use it
        every time.
      </p>
      <label htmlFor={`${ids}-access`}>
        Getting in<span> (optional)</span>
      </label>
      <textarea
        id={`${ids}-access`}
        name="accessNotes"
        rows={2}
        maxLength={QUOTE_ACCESS_NOTE_MAX}
        placeholder="For example: side gate is open"
        value={access}
        onChange={(event) => setAccess(event.target.value)}
      />
      <label htmlFor={`${ids}-parking`}>
        Parking<span> (optional)</span>
      </label>
      <textarea
        id={`${ids}-parking`}
        name="parkingNotes"
        rows={2}
        maxLength={QUOTE_ACCESS_NOTE_MAX}
        placeholder="For example: park on the drive"
        value={parking}
        onChange={(event) => setParking(event.target.value)}
      />
      {problem && (
        <p className="kp-alert" role="alert">
          {problem}
        </p>
      )}
      <button type="submit" className="kp-go" disabled={busy || nothingToSave}>
        {busy ? 'Saving…' : 'Save'}
      </button>
    </form>
  );
}

/**
 * Book a finished job again in one tap, for the holder of an open Handy Home account. The offer is
 * Handy Home' own, read as the signed-in account (`client.bookAgainOffer`): a link opened without that
 * session, or by another account, is offered nothing, and `onOffered(false)` lets the page keep its
 * ordinary ask. The new job is at this home with its getting-in words, and the day is offered to the
 * same handyman first where he fits.
 */
export function BookAgainTap({
  client,
  onOffered,
  onSaved,
}: {
  client: QuoteClient;
  onOffered?: (offered: boolean) => void;
  onSaved?: () => void;
}) {
  const ids = useId();
  const [offer, setOffer] = useState<BookAgainOffer | null>(null);
  const [words, setWords] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  useEffect(() => {
    let live = true;
    void (client.bookAgainOffer ? client.bookAgainOffer() : Promise.resolve(null)).then((found) => {
      if (!live) return;
      setOffer(found);
      onOffered?.(!!found);
    });
    return () => {
      live = false;
    };
    // The offer is read once per page: the answer to a tap is shown here, not read again.
  }, [client]);
  if (!offer || !client.bookAgain) return null;

  const book = async () => {
    if (busy) return;
    setBusy(true);
    setProblem(null);
    try {
      const made = await client.bookAgain!(offer.jobId, words.trim() ? { note: words.trim() } : {});
      if (made.created) trackPortal('portal_book_again');
      setDone(true);
      onSaved?.();
    } catch (error) {
      // The account no longer offers it (signed out, another account, no longer eligible): the page's
      // ordinary way to ask comes back, and this action goes.
      if (error instanceof QuoteFailure && [401, 403, 404].includes(error.status)) {
        setOffer(null);
        onOffered?.(false);
        return;
      }
      setProblem(COULD_NOT_KEEP);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="kp" aria-labelledby={`${ids}-title`}>
      <h2 id={`${ids}-title`}>Book this again</h2>
      {done || offer.started ? (
        <p role="status">We have it. Your new price comes to your Handy Home page and by message.</p>
      ) : (
        <>
          <p>One tap, same home and same getting-in words. {bookAgainWho(offer.handyman)}</p>
          <label htmlFor={`${ids}-note`}>
            Anything different this time<span> (optional)</span>
          </label>
          <textarea
            id={`${ids}-note`}
            rows={2}
            maxLength={BOOK_AGAIN_NOTE_MAX}
            value={words}
            onChange={(event) => setWords(event.target.value)}
          />
          <button type="button" className="kp-go" disabled={busy} onClick={() => void book()}>
            {busy ? 'Booking…' : 'Book again'}
          </button>
        </>
      )}
      {problem && (
        <p className="kp-alert" role="alert">
          {problem}
        </p>
      )}
    </section>
  );
}
