/**
 * The handymen the desk can offer work to, and what the weekly run needs to pay each of them. A
 * profile is onboarded, and identity and insurance say "not on file" when this record does not hold
 * the document. Ben records HMRC's answer to verifying a handyman (PRD requirement 24) and the bank's
 * payee reference for him here: nothing is paid to a handyman without either. He also gives each
 * handyman one of the business's spare numbers as his masked number, the one his customers see and
 * reach him on (PRD requirement 18), and takes it back when he leaves. Each working handyman's card
 * says whether he is shown jobs, and in words what stops him: not approved, no insurance date, or
 * insurance expired.
 */
import {
  BANK_PAYOUT_PROVIDERS,
  CIS_STATUSES,
  CIS_VERIFICATION_SOURCES,
  type BankPayoutProvider,
  type CisStatus,
  type CisVerificationSource,
  type DeskHandyman,
} from '@handy-os/contracts';
import { Avatar, Button, Chip, initialsOf } from '@handy-os/ui';
import { useState } from 'react';
import { Link } from 'wouter';
import { refusalOf, usePost, useRoute } from '../api/hooks';
import { useNow } from '../lib/clock';
import { Muted, PageTitle } from '../ui/chrome';
import { Empty, Failed, Loading } from '../ui/states';
import { DeskTabs } from './DeskTabs';
import {
  baseWords,
  dateWords,
  gapWords,
  jobsStanding,
  jobsStandingLabels,
  loginWords,
  tradesWords,
  ukDay,
} from './handymanWords';

export const CIS_STATUS_WORDS: Record<CisStatus, string> = {
  registered_net: 'Registered: 20% withheld from labour',
  registered_gross: 'Gross payment status: nothing withheld',
  unverified: 'Not matched by HMRC: 30% withheld from labour',
};

const SOURCE_WORDS: Record<CisVerificationSource, string> = {
  hmrc_online: 'HMRC online',
  hmrc_phone: 'HMRC by phone',
  recorded: 'Verified before Handy',
};

export const PROVIDER_WORDS: Record<BankPayoutProvider, string> = {
  revolut: 'Revolut',
  wise: 'Wise',
  modulr: 'Modulr',
};

/** What the reads a verification or a payee changes: the handyman, and every payout waiting on him. */
const CHANGES = ['deskHandymen', 'deskJobMoney', 'deskPayouts', 'deskPayoutRuns', 'deskJobs'] as const;

/** A UK mobile in E.164 as Ben reads it: 07700 900123. */
export const phoneWords = (e164: string): string =>
  e164.startsWith('+44') ? `0${e164.slice(3, 7)} ${e164.slice(7)}` : e164;

/** The UK date today, for the latest a verification can have been made. */
const ukToday = ukDay;

/** Something that reads as a sort code or an account number: those are never held here. */
const LOOKS_LIKE_BANK_DETAILS = /^\s*\d{2}[-\s]?\d{2}[-\s]?\d{2}\b|^\s*\d{8}\s*$/;

function CisVerificationForm({ person }: { person: DeskHandyman }) {
  const now = useNow();
  const today = ukToday(now);
  const record = usePost('deskCisVerification', { partyId: person.partyId }, CHANGES);
  const [utr, setUtr] = useState('');
  const [cisStatus, setCisStatus] = useState<CisStatus>('registered_net');
  const [reference, setReference] = useState('');
  const [verifiedOn, setVerifiedOn] = useState(today);
  const [source, setSource] = useState<CisVerificationSource>('hmrc_online');
  const [said, setSaid] = useState<string | null>(null);

  const submit = () => {
    const digits = utr.replace(/\s+/g, '');
    if (!/^\d{10}$/.test(digits)) return setSaid('His UTR is ten digits.');
    if (!reference.trim()) return setSaid("Give HMRC's verification number.");
    if (reference.trim().length > 40) return setSaid('A verification number is at most 40 characters.');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(verifiedOn) || verifiedOn > today)
      return setSaid('Give the day HMRC answered: today or earlier.');
    setSaid(null);
    void record
      .mutateAsync({ utr: digits, cisStatus, verificationReference: reference.trim(), verifiedOn, source })
      .then(() => {
        setSaid(`Verification recorded. ${CIS_STATUS_WORDS[cisStatus]}.`);
        setUtr('');
        setReference('');
      })
      .catch((error: unknown) =>
        setSaid(
          refusalOf(error) === 'money_not_ready'
            ? 'His tax paperwork (legal name and address) must be on file before a verification is recorded.'
            : 'That verification was not recorded. Check the details and try again.',
        ),
      );
  };

  return (
    <form
      className="hs-stack"
      noValidate
      aria-label={`HMRC verification for ${person.name}`}
      onSubmit={(event) => {
        event.preventDefault();
        if (!record.isPending) submit();
      }}
    >
      <Muted>
        Verify him with HMRC first, then record HMRC&apos;s answer here. A number ending in letters means HMRC
        could not match him: record it as not matched.
      </Muted>
      <label className="hs-stack">
        Unique Taxpayer Reference (UTR)
        <input
          className="hs-field"
          inputMode="numeric"
          autoComplete="off"
          value={utr}
          onChange={(event) => setUtr(event.target.value)}
        />
      </label>
      <label className="hs-stack">
        HMRC&apos;s answer
        <select
          className="hs-field"
          value={cisStatus}
          onChange={(event) => setCisStatus(event.target.value as CisStatus)}
        >
          {CIS_STATUSES.map((status) => (
            <option key={status} value={status}>
              {CIS_STATUS_WORDS[status]}
            </option>
          ))}
        </select>
      </label>
      <label className="hs-stack">
        Verification number
        <input
          className="hs-field"
          autoComplete="off"
          maxLength={40}
          value={reference}
          onChange={(event) => setReference(event.target.value)}
        />
      </label>
      <label className="hs-stack">
        Verified on
        <input
          className="hs-field"
          type="date"
          max={today}
          value={verifiedOn}
          onChange={(event) => setVerifiedOn(event.target.value)}
        />
      </label>
      <label className="hs-stack">
        How it was verified
        <select
          className="hs-field"
          value={source}
          onChange={(event) => setSource(event.target.value as CisVerificationSource)}
        >
          {CIS_VERIFICATION_SOURCES.map((value) => (
            <option key={value} value={value}>
              {SOURCE_WORDS[value]}
            </option>
          ))}
        </select>
      </label>
      <Button variant="dark" type="submit" disabled={record.isPending}>
        Record verification
      </Button>
      {said && <p role="status">{said}</p>}
    </form>
  );
}

function PayoutRecipientForm({ person }: { person: DeskHandyman }) {
  const record = usePost('deskPayoutRecipient', { partyId: person.partyId }, CHANGES);
  const [provider, setProvider] = useState<BankPayoutProvider>('revolut');
  const [reference, setReference] = useState('');
  const [said, setSaid] = useState<string | null>(null);

  const submit = () => {
    const value = reference.trim();
    if (!value) return setSaid("Give the bank's payee reference for him.");
    if (value.length > 200) return setSaid('A payee reference is at most 200 characters.');
    if (LOOKS_LIKE_BANK_DETAILS.test(value))
      return setSaid(
        "That looks like a sort code or account number. Add him as a payee in the bank, then enter the bank's payee reference.",
      );
    setSaid(null);
    void record
      .mutateAsync({ provider, recipientReference: value })
      .then(() => {
        setSaid(
          `${PROVIDER_WORDS[provider]} payee recorded. Payments are still made by hand until a bank is connected.`,
        );
        setReference('');
      })
      .catch(() => setSaid('That payee was not recorded. Check the reference and try again.'));
  };

  return (
    <form
      className="hs-stack"
      noValidate
      aria-label={`Bank payee for ${person.name}`}
      onSubmit={(event) => {
        event.preventDefault();
        if (!record.isPending) submit();
      }}
    >
      <Muted>
        Add him as a payee in the bank with his account details, then record the bank&apos;s own reference for
        him here. Handy never holds his sort code or account number. A new reference replaces the old one.
      </Muted>
      <label className="hs-stack">
        Bank
        <select
          className="hs-field"
          value={provider}
          onChange={(event) => setProvider(event.target.value as BankPayoutProvider)}
        >
          {BANK_PAYOUT_PROVIDERS.map((value) => (
            <option key={value} value={value}>
              {PROVIDER_WORDS[value]}
            </option>
          ))}
        </select>
      </label>
      <label className="hs-stack">
        Payee reference
        <input
          className="hs-field"
          autoComplete="off"
          maxLength={200}
          value={reference}
          onChange={(event) => setReference(event.target.value)}
        />
      </label>
      <Button variant="dark" type="submit" disabled={record.isPending}>
        Record payee
      </Button>
      {said && <p role="status">{said}</p>}
    </form>
  );
}

export function MaskedNumberForm({ person, spare }: { person: DeskHandyman; spare: readonly string[] }) {
  const record = usePost('deskHandymanMaskedNumber', { partyId: person.partyId }, ['deskHandymen']);
  const [heldNumber, setNumber] = useState(spare[0] ?? '');
  const number = spare.includes(heldNumber) ? heldNumber : (spare[0] ?? '');
  const [said, setSaid] = useState<string | null>(null);

  const save = (maskedNumber: string | null) => {
    setSaid(null);
    void record
      .mutateAsync({ maskedNumber })
      .then(() =>
        setSaid(
          maskedNumber
            ? `His customers now see ${phoneWords(maskedNumber)} for him.`
            : 'Number taken back. Calls and texts to it now reach the desk.',
        ),
      )
      .catch((error: unknown) =>
        setSaid(
          refusalOf(error) === 'masked_number_taken'
            ? 'Another handyman has that number. Pick another.'
            : 'That number was not changed. Try again.',
        ),
      );
  };

  return (
    <form
      className="hs-stack"
      noValidate
      aria-label={`Masked number for ${person.name}`}
      onSubmit={(event) => {
        event.preventDefault();
        if (!record.isPending && number) save(number);
      }}
    >
      <Muted>
        The number is the business&apos;s. His customers see it for him on every job, and he calls and texts
        them from the app. Take it back when he leaves: it then reaches the desk.
      </Muted>
      {spare.length ? (
        <>
          <label className="hs-stack">
            Spare number
            <select className="hs-field" value={number} onChange={(event) => setNumber(event.target.value)}>
              {spare.map((value) => (
                <option key={value} value={value}>
                  {phoneWords(value)}
                </option>
              ))}
            </select>
          </label>
          <Button variant="dark" type="submit" disabled={record.isPending || !number}>
            {person.maskedNumber ? 'Change his number' : 'Give him this number'}
          </Button>
        </>
      ) : (
        <Muted>No spare numbers. The business needs another number before he can have one.</Muted>
      )}
      {person.maskedNumber && (
        <Button variant="ghost" type="button" disabled={record.isPending} onClick={() => save(null)}>
          Take his number back
        </Button>
      )}
      {said && <p role="status">{said}</p>}
    </form>
  );
}

function Handyman({ person, spare }: { person: DeskHandyman; spare: readonly string[] }) {
  const now = useNow();
  const standing = jobsStanding(person, now);
  return (
    <li className="hs-card hs-stack">
      <div className="hs-row">
        <Avatar initials={initialsOf(person.name)} photoUrl={person.photoUrl} size={36} />
        <b>{person.name}</b>
        <Chip tone={person.stage === 'onboarded' ? 'g' : 's'}>
          {person.stage === 'onboarded' ? 'Onboarded' : 'Applied'}
        </Chip>
        {!person.active && <Chip tone="a">Stopped</Chip>}
      </div>
      {person.profileGaps.length ? (
        <p className="hs-tiny" style={{ color: 'var(--bad)' }}>
          <b>Missing: {gapWords(person.profileGaps)}</b>
        </p>
      ) : (
        <p className="hs-tiny">Profile complete</p>
      )}
      {person.stage === 'onboarded' && person.active ? (
        <p className="hs-tiny hs-row" aria-label="Jobs">
          {standing.shown ? null : <b>Shown no jobs:</b>}
          {jobsStandingLabels(standing).map((label) => (
            <Chip key={label} tone={standing.shown && standing.insurance === 'current' ? 'g' : 'a'}>
              {label}
            </Chip>
          ))}
        </p>
      ) : null}
      <p className="hs-tiny">Sign-in: {loginWords(person.login)}</p>
      {person.skills.length ? <p className="hs-tiny">Trades: {tradesWords(person.skills)}</p> : null}
      {person.basePostcode ? <p className="hs-tiny">{baseWords(person)}</p> : null}
      <Link href={`/desk/handymen/${person.partyId}`}>His details, sign-in and work</Link>
      <p className="hs-tiny hs-mut">Identity: {person.identityOnFile ? 'On file' : 'Not on file'}</p>
      <p className="hs-tiny hs-mut">
        Insurance: {person.insuredUntil ? `until ${dateWords(person.insuredUntil)}` : 'No date on record'}
      </p>
      <p className="hs-tiny hs-mut">Tax paperwork: {person.taxProfileOnFile ? 'On file' : 'Not on file'}</p>
      {person.cis ? (
        <p className="hs-tiny">
          HMRC: {CIS_STATUS_WORDS[person.cis.cisStatus]}. Verified {person.cis.verifiedOn} (
          {SOURCE_WORDS[person.cis.source]}).
        </p>
      ) : (
        <p className="hs-tiny">
          <Chip tone="a">Not yet verified with HMRC</Chip> He cannot be paid until he is.
        </p>
      )}
      {person.payoutRecipients.length ? (
        <p className="hs-tiny">
          Bank payee:{' '}
          {person.payoutRecipients
            .map((recipient) => `${PROVIDER_WORDS[recipient.provider]} since ${recipient.since.slice(0, 10)}`)
            .join(', ')}
        </p>
      ) : (
        <p className="hs-tiny">
          <Chip tone="a">No bank payee</Chip> Not needed while payments are made by hand.
        </p>
      )}
      {person.maskedNumber ? (
        <p className="hs-tiny">His number for customers: {phoneWords(person.maskedNumber)}</p>
      ) : person.stage === 'onboarded' && person.active ? (
        <p className="hs-tiny">
          <Chip tone="a">No masked number</Chip> His jobs are not masked until he has one.
        </p>
      ) : null}
      <Link href={`/desk/handymen/${person.partyId}/availability`}>Working days and days off</Link>
      {person.stage === 'onboarded' && (person.active || person.maskedNumber) && (
        <details>
          <summary>
            {person.maskedNumber ? 'Change or take back his number' : 'Give him a masked number'}
          </summary>
          <MaskedNumberForm person={person} spare={spare} />
        </details>
      )}
      <details>
        <summary>Record HMRC verification</summary>
        {person.taxProfileOnFile ? (
          <CisVerificationForm person={person} />
        ) : (
          <Muted>His tax paperwork (legal name and address) must be on file before a verification.</Muted>
        )}
      </details>
      <details>
        <summary>Record bank payee</summary>
        <PayoutRecipientForm person={person} />
      </details>
    </li>
  );
}

export function DeskHandymen() {
  const list = useRoute('deskHandymen');

  if (list.isPending) return <Loading label="Loading the handymen" />;
  if (list.isError) return <Failed what="the handymen" onRetry={() => void list.refetch()} />;
  const { spareMaskedNumbers } = list.data;
  // Stopped handymen after the ones who can be offered work; otherwise as the API ordered them.
  const people = [...list.data.people].sort((a, b) => Number(b.active) - Number(a.active));
  const working = people.filter((person) => person.active);
  const complete = working.filter((person) => !person.profileGaps.length).length;

  return (
    <div className="hs-stack hs-span">
      <DeskTabs />
      <PageTitle
        title="Handymen"
        about="Who can be offered work, the days each works, the number customers reach each on, and the bank payee each would be paid through."
      />
      <Link href="/desk/handymen/new">Add a handyman</Link>
      {working.length ? (
        <p role="status">
          <b>
            {complete} of {working.length} {working.length === 1 ? 'profile' : 'profiles'} complete
          </b>
        </p>
      ) : null}
      {people.length ? (
        <ul aria-label="Handymen" className="hs-stack">
          {people.map((person) => (
            <Handyman key={person.partyId} person={person} spare={spareMaskedNumbers} />
          ))}
        </ul>
      ) : (
        <Empty title="No handymen yet" />
      )}
    </div>
  );
}
