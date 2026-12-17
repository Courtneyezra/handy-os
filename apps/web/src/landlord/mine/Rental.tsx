/**
 * A plan home's rental-database pack: the answers Handy's record can give, each to copy, the
 * landlord's own word for bedrooms and gas, their papers filed by themselves, and the record as a PDF.
 * The landlord registers the home on the service and pays its fee; Handy only prepares the answers.
 */
import {
  DWELLING_TYPES,
  HOME_BEDROOMS_MAX,
  HOME_LET_ROOMS_MAX,
  HOME_LET_ROOMS_MIN,
  HOME_PAPER_KINDS,
  HOME_PAPER_MAX_BYTES,
  HOME_PAPER_TYPES,
  type HomePaperKind,
  type MyHome,
} from '@handy-os/contracts';
import { Button, Card } from '@handy-os/ui';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'wouter';
import { refusalOf, useApiClient, usePost } from '../../api/hooks';
import { uploadHomePaper } from '../../lib/files';
import { PAPER_WORDS } from './words';

const NOT_SAVED = 'That was not saved. Check your connection and try again.';

/** A gas safety record is checked every twelve months, so its next date is offered a year on. */
const yearOn = (day: string): string => {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCFullYear(date.getUTCFullYear() + 1);
  return date.toISOString().slice(0, 10);
};

const KEEPS_FOR_YOU = [
  'Who owns the home, and the freeholder',
  'Rent and bills',
  'Who lives there',
  'Furnished or not',
  'Tenancy start, if the energy certificate ran out',
  'An energy rating exemption',
];

function Answer({ row }: { row: NonNullable<MyHome['rental']>[number] }) {
  const [copied, setCopied] = useState(false);
  return (
    <li className="hs-mine-row">
      <span>
        <span className="hs-tiny">{row.question}</span>
        {row.answer !== null ? <b>{row.answer}</b> : <span className="hs-mine-sub">{row.missing}</span>}
        {row.source && row.answer !== null && <span className="hs-tiny">{row.source}</span>}
      </span>
      {row.answer !== null && (
        <Button
          variant="line"
          size="sm"
          block={false}
          aria-label={`Copy ${row.question}`}
          onClick={() => {
            void navigator.clipboard.writeText(row.answer!).then(
              () => setCopied(true),
              () => undefined,
            );
          }}
        >
          {copied ? 'Copied' : 'Copy'}
        </Button>
      )}
    </li>
  );
}

function Facts({ home }: { home: MyHome }) {
  const save = usePost('myHomeSetFacts', { propertyId: home.propertyId }, ['myLandlord']);
  const [bedrooms, setBedrooms] = useState(home.bedrooms === null ? '' : String(home.bedrooms));
  const [letRooms, setLetRooms] = useState(home.letRooms === null ? '' : String(home.letRooms));
  const [dwellingType, setDwellingType] = useState(home.dwellingType ?? '');
  const [noGas, setNoGas] = useState(home.noGas);
  const [said, setSaid] = useState<string | null>(null);
  const number = bedrooms === '' ? null : Number(bedrooms);
  const rooms = letRooms === '' ? null : Number(letRooms);
  const valid =
    (number === null || (Number.isInteger(number) && number >= 0 && number <= HOME_BEDROOMS_MAX)) &&
    (rooms === null ||
      (Number.isInteger(rooms) && rooms >= HOME_LET_ROOMS_MIN && rooms <= HOME_LET_ROOMS_MAX));
  return (
    <form
      className="hs-stack"
      aria-label="Bedrooms, dwelling type and gas"
      onSubmit={(event) => {
        event.preventDefault();
        setSaid(null);
        save
          .mutateAsync({
            bedrooms: number,
            letRooms: rooms,
            dwellingType: dwellingType === '' ? null : dwellingType,
            noGas,
          })
          .then(
            () => setSaid('Saved.'),
            () => setSaid(NOT_SAVED),
          );
      }}
    >
      <label className="hs-stack">
        Bedrooms
        <input
          className="hs-field"
          type="number"
          inputMode="numeric"
          min={0}
          max={HOME_BEDROOMS_MAX}
          value={bedrooms}
          onChange={(event) => setBedrooms(event.target.value)}
        />
      </label>
      <label className="hs-stack">
        Rooms let on their own
        <input
          className="hs-field"
          type="number"
          inputMode="numeric"
          min={HOME_LET_ROOMS_MIN}
          max={HOME_LET_ROOMS_MAX}
          value={letRooms}
          onChange={(event) => setLetRooms(event.target.value)}
        />
        <small>
          Leave blank if the home is let to one household. The handyman checks this at each visit.
        </small>
      </label>
      <label className="hs-stack">
        Dwelling type
        <select
          className="hs-field"
          value={dwellingType}
          onChange={(event) => setDwellingType(event.target.value)}
        >
          <option value="">Not chosen</option>
          {DWELLING_TYPES.map((each) => (
            <option key={each} value={each}>
              {each}
            </option>
          ))}
        </select>
      </label>
      <label className="hs-mine-choice">
        <input type="checkbox" checked={noGas} onChange={(event) => setNoGas(event.target.checked)} />
        <span>This home has no gas supply</span>
      </label>
      <Button variant="navy" type="submit" busy={save.isPending} disabled={!valid}>
        Save
      </Button>
      {said && <p role="status">{said}</p>}
    </form>
  );
}

function FilePaper({ home }: { home: MyHome }) {
  const client = useApiClient();
  const queries = useQueryClient();
  const [kind, setKind] = useState<HomePaperKind>('gas_safety');
  const [file, setFile] = useState<File | null>(null);
  const [issuedOn, setIssuedOn] = useState('');
  const [dueOn, setDueOn] = useState('');
  const [reference, setReference] = useState('');
  const [given, setGiven] = useState<'' | 'yes' | 'no'>('');
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<string | null>(null);
  const submit = async () => {
    if (!file || !dueOn) return setSaid('Choose the file and give the date it runs out.');
    if (!(HOME_PAPER_TYPES as readonly string[]).includes(file.type.toLowerCase()))
      return setSaid('Add a PDF or a photo.');
    if (file.size > HOME_PAPER_MAX_BYTES) return setSaid('That file is too large. 10 MB is the most.');
    if (kind === 'gas_safety' && !issuedOn) return setSaid('Give the issue date printed on the record.');
    if (kind === 'licence' && !reference.trim()) return setSaid('Give the licence number.');
    setBusy(true);
    setSaid(null);
    try {
      await uploadHomePaper(client, { propertyId: home.propertyId }, file, {
        kind,
        dueOn,
        ...(kind === 'gas_safety' ? { issuedOn } : {}),
        ...((kind === 'energy' || kind === 'licence') && reference.trim()
          ? { reference: reference.trim() }
          : {}),
        ...(kind === 'energy' && given ? { givenToTenant: given === 'yes' } : {}),
      });
      await queries.invalidateQueries({ queryKey: ['myLandlord'] });
      setFile(null);
      setSaid('Paper kept.');
    } catch (error) {
      setSaid(refusalOf(error) ? 'Check the dates and numbers and try again.' : NOT_SAVED);
    } finally {
      setBusy(false);
    }
  };
  return (
    <details>
      <summary>Add a paper</summary>
      <form
        className="hs-stack"
        noValidate
        aria-label="Add a paper"
        onSubmit={(event) => {
          event.preventDefault();
          if (!busy) void submit();
        }}
      >
        <label className="hs-stack">
          Paper
          <select
            className="hs-field"
            value={kind}
            onChange={(event) => setKind(event.target.value as HomePaperKind)}
          >
            {HOME_PAPER_KINDS.map((each) => (
              <option key={each} value={each}>
                {PAPER_WORDS[each]}
              </option>
            ))}
          </select>
        </label>
        {kind === 'gas_safety' && (
          <label className="hs-stack">
            Issue date on the record
            <input
              className="hs-field"
              type="date"
              value={issuedOn}
              onChange={(event) => {
                setIssuedOn(event.target.value);
                if (event.target.value) setDueOn(yearOn(event.target.value));
              }}
            />
          </label>
        )}
        <label className="hs-stack">
          Runs out on
          <input
            className="hs-field"
            type="date"
            value={dueOn}
            onChange={(event) => setDueOn(event.target.value)}
          />
        </label>
        {(kind === 'energy' || kind === 'licence') && (
          <label className="hs-stack">
            {kind === 'energy' ? 'Reference on the certificate' : 'Licence number'}
            <input
              className="hs-field"
              value={reference}
              placeholder={kind === 'energy' ? '0000-0000-0000-0000-0000' : ''}
              onChange={(event) => setReference(event.target.value)}
            />
          </label>
        )}
        {kind === 'energy' && (
          <label className="hs-stack">
            Did you give the tenant this certificate?
            <select
              className="hs-field"
              value={given}
              onChange={(event) => setGiven(event.target.value as '' | 'yes' | 'no')}
            >
              <option value="">Not sure</option>
              <option value="yes">Yes</option>
              <option value="no">No</option>
            </select>
          </label>
        )}
        <label className="hs-stack">
          File (PDF or photo)
          <input
            type="file"
            accept={HOME_PAPER_TYPES.join(',')}
            onChange={(event) => setFile(event.target.files?.[0] ?? null)}
          />
        </label>
        <Button variant="navy" type="submit" busy={busy}>
          Keep this paper
        </Button>
        {said && <p role="status">{said}</p>}
      </form>
    </details>
  );
}

/** A paper filed in the last 28 days whose rental-database entry the landlord has not yet marked updated. */
function UpdateRow({ home, paper }: { home: MyHome; paper: MyHome['papers'][number] }) {
  const mark = usePost('myPaperEntryUpdated', { propertyId: home.propertyId, paperId: paper.paperId }, [
    'myLandlord',
  ]);
  return (
    <li className="hs-mine-row">
      <span className="hs-tiny">Update your entry for the {PAPER_WORDS[paper.kind]} within 28 days.</span>
      <Button
        variant="line"
        size="sm"
        block={false}
        busy={mark.isPending}
        onClick={() => void mark.mutateAsync({}).catch(() => undefined)}
      >
        I have updated it
      </Button>
    </li>
  );
}

function Updates({ home }: { home: MyHome }) {
  const pending = home.papers.filter((paper) => paper.updatePending);
  if (pending.length === 0) return null;
  return (
    <ul aria-label="Entry updates">
      {pending.map((paper) => (
        <UpdateRow key={paper.paperId} home={home} paper={paper} />
      ))}
    </ul>
  );
}

function downloadRecord(pdfBase64: string, filename: string) {
  const bytes = Uint8Array.from(atob(pdfBase64), (char) => char.charCodeAt(0));
  const url = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

export function RentalPanel({ home }: { home: MyHome }) {
  const client = useApiClient();
  const [said, setSaid] = useState<string | null>(null);
  if (!home.rental)
    return (
      <Card className="hs-stack">
        <p>The rental database pack, with your answers ready to copy, is part of the landlord plan.</p>
        <Link className="hs-mine-file" href="/my-homes/plan">
          See the plan
        </Link>
      </Card>
    );
  return (
    <Card className="hs-stack">
      <p className="hs-mine-sub">
        You register each home on the rental database yourself. These are the answers Handy can give from your
        record. Copy each one into the service.
      </p>
      <ul aria-label="Rental database answers">
        {home.rental.map((row) => (
          <Answer key={row.id} row={row} />
        ))}
      </ul>
      <details>
        <summary>What only you can answer</summary>
        <ul>
          {KEEPS_FOR_YOU.map((line) => (
            <li key={line} className="hs-tiny">
              {line}
            </li>
          ))}
        </ul>
      </details>
      <Updates home={home} />
      <Facts home={home} />
      <FilePaper home={home} />
      <Button
        variant="line"
        onClick={() => {
          setSaid(null);
          client.get('myHomeRecord', { propertyId: home.propertyId }).then(
            (record) => downloadRecord(record.pdfBase64, record.filename),
            () => setSaid('The record could not be made. Try again.'),
          );
        }}
      >
        Download the home record (PDF)
      </Button>
      {said && <p role="status">{said}</p>}
    </Card>
  );
}
