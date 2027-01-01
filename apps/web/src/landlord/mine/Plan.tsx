/** A landlord's plan: joining, the saved card, which homes are on it, the two limits and leaving. */
import {
  LANDLORD_AGREEMENT,
  LANDLORD_LIMIT_MAX_PENCE,
  LANDLORD_PLAN,
  type MyPlan,
} from '@handy-os/contracts';
import { Button, Card, Chip } from '@handy-os/ui';
import { useState } from 'react';
import { LIVE_REFRESH_MS, refusalOf, usePost, useRoute } from '../../api/hooks';
import { pounds } from '../../quote/format';
import { Failed, Loading } from '../../ui/states';
import { dateWords } from '../../visits/words';
import { Address } from './Address';

const REFUSED: Readonly<Record<string, string>> = {
  joining_closed: 'Joining is not open yet.',
  managers_only: 'The plan without visits is for property managers.',
  agreement_changed: 'The terms have changed since you opened this page. Reload it and read them again.',
  cards_unavailable: 'Cards cannot be saved just now. Try again later.',
};
const saidOf = (error: unknown): string =>
  REFUSED[refusalOf(error) ?? ''] ?? 'That was not saved. Check your connection and try again.';

const homesWords = (count: number) => `${count} ${count === 1 ? 'home' : 'homes'}`;

const priceWords = (home: MyPlan['homes'][number]) =>
  `${pounds(home.monthlyPence)} a month${home.letRooms ? ` for ${home.letRooms} let rooms` : ''}`;

/** The way to the payment provider's page, where the card is saved and anything owed is paid. */
function useCardPage() {
  const card = usePost('myPlanCard', {}, []);
  return {
    pending: card.isPending,
    error: card.error,
    go: () => card.mutate({}, { onSuccess: ({ url }) => window.location.assign(url) }),
  };
}

function Agreement() {
  return (
    <details>
      <summary>Read the terms</summary>
      <div className="hs-stack">
        {LANDLORD_AGREEMENT.sections.map((section) => (
          <section key={section.title} className="hs-mine-terms">
            <h3>{section.title}</h3>
            {section.points && (
              <ul>
                {section.points.map((point) => (
                  <li key={point}>{point}</li>
                ))}
              </ul>
            )}
            {section.paragraphs.map((paragraph) => (
              <p key={paragraph}>{paragraph}</p>
            ))}
          </section>
        ))}
      </div>
    </details>
  );
}

function Offer({ plan }: { plan: MyPlan }) {
  return (
    <Card className="hs-stack">
      <h2>{pounds(plan.monthlyFeePence)} a month for each home</h2>
      <ul className="hs-mine-points">
        {LANDLORD_AGREEMENT.sections
          .find((section) => section.points)!
          .points!.map((point) => (
            <li key={point}>{point}</li>
          ))}
      </ul>
      <p className="hs-mine-sub">
        VAT included, for at least {LANDLORD_PLAN.minimumMonths} months. A house let room by room pays{' '}
        {pounds(LANDLORD_PLAN.roomFeePence)} more a month for each let room after the first, and a home keeps
        the price it joined at. Repairs each have their own price. We do no gas work.
      </p>
    </Card>
  );
}

function Join({ plan }: { plan: MyPlan }) {
  const join = usePost('myPlanJoin', {}, ['myPlan']);
  const [left, setLeft] = useState<ReadonlySet<string>>(new Set());
  const [agreed, setAgreed] = useState(false);
  const [noVisits, setNoVisits] = useState(false);
  const [said, setSaid] = useState<string | null>(null);
  const chosen = plan.homes.filter((home) => !left.has(home.propertyId));
  const cheaper = plan.monthlyFeePence - (plan.noVisitsFeePence ?? plan.monthlyFeePence);
  const priceOf = (home: { monthlyPence: number }) => home.monthlyPence - (noVisits ? cheaper : 0);
  const freeHomes = chosen.filter((home) => !home.freeMonthUsed).slice(0, plan.foundingHomesLeft);
  const free = freeHomes.length;
  const today =
    chosen.reduce((sum, home) => sum + priceOf(home), 0) -
    freeHomes.reduce((sum, home) => sum + priceOf(home), 0);
  if (!plan.open) return <p role="status">Joining is not open yet. We will tell you when you can join.</p>;
  if (!plan.homes.length) return <p role="status">Add a home under Homes, then you can join.</p>;
  return (
    <Card className="hs-stack">
      <form
        className="hs-stack"
        noValidate
        aria-label="Join the plan"
        onSubmit={(event) => {
          event.preventDefault();
          if (join.isPending) return;
          if (!chosen.length) return setSaid('Choose at least one home.');
          if (!agreed) return setSaid('Tick the box to agree to the terms.');
          setSaid(null);
          join.mutate(
            {
              agreementVersion: plan.agreementVersion,
              propertyIds: chosen.map((home) => home.propertyId),
              ...(noVisits ? { visits: false } : {}),
            },
            {
              onSuccess: ({ url }) => window.location.assign(url),
              onError: (error) => setSaid(saidOf(error)),
            },
          );
        }}
      >
        <fieldset className="hs-mine-choices">
          <legend>Homes to put on the plan</legend>
          {plan.homes.map((home) => (
            <label key={home.propertyId} className="hs-mine-choice">
              <input
                type="checkbox"
                checked={!left.has(home.propertyId)}
                onChange={(event) =>
                  setLeft((held) => {
                    const next = new Set(held);
                    if (event.target.checked) next.delete(home.propertyId);
                    else next.add(home.propertyId);
                    return next;
                  })
                }
              />
              <span className="hs-mine-rowtext">
                <span>
                  <Address address={home.address} />
                </span>
                <span className="hs-mine-sub">{priceWords({ ...home, monthlyPence: priceOf(home) })}</span>
              </span>
            </label>
          ))}
        </fieldset>
        {plan.noVisitsFeePence !== null && (
          <fieldset className="hs-mine-choices">
            <legend>For property managers</legend>
            <label className="hs-mine-choice">
              <input type="radio" name="visits" checked={!noVisits} onChange={() => setNoVisits(false)} />
              <span>The plan with two planned visits a year, {pounds(plan.monthlyFeePence)} a home</span>
            </label>
            <label className="hs-mine-choice">
              <input type="radio" name="visits" checked={noVisits} onChange={() => setNoVisits(true)} />
              <span>
                The manager plan without visits, {pounds(plan.noVisitsFeePence)} a home. No visits are booked
                for its homes.
              </span>
            </label>
          </fieldset>
        )}
        <Agreement />
        <label className="hs-mine-choice">
          <input type="checkbox" checked={agreed} onChange={(event) => setAgreed(event.target.checked)} />
          <span>I agree to these terms</span>
        </label>
        {free > 0 && (
          <p>
            {free === 1 ? 'One home has' : `${free} homes have`} their first month free, taken a month from
            now; {free === 1 ? 'its' : 'their'} first visit is booked once that month is paid.
          </p>
        )}
        <p className="hs-cday">{pounds(today)} today, then each month</p>
        <Button variant="hy" type="submit" busy={join.isPending}>
          Save my card and pay
        </Button>
        {said && <p role="status">{said}</p>}
      </form>
    </Card>
  );
}

function Joining({ plan }: { plan: MyPlan }) {
  const card = useCardPage();
  const cancel = usePost('myPlanLeave', {}, ['myPlan']);
  return (
    <Card className="hs-stack">
      <h2>Your plan has not started</h2>
      <p>
        {homesWords(plan.homes.filter((home) => home.onPlan).length)}. Your plan starts once your card is
        saved and any first payment has arrived.
      </p>
      <Button variant="hy" busy={card.pending} onClick={card.go}>
        Save my card
      </Button>
      <Button variant="line" busy={cancel.isPending} onClick={() => cancel.mutate({ leave: true })}>
        Do not join
      </Button>
      {(card.error || cancel.error) && <p role="status">{saidOf(card.error ?? cancel.error)}</p>}
    </Card>
  );
}

function Owed({ plan }: { plan: MyPlan }) {
  const card = useCardPage();
  const owed = plan.owed!;
  return (
    <Card className="hs-stack">
      <p className="hs-mine-due">{pounds(owed.pence)} has not gone through</p>
      <p>
        {owed.state === 'retrying' && owed.nextTryOn
          ? `We try your card again on ${dateWords(owed.nextTryOn)}.`
          : 'Your card was tried three times. Someone at Handy will be in touch.'}
        {plan.status === 'active' && ' Until it is paid we ask you before booking any repair.'}
      </p>
      {owed.later && (
        <p>
          {owed.later.months === 1 ? 'The month after it' : `The ${owed.later.months} months after it`} (
          {pounds(owed.later.pence)}) will be taken from your card once it is paid.
        </p>
      )}
      <Button variant="hy" busy={card.pending} onClick={card.go}>
        Pay with another card
      </Button>
      {card.error && <p role="status">{saidOf(card.error)}</p>}
    </Card>
  );
}

function Money({ plan }: { plan: MyPlan }) {
  const card = useCardPage();
  return (
    <Card className="hs-stack">
      <p>
        <Chip tone="g">On the plan</Chip>
      </p>
      <h2>
        {plan.nextCharge
          ? `${pounds(plan.nextCharge.pence)} on ${dateWords(plan.nextCharge.on)}`
          : 'Nothing more will be taken'}
      </h2>
      {plan.card && (
        <p className="hs-mine-sub">
          Card: {plan.card.brand} ending {plan.card.last4}
        </p>
      )}
      <Button variant="line" busy={card.pending} onClick={card.go}>
        Change card
      </Button>
      {card.error && <p role="status">{saidOf(card.error)}</p>}
    </Card>
  );
}

function PlanHomes({ plan }: { plan: MyPlan }) {
  const change = usePost('myPlanHome', {}, ['myPlan', 'myLandlord']);
  const pressed = (change.variables as { propertyId?: string } | undefined)?.propertyId;
  return (
    <Card className="hs-stack">
      <h2>Your homes on the plan</h2>
      <ul aria-label="Homes on the plan">
        {plan.homes.map((home) => (
          <li key={home.propertyId} className="hs-mine-row">
            <span>
              <span>
                <Address address={home.address} />
              </span>
              <span className="hs-mine-sub">
                {home.onPlan ? `On the plan, ${priceWords(home)}` : 'Not on the plan'}
              </span>
            </span>
            <Button
              variant="line"
              block={false}
              aria-label={`${home.onPlan ? 'Take off' : 'Add'} ${home.address}`}
              busy={change.isPending && pressed === home.propertyId}
              onClick={() => change.mutate({ propertyId: home.propertyId, onPlan: !home.onPlan })}
            >
              {home.onPlan ? 'Take off' : 'Add'}
            </Button>
          </li>
        ))}
      </ul>
      <p className="hs-mine-sub">
        A change counts from your next payment date. Take a home off if you have sold it or stopped letting
        it.
      </p>
      {change.error && <p role="status">{saidOf(change.error)}</p>}
    </Card>
  );
}

const MAX_POUNDS = LANDLORD_LIMIT_MAX_PENCE / 100;

function Limits({ plan }: { plan: MyPlan }) {
  const save = usePost('myPlanLimits', {}, ['myPlan']);
  const [spending, setSpending] = useState(String(plan.spendingLimitPence / 100));
  const [emergency, setEmergency] = useState(String(plan.emergencyLimitPence / 100));
  const [said, setSaid] = useState<string | null>(null);
  const penceOf = (text: string) =>
    /^\d+$/.test(text.trim()) && Number(text) <= MAX_POUNDS ? Number(text) * 100 : null;
  const field = (label: string, value: string, set: (next: string) => void) => (
    <label className="hs-stack">
      {label}
      <span className="hs-mine-pound">
        <span aria-hidden="true">£</span>
        <input
          className="hs-field"
          inputMode="numeric"
          value={value}
          onChange={(event) => set(event.target.value)}
        />
      </span>
    </label>
  );
  return (
    <Card className="hs-stack">
      <h2>Booking without asking you</h2>
      <form
        className="hs-stack"
        noValidate
        aria-label="Your limits"
        onSubmit={(event) => {
          event.preventDefault();
          if (save.isPending) return;
          const spendingLimitPence = penceOf(spending);
          const emergencyLimitPence = penceOf(emergency);
          if (spendingLimitPence === null || emergencyLimitPence === null)
            return setSaid(`Give each limit in whole pounds, from 0 to ${MAX_POUNDS}.`);
          setSaid(null);
          save.mutate(
            { spendingLimitPence, emergencyLimitPence },
            { onSuccess: () => setSaid('Limits saved.'), onError: (error) => setSaid(saidOf(error)) },
          );
        }}
      >
        {field('Spending limit for a repair, in pounds', spending, setSpending)}
        {field('Emergency limit, in pounds', emergency, setEmergency)}
        <p className="hs-mine-sub">
          At or under a limit we book the repair, take the deposit from your card and tell you straight away.
          Set 0 and we always ask.
        </p>
        <Button variant="navy" type="submit" busy={save.isPending}>
          Save limits
        </Button>
        {said && <p role="status">{said}</p>}
      </form>
    </Card>
  );
}

function Leaving({ plan }: { plan: MyPlan }) {
  const leave = usePost('myPlanLeave', {}, ['myPlan', 'myLandlord']);
  const [asking, setAsking] = useState(false);
  const said = leave.error ? <p role="status">{saidOf(leave.error)}</p> : null;
  if (plan.endsOn)
    return (
      <Card className="hs-stack">
        <h2>Your plan ends on {dateWords(plan.endsOn)}</h2>
        <Button variant="line" busy={leave.isPending} onClick={() => leave.mutate({ leave: false })}>
          Stay on the plan
        </Button>
        {said}
      </Card>
    );
  const would = plan.leaving;
  if (!would) return null;
  if (!asking)
    return (
      <Button variant="line" onClick={() => setAsking(true)}>
        Leave the plan
      </Button>
    );
  return (
    <Card className="hs-stack">
      <h2>Leave the plan?</h2>
      <p>
        {would.refundPence
          ? `Your plan ends today and we pay back ${pounds(would.refundPence)}.`
          : `Your plan ends on ${dateWords(would.endsOn)}. You pay each month until then.`}
      </p>
      <Button
        variant="navy"
        busy={leave.isPending}
        onClick={() => leave.mutate({ leave: true }, { onSuccess: () => setAsking(false) })}
      >
        Yes, leave
      </Button>
      <Button variant="line" disabled={leave.isPending} onClick={() => setAsking(false)}>
        Keep my plan
      </Button>
      {said}
    </Card>
  );
}

function Payments({ plan }: { plan: MyPlan }) {
  if (!plan.payments.length) return null;
  return (
    <Card className="hs-stack">
      <h2>Your payments</h2>
      <ul aria-label="Payments">
        {plan.payments.map((payment, index) => (
          <li key={index} className="hs-mine-row">
            <span>
              {dateWords(payment.on)}
              <span className="hs-mine-sub">{homesWords(payment.homes)}</span>
            </span>
            <span>
              {pounds(payment.pence)}
              {payment.status === 'refunded' && ' paid back'}
            </span>
          </li>
        ))}
      </ul>
    </Card>
  );
}

export function Plan() {
  const read = useRoute('myPlan', undefined, { refetchInterval: LIVE_REFRESH_MS });
  const plan = read.data;
  if (read.isPending) return <Loading label="Opening your plan" />;
  if (!plan) return <Failed what="your plan" onRetry={() => void read.refetch()} />;
  if (plan.status === 'joining') return <Joining plan={plan} />;
  if (plan.status === 'active')
    return (
      <>
        {plan.owed && <Owed plan={plan} />}
        <Money plan={plan} />
        <PlanHomes plan={plan} />
        <Limits plan={plan} />
        <Payments plan={plan} />
        <Agreement />
        <Leaving plan={plan} />
      </>
    );
  return (
    <>
      {plan.status === 'ended' && <p role="status">Your plan has ended.</p>}
      {plan.owed && <Owed plan={plan} />}
      <Offer plan={plan} />
      <Join plan={plan} />
      <Payments plan={plan} />
    </>
  );
}
