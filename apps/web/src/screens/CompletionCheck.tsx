/**
 * Ben's card for a completion check that failed (`completion_validation_failed`). It has no close:
 * each of its three faces offers what would let the job be invoiced, and the card goes when that
 * happens. An unhappy customer comes first, then another card holding the job, then missing proof.
 */
import {
  completionCheckFaceOf,
  type CompletionAction,
  type CompletionCard,
  type CompletionCheckFace,
  type DeskReadyPurpose,
  type ExceptionItem,
  type HeldException,
  type RefundReason,
} from '@handy-os/contracts';
import { formatPence } from '@handy-os/domain';
import { Button, KeyValue } from '@handy-os/ui';
import { useState, type ReactNode } from 'react';
import { Link } from 'wouter';
import { refusalOf, usePost } from '../api/hooks';
import { pastDayWords, poundsToPence, wordsOf } from '../lib/format';
import { CallButton, useRing } from './CallButton';
import { Lines, Panel, Said, usePhoneWidth, type Fact } from './deskPanels';
import { RefundReasonPicker } from './PayoutReversal';

/** Narrowed by reason too, so a `false` answer leaves the other held cards in the caller's type. */
export const isCompletionCheck = (
  item: ExceptionItem,
): item is HeldException & { reason: 'completion_validation_failed' } =>
  item.kind === 'held' && item.reason === 'completion_validation_failed';

/** The card, where its refund is Ben's to give: an unhappy check that is not with the founder. */
export const unhappyCheckOf = (item: ExceptionItem): HeldException | undefined =>
  isCompletionCheck(item) && completionCheckFaceOf(item) === 'unhappy' && item.assignee !== 'founder'
    ? item
    : undefined;

export const COMPLETION_CHECK_LABELS: Record<CompletionCheckFace, string> = {
  unhappy: 'Not happy with the work',
  held: 'Held by another card',
  unchecked: 'Finish not checked',
};

export const completionCheckLabel = (item: HeldException): string =>
  COMPLETION_CHECK_LABELS[completionCheckFaceOf(item)];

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
  // On a tenant's repair it is the landlord who confirms the work, and the tenant who is rung.
  customer: firstName(item.payerName ?? item.customerName),
  contact: firstName(item.customerName),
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

/** What the card says, once, for its own screen and for the Today screen's layout. */
function saidBy(item: HeldException, now: Date) {
  const face = completionCheckFaceOf(item);
  const card = item.completion;
  const { customer, handyman } = namesOf(item);
  const due = card?.invoiceDuePence;
  const invoice: Fact = {
    label: 'Invoice',
    value: due === null || due === undefined ? 'On hold' : `${formatPence(due)}, on hold`,
  };
  const doneBy: Fact = {
    label: 'Done by',
    value: card?.doneBy
      ? `${firstName(card.doneBy.name)}, ${pastDayWords(new Date(card.doneBy.at), now)}`
      : 'Not recorded',
  };
  if (face === 'unhappy')
    return {
      face,
      heading: `Put this right with ${customer}`,
      facts: [invoice, doneBy, { label: 'To put right', value: `Free for ${customer}` }],
      wrote: item.completionReason ? { title: `${customer} wrote`, words: item.completionReason } : null,
      steps: [
        { label: handyman ? `Ask ${handyman} to fix it` : 'Give it to a handyman', value: 'It waits' },
        { label: `${customer} confirms`, value: 'It goes by itself' },
        { label: 'Refund', value: 'It stays the same and waits' },
      ],
    };
  if (face === 'held')
    return {
      face,
      heading: `Settle ${customer}’s other card first`,
      facts: [doneBy, { label: customer, value: 'Happy with it' }, invoice],
      other: card?.otherCard ? otherWords(card.otherCard) : null,
      happens: 'It goes by itself once the other card is settled.',
    };
  const missing = missingWords(item.completionFailures ?? []);
  const photosOnly = missing.length > 0 && missing.every((word) => /photo/i.test(word));
  return {
    face,
    heading: 'This job can’t be invoiced yet',
    facts: [doneBy, { label: 'Missing', value: missing.join(', ') || 'Nothing now' }, invoice],
    happens: photosOnly
      ? 'It goes by itself once the photos are in.'
      : missing.length
        ? 'Check it again once these are in.'
        : 'Check it again to send the invoice.',
  };
}

const rowsOf = (facts: readonly Fact[]) => facts.map((fact): [string, ReactNode] => [fact.label, fact.value]);

/** The facts and what happens to the invoice, on the card's own screen. */
export function CompletionCheckFacts({ item, now }: { item: HeldException; now: Date }) {
  const said = saidBy(item, now);
  return (
    <div className="hs-stack">
      <h3>{said.heading}</h3>
      <KeyValue
        rows={[
          ...rowsOf(said.facts),
          ...(said.other ? [['Other card', said.other] as [string, ReactNode]] : []),
        ]}
      />
      {said.wrote && (
        <div>
          <p className="hs-tiny hs-mut">{said.wrote.title}</p>
          <blockquote>{said.wrote.words}</blockquote>
        </div>
      )}
      {said.steps && (
        <div>
          <p className="hs-tiny hs-mut">What happens to the invoice</p>
          <KeyValue rows={said.steps.map((step): [string, ReactNode] => [step.label, step.value])} />
        </div>
      )}
      {said.happens && <WhatHappens>{said.happens}</WhatHappens>}
    </div>
  );
}

/** The same card in the Today screen's layout: what Ben decides, three facts and the panels. */
export function completionCheckFace(item: HeldException, now: Date) {
  const said = saidBy(item, now);
  return {
    decision: said.heading,
    facts: said.facts,
    panels: (
      <>
        {said.wrote && <Said title={said.wrote.title} words={said.wrote.words} />}
        {said.steps && <Lines title="What happens to the invoice" lines={said.steps} />}
        {said.other && <Lines title="Other card" lines={[{ label: said.other }]} />}
        {said.happens && (
          <Panel title="What happens to the invoice">
            <p>{said.happens}</p>
          </Panel>
        )}
      </>
    ),
  };
}

const refusedWords = (error: unknown) =>
  refusalOf(error) === 'refund_failed'
    ? 'The refund did not go through. It is on your list to try again.'
    : 'It did not save.';

/** Money already paid, given back from the unhappy card. The invoice does not change. */
export function CompletionRefund({ item }: { item: HeldException }) {
  const act = usePost('deskCompletionAction', { exceptionId: item.id }, ['deskExceptions']);
  const [pounds, setPounds] = useState('');
  const [reason, setReason] = useState<RefundReason | ''>('');
  const [said, setSaid] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const amount = poundsToPence(pounds);
  const refundable = item.completion?.refundablePence ?? 0;
  if (refundable <= 0) return <p className="hs-mut">Nothing has been received that could be refunded.</p>;
  const refund = (body: CompletionAction) => {
    setSaid(null);
    setFailed(null);
    void act
      .mutateAsync(body)
      .then((answer) =>
        setSaid(
          (answer as { outcome: string }).outcome === 'with_founder'
            ? 'The refund is with the founder. Nothing has gone back yet.'
            : 'Refunded. The invoice stays the same and waits.',
        ),
      )
      .catch((error: unknown) => setFailed(refusedWords(error)));
  };
  return (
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
          block={false}
          disabled={act.isPending || !amount || amount > refundable || !reason}
          onClick={() => {
            if (amount && reason) refund({ action: 'refund', amountPence: amount, reason });
          }}
        >
          Refund
        </Button>
      </div>
      {said && <p role="status">{said}</p>}
      {failed && (
        <p role="alert" className="hs-alert">
          {failed}
        </p>
      )}
    </div>
  );
}

/** The card's buttons. */
export function CompletionCheckActions({
  item,
  slim,
  older,
  onSaid,
  onWrite,
}: {
  item: HeldException;
  /** In the Today screen's layout, where the top card's refund sits under the card's More. */
  slim: boolean;
  older: boolean;
  /** What a step that takes the card away did, for a screen that outlives it. */
  onSaid?: (words: string) => void;
  /** Opens the customer's chat with the words asking them to confirm. */
  onWrite: (purpose: DeskReadyPurpose) => void;
}) {
  const face = completionCheckFaceOf(item);
  const card = item.completion;
  const { customer, contact, handyman } = namesOf(item);
  const act = usePost('deskCompletionAction', { exceptionId: item.id }, ['deskExceptions']);
  const phone = usePhoneWidth();
  const ring = useRing({ jobId: item.job?.jobId }, contact);
  const [chosen, setChosen] = useState('');
  const [said, setSaid] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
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
            : result.failures?.length
              ? `Checked. ${stillHolds(result.failures)}, so the invoice waits.`
              : 'Checked. The invoice is on its way.';
        const takesCard = result.outcome === 'asked' || !result.failures?.length;
        if (takesCard) onSaid?.(words);
        // The Today screen says that line at the top of its card, so it is not said twice.
        if (!(slim && takesCard)) setSaid(words);
      })
      .catch((error: unknown) => setFailed(refusedWords(error)));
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
      <div className="hs-row dp-buttons">
        {face === 'unhappy' && (
          <>
            <Button
              variant="dark"
              block={false}
              disabled={act.isPending || (!card?.handyman && !chosen)}
              onClick={() =>
                send({ action: 'ask_handyman', ...(card?.handyman ? {} : { contractorPartyId: chosen }) })
              }
            >
              {handyman ? `Ask ${handyman} to fix it` : 'Give it to a handyman'}
            </Button>
            {/* This writes in the card's chat, which on a tenant's repair is not who confirms. */}
            {item.job && !item.payerName && (
              <Button variant="ghost" block={false} onClick={() => onWrite('confirm_work')}>
                Ask {customer} to confirm
              </Button>
            )}
            {item.job &&
              phone &&
              (slim ? (
                <Button variant="ghost" block={false} disabled={ring.busy} onClick={ring.ring}>
                  Call {contact}
                </Button>
              ) : (
                <CallButton jobId={item.job.jobId} label={`Call ${contact}`} hint={false} />
              ))}
          </>
        )}
        {face === 'held' && card?.otherCard && (
          <Link href={`/desk/item/${encodeURIComponent(card.otherCard.id)}`} className="hs-btn hs-btn-dark">
            Open that card
          </Link>
        )}
        {face === 'unchecked' && (
          <>
            {card?.handyman?.mobile && phone && (
              <a href={`tel:${card.handyman.mobile}`} className="hs-btn hs-btn-ghost">
                Call {handyman}
              </a>
            )}
            <Button
              variant="dark"
              block={false}
              disabled={act.isPending}
              onClick={() => send({ action: 'check' })}
            >
              Check it again
            </Button>
          </>
        )}
      </div>
      {slim && ring.line && <p role={ring.failed ? 'alert' : 'status'}>{ring.line}</p>}
      {face === 'unhappy' && (!slim || older) && (
        <details>
          <summary>{slim ? 'Refund money already paid' : 'More'}</summary>
          <CompletionRefund item={item} />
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
