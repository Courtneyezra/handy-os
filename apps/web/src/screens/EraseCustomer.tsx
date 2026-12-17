/**
 * A customer's verified request to erase their personal data (@handy-os/compliance `eraseParty`).
 * It says what will be forgotten and what is kept, asks how the person was shown to be the customer,
 * and asks once more before it is carried out: it cannot be undone. Only for whoever may erase data.
 */
import { ERASURE_VERIFICATIONS, type ApiResponse, type ErasureVerification } from '@handy-os/contracts';
import { Button } from '@handy-os/ui';
import { useId, useState } from 'react';
import { refusalOf, usePost } from '../api/hooks';
import { Muted } from '../ui/chrome';

const VERIFIED_BY_WORDS: Record<ErasureVerification, string> = {
  same_number: 'They asked from the phone number on record',
  call_back: 'We called them back on the number on record',
  written: 'They asked in writing, from the email on record',
};

/** What erasure removes: every row holding their words or contact details, and every file of theirs. */
export const FORGOTTEN = [
  'Their name, phone numbers and email addresses',
  'Their messages, and the transcripts and summaries of their calls',
  'The photos, videos and call recordings they sent',
  'The property address, unless someone else is linked to that property',
  'Notes about them on the desk',
] as const;

/** What is kept for the legal obligation to keep financial and job records: six years. */
export const KEPT = [
  'Invoices, payments and the ledger',
  'Quotes and their PDFs, safety certificates and receipts',
  'The jobs themselves: their stages and prices, without the address',
] as const;

const REFUSAL_WORDS: Record<string, string> = {
  work_in_hand:
    'They have work accepted, booked or in progress. Their data can be erased once that work is finished.',
  not_a_customer:
    'This person is a handyman or a member of staff. Their records carry tax and pay obligations and are handled by hand.',
  not_found: 'This person is not on record.',
};

const total = (counts: Record<string, number>) => Object.values(counts).reduce((sum, n) => sum + n, 0);

export function EraseCustomer({ partyId, name }: { partyId: string; name: string }) {
  const titleId = useId();
  const [open, setOpen] = useState(false);
  const [verifiedBy, setVerifiedBy] = useState<ErasureVerification | ''>('');
  const [understood, setUnderstood] = useState(false);
  const [said, setSaid] = useState<string | null>(null);
  const [done, setDone] = useState<ApiResponse<'erasePerson'> | null>(null);
  const erase = usePost('erasePerson', { partyId }, [
    'deskJobs',
    'deskExceptions',
    'deskCustomer',
    'deskJobCustomer',
  ]);

  if (done)
    return (
      <p role="status" className="hs-tiny">
        Erased. {total(done.redacted)} records of theirs were removed; {total(done.kept)} financial and job
        records are kept.
      </p>
    );
  if (!open)
    return (
      <Button variant="ghost" size="sm" block={false} onClick={() => setOpen(true)}>
        Erase {name}&apos;s data
      </Button>
    );
  return (
    <section aria-labelledby={titleId} className="hs-card hs-stack">
      <h3 id={titleId} className="hs-big">
        Erase {name}&apos;s personal data
      </h3>
      <Muted>Only when {name} has asked for it, and you are sure it is them. This cannot be undone.</Muted>
      <p>
        <b>Forgotten for good</b>
      </p>
      <ul aria-label="Forgotten" className="hs-tiny">
        {FORGOTTEN.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
      <p>
        <b>Kept, for HMRC and the six-year limitation period</b>
      </p>
      <ul aria-label="Kept" className="hs-tiny">
        {KEPT.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
      <label className="hs-stack">
        How they showed it was them
        <select
          className="hs-field"
          value={verifiedBy}
          onChange={(event) => setVerifiedBy(event.target.value as ErasureVerification | '')}
        >
          <option value="">Choose one</option>
          {ERASURE_VERIFICATIONS.map((value) => (
            <option key={value} value={value}>
              {VERIFIED_BY_WORDS[value]}
            </option>
          ))}
        </select>
      </label>
      <label className="hs-row">
        <input
          type="checkbox"
          checked={understood}
          onChange={(event) => setUnderstood(event.target.checked)}
        />
        I understand this cannot be undone
      </label>
      <div className="hs-row">
        <Button
          variant="red"
          disabled={!verifiedBy || !understood || erase.isPending}
          onClick={() => {
            if (!verifiedBy) return;
            setSaid(null);
            void erase
              .mutateAsync({ verifiedBy })
              .then(setDone)
              .catch((error: unknown) =>
                setSaid(
                  REFUSAL_WORDS[refusalOf(error) ?? ''] ??
                    'The erasure did not finish. Try again; it picks up where it stopped.',
                ),
              );
          }}
        >
          Erase for good
        </Button>
        <Button
          variant="ghost"
          disabled={erase.isPending}
          onClick={() => {
            setOpen(false);
            setSaid(null);
          }}
        >
          Cancel
        </Button>
      </div>
      {said && <p role="alert">{said}</p>}
    </section>
  );
}
