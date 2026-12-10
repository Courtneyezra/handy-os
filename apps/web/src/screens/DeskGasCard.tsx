/**
 * The Gas Safe panel on Ben's page for a handyman: the licence number and card photos they sent, the
 * link to Gas Safe Register (which has no API, so Ben looks), the end dates Ben records from it, and
 * marking a checked card lapsed.
 */
import {
  GAS_WORK_KINDS,
  type DeskGasCardSummary,
  type GasCardDecision,
  type GasKindEnds,
} from '@handy-os/contracts';
import { Button, Chip } from '@handy-os/ui';
import { useState } from 'react';
import { refusalOf, usePost, useRoute } from '../api/hooks';
import { Muted } from '../ui/chrome';
import { Failed, Loading } from '../ui/states';
import { GAS_KIND_WORDS } from './gasWords';
import { dateWords } from './handymanWords';

const REGISTER_URL =
  'https://www.gassaferegister.co.uk/find-an-engineer-or-check-the-register/check-an-engineer/';

function Card({ card }: { card: DeskGasCardSummary }) {
  const sides = [
    { label: 'Front', url: card.frontUrl },
    { label: 'Back', url: card.backUrl },
  ];
  return (
    <>
      <p>
        Licence number <b>{card.licenceNumber ?? 'erased'}</b>
      </p>
      <div className="hs-row">
        {sides.map(({ label, url }) =>
          url ? (
            <a key={label} href={url} target="_blank" rel="noreferrer">
              <img src={url} alt={`${label} of the card`} style={{ maxWidth: 240, maxHeight: 180 }} />
            </a>
          ) : (
            <span key={label} className="hs-tiny hs-mut">
              {label} photo not available
            </span>
          ),
        )}
      </div>
    </>
  );
}

function CheckForm({ pending, decide }: { pending: boolean; decide: (decision: GasCardDecision) => void }) {
  const [registrationEndsOn, setRegistrationEndsOn] = useState('');
  const [ends, setEnds] = useState<GasKindEnds>({});
  const [insurance, setInsurance] = useState(false);
  const [listed, setListed] = useState(false);
  const [said, setSaid] = useState<string | null>(null);

  const checked = () => {
    const kinds = Object.fromEntries(Object.entries(ends).filter(([, day]) => day)) as GasKindEnds;
    if (!registrationEndsOn) return setSaid('Give the day the registration ends.');
    if (!Object.keys(kinds).length) return setSaid('Give an end date for each kind of work on the card.');
    if (!insurance) return setSaid('Tick that the insurance covers gas work, or refuse the card.');
    if (!listed) return setSaid('List the engineer under Handy’s registration first, then tick it.');
    setSaid(null);
    decide({
      decision: 'checked',
      registrationEndsOn,
      kinds,
      insuranceCoversGas: true,
      listedUnderHandy: true,
    });
  };

  return (
    <form
      className="hs-stack"
      noValidate
      aria-label="Check the card"
      onSubmit={(event) => {
        event.preventDefault();
        if (!pending) checked();
      }}
    >
      <label className="hs-stack">
        Registration ends
        <input
          className="hs-field"
          type="date"
          value={registrationEndsOn}
          onChange={(event) => setRegistrationEndsOn(event.target.value)}
        />
      </label>
      <fieldset className="hs-stack">
        <legend>Gas work on the card</legend>
        <Muted>The end date of each kind the register shows. Leave the others empty.</Muted>
        {GAS_WORK_KINDS.map((kind) => (
          <label key={kind} className="hs-row">
            <span style={{ minWidth: 160 }}>{GAS_KIND_WORDS[kind]}</span>
            <input
              className="hs-field"
              type="date"
              value={ends[kind] ?? ''}
              onChange={(event) => setEnds({ ...ends, [kind]: event.target.value })}
            />
          </label>
        ))}
      </fieldset>
      <label className="hs-row">
        <input type="checkbox" checked={insurance} onChange={(event) => setInsurance(event.target.checked)} />
        Insurance covers gas work
      </label>
      <label className="hs-row">
        <input type="checkbox" checked={listed} onChange={(event) => setListed(event.target.checked)} />
        Listed under Handy’s registration
      </label>
      <div className="hs-row">
        <Button variant="dark" type="submit" disabled={pending}>
          Checked
        </Button>
        <Button variant="ghost" disabled={pending} onClick={() => decide({ decision: 'refused' })}>
          Refused
        </Button>
      </div>
      {said && <p role="status">{said}</p>}
    </form>
  );
}

export function DeskGasCard({ partyId }: { partyId: string }) {
  const read = useRoute('deskGasCard', { partyId });
  const queries = ['deskGasCard', 'deskExceptions'] as const;
  const waiting = read.data?.sent?.status === 'sent' ? read.data.sent : null;
  const checked = read.data?.checked ?? null;
  // The route names the card, so there is one poster for the card to check and one for the checked one.
  const check = usePost('deskGasCardDecide', { partyId, cardId: waiting?.cardId ?? '' }, queries);
  const end = usePost('deskGasCardDecide', { partyId, cardId: checked?.cardId ?? '' }, queries);
  const [said, setSaid] = useState<string | null>(null);

  if (read.isPending) return <Loading label="Loading the Gas Safe card" />;
  if (read.isError) return <Failed what="the Gas Safe card" onRetry={() => void read.refetch()} />;
  const { covers } = read.data;

  const send = (post: typeof check, decision: GasCardDecision, done: string) => {
    setSaid(null);
    void post
      .mutateAsync(decision)
      .then(() => setSaid(done))
      .catch((error: unknown) =>
        setSaid(
          refusalOf(error) === 'run_out'
            ? 'That registration has already ended. Refuse the card.'
            : 'That was not saved. Try again.',
        ),
      );
  };

  return (
    <div className="hs-stack">
      {!waiting && !checked && (
        <p className="hs-tiny">They have not sent a Gas Safe card, so they get no gas work.</p>
      )}
      {checked && (
        <div className="hs-stack">
          <div className="hs-row">
            <Chip tone={covers ? 'g' : 'a'}>{covers ? 'Checked' : 'Lapsed: no gas work'}</Chip>
          </div>
          <Card card={checked} />
          <ul className="hs-tiny">
            {checked.registrationEndsOn && (
              <li>Registration until {dateWords(checked.registrationEndsOn)}</li>
            )}
            {GAS_WORK_KINDS.map((kind) => {
              const ends = checked.kinds[kind];
              return ends ? (
                <li key={kind}>
                  {GAS_KIND_WORDS[kind]} until {dateWords(ends)}
                </li>
              ) : null;
            })}
          </ul>
          {covers && (
            <Button
              variant="ghost"
              disabled={end.isPending}
              onClick={() => send(end, { decision: 'lapsed' }, 'Marked lapsed. They get no gas work.')}
            >
              Mark it lapsed
            </Button>
          )}
        </div>
      )}
      {waiting && (
        <div className="hs-stack">
          <div className="hs-row">
            <Chip tone="a">Waiting for your check</Chip>
          </div>
          <Card card={waiting} />
          <a href={REGISTER_URL} target="_blank" rel="noreferrer">
            Check an engineer on Gas Safe Register
          </a>
          <CheckForm
            key={waiting.cardId}
            pending={check.isPending}
            decide={(decision) =>
              send(
                check,
                decision,
                decision.decision === 'checked' ? 'Saved as checked.' : 'Saved as refused.',
              )
            }
          />
        </div>
      )}
      {said && <p role="status">{said}</p>}
    </div>
  );
}
