/**
 * Landlords: who has given Handy their homes, what is open at them, when Ben last spoke to each, and
 * who to ring next. Those due a call are at the top. Nothing here adds a card to Today.
 */
import type { AddLandlordRequest, LandlordKind, LandlordRow } from '@handy-os/contracts';
import { Button, Chip } from '@handy-os/ui';
import { useState } from 'react';
import { Link, useLocation } from 'wouter';
import { refusalOf, usePost, useRoute } from '../api/hooks';
import { PersonFields, refusalWords } from '../landlord/HomeForms';
import { plural } from '../lib/format';
import { Muted, PageTitle } from '../ui/chrome';
import { Empty, Failed, Loading } from '../ui/states';
import { DeskTabs } from './DeskTabs';
import { lastSpokeWords, ringWords } from './landlordWords';

function AddLandlord() {
  const add = usePost('deskAddLandlord', {}, ['deskLandlords']);
  const [, go] = useLocation();
  const [who, setWho] = useState({ name: '', mobile: '' });
  const [kind, setKind] = useState<LandlordKind>('landlord');
  const [said, setSaid] = useState<string | null>(null);

  const submit = () => {
    if (!who.name.trim() || !who.mobile.trim()) return setSaid('Give their name and mobile number.');
    setSaid(null);
    const request: AddLandlordRequest = { name: who.name.trim(), mobile: who.mobile.trim(), kind };
    void add
      .mutateAsync(request)
      .then((answer) => go(`/desk/landlords/${answer.landlordId}`))
      .catch((error: unknown) =>
        setSaid(refusalWords(refusalOf(error), 'They were not added. Check the details and try again.')),
      );
  };

  return (
    <form
      className="hs-card hs-stack"
      noValidate
      aria-label="Add a landlord"
      onSubmit={(event) => {
        event.preventDefault();
        if (!add.isPending) submit();
      }}
    >
      <PersonFields nameLabel="Name" phoneLabel="Mobile" row={who} onChange={setWho} />
      <label className="hs-stack">
        They are
        <select
          className="hs-field"
          value={kind}
          onChange={(event) => setKind(event.target.value as LandlordKind)}
        >
          <option value="landlord">A landlord with their own homes</option>
          <option value="manager">A manager looking after homes for owners</option>
        </select>
      </label>
      <Button variant="dark" type="submit" busy={add.isPending}>
        Save landlord
      </Button>
      {said && <p role="status">{said}</p>}
    </form>
  );
}

function Row({ landlord }: { landlord: LandlordRow }) {
  return (
    <li>
      <Link href={`/desk/landlords/${landlord.landlordId}`} className="hs-card hs-stack">
        <span className="hs-row">
          <b>{landlord.name}</b>
          {landlord.kind === 'manager' && <Chip tone="s">Manager</Chip>}
          <span style={{ marginLeft: 'auto' }}>
            <Chip tone={landlord.ring.due ? 'a' : 's'}>{ringWords(landlord.ring)}</Chip>
          </span>
        </span>
        <span className="hs-tiny hs-mut">
          {plural(landlord.homes, 'home')} · {plural(landlord.openRepairs, 'open repair')} ·{' '}
          {lastSpokeWords(landlord.lastSpokeAt)}
        </span>
      </Link>
    </li>
  );
}

export function DeskLandlords({ canManage }: { canManage: boolean }) {
  const list = useRoute('deskLandlords');
  const [adding, setAdding] = useState(false);

  if (list.isPending) return <Loading label="Loading the landlords" />;
  if (list.isError) return <Failed what="the landlords" onRetry={() => void list.refetch()} />;
  const { landlords } = list.data;

  return (
    <div className="hs-stack hs-span">
      <DeskTabs />
      <div className="hs-row" style={{ alignItems: 'flex-start' }}>
        {/* The title takes only what the button leaves, so Add landlord stays top right on a phone. */}
        <div style={{ flex: '1 1 0', minWidth: 0 }}>
          <PageTitle title="Landlords" about="Their homes and tenants, and who to ring next." />
        </div>
        {canManage && (
          <Button variant="amber" block={false} aria-expanded={adding} onClick={() => setAdding(!adding)}>
            Add landlord
          </Button>
        )}
      </div>
      {adding && <AddLandlord />}
      {landlords.length ? (
        <ul aria-label="Landlords" className="hs-stack">
          {landlords.map((landlord) => (
            <Row key={landlord.landlordId} landlord={landlord} />
          ))}
        </ul>
      ) : (
        <Empty title="No landlords yet">
          <Muted>Add one, then text them the link to their form or add their homes yourself.</Muted>
        </Empty>
      )}
    </div>
  );
}
