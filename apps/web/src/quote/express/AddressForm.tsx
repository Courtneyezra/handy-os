/**
 * Where the job is: the full service address, asked AFTER payment (the founder's decision of 25 Nov
 * 2026) when the API says the paid job does not have one yet (`serviceAddress.needed`). The customer
 * types the door, the town and the full postcode, the postcode filled in from what we already hold.
 * Saving records it through the API. The page never reads back a street address it holds.
 *
 * The page checks only what a person can fix as they type. Whether the postcode is in the area the
 * quote was priced for is the API's to say. The form's submit button is the caller's own
 * (`ADDRESS_FORM`).
 */
import type { QuotePageView, QuoteServiceAddressRequest } from '@handy-os/contracts';
import { parsePostcode } from '@handy-os/domain';
import { useId, useState, type FormEvent } from 'react';
import { QuoteFailure, type QuoteClient } from '../api';
import { REFUSALS } from '../QuoteCard';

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
}: {
  view: QuotePageView;
  client: QuoteClient;
  onBusy: (busy: boolean) => void;
  /** The address is on record. */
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
      onSaved();
    } catch (error) {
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
      id={ADDRESS_FORM}
      className="ex-address"
      noValidate
      aria-labelledby={`${ids}-title`}
      onSubmit={(event) => void save(event)}
    >
      <h2 id={`${ids}-title`}>Add the address for the visit</h2>
      <p className="ex-address-lead">
        {who ?? 'Your handyman'} needs the full address of the job before the visit, to find you on the day.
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
    </form>
  );
}
