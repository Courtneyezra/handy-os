/**
 * A landlord's page for a tenant's repair, or for their own job at a home they keep: the price
 * reassures and is approved here, rather than sold. It carries the earlier quote page's style, with
 * no Handy AI card and no looking-for-quotes card. The tenant is never sent this page, so nothing on
 * it is hidden from the person who pays. On their own job no tenant gives days, so the landlord picks
 * the day Approve books, or, where someone rents the home, leaves it to their tenant.
 */
import type { DiarySlot, QuotePageView, ServiceOption, TenantAtHome } from '@handy-os/contracts';
import { MarketingBox } from './MarketingBox';
import { Button, Card } from '@handy-os/ui';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { QuoteFailure, type QuoteClient } from './api';
import { YourPhotos } from './express/YourPhotos';
import { bookingLabel, dayLabel, pounds, SLOT_LABELS, whatsappLink } from './format';
import { PICKS_QUERY_KEY } from './picks/usePicks';
import { optionPriceWords } from './ServiceOptions';

type Landlord = NonNullable<QuotePageView['landlord']>;
type Place = { day: string; slot: DiarySlot };

/** The days shown before "Show more days", as on the pay sheet's first screen. */
const FIRST_PLACES = 6;

const REFUSALS: Record<string, string> = {
  quote_changed: 'The price has just changed. Please check the new one below and approve it again.',
  payment_in_progress:
    'A payment for this repair is already being taken. We will message you as soon as it is booked.',
  price_expired: 'This price has expired. Message us and we will send a fresh one.',
  no_saved_card: 'There is no card on your plan. You can pay another way below.',
  card_declined: 'Your card was declined. You can pay another way below.',
  not_bookable: 'We could not book this one by itself. Pay another way below, or message us.',
  slot_unavailable: 'That day has just gone. Please pick another.',
  pick_a_day: 'Pick a day first.',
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

function WhoPicks({
  options,
  tenantPicks,
  disabled,
  onPick,
}: {
  options: ReadonlyArray<readonly [picks: boolean, name: string, note: string]>;
  tenantPicks: boolean;
  disabled: (picks: boolean) => boolean;
  onPick: (picks: boolean) => void;
}) {
  return (
    <div role="radiogroup" aria-label="Who picks the day" className="grid grid-cols-2 gap-2">
      {options.map(([picks, name, note]) => (
        <button
          key={name}
          type="button"
          role="radio"
          aria-checked={tenantPicks === picks}
          disabled={disabled(picks)}
          onClick={() => onPick(picks)}
          className={`rounded-xl border-2 px-3 py-3 text-left ${
            tenantPicks === picks ? 'border-amber-500 bg-amber-50' : 'border-slate-200 bg-white'
          } disabled:opacity-50`}
        >
          <span className="block font-bold text-slate-900">{name}</span>
          <span className="block text-sm text-slate-600">{note}</span>
        </button>
      ))}
    </div>
  );
}

/**
 * The day picker as an extra beside the pay sheet: the tenant is sent a link, with no price, to move
 * the visit. Where nobody is on record at the home, the landlord gives their first name and mobile.
 */
function TenantPickerOffer({
  offer,
  on,
  onToggle,
  needsTenant,
  tenant,
  setTenant,
}: {
  offer: NonNullable<QuotePageView['serviceOptions']>[number];
  on: boolean;
  onToggle: () => void;
  needsTenant: boolean;
  tenant: TenantAtHome;
  setTenant: (next: TenantAtHome) => void;
}) {
  return (
    <Card className="hs-stack">
      <label className="flex items-start gap-3 cursor-pointer">
        <input type="checkbox" className="mt-1 h-5 w-5" checked={on} onChange={onToggle} />
        <span className="space-y-1">
          <span className="block font-bold text-slate-900">
            {offer.label} <span className="font-normal text-slate-600">· {optionPriceWords(offer)}</span>
          </span>
          <span className="block text-slate-600">{offer.summary}</span>
        </span>
      </label>
      {on && needsTenant && (
        <div className="space-y-2">
          <p className="text-slate-700">Nobody is on record at this home. Who lives there?</p>
          <label className="block text-sm font-bold text-slate-900">
            Your tenant’s first name
            <input
              className="mt-1 block w-full rounded-lg border-2 border-slate-200 px-3 py-2 font-normal"
              autoComplete="off"
              value={tenant.firstName}
              onChange={(e) => setTenant({ ...tenant, firstName: e.target.value })}
            />
          </label>
          <label className="block text-sm font-bold text-slate-900">
            Their mobile number
            <input
              className="mt-1 block w-full rounded-lg border-2 border-slate-200 px-3 py-2 font-normal"
              type="tel"
              autoComplete="off"
              value={tenant.mobile}
              onChange={(e) => setTenant({ ...tenant, mobile: e.target.value })}
            />
          </label>
        </div>
      )}
    </Card>
  );
}

export function LandlordApproval({
  view,
  landlord,
  days,
  client,
  onChanged,
  returnedFromPaying,
  offered,
  picked: pickedOptions,
  setPicked,
  tenant,
  setTenant,
  payCard,
  below,
}: {
  view: QuotePageView;
  landlord: Landlord;
  /** The days a handyman can start Handy's price: the landlord picks one on their own job. */
  days: QuotePageView['dates'];
  client: QuoteClient;
  onChanged: () => void;
  /** Back from paying on the card page: Approve must not start a second payment. */
  returnedFromPaying: boolean;
  /** The extras on offer, the ones picked, and the tenant given: the day picker is one of them. */
  offered: NonNullable<QuotePageView['serviceOptions']>;
  picked: ServiceOption[];
  setPicked: (next: ServiceOption[]) => void;
  tenant: TenantAtHome;
  setTenant: (next: TenantAtHome) => void;
  /** The pay sheet, offered where there is no saved card or the card did not go through. */
  payCard: ReactNode;
  /** The guarantee, the handyman, videos, insurance and what is included. */
  below: ReactNode;
}) {
  const quote = view.quote!;
  const own = landlord.ownJob === true;
  // Only the card on their plan books a day left to the tenant: the pay sheet always takes their own.
  const letOwn = own && landlord.tenantAtHome === true && landlord.savedCard !== null;
  const queries = useQueryClient();
  const [notNow, setNotNow] = useState(false);
  const [other, setOther] = useState(false);
  const [allDays, setAllDays] = useState(false);
  // With no days given, the tenant picks; with some, the landlord may still leave it to them.
  const [choseTenant, setTenantPicks] = useState(own || landlord.tenantDays.length === 0);
  const tenantPicks = own ? letOwn && choseTenant : choseTenant;
  const [place, setPlace] = useState<Place | null>(null);
  // Their own job only: on a tenant's repair the contact is the tenant, whom the landlord cannot opt in.
  const askConsent = own && !view.payerNamed;
  const [marketingConsent, setMarketingConsent] = useState(false);
  const places = days.flatMap(({ day, slots }) => slots.map((slot) => ({ day, slot })));
  // A day that has gone since it was picked is picked no longer: the days are read again now and then.
  const picked = place && places.some((p) => p.day === place.day && p.slot === place.slot) ? place : null;
  const approve = useMutation({
    mutationFn: () =>
      client.approveSavedCard!({
        versionId: quote.versionId!,
        ...(own && !tenantPicks && picked ? { day: picked.day, slot: picked.slot } : {}),
        ...(tenantPicks ? { tenantPicks: true } : {}),
        ...(askConsent && marketingConsent ? { marketingConsent: true as const } : {}),
      }),
    onSuccess: onChanged,
    onError: (error) => {
      if (error instanceof QuoteFailure && error.code === 'quote_changed') onChanged();
      if (error instanceof QuoteFailure && error.code === 'slot_unavailable') {
        setPlace(null);
        void queries.invalidateQueries({ queryKey: PICKS_QUERY_KEY });
      }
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
  // The pay sheet would start a second charge for a payment already being taken, and a day that has
  // gone wants another day picked, not another way to pay.
  const keepsSheet =
    approve.error instanceof QuoteFailure &&
    ['payment_in_progress', 'slot_unavailable', 'pick_a_day'].includes(approve.error.code);
  const showsSheet = !canApprove || other || (refusal !== null && !lapsed && !keepsSheet);
  // The day picker is sold only on their own job, before anything is paid, and only to a page that prices it.
  const pickerOffer =
    own && !view.checkout && client.price ? offered.find((o) => o.option === 'tenant_liaison') : undefined;
  const pickerOn = pickedOptions.includes('tenant_liaison');
  const who = view.handymanName ? `${view.handymanName} will come` : 'We will send a handyman';
  const cardWords = card?.last4
    ? `${card.brand ?? 'your card'} ending ${card.last4}`
    : 'the card on your plan';

  return (
    <div className="px-4 py-8">
      <div className="w-full max-w-xl mx-auto space-y-4">
        <header className="space-y-1">
          <p className="text-xs font-bold uppercase tracking-[0.2em] text-slate-500">
            {own ? 'Your job' : 'Your tenant’s repair'} at {view.repairHome}
          </p>
          <h1 className="text-2xl font-bold text-slate-900">{view.jobTitle}</h1>
          <p className="text-slate-600">
            {letOwn
              ? 'Approve it and we book the handyman. Your tenant can pick the day: they see no price.'
              : own
                ? 'Pick a day and approve it: we book the handyman.'
                : 'Your tenant reported this. Nothing for them to do or pay: you approve it, we arrange access.'}
          </p>
        </header>

        <YourPhotos media={view.customerMedia} {...(own ? {} : { title: 'From your tenant' })} />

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
            {own ? (
              <p className="text-slate-700">
                {who} on{' '}
                {tenantPicks
                  ? 'a weekday your tenant picks'
                  : picked
                    ? bookingLabel([picked.day], picked.slot)
                    : 'the day you pick'}
                .
              </p>
            ) : (
              <p className="text-slate-700">
                {who} on{' '}
                {tenantPicks
                  ? 'a weekday your tenant picks'
                  : landlord.tenantDays.length
                    ? daysWords(landlord.tenantDays)
                    : 'a day your tenant gives'}
                . Arranging access and a photo report are included.
              </p>
            )}
            {!own && landlord.withinLimit && landlord.limitPence > 0 && (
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
            {canApprove && letOwn && (
              <WhoPicks
                options={[
                  [true, 'My tenant picks', 'They get a link, no price'],
                  [false, 'I pick the day', 'From the days we have free'],
                ]}
                tenantPicks={tenantPicks}
                disabled={() => approve.isPending}
                onPick={setTenantPicks}
              />
            )}
            {canApprove && askConsent && (
              <MarketingBox
                business={view.business.name}
                checked={marketingConsent}
                onChange={setMarketingConsent}
                className="flex items-start gap-2 text-left text-sm text-slate-700"
                inputClassName="mt-1 h-4 w-4 shrink-0"
              />
            )}
            {canApprove && own && !tenantPicks && (
              <fieldset className="space-y-2">
                <legend className="font-bold text-slate-900">Pick a day</legend>
                {places.length ? (
                  <div role="radiogroup" aria-label="Pick a day" className="grid grid-cols-2 gap-2">
                    {(allDays ? places : places.slice(0, FIRST_PLACES)).map(({ day, slot }) => {
                      const on = picked?.day === day && picked.slot === slot;
                      return (
                        <button
                          key={`${day}:${slot}`}
                          type="button"
                          role="radio"
                          aria-checked={on}
                          disabled={approve.isPending}
                          onClick={() => setPlace({ day, slot })}
                          className={`rounded-xl border-2 px-3 py-3 text-left ${
                            on ? 'border-amber-500 bg-amber-50' : 'border-slate-200 bg-white'
                          } disabled:opacity-50`}
                        >
                          <span className="block font-bold text-slate-900">{dayLabel(day)}</span>
                          <span className="block text-sm text-slate-600">{SLOT_LABELS[slot].name}</span>
                        </button>
                      );
                    })}
                  </div>
                ) : (
                  <p className="text-slate-600">
                    No handyman has a day free online just now. Ask us and we will find one.
                  </p>
                )}
                {!allDays && places.length > FIRST_PLACES && (
                  <Button variant="line" onClick={() => setAllDays(true)}>
                    Show more days
                  </Button>
                )}
              </fieldset>
            )}
            {canApprove && !own && (
              <WhoPicks
                options={[
                  [false, 'The days they gave', 'We book the first one'],
                  [true, 'My tenant picks', 'They get a link, no price'],
                ]}
                tenantPicks={tenantPicks}
                disabled={(picks) => approve.isPending || (!picks && landlord.tenantDays.length === 0)}
                onPick={setTenantPicks}
              />
            )}
            {canApprove && (
              <Button
                variant="hy"
                disabled={approve.isPending || lapsed || (own && !tenantPicks && !picked)}
                onClick={() => approve.mutate()}
              >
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
        {!notNow && showsSheet && pickerOffer && (
          <TenantPickerOffer
            offer={pickerOffer}
            on={pickerOn}
            onToggle={() =>
              setPicked(
                pickerOn
                  ? pickedOptions.filter((o) => o !== 'tenant_liaison')
                  : [...pickedOptions, 'tenant_liaison'],
              )
            }
            needsTenant={landlord.tenantAtHome !== true}
            tenant={tenant}
            setTenant={setTenant}
          />
        )}
        {!notNow && showsSheet && payCard}
      </div>
      {below}
    </div>
  );
}
