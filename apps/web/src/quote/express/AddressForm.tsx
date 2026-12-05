/**
 * Where the job is: the full service address. The booked page asks for it once she has paid
 * (`AddressStep.tsx`). Review and pay asks first only where the API says paying still needs it
 * (`serviceAddress.needed`: no full postcode), or a booking was refused for want of it; the ways to
 * pay are offered once it is saved. The postcode is filled in from what we already hold, and the page
 * never reads back a street address it holds.
 *
 * The page checks only what a person can fix as they type. Whether the postcode is in the area the
 * quote was priced for is the API's to say. On the sheet the form's submit button is the sheet's own,
 * in its foot (`ADDRESS_FORM`), so the sheet keeps one yellow button.
 */
import type { QuotePageView, QuoteServiceAddressRequest } from '@handy-os/contracts';
import { parsePostcode } from '@handy-os/domain';
import { ChevronRight } from 'lucide-react';
import { useId, useState, type FormEvent } from 'react';
import { QuoteFailure, type QuoteClient } from '../api';
import { REFUSALS } from '../QuoteCard';
import { trackFailure, type Track } from './track';

/** The form's id: the sheet's foot submits it. */
export const ADDRESS_FORM = 'ex-address-form';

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
  onBusy,
  onSaved,
  track,
  next = 'Then choose how to pay.',
  heading = 'Where’s the job?',
  ownButton = false,
}: {
  view: QuotePageView;
  client: QuoteClient;
  track: Track;
  /** What comes once it is saved, as the lead's last sentence. */
  next?: string;
  heading?: string;
  /** The form draws its own submit button, where there is no sheet foot to hold one. */
  ownButton?: boolean;
  onBusy: (busy: boolean) => void;
  /** The address is on record: the ways to pay can be offered. */
  onSaved: () => void;
}) {
  const ids = useId();
  const [form, setForm] = useState<Record<Field, string>>({
    line1: '',
    line2: '',
    town: '',
    postcode: view.serviceAddress?.postcode ?? '',
  });
  const [problems, setProblems] = useState<Partial<Record<Field, string>>>({});
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const working = (next: boolean) => {
    setBusy(next);
    onBusy(next);
  };

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || !client.serviceAddress) return;
    const found = problemsOf(form);
    setProblems(found);
    setProblem(null);
    const first = (['line1', 'town', 'postcode'] as const).find((field) => found[field]);
    if (first) {
      // The first field the customer is sent back to, never what they typed.
      track({ name: 'address_invalid', field: first });
      document.getElementById(`${ids}-${first}`)?.focus();
      return;
    }
    const address: QuoteServiceAddressRequest = {
      line1: form.line1.trim(),
      ...(form.line2.trim() ? { line2: form.line2.trim() } : {}),
      town: form.town.trim(),
      postcode: form.postcode.trim(),
    };
    working(true);
    try {
      await client.serviceAddress(address);
      track({ name: 'address_saved' });
      onSaved();
    } catch (error) {
      trackFailure(track, 'address', error);
      const code = error instanceof QuoteFailure ? error.code : '';
      if (code === 'address_outside_quote') setProblems({ postcode: REFUSALS.address_outside_quote! });
      else setProblem(REFUSALS[code] ?? COULD_NOT_SAVE);
    } finally {
      working(false);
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
  return (
    <form
      id={ownButton ? undefined : ADDRESS_FORM}
      className="ex-address"
      noValidate
      aria-labelledby={`${ids}-title`}
      onSubmit={(event) => void save(event)}
    >
      <h2 id={`${ids}-title`}>{heading}</h2>
      <p className="ex-address-lead">
        The full address of the job, so {who ?? 'we'} can find you on the day. {next}
      </p>
      {field('line1', 'Address line 1', 'address-line1')}
      {field('line2', 'Address line 2', 'address-line2', { optional: true })}
      {field('town', 'Town or city', 'address-level2')}
      {field('postcode', 'Postcode', 'postal-code', { postcode: true })}
      {problem && (
        <p className="ex-bar-alert" role="alert">
          {problem}
        </p>
      )}
      {ownButton && (
        <button type="submit" className="ex-book" disabled={busy}>
          {busy ? 'Saving…' : 'Save address'}
          <ChevronRight size={20} strokeWidth={2.6} aria-hidden="true" />
        </button>
      )}
    </form>
  );
}
