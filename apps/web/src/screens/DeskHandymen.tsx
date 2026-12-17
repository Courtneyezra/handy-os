/**
 * What the weekly run needs to pay a handyman, as Team's Details keeps it. Ben records HMRC's answer
 * to verifying a handyman (PRD requirement 24) and the bank's payee reference for him: nothing is paid
 * to a handyman without either. He also gives each handyman one of the business's spare numbers as his
 * masked number, the one his customers see and reach him on (PRD requirement 18), and takes it back
 * when he leaves.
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
import { Button } from '@handy-os/ui';
import { useState } from 'react';
import { refusalOf, usePost } from '../api/hooks';
import { useNow } from '../lib/clock';
import { Muted } from '../ui/chrome';
import { ukDay } from './handymanWords';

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

export function CisVerificationForm({ person }: { person: DeskHandyman }) {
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

export function PayoutRecipientForm({ person }: { person: DeskHandyman }) {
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
