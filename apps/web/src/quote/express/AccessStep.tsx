/**
 * The price-first page's ask once she has paid: how to get in and where to park (`access` on an
 * accepted quote). It sits under the day and who is coming on the booked screens, once the address
 * is on record. What she writes is saved on the home's record, which the handyman's job sheet
 * reads, so it is asked once for every visit there; what she saved is shown back with a way to
 * change it.
 *
 * The API decides whether the page may ask. Where the home's words are someone else's the view
 * carries no `access`, and nothing is shown.
 */
import { QUOTE_ACCESS_NOTE_MAX, type QuotePageView } from '@handy-os/contracts';
import { Check, ChevronRight } from 'lucide-react';
import { useId, useState, type FormEvent } from 'react';
import { QuoteFailure, type QuoteClient } from '../api';
import '../tailwind.css';
import './express.css';

const COULD_NOT_SAVE = 'We could not save that. Please try again.';
const NOT_HERE = 'We could not save that here. Please message us instead.';

export function AccessStep({
  view,
  client,
  onSaved,
}: {
  view: QuotePageView;
  client: QuoteClient;
  /** The words are on record: the page reads itself again. */
  onSaved: () => void;
}) {
  const ids = useId();
  const held = view.access;
  const [changing, setChanging] = useState(false);
  const [access, setAccess] = useState(held?.accessNotes ?? '');
  const [parking, setParking] = useState(held?.parkingNotes ?? '');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  // The address comes first: the home these words are kept on is the one it names.
  if (view.state !== 'accepted' || !client.access || view.serviceAddress?.needed) return null;
  if (!held)
    // Refused while she was writing: the page asks no more, and says where her words can go.
    return problem === NOT_HERE ? (
      <div className="ex ex-address-step">
        <section className="ex-address" aria-labelledby={`${ids}-title`}>
          <h2 id={`${ids}-title`}>Getting in and parking</h2>
          <p className="ex-bar-alert" role="alert">
            {NOT_HERE}
          </p>
        </section>
      </div>
    ) : null;

  const who = view.handymanName ?? 'your handyman';
  const noted = Boolean(held.accessNotes || held.parkingNotes);
  if (noted && !changing)
    return (
      <div className="ex ex-address-step">
        <section className="ex-address" aria-labelledby={`${ids}-title`}>
          <h2 id={`${ids}-title`}>Getting in and parking</h2>
          <p className="ex-address-saved pf-access-saved" role="status">
            <Check size={18} strokeWidth={3} aria-hidden="true" />
            Saved for every visit to this home.
          </p>
          <dl className="pf-access-words">
            {held.accessNotes && (
              <div>
                <dt>Getting in</dt>
                <dd>{held.accessNotes}</dd>
              </div>
            )}
            {held.parkingNotes && (
              <div>
                <dt>Parking</dt>
                <dd>{held.parkingNotes}</dd>
              </div>
            )}
          </dl>
          <button
            type="button"
            className="ex-address-way"
            onClick={() => {
              setAccess(held.accessNotes ?? '');
              setParking(held.parkingNotes ?? '');
              setChanging(true);
            }}
          >
            Change
          </button>
        </section>
      </div>
    );

  const nothingToSave = !noted && !access.trim() && !parking.trim();
  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || nothingToSave) return;
    setBusy(true);
    setProblem(null);
    try {
      await client.access!({ accessNotes: access.trim(), parkingNotes: parking.trim() });
      setChanging(false);
      onSaved();
    } catch (error) {
      const refused = error instanceof QuoteFailure && error.code === 'not_available';
      setProblem(refused ? NOT_HERE : COULD_NOT_SAVE);
      // Refused: the page no longer asks, and reading it again says so.
      if (refused) onSaved();
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="ex ex-address-step">
      <form
        className="ex-address"
        noValidate
        aria-labelledby={`${ids}-title`}
        onSubmit={(event) => void save(event)}
      >
        <h2 id={`${ids}-title`}>Getting in and parking</h2>
        <p className="ex-address-lead">
          Keys, a gate code, where {who} can park. Saved for every visit to this home.
        </p>
        <div className="ex-field">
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
        </div>
        <div className="ex-field">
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
        </div>
        {problem && (
          <p className="ex-bar-alert" role="alert">
            {problem}
          </p>
        )}
        <button type="submit" className="ex-book" disabled={busy || nothingToSave}>
          {busy ? 'Saving…' : 'Save'}
          <ChevronRight size={20} strokeWidth={2.6} aria-hidden="true" />
        </button>
      </form>
    </div>
  );
}
