/**
 * Vitals, in the desk's top bar: last week's main numbers, each against the week before. A press
 * lists both weeks. It reads `deskVitals`, which only the founder and Ben may ask.
 */
import { routeOpenTo, type ApiResponse, type MeView } from '@handy-os/contracts';
import { useEffect, useRef } from 'react';
import { Link, useLocation } from 'wouter';
import { useRoute } from '../api/hooks';
import { percentLabel, plural, poundsLabel, spanDates } from '../lib/format';
import { useMediaQuery } from '../lib/useMediaQuery';

type Week = ApiResponse<'deskVitals'>['week'];
type Turn = 'up' | 'down' | 'level';

const WHOLE_POUNDS = new Intl.NumberFormat('en-GB', {
  style: 'currency',
  currency: 'GBP',
  maximumFractionDigits: 0,
});

const share = (week: Week): number | null => (week.quotesSent ? week.quotesBooked / week.quotesSent : null);
const turn = (now: number | null, before: number | null): Turn | null =>
  now === null || before === null ? null : now > before ? 'up' : now < before ? 'down' : 'level';
const WORDS: Record<Turn, string> = {
  up: 'up on the week before',
  down: 'down on the week before',
  level: 'the same as the week before',
};

function Arrow({ way }: { way: Turn | null }) {
  if (!way) return null;
  return (
    <>
      <svg className="hb-vital-arrow" data-turn={way} viewBox="0 0 10 10" aria-hidden="true">
        {way === 'level' ? (
          <path d="M1.5 5h7" />
        ) : (
          <path d={way === 'up' ? 'M5 1.5 9 8H1z' : 'M5 8.5 1 2h8z'} />
        )}
      </svg>
      <span className="hs-sr">, {WORDS[way]}</span>
    </>
  );
}

/** Only the first number fits a phone's bar, or a narrow window's. */
const FEW = ['(max-width: 899.98px)', '(max-width: 1199.98px)'] as const;

export function DeskVitals({ me }: { me: MeView }) {
  const open = routeOpenTo('deskVitals', me.capabilities);
  const vitals = useRoute('deskVitals', undefined, { enabled: open });
  const phone = useMediaQuery(FEW[0]);
  const tight = useMediaQuery(FEW[1]);
  const [location] = useLocation();
  const menu = useRef<HTMLDetailsElement>(null);
  const shut = () => {
    if (menu.current) menu.current.open = false;
  };
  useEffect(shut, [location]);
  useEffect(() => {
    const outside = (event: PointerEvent) => {
      if (!menu.current?.contains(event.target as Node)) shut();
    };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, []);
  if (!open || !vitals.data) return null;
  const { week, previousWeek } = vitals.data;
  const numbers = [
    {
      value: String(week.enquiries),
      what: week.enquiries === 1 ? 'enquiry' : 'enquiries',
      way: turn(week.enquiries, previousWeek.enquiries),
    },
    {
      value: percentLabel(share(week)),
      what: week.quotesSent ? 'booked' : 'booked, no quotes sent',
      way: turn(share(week), share(previousWeek)),
    },
    {
      value: WHOLE_POUNDS.format(week.paidInPence / 100),
      what: 'paid in',
      way: turn(week.paidInPence, previousWeek.paidInPence),
    },
  ];
  const booked = (one: Week) =>
    one.quotesSent
      ? `${one.quotesBooked} of ${plural(one.quotesSent, 'quote')} sent (${percentLabel(share(one))})`
      : 'No quotes sent';
  return (
    <details
      ref={menu}
      className="hb-vitals"
      aria-label="Vitals"
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || !menu.current?.open) return;
        // The screen behind also listens for Escape: this one only shuts the numbers.
        event.preventDefault();
        shut();
        menu.current.querySelector('summary')?.focus();
      }}
    >
      <summary>
        <span className="hb-vitals-when">Last week</span>
        {(phone || tight ? numbers.slice(0, 1) : numbers).map((one) => (
          <span key={one.what} className="hb-vital">
            <b>{one.value}</b> {one.what}
            <Arrow way={one.way} />
          </span>
        ))}
      </summary>
      <div className="hb-menu hb-vitals-panel">
        <table>
          <caption>Last week against the week before</caption>
          <thead>
            <tr>
              <td />
              <th scope="col">{spanDates(week.from, week.to)}</th>
              <th scope="col">{spanDates(previousWeek.from, previousWeek.to)}</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <th scope="row">Enquiries</th>
              <td>{week.enquiries}</td>
              <td>{previousWeek.enquiries}</td>
            </tr>
            <tr>
              <th scope="row">Quotes booked</th>
              <td>{booked(week)}</td>
              <td>{booked(previousWeek)}</td>
            </tr>
            <tr>
              <th scope="row">Paid in</th>
              <td>{poundsLabel(week.paidInPence)}</td>
              <td>{poundsLabel(previousWeek.paidInPence)}</td>
            </tr>
          </tbody>
        </table>
        {routeOpenTo('founderView', me.capabilities) && <Link href="/founder">Open your week</Link>}
      </div>
    </details>
  );
}
