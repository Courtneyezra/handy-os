/**
 * The Landlords view of Ben's screen: who has given Handy their homes, what is open at them, when
 * Ben last spoke to each, and who to ring next, with those due a call first; the chosen landlord's
 * record is beside the list. A phone shows the list, then the record. Nothing here adds a card to
 * Today.
 */
import {
  FOUNDING_OFFER,
  routeOpenTo,
  type AddLandlordRequest,
  type Capability,
  type LandlordKind,
  type LandlordListRow,
} from '@handy-os/contracts';
import { Button } from '@handy-os/ui';
import { useState } from 'react';
import { Link, useLocation } from 'wouter';
import { LIVE_REFRESH_MS, refusalOf, usePost, useRoute } from '../api/hooks';
import { PersonFields, refusalWords } from '../landlord/HomeForms';
import { plural } from '../lib/format';
import { useMediaQuery } from '../lib/useMediaQuery';
import { Failed, Loading } from '../ui/states';
import { DeskLandlord } from './DeskLandlord';
import { Dot } from './DeskRails';
import { lastSpokeWords, ringWords } from './landlordWords';
import './desk-team.css';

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
      className="hs-stack dll-add"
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

/** The steps from the landlord page's form to a paid month, in the order a landlord takes them. */
const STEPS = [
  { id: 'sent', label: 'Sent the form', is: (row: LandlordListRow) => row.sent },
  { id: 'confirmed', label: 'Confirmed number', is: (row: LandlordListRow) => row.confirmed },
  { id: 'home', label: 'Added a home', is: (row: LandlordListRow) => row.homes > 0 },
  { id: 'joined', label: 'Joined the plan', is: (row: LandlordListRow) => row.joined },
  { id: 'paid', label: 'Paid a full month', is: (row: LandlordListRow) => row.paidMonth },
  { id: 'founding', label: 'Founding homes', is: (row: LandlordListRow) => row.foundingHomes > 0 },
] as const;
type Step = (typeof STEPS)[number];

/** Founding homes are counted in homes, every other step in landlords. */
const countOf = (step: Step | undefined, rows: readonly LandlordListRow[]): number => {
  if (!step) return rows.length;
  if (step.id === 'founding') return rows.reduce((sum, row) => sum + row.foundingHomes, 0);
  return rows.filter(step.is).length;
};

/** `''` stands for the landlords with no tag, which no tag can be. */
const tagOf = (row: LandlordListRow) => row.from ?? '';

/** The proof strip: each number filters the list, and so does each tag under it. */
function Scoreboard({
  landlords,
  step,
  tag,
  onStep,
  onTag,
}: {
  landlords: readonly LandlordListRow[];
  step: Step | undefined;
  tag: string | null;
  onStep: (step: Step | undefined) => void;
  onTag: (tag: string | null) => void;
}) {
  const tagged = tag === null ? landlords : landlords.filter((row) => tagOf(row) === tag);
  const atStep = step ? landlords.filter(step.is) : landlords;
  const tags = [...new Set(landlords.map(tagOf))].sort((a, b) => (a && b ? a.localeCompare(b) : a ? -1 : 1));
  return (
    <section aria-label="Proof scoreboard" className="hb-panel hs-proof-board">
      <div className="hs-proof">
        {STEPS.map((each) => {
          const on = step?.id === each.id;
          return (
            <button
              key={each.id}
              type="button"
              className={on ? 'hb-btn hb-btn-primary' : 'hb-btn'}
              aria-pressed={on}
              onClick={() => onStep(on ? undefined : each)}
            >
              <span className="v">
                {countOf(each, tagged)}
                {each.id === 'founding' && <small> of {FOUNDING_OFFER.homes}</small>}
              </span>
              <span className="hs-tiny">{each.label}</span>
              {each.id === 'founding' && (
                <span className="hs-tiny hs-note">
                  {tagged.reduce((sum, row) => sum + row.foundingPaying, 0)} paying a full month
                </span>
              )}
            </button>
          );
        })}
      </div>
      {tags.some(Boolean) && (
        <div role="group" aria-label="By tag" className="hs-proof-tags">
          {[null, ...tags].map((each) => (
            <button
              key={each ?? '*'}
              type="button"
              className={each === tag ? 'hb-btn hb-btn-primary' : 'hb-btn'}
              aria-pressed={each === tag}
              onClick={() => onTag(each)}
            >
              {each === null ? 'All' : each || 'No tag'}{' '}
              {countOf(step, each === null ? atStep : atStep.filter((row) => tagOf(row) === each))}
            </button>
          ))}
        </div>
      )}
    </section>
  );
}

function Row({ landlord, chosen }: { landlord: LandlordListRow; chosen: boolean }) {
  return (
    <li>
      <Link
        href={`/desk/landlords/${landlord.landlordId}`}
        className="dtm-man"
        aria-current={chosen ? 'true' : undefined}
      >
        <Dot tone={landlord.ring.due ? 'warn' : 'ring'} />
        <span className="dtm-title">{landlord.name}</span>
        <span className="hb-mono">{landlord.kind === 'manager' ? 'Manager' : ''}</span>
        <span className="dtm-about">
          {ringWords(landlord.ring)}
          <br />
          {plural(landlord.homes, 'home')} · {plural(landlord.openRepairs, 'open repair')} ·{' '}
          {lastSpokeWords(landlord.lastSpokeAt)}
        </span>
      </Link>
    </li>
  );
}

function Rows({
  title,
  landlords,
  chosen,
}: {
  title: string;
  landlords: readonly LandlordListRow[];
  chosen: string | null;
}) {
  if (!landlords.length) return null;
  return (
    <section aria-label={title} className="hb-panel">
      <header className="hb-panel-head">
        <h2 className="hb-label">{title}</h2>
        <span className="hb-panel-about">{landlords.length}</span>
      </header>
      <ul className="hb-list" aria-label={title}>
        {landlords.map((landlord) => (
          <Row key={landlord.landlordId} landlord={landlord} chosen={chosen === landlord.landlordId} />
        ))}
      </ul>
    </section>
  );
}

export function DeskLandlords({
  landlordId,
  capabilities,
  onList,
}: {
  /** The landlord in the address; null on the list's own. */
  landlordId: string | null;
  capabilities: readonly Capability[];
  onList: () => void;
}) {
  const list = useRoute('deskLandlords', undefined, { refetchInterval: LIVE_REFRESH_MS });
  const narrow = useMediaQuery('(max-width: 899.98px)');
  const [adding, setAdding] = useState(false);
  const [step, setStep] = useState<Step>();
  const [tag, setTag] = useState<string | null>(null);
  const canAdd = routeOpenTo('deskAddLandlord', capabilities);
  const everyone = list.data?.landlords ?? [];
  const landlords = everyone.filter((row) => (!step || step.is(row)) && (tag === null || tagOf(row) === tag));
  const chosen = landlordId ?? (narrow ? null : (landlords[0]?.landlordId ?? null));
  const rows = list.data ? (
    <>
      {canAdd && (
        <div className="dll-new">
          <button type="button" className="hb-btn" aria-expanded={adding} onClick={() => setAdding(!adding)}>
            Add landlord
          </button>
          {adding && <AddLandlord />}
        </div>
      )}
      {everyone.length > 0 && (
        <Scoreboard landlords={everyone} step={step} tag={tag} onStep={setStep} onTag={setTag} />
      )}
      {/* The API lists those to ring now first, the longest waiting at the top. */}
      <Rows title="Due a call" landlords={landlords.filter((one) => one.ring.due)} chosen={chosen} />
      <Rows title="Everyone else" landlords={landlords.filter((one) => !one.ring.due)} chosen={chosen} />
      {everyone.length === 0 && (
        <p className="hb-empty">
          No landlords yet. Add one, then text them the link to their form or add their homes yourself.
        </p>
      )}
      {everyone.length > 0 && landlords.length === 0 && <p className="hb-empty">No landlords here yet.</p>}
    </>
  ) : list.isError ? (
    <Failed what="the landlords" onRetry={() => void list.refetch()} />
  ) : (
    <Loading label="Loading the landlords" />
  );
  const record = chosen && (
    <DeskLandlord key={chosen} landlordId={chosen} canManage={routeOpenTo('deskAddHome', capabilities)} />
  );
  if (!narrow)
    return (
      <div className="dtm">
        <div className="hb-rail dtm-list">{rows}</div>
        <div className="dtm-main">{record}</div>
      </div>
    );
  return landlordId ? (
    <div className="dtm-phone">
      <button type="button" className="hb-btn dtm-back" onClick={onList}>
        All landlords
      </button>
      {record}
    </div>
  ) : (
    <div className="dtm-phone">{rows}</div>
  );
}
