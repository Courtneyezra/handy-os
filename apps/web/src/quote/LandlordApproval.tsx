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
import { YourPhotos } from './express/YourPhotos';
import { dayLabel, pounds, whatsappLink } from './format';

type Landlord = NonNullable<QuotePageView['landlord']>;

const REFUSALS: Record<string, string> = {
  quote_changed: 'The price has just changed. Please check the new one below and approve it again.',
  payment_in_progress:
    'A payment for this repair is already being taken. We will message you as soon as it is booked.',
  price_expired: 'This price has expired. Message us and we will send a fresh one.',
  no_saved_card: 'There is no card on your plan. You can pay another way below.',
  card_declined: 'Your card was declined. You can pay another way below.',
  not_bookable: 'We could not book this one by itself. Pay another way below, or message us.',
};

function lockWords(until: string): string {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/London',
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: 'numeric',
    minute: '2-digit',
  }).format(new Date(until));
}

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
  returnedFromPaying,
  payCard,
  below,
}: {
  view: QuotePageView;
  landlord: Landlord;
  client: QuoteClient;
  onChanged: () => void;
  /** Back from paying on the card page: Approve must not start a second payment. */
  returnedFromPaying: boolean;
  /** The pay sheet, offered where there is no saved card or the card did not go through. */
  payCard: ReactNode;
  /** The guarantee, the handyman, videos, insurance and what is included. */
  below: ReactNode;
}) {
  const quote = view.quote!;
  const [notNow, setNotNow] = useState(false);
  const [other, setOther] = useState(false);
  // With no days given, the tenant picks; with some, the landlord may still leave it to them.
  const [tenantPicks, setTenantPicks] = useState(landlord.tenantDays.length === 0);
  const approve = useMutation({
    mutationFn: () =>
      client.approveSavedCard!({
        versionId: quote.versionId!,
        ...(tenantPicks ? { tenantPicks: true } : {}),
      }),
    onSuccess: onChanged,
    onError: (error) => {
      if (error instanceof QuoteFailure && error.code === 'quote_changed') onChanged();
    },
  });
  const refusal =
    approve.error instanceof QuoteFailure
      ? (REFUSALS[approve.error.code] ?? 'We could not take that. Please try again, or pay another way.')
      : approve.isError
        ? 'We could not take that. Please try again, or pay another way.'
        : null;
  const card = landlord.savedCard;
  // A payment already under way is the pay sheet's to show: a second charge is never started here.
  const paying = view.checkout !== null || returnedFromPaying;
  const canApprove = card !== null && Boolean(client.approveSavedCard) && Boolean(quote.versionId) && !paying;
  const lapsed = approve.error instanceof QuoteFailure && approve.error.code === 'price_expired';
  // The pay sheet would start a second charge for a payment already being taken.
  const inProgress = approve.error instanceof QuoteFailure && approve.error.code === 'payment_in_progress';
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

        <YourPhotos media={view.customerMedia} title="From your tenant" />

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
              {tenantPicks
                ? 'a weekday your tenant picks'
                : landlord.tenantDays.length
                  ? daysWords(landlord.tenantDays)
                  : 'a day your tenant gives'}
              . Arranging access and a photo report are included.
            </p>
            {landlord.withinLimit && landlord.limitPence > 0 && (
              <p className="text-slate-600">This is within your {pounds(landlord.limitPence)} limit.</p>
            )}
          </Card>
        </section>

        {notNow ? (
          <div role="status">
            <Card tone="note" className="hs-stack">
              <p>
                No problem.{' '}
                {view.priceLockedUntil
                  ? `This price is held until ${lockWords(view.priceLockedUntil)}.`
                  : 'We will hold this price once you have opened it.'}
              </p>
              <Button variant="line" onClick={() => setNotNow(false)}>
                Look at it again
              </Button>
            </Card>
          </div>
        ) : (
          <div className="space-y-3">
            {canApprove && (
              <div role="radiogroup" aria-label="Who picks the day" className="grid grid-cols-2 gap-2">
                {(
                  [
                    [false, 'The days they gave', 'We book the first one'],
                    [true, 'My tenant picks', 'They get a link, no price'],
                  ] as const
                ).map(([picks, name, note]) => (
                  <button
                    key={name}
                    type="button"
                    role="radio"
                    aria-checked={tenantPicks === picks}
                    disabled={approve.isPending || (!picks && landlord.tenantDays.length === 0)}
                    onClick={() => setTenantPicks(picks)}
                    className={`rounded-xl border-2 px-3 py-3 text-left ${
                      tenantPicks === picks ? 'border-amber-500 bg-amber-50' : 'border-slate-200 bg-white'
                    } disabled:opacity-50`}
                  >
                    <span className="block font-bold text-slate-900">{name}</span>
                    <span className="block text-sm text-slate-600">{note}</span>
                  </button>
                ))}
              </div>
            )}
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
        {!notNow && (!canApprove || other || (refusal !== null && !lapsed && !inProgress)) && payCard}
      </div>
      {below}
    </div>
  );
}
