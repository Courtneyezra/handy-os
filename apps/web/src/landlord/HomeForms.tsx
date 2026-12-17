/**
 * The two ways homes are added, as Ben's Landlords page and the landlord's own link form both draw
 * them: one home at a time, or a pasted list with one home on each line.
 */
import type { AddHomeRequest, HomeListRefusal, HomeListView } from '@handy-os/contracts';
import { Button, type ButtonProps } from '@handy-os/ui';
import { useId, useState } from 'react';

export const LANDLORD_REFUSAL_WORDS: Readonly<Record<HomeListRefusal, string>> = {
  phone_invalid: "That isn't a phone number Handy can read. Check it and try again.",
  not_allowed_in_staging: 'This is the staging system: only the allowlisted test numbers can be added.',
  already_a_landlord: 'That number is already a landlord.',
  address_unread: 'Give the full address with its postcode, like 14 Test Road, Nottingham, NG1 1AA.',
  home_held_by_another: 'That home is already held for another landlord.',
  tenant_is_the_landlord: "That is the landlord's own number. Give the tenant's.",
  name_missing: 'Give a name.',
  already_signed_in: 'They have already signed in.',
  held_by_team: 'That number belongs to someone on the Handy team.',
  paper_not_uploaded: 'The file did not upload. Choose it again.',
  not_on_plan: 'That home is not on the landlord plan.',
  address: 'No full address with a postcode.',
  tenant_name: "A tenant's name is missing.",
  tenant_phone: "A tenant's phone number is missing or can't be read.",
};

export const refusalWords = (code: string | null, otherwise: string): string =>
  (code && LANDLORD_REFUSAL_WORDS[code as HomeListRefusal]) || otherwise;

export type ButtonLook = NonNullable<ButtonProps['variant']>;

interface Row {
  name: string;
  mobile: string;
}
const emptyRow: Row = { name: '', mobile: '' };

/** A name and a number side by side, at every width. */
export function PersonFields({
  nameLabel,
  phoneLabel,
  row,
  onChange,
}: {
  nameLabel: string;
  phoneLabel: string;
  row: Row;
  onChange: (row: Row) => void;
}) {
  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 8 }}>
      <label className="hs-stack" style={{ minWidth: 0 }}>
        {nameLabel}
        <input
          className="hs-field"
          autoComplete="off"
          maxLength={120}
          value={row.name}
          onChange={(event) => onChange({ ...row, name: event.target.value })}
        />
      </label>
      <label className="hs-stack" style={{ minWidth: 0 }}>
        {phoneLabel}
        <input
          className="hs-field"
          type="tel"
          autoComplete="off"
          maxLength={40}
          value={row.mobile}
          onChange={(event) => onChange({ ...row, mobile: event.target.value })}
        />
      </label>
    </div>
  );
}

export function AddHomeForm({
  manager,
  primary,
  secondary,
  pending,
  onSave,
  note,
  onCancel,
}: {
  /** What happens once the home is saved, said above the buttons. */
  note?: string;
  onCancel?: () => void;
  /** A manager's homes name their owner. */
  manager: boolean;
  primary: ButtonLook;
  secondary: ButtonLook;
  pending: boolean;
  /** Saves the home; answers the words to show. */
  onSave: (home: AddHomeRequest) => Promise<{ saved: boolean; said: string }>;
}) {
  const [address, setAddress] = useState('');
  const [owner, setOwner] = useState('');
  const [tenants, setTenants] = useState<readonly Row[]>([emptyRow]);
  const [said, setSaid] = useState<string | null>(null);

  const submit = () => {
    if (!address.trim()) return setSaid(LANDLORD_REFUSAL_WORDS.address_unread);
    const named = tenants.filter((row) => row.name.trim() || row.mobile.trim());
    if (named.some((row) => !row.name.trim() || !row.mobile.trim()))
      return setSaid("Give each tenant's name and phone number, or leave both empty.");
    setSaid(null);
    void onSave({
      address: address.trim(),
      ownerName: (manager && owner.trim()) || null,
      tenants: named.map((row) => ({ name: row.name.trim(), mobile: row.mobile.trim() })),
    }).then((outcome) => {
      setSaid(outcome.said);
      if (!outcome.saved) return;
      setAddress('');
      setOwner('');
      setTenants([emptyRow]);
    });
  };

  return (
    <form
      className="hs-stack"
      noValidate
      aria-label="Add a home"
      onSubmit={(event) => {
        event.preventDefault();
        if (!pending) submit();
      }}
    >
      <label className="hs-stack">
        Address
        <input
          className="hs-field"
          autoComplete="off"
          maxLength={300}
          placeholder="14 Test Road, Nottingham, NG1 1AA"
          value={address}
          onChange={(event) => setAddress(event.target.value)}
        />
      </label>
      {manager && (
        <label className="hs-stack">
          Owner&apos;s name
          <input
            className="hs-field"
            autoComplete="off"
            maxLength={120}
            value={owner}
            onChange={(event) => setOwner(event.target.value)}
          />
        </label>
      )}
      {tenants.map((row, index) => (
        <PersonFields
          key={index}
          nameLabel={index ? `Tenant ${index + 1}'s name` : "Tenant's name"}
          phoneLabel={index ? `Tenant ${index + 1}'s phone` : "Tenant's phone"}
          row={row}
          onChange={(next) => setTenants((held) => held.map((h, i) => (i === index ? next : h)))}
        />
      ))}
      {tenants.length < 8 && (
        <Button variant={secondary} type="button" onClick={() => setTenants((held) => [...held, emptyRow])}>
          Another tenant here
        </Button>
      )}
      {note && <p className="hs-tiny hs-mut">{note}</p>}
      <Button variant={primary} type="submit" busy={pending}>
        Add home
      </Button>
      {onCancel && (
        <Button variant={secondary} type="button" disabled={pending} onClick={onCancel}>
          Cancel
        </Button>
      )}
      {said && <p role="status">{said}</p>}
    </form>
  );
}

export function PasteHomesForm({
  manager,
  primary,
  pending,
  onSave,
}: {
  manager: boolean;
  primary: ButtonLook;
  pending: boolean;
  onSave: (text: string) => Promise<HomeListView | string>;
}) {
  const hint = useId();
  const [text, setText] = useState('');
  const [said, setSaid] = useState<string | null>(null);
  const [refused, setRefused] = useState<HomeListView['refused']>([]);

  const submit = () => {
    if (!text.trim()) return setSaid('Paste your list first.');
    setSaid(null);
    void onSave(text).then((answer) => {
      if (typeof answer === 'string') return setSaid(answer);
      setSaid(`${answer.saved} ${answer.saved === 1 ? 'home' : 'homes'} saved.`);
      setRefused(answer.refused);
      // Only the lines still to be put right are left in the box.
      setText(answer.refused.map((line) => line.text).join('\n'));
    });
  };

  return (
    <form
      className="hs-stack"
      noValidate
      aria-label="Paste a list of homes"
      onSubmit={(event) => {
        event.preventDefault();
        if (!pending) submit();
      }}
    >
      <p id={hint} className="hs-tiny hs-mut">
        One home on each line: the address with its postcode, then each tenant&apos;s name and phone,
        separated by commas. Rows copied from a spreadsheet work too.
        {manager && ' Start a field with "owner:" to name whose home it is.'}
      </p>
      <label className="hs-stack">
        Your list
        <textarea
          className="hs-field"
          rows={6}
          maxLength={20000}
          aria-describedby={hint}
          placeholder="14 Test Road, Nottingham, NG1 1AA, Sam Test, 07700 900123"
          value={text}
          onChange={(event) => setText(event.target.value)}
        />
      </label>
      <Button variant={primary} type="submit" busy={pending}>
        Add these homes
      </Button>
      {said && <p role="status">{said}</p>}
      {refused.length > 0 && (
        <ul aria-label="Lines not saved" className="hs-stack">
          {refused.map((line) => (
            <li key={line.line} className="hs-tiny">
              <b>{LANDLORD_REFUSAL_WORDS[line.why]}</b> {line.text}
            </li>
          ))}
        </ul>
      )}
    </form>
  );
}
