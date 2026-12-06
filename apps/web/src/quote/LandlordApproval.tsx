/**
 * A landlord's page for a tenant's repair: the price reassures and is approved here, rather than sold.
 * It carries the earlier quote page's style, with no Handy AI card and no looking-for-quotes card.
 * The tenant is never sent this page, so nothing on it is hidden from the person who pays.
 */
import type { QuotePageView } from '@handy-os/contracts';
import { Button, Card } from '@handy-os/ui';
import { useMutation } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { QuoteFailure, type QuoteClient } from './api';
import { dayLabel, pounds, whatsappLink } from './format';

type Landlord = NonNullable<QuotePageView['landlord']>;

const REFUSALS: Record<string, string> = {
  price_expired: 'This price has expired. Message us and we will send a fresh one.',
  no_saved_card: 'There is no card on your plan. You can pay another way below.',
  card_declined: 'Your card was declined. You can pay another way below.',
  not_bookable: 'We could not book this one by itself. Pay another way below, or message us.',
};

function daysWords(days: Landlord['tenantDays']): string {
  return days
    .map(({ day, slot }) => `${dayLabel(day)}${slot ? (slot === 'am' ? ', morning' : ', afternoon') : ''}`)
    .join(' or ');
}

export function LandlordApproval({
  view,
  landlord,
  client,
  onChanged,
  payCard,
  below,
}: {
  view: QuotePageView;
  landlord: Landlord;
  client: QuoteClient;
  onChanged: () => void;
  /** The pay sheet, offered where there is no saved card or the card did not go through. */
  payCard: ReactNode;
  /** The guarantee, insurance, add-ons and videos. */
  below: ReactNode;
}) {
  const quote = view.quote!;
  const [notNow, setNotNow] = useState(false);
  const [other, setOther] = useState(false);
  const approve = useMutation({
    mutationFn: () => client.approveSavedCard!(),
    onSuccess: onChanged,
  });
  const refusal =
    approve.error instanceof QuoteFailure
      ? (REFUSALS[approve.error.code] ?? 'We could not take that. Please try again, or pay another way.')
      : approve.isError
        ? 'We could not take that. Please try again, or pay another way.'
        : null;
  const card = landlord.savedCard;
  const canApprove = card !== null && Boolean(client.approveSavedCard);
  const lapsed = approve.error instanceof QuoteFailure && approve.error.code === 'price_expired';
  const photos = (view.customerMedia ?? []).filter((file) => file.media === 'photo');
  const who = view.handymanName ? `${view.handymanName} will come` : 'We will send a handyman';
  const cardWords = card?.last4
    ? `${card.brand ?? 'your card'} ending ${card.last4}`
    : 'the card on your plan';

  return (
    <div className="px-4 py-8">
      <div className="w-full max-w-xl mx-auto space-y-4">
        <header className="space-y-1">
          <p className="text-xs font-bold uppercase tracking-[0.2em] text-slate-500">
            Your tenant’s repair at {view.repairHome}
          </p>
          <h1 className="text-2xl font-bold text-slate-900">{view.jobTitle}</h1>
          <p className="text-slate-600">
            Your tenant reported this. Nothing for them to do or pay: you approve it, we arrange access.
          </p>
        </header>

        {photos.length > 0 && (
          <section aria-label="Your tenant's photos" className="flex gap-2 overflow-x-auto">
            {photos.map((file) => (
              <img
                key={file.url}
                src={file.url}
                alt="Photo from your tenant"
                className="h-28 w-auto rounded-xl ring-1 ring-slate-200 object-cover"
              />
            ))}
          </section>
        )}

        {quote.explanation && (
          <Card className="hs-stack">
            <h2 className="font-bold text-slate-900">What we will do</h2>
            {quote.explanation.split(/\n{2,}/).map((paragraph) => (
              <p key={paragraph} className="text-slate-700">
                {paragraph}
              </p>
            ))}
          </Card>
        )}

        <section aria-label="The price">
          <Card className="hs-stack">
            <h2 className="font-bold text-slate-900">Fixed price</h2>
            <p className="text-3xl font-extrabold text-slate-900">{pounds(quote.totalPence)}</p>
            <p className="text-slate-600">
              Includes {pounds(quote.vatPence)} VAT. Pay {pounds(quote.deposit.duePence)} now to book and{' '}
              {pounds(quote.deposit.balancePence)} when the work is done.
            </p>
            <p className="text-slate-700">
              {who} on{' '}
              {landlord.tenantDays.length ? daysWords(landlord.tenantDays) : 'a day your tenant gives'}.
              Arranging access and a photo report are included.
            </p>
            {landlord.withinLimit && landlord.limitPence > 0 && (
              <p className="text-slate-600">This is within your {pounds(landlord.limitPence)} limit.</p>
            )}
          </Card>
        </section>

        {notNow ? (
          <div role="status">
            <Card tone="note" className="hs-stack">
              <p>No problem. This price stays open until you decide.</p>
              <Button variant="line" onClick={() => setNotNow(false)}>
                Look at it again
              </Button>
            </Card>
          </div>
        ) : (
          <div className="space-y-3">
            {canApprove && (
              <Button variant="hy" disabled={approve.isPending || lapsed} onClick={() => approve.mutate()}>
                {approve.isPending
                  ? 'Approving…'
                  : `Approve and pay ${pounds(quote.deposit.duePence)} with ${cardWords}`}
              </Button>
            )}
            {refusal && (
              <p role="alert" className="text-red-700">
                {refusal}
              </p>
            )}
            <div className="flex flex-wrap gap-3">
              {view.business.whatsapp && (
                <a href={whatsappLink(view.business.whatsapp)} className="hs-btn hs-btn-line hs-grow">
                  Ask a question
                </a>
              )}
              <Button variant="line" block={false} className="hs-grow" onClick={() => setNotNow(true)}>
                Not now
              </Button>
            </div>
            {canApprove && !lapsed && (
              <Button variant="line" aria-expanded={other} onClick={() => setOther(!other)}>
                Pay another way
              </Button>
            )}
          </div>
        )}
        {!notNow && (!canApprove || other || (refusal !== null && !lapsed)) && payCard}
      </div>
      {below}
    </div>
  );
}
