/**
 * Ben's card for a completion check that failed (`completion_validation_failed`). It has no close:
 * each of its three faces offers what would let the job be invoiced, and the card goes when that
 * happens. An unhappy customer comes first, then another card holding the job, then missing proof.
 */
import type {
  CompletionAction,
  CompletionCard,
  ExceptionItem,
  HeldException,
  RefundReason,
} from '@handy-os/contracts';
import { formatPence } from '@handy-os/domain';
import { Button, KeyValue } from '@handy-os/ui';
import { useState, type ReactNode } from 'react';
import { Link } from 'wouter';
import { refusalOf, usePost } from '../api/hooks';
import { pastDayWords, poundsToPence, wordsOf } from '../lib/format';
import { CallButton } from './CallButton';
import { RefundReasonPicker } from './PayoutReversal';

type Face = 'unhappy' | 'held' | 'unchecked';

/** Narrowed by reason too, so a `false` answer leaves the other held cards in the caller's type. */
export const isCompletionCheck = (
  item: ExceptionItem,
): item is HeldException & { reason: 'completion_validation_failed' } =>
  item.kind === 'held' && item.reason === 'completion_validation_failed';

function faceOf(item: HeldException): Face {
  if (item.completionFailures?.includes('customer_not_happy')) return 'unhappy';
  return item.completion?.otherCard ? 'held' : 'unchecked';
}

const FACE_LABELS: Record<Face, string> = {
  unhappy: 'Not happy with the work',
  held: 'Held by another card',
  unchecked: 'Finish not checked',
};

export const completionCheckLabel = (item: HeldException): string => FACE_LABELS[faceOf(item)];

const firstName = (name: string) => name.split(' ')[0] ?? name;

/** What the check still wants, in words; the customer's own answer and other cards are said apart. */
function missingWords(failures: readonly string[]): string[] {
  const words = failures.flatMap((failure) => {
    if (failure === 'open_exceptions' || failure === 'customer_not_happy') return [];
    if (failure.startsWith('photo_before')) return ['Before photos'];
    if (failure.startsWith('photo_after')) return ['After photos'];
    if (failure === 'photo_finished') return ['A photo of the finished work'];
    if (failure === 'leftover') return ['The leftover materials report'];
    if (failure === 'handyman_sign_off') return ["The handyman's sign-off"];
    return [wordsOf(failure)];
  });
  return [...new Set(words)];
}

const PLURAL = /photos$/;

const stillHolds = (failures: readonly string[]): string => {
  if (failures.includes('customer_not_happy')) return 'The customer is not happy with the work';
  if (failures.includes('open_exceptions')) return 'Another card still holds the job';
  const missing = missingWords(failures).map(
    (word) => `the ${word.replace(/^(A|The) /, '').replace(/^./, (first) => first.toLowerCase())}`,
  );
  const verb = missing.length > 1 || PLURAL.test(missing[0] ?? '') ? 'are' : 'is';
  const said = missing.join(' and ');
  return `${said.charAt(0).toUpperCase()}${said.slice(1)} ${verb} still missing`;
};

const namesOf = (item: HeldException) => ({
  customer: firstName(item.customerName),
  handyman: item.completion?.handyman ? firstName(item.completion.handyman.name) : null,
});

const WhatHappens = ({ children }: { children: ReactNode }) => (
  <div>
    <p className="hs-tiny hs-mut">What happens to the invoice</p>
    <p>{children}</p>
  </div>
);

const otherWords = (other: NonNullable<CompletionCard['otherCard']>) =>
  wordsOf(other.kind === 'held' ? other.reason : other.kind);

/** The card's facts and what happens to the invoice. */
export function CompletionCheckFacts({ item, now }: { item: HeldException; now: Date }) {
  const face = faceOf(item);
  const card = item.completion;
  const { customer, handyman } = namesOf(item);
  const due = card?.invoiceDuePence;
  const invoice: [string, ReactNode] = [
    'Invoice',
    due === null || due === undefined ? 'On hold' : `${formatPence(due)}, on hold`,
  ];
  const doneBy: [string, ReactNode] = [
    'Done by',
    card?.doneBy
      ? `${firstName(card.doneBy.name)}, ${pastDayWords(new Date(card.doneBy.at), now)}`
      : 'Not recorded',
  ];
  const missing = missingWords(item.completionFailures ?? []);
  if (face === 'unhappy')
    return (
      <div className="hs-stack">
        <h3>Put this right with {customer}</h3>
        <KeyValue rows={[invoice, doneBy, ['To put right', `Free for ${customer}`]]} />
        {item.completionReason && (
          <div>
            <p className="hs-tiny hs-mut">{customer} wrote</p>
            <blockquote>{item.completionReason}</blockquote>
          </div>
        )}
        <div>
          <p className="hs-tiny hs-mut">What happens to the invoice</p>
          <KeyValue
            rows={[
              [handyman ? `Ask ${handyman} to fix it` : 'Give it to a handyman', 'It waits'],
              [`${customer} confirms`, 'It goes by itself'],
              ['Refund', 'It stays the same and waits'],
            ]}
          />
        </div>
      </div>
    );
  if (face === 'held')
    return (
      <div className="hs-stack">
        <h3>Settle {customer}’s other card first</h3>
        <KeyValue
          rows={[
            doneBy,
            [customer, 'Happy with it'],
            invoice,
            ...(card?.otherCard ? [['Other card', otherWords(card.otherCard)] as [string, ReactNode]] : []),
          ]}
        />
        <WhatHappens>It goes by itself once the other card is settled.</WhatHappens>
      </div>
    );
  const photosOnly = missing.length > 0 && missing.every((word) => /photo/i.test(word));
  return (
    <div className="hs-stack">
      <h3>This job can’t be invoiced yet</h3>
      <KeyValue rows={[doneBy, ['Missing', missing.join(', ') || 'Nothing now'], invoice]} />
      <WhatHappens>
        {photosOnly
          ? 'It goes by itself once the photos are in.'
          : missing.length
            ? 'Check it again once these are in.'
            : 'Check it again to send the invoice.'}
      </WhatHappens>
    </div>
  );
}

/** The card's buttons. */
export function CompletionCheckActions({
  item,
  size,
  onSaid,
}: {
  item: HeldException;
  size?: 'sm';
  /** What a step that takes the card away did, for a screen that outlives it. */
  onSaid?: (words: string) => void;
}) {
  const face = faceOf(item);
  const card = item.completion;
  const { customer, handyman } = namesOf(item);
  const act = usePost('deskCompletionAction', { exceptionId: item.id }, ['deskExceptions']);
  const [chosen, setChosen] = useState('');
  const [pounds, setPounds] = useState('');
  const [reason, setReason] = useState<RefundReason | ''>('');
  const [said, setSaid] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const amount = poundsToPence(pounds);
  const refundable = card?.refundablePence ?? 0;
  const picked = item.handymen?.find((person) => person.partyId === chosen);

  const send = (body: CompletionAction) => {
    setSaid(null);
    setFailed(null);
    void act
      .mutateAsync(body)
      .then((answer) => {
        const result = answer as { outcome: string; failures?: string[] };
        const words =
          result.outcome === 'asked'
            ? `${handyman ?? (picked ? firstName(picked.name) : 'The handyman')} has been told. The invoice waits until ${customer} confirms.`
            : result.outcome === 'refunded'
              ? 'Refunded. The invoice stays the same and waits.'
              : result.outcome === 'with_founder'
                ? 'The refund is with the founder. Nothing has gone back yet.'
                : result.failures?.length
                  ? `Checked. ${stillHolds(result.failures)}, so the invoice waits.`
                  : 'Checked. The invoice is on its way.';
        setSaid(words);
        if (result.outcome === 'asked' || (result.outcome === 'checked' && !result.failures?.length))
          onSaid?.(words);
      })
      .catch((error: unknown) =>
        setFailed(
          refusalOf(error) === 'refund_failed'
            ? 'The refund did not go through. It is on your list to try again.'
            : 'It did not save.',
        ),
      );
  };

  return (
    <div className="hs-stack">
      {face === 'unhappy' && !card?.handyman && (
        <label className="hs-stack">
          Handyman
          <select value={chosen} onChange={(event) => setChosen(event.target.value)} className="hs-field">
            <option value="">Choose a handyman</option>
            {(item.handymen ?? []).map((person) => (
              <option key={person.partyId} value={person.partyId}>
                {person.name}
              </option>
            ))}
          </select>
        </label>
      )}
      <div className="hs-row">
        {face === 'unhappy' && (
          <>
            <Button
              variant="dark"
              size={size}
              block={false}
              disabled={act.isPending || (!card?.handyman && !chosen)}
              onClick={() =>
                send({ action: 'ask_handyman', ...(card?.handyman ? {} : { contractorPartyId: chosen }) })
              }
            >
              {handyman ? `Ask ${handyman} to fix it` : 'Give it to a handyman'}
            </Button>
            {item.job && <CallButton jobId={item.job.jobId} label={`Call ${customer}`} hint={false} />}
          </>
        )}
        {face === 'held' && card?.otherCard && (
          <Link
            href={`/desk/item/${encodeURIComponent(card.otherCard.id)}`}
            className={`hs-btn hs-btn-dark${size ? ' hs-btn-sm' : ''}`}
          >
            Open that card
          </Link>
        )}
        {face === 'unchecked' && (
          <>
            {card?.handyman?.mobile && (
              <a
                href={`tel:${card.handyman.mobile}`}
                className={`hs-btn hs-btn-ghost${size ? ' hs-btn-sm' : ''}`}
              >
                Call {handyman}
              </a>
            )}
            <Button
              variant="dark"
              size={size}
              block={false}
              disabled={act.isPending}
              onClick={() => send({ action: 'check' })}
            >
              Check it again
            </Button>
          </>
        )}
      </div>
      {face === 'unhappy' && (
        <details>
          <summary>More</summary>
          {refundable > 0 ? (
            <div className="hs-stack">
              <label className="hs-stack">
                Refund, in pounds (up to {formatPence(refundable)})
                <input
                  value={pounds}
                  inputMode="decimal"
                  onChange={(event) => setPounds(event.target.value)}
                  className="hs-field"
                />
              </label>
              <RefundReasonPicker value={reason} onChange={setReason} />
              <div>
                <Button
                  variant="ghost"
                  size={size}
                  block={false}
                  disabled={act.isPending || !amount || amount > refundable || !reason}
                  onClick={() => {
                    if (amount && reason) send({ action: 'refund', amountPence: amount, reason });
                  }}
                >
                  Refund
                </Button>
              </div>
            </div>
          ) : (
            <p className="hs-mut">Nothing has been received that could be refunded.</p>
          )}
        </details>
      )}
      {said && <p role="status">{said}</p>}
      {failed && (
        <p role="alert" className="hs-alert">
          {failed}
        </p>
      )}
    </div>
  );
}
