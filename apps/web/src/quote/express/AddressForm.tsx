/**
 * Where are we coming? The full address of the job and her access notes, asked straight after she
 * has paid (the founder's decision of 23 Nov 2026: she pays first, with the postcode from scoping).
 * The booked screen asks it first thing while the job has none (`visitAddress.address` null), and
 * her portal shows it back to change until the handyman sets off. The postcode is filled in from
 * what we already hold; the notes are one optional box for parking, access and pets.
 *
 * The page checks only what a person can fix as they type. Whether the postcode is in the area the
 * quote was priced for is the API's to say.
 */
import type { QuotePageView, QuoteServiceAddressRequest } from '@handy-os/contracts';
import { parsePostcode } from '@handy-os/domain';
import { useId, useState, type FormEvent } from 'react';
import { QuoteFailure, type QuoteClient } from '../api';
import { REFUSALS } from '../QuoteCard';
import { trackFailure, type Track } from './track';

type Field = 'line1' | 'line2' | 'town' | 'postcode';

const COULD_NOT_SAVE = 'We could not save your address. Please try again.';

/** What is wrong with each field as typed, or nothing. */
function problemsOf(form: Record<Field, string>): Partial<Record<Field, string>> {
  const problems: Partial<Record<Field, string>> = {};
  if (!form.line1.trim()) problems.line1 = 'Enter the first line of the address.';
  if (!form.town.trim()) problems.town = 'Enter the town or city.';
  if (!form.postcode.trim()) problems.postcode = 'Enter the postcode.';
  else if (!parsePostcode(form.postcode)) problems.postcode = 'Enter the full postcode, like NG1 1AA.';
  return problems;
}

export function AddressForm({
  view,
  client,
  onSaved,
  onCancel,
  track,
}: {
  view: QuotePageView;
  client: QuoteClient;
  /** The address is on record: the page reads it again. */
  onSaved: (next: QuotePageView) => void;
  /** Editing one already on record: put it back as it was. */
  onCancel?: () => void;
  /** The page's own record of what she did, where it keeps one. */
  track?: Track;
}) {
  const ids = useId();
  const held = view.visitAddress;
  const [form, setForm] = useState<Record<Field, string>>({
    line1: held?.address?.line1 ?? '',
    line2: held?.address?.line2 ?? '',
    town: held?.address?.town ?? '',
    postcode: held?.address?.postcode ?? held?.postcode ?? '',
  });
  const [notes, setNotes] = useState(held?.accessNotes ?? '');
  const [problems, setProblems] = useState<Partial<Record<Field, string>>>({});
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || !client.serviceAddress) return;
    const found = problemsOf(form);
    setProblems(found);
    setProblem(null);
    const first = (['line1', 'town', 'postcode'] as const).find((field) => found[field]);
    if (first) {
      // The first field the customer is sent back to, never what they typed.
      track?.({ name: 'address_invalid', field: first });
      document.getElementById(`${ids}-${first}`)?.focus();
      return;
    }
    const address: QuoteServiceAddressRequest = {
      line1: form.line1.trim(),
      ...(form.line2.trim() ? { line2: form.line2.trim() } : {}),
      town: form.town.trim(),
      postcode: form.postcode.trim(),
      accessNotes: notes.trim(),
    };
    setBusy(true);
    try {
      const next = await client.serviceAddress(address);
      track?.({ name: 'address_saved' });
      onSaved(next);
    } catch (error) {
      trackFailure(track, 'address', error);
      const code = error instanceof QuoteFailure ? error.code : '';
      if (code === 'address_outside_quote') setProblems({ postcode: REFUSALS.address_outside_quote! });
      else setProblem(REFUSALS[code] ?? COULD_NOT_SAVE);
    } finally {
      setBusy(false);
    }
  };

  const field = (
    name: Field,
    label: string,
    autoComplete: string,
    extra: { optional?: boolean; postcode?: boolean } = {},
  ) => {
    const id = `${ids}-${name}`;
    const wrong = problems[name];
    return (
      <div className="ex-field">
        <label htmlFor={id}>
          {label}
          {extra.optional && <span> (optional)</span>}
        </label>
        <input
          id={id}
          name={name}
          type="text"
          autoComplete={autoComplete}
          required={!extra.optional}
          aria-invalid={wrong ? true : undefined}
          aria-describedby={wrong ? `${id}-problem` : undefined}
          {...(extra.postcode
            ? { autoCapitalize: 'characters', spellCheck: false, inputMode: 'text' as const, maxLength: 10 }
            : { maxLength: name === 'town' ? 80 : 120 })}
          value={form[name]}
          onChange={(event) => {
            const value = event.target.value;
            setForm((was) => ({ ...was, [name]: value }));
            if (wrong) setProblems((was) => ({ ...was, [name]: undefined }));
          }}
        />
        {wrong && (
          <p id={`${id}-problem`} className="ex-field-problem">
            {wrong}
          </p>
        )}
      </div>
    );
  };

  const who = view.handymanName;
  const editing = Boolean(held?.address);
  return (
    <form
      className="ex-address"
      noValidate
      aria-labelledby={`${ids}-title`}
      onSubmit={(event) => void save(event)}
    >
      <h2 id={`${ids}-title`}>Where are we coming?</h2>
      {!editing && (
        <p className="ex-address-lead">
          The full address of the job, so {who ?? 'your handyman'} can be confirmed and find you on the day.
        </p>
      )}
      {field('line1', 'Address line 1', 'address-line1')}
      {field('line2', 'Address line 2', 'address-line2', { optional: true })}
      {field('town', 'Town or city', 'address-level2')}
      {field('postcode', 'Postcode', 'postal-code', { postcode: true })}
      <div className="ex-field">
        <label htmlFor={`${ids}-notes`}>
          Parking, access or pets <span>(optional)</span>
        </label>
        <textarea
          id={`${ids}-notes`}
          name="accessNotes"
          rows={3}
          maxLength={500}
          placeholder="Park on the drive, side gate is open, friendly dog…"
          value={notes}
          onChange={(event) => setNotes(event.target.value)}
        />
      </div>
      {problem && (
        <p className="ex-bar-alert" role="alert">
          {problem}
        </p>
      )}
      <button type="submit" className="ex-book" disabled={busy}>
        {busy ? 'Saving…' : editing ? 'Save changes' : 'Save address'}
      </button>
      {onCancel && (
        <button type="button" className="ex-quiet" onClick={onCancel}>
          Keep it as it was
        </button>
      )}
    </form>
  );
}
