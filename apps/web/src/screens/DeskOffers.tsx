/**
 * The Offers page (HAO-723): the seasonal offers on a month calendar, each with the days it is live,
 * and the founder's and Ben's three actions: add an offer, change one, end one now. An offer switches
 * on and off by itself by its dates; the website, the quote and the desk all read the same setting.
 * The API refuses what the page offers wrongly (`offers.manage`, overlaps, a started offer's dates);
 * the page words each refusal.
 */
import type {
  DeskOffersView,
  OfferRowView,
  OfferSaveRequest,
  OfferStatus,
  ReminderRowView,
} from '@handy-os/contracts';
import { Button, Chip } from '@handy-os/ui';
import { useState } from 'react';
import { refusalOf, usePost, useRoute } from '../api/hooks';
import { Muted, PageTitle, Section } from '../ui/chrome';
import { Empty, Failed, Loading } from '../ui/states';
import './offers.css';

const changes = ['deskOffers'] as const;

const REFUSAL_WORDS: Record<string, string> = {
  overlap:
    'It overlaps another offer: only one offer can be on at a time. Move its days or end the other one.',
  ends_before_start: 'The last day comes before the first day.',
  past_start: 'The first day has already gone: pick today or a later day.',
  terms_fixed:
    'This offer has started, so its days and gift are a promise to customers and cannot change. Its words and snow can.',
  finished: 'That offer is over, so it cannot change.',
  not_found: 'That offer is no longer there: reload the page.',
  too_many: 'There are too many offers on the list.',
  invalid: 'Something in the form is not right.',
  forbidden: 'Only the founder and Ben can change offers.',
};
const refusalWords = (code: string | null) => REFUSAL_WORDS[code ?? ''] ?? 'That did not go through.';

const STATUS_WORDS: Record<OfferStatus, string> = {
  upcoming: 'Starts later',
  live: 'Live now',
  finished: 'Finished',
  ended_early: 'Ended early',
};
const STATUS_TONE: Record<OfferStatus, 'a' | 'g' | 'r' | 's' | 'd'> = {
  upcoming: 's',
  live: 'g',
  finished: 'd',
  ended_early: 'r',
};

const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];
const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

const pad = (n: number) => String(n).padStart(2, '0');
const dayOf = (year: number, month: number, date: number) => `${year}-${pad(month + 1)}-${pad(date)}`;
const prettyDay = (day: string) => {
  const [y, m, d] = day.split('-').map(Number);
  return `${d} ${MONTHS[m! - 1]} ${y}`;
};
const pounds = (pence: number) => `£${pence % 100 ? (pence / 100).toFixed(2) : pence / 100}`;

/** The offer whose days include this one, if any: offers never overlap, so there is at most one. */
const offerOn = (offers: readonly OfferRowView[], day: string) =>
  offers.find((o) => day >= o.startDay && day <= o.lastDay) ?? null;

function Calendar({ view }: { view: DeskOffersView }) {
  const [year0, month0] = view.today.split('-').map(Number);
  const [shown, setShown] = useState({ year: year0!, month: month0! - 1 });
  const first = new Date(Date.UTC(shown.year, shown.month, 1));
  const lead = (first.getUTCDay() + 6) % 7;
  const length = new Date(Date.UTC(shown.year, shown.month + 1, 0)).getUTCDate();
  const cells = Array.from({ length: Math.ceil((lead + length) / 7) * 7 }, (_, i) => {
    const d = new Date(Date.UTC(shown.year, shown.month, 1 - lead + i));
    return {
      day: dayOf(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()),
      date: d.getUTCDate(),
      inMonth: d.getUTCMonth() === shown.month,
    };
  });
  const step = (by: number) =>
    setShown(({ year, month }) => {
      const d = new Date(Date.UTC(year, month + by, 1));
      return { year: d.getUTCFullYear(), month: d.getUTCMonth() };
    });
  return (
    <div className="hs-stack">
      <div className="hs-row">
        <Button size="sm" variant="ghost" block={false} onClick={() => step(-1)} aria-label="Earlier month">
          ‹
        </Button>
        <strong role="heading" aria-level={3}>
          {MONTHS[shown.month]} {shown.year}
        </strong>
        <Button size="sm" variant="ghost" block={false} onClick={() => step(1)} aria-label="Later month">
          ›
        </Button>
      </div>
      <div className="hs-offers-cal" role="grid" aria-label={`${MONTHS[shown.month]} ${shown.year}`}>
        {WEEKDAYS.map((name) => (
          <div key={name} role="columnheader">
            {name}
          </div>
        ))}
        {cells.map(({ day, date, inMonth }) => {
          const offer = offerOn(view.offers, day);
          return (
            <div
              key={day}
              role="gridcell"
              aria-label={`${prettyDay(day)}${offer ? `, ${offer.name}` : ''}`}
              data-outside={!inMonth}
              data-today={day === view.today}
              data-offer={offer?.key}
              data-status={offer?.status}
              aria-current={day === view.today ? 'date' : undefined}
            >
              {date}
              {offer ? <small>{offer.name}</small> : null}
            </div>
          );
        })}
      </div>
    </div>
  );
}

const blank = (today: string): OfferSaveRequest => ({
  key: null,
  name: '',
  pageWords: '',
  whatsappWords: '',
  startDay: today,
  endDay: today,
  snow: false,
  gift: {
    minQuotePence: 10_000,
    firstTimeOnly: false,
    excludeQuotedCategories: true,
    maxMinutes: 45,
    handymanPayBps: 10_000,
  },
});

const draftOf = (offer: OfferRowView): OfferSaveRequest => ({
  key: offer.key,
  name: offer.name,
  pageWords: offer.pageWords,
  whatsappWords: offer.whatsappWords,
  startDay: offer.startDay,
  endDay: offer.endDay,
  snow: offer.snow,
  gift: offer.gift,
});

function OfferForm({
  initial,
  termsFixed,
  onDone,
}: {
  initial: OfferSaveRequest;
  termsFixed: boolean;
  onDone: () => void;
}) {
  const save = usePost('deskOfferSave', {}, changes);
  const [draft, setDraft] = useState(initial);
  const [refused, setRefused] = useState<string | null>(null);
  const adding = initial.key === null;
  const set = <K extends keyof OfferSaveRequest>(key: K, value: OfferSaveRequest[K]) =>
    setDraft((d) => ({ ...d, [key]: value }));
  const setGift = <K extends keyof OfferSaveRequest['gift']>(key: K, value: OfferSaveRequest['gift'][K]) =>
    setDraft((d) => ({ ...d, gift: { ...d.gift, [key]: value } }));
  const complete =
    draft.name.trim() !== '' &&
    draft.pageWords.trim() !== '' &&
    draft.whatsappWords.trim().length >= 8 &&
    draft.startDay !== '' &&
    draft.endDay !== '';
  return (
    <form
      className="hs-card hs-stack"
      aria-label={adding ? 'Add an offer' : `Change ${initial.name}`}
      onSubmit={(event) => {
        event.preventDefault();
        setRefused(null);
        save.mutate(draft, {
          onSuccess: onDone,
          onError: (error) => setRefused(refusalOf(error) ?? 'failed'),
        });
      }}
    >
      <label className="hs-stack">
        Name, as Ben’s thread label and the quote call it
        <input
          className="hs-field"
          value={draft.name}
          maxLength={60}
          onChange={(e) => set('name', e.target.value)}
        />
      </label>
      <label className="hs-stack">
        The offer in one line, as the website says it
        <textarea
          className="hs-field"
          rows={2}
          maxLength={200}
          value={draft.pageWords}
          onChange={(e) => set('pageWords', e.target.value)}
        />
      </label>
      <label className="hs-stack">
        First words of the WhatsApp message its button sends
        <input
          className="hs-field"
          value={draft.whatsappWords}
          maxLength={200}
          onChange={(e) => set('whatsappWords', e.target.value)}
        />
      </label>
      {termsFixed ? (
        <Muted>
          This offer has started, so its days and gift are fixed: {prettyDay(draft.startDay)} to{' '}
          {prettyDay(draft.endDay)}. End it now to stop it early.
        </Muted>
      ) : null}
      <div className="hs-row">
        <label className="hs-stack">
          First day
          <input
            className="hs-field"
            type="date"
            value={draft.startDay}
            disabled={termsFixed}
            onChange={(e) => set('startDay', e.target.value)}
          />
        </label>
        <label className="hs-stack">
          Last day (closes at the end of it, UK time)
          <input
            className="hs-field"
            type="date"
            value={draft.endDay}
            disabled={termsFixed}
            onChange={(e) => set('endDay', e.target.value)}
          />
        </label>
      </div>
      <div className="hs-row">
        <label className="hs-stack">
          Smallest job that earns the gift (£)
          <input
            className="hs-field"
            type="number"
            min={0}
            step={1}
            value={draft.gift.minQuotePence / 100}
            disabled={termsFixed}
            onChange={(e) => setGift('minQuotePence', Math.round(Number(e.target.value) * 100))}
          />
        </label>
        <label className="hs-stack">
          Gift job, up to (minutes)
          <input
            className="hs-field"
            type="number"
            min={1}
            max={480}
            value={draft.gift.maxMinutes}
            disabled={termsFixed}
            onChange={(e) => setGift('maxMinutes', Number(e.target.value))}
          />
        </label>
        <label className="hs-stack">
          Handyman is paid (% of his normal rate)
          <input
            className="hs-field"
            type="number"
            min={0}
            max={100}
            value={draft.gift.handymanPayBps / 100}
            disabled={termsFixed}
            onChange={(e) => setGift('handymanPayBps', Math.round(Number(e.target.value) * 100))}
          />
        </label>
      </div>
      <label className="hs-row">
        <input
          type="checkbox"
          checked={draft.gift.firstTimeOnly}
          disabled={termsFixed}
          onChange={(e) => setGift('firstTimeOnly', e.target.checked)}
        />
        First-time customers only
      </label>
      <label className="hs-row">
        <input
          type="checkbox"
          checked={draft.gift.excludeQuotedCategories}
          disabled={termsFixed}
          onChange={(e) => setGift('excludeQuotedCategories', e.target.checked)}
        />
        Leave out jobs that are themselves quoted by category
      </label>
      <label className="hs-row">
        <input type="checkbox" checked={draft.snow} onChange={(e) => set('snow', e.target.checked)} />
        Snow falls on the website while it is live
      </label>
      <div className="hs-row">
        <Button size="sm" block={false} type="submit" disabled={save.isPending || !complete}>
          {adding ? 'Add offer' : 'Save changes'}
        </Button>
        <Button size="sm" variant="ghost" block={false} type="button" onClick={onDone}>
          Cancel
        </Button>
      </div>
      {refused ? <p role="alert">{refusalWords(refused)}</p> : null}
    </form>
  );
}

function OfferCard({ offer }: { offer: OfferRowView }) {
  const end = usePost('deskOfferEnd', { key: offer.key }, changes);
  const [editing, setEditing] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  const over = offer.status === 'finished' || offer.status === 'ended_early';
  return (
    <li className="hs-card hs-stack" aria-label={offer.name}>
      <p>
        <strong>{offer.name}</strong>{' '}
        <Chip tone={STATUS_TONE[offer.status]}>{STATUS_WORDS[offer.status]}</Chip>
        {offer.snow ? <Chip tone="s">Snow</Chip> : null}
      </p>
      <p>{offer.pageWords}</p>
      <Muted>
        {prettyDay(offer.startDay)} to {prettyDay(offer.endDay)}
        {offer.status === 'ended_early' ? `, ended early on ${prettyDay(offer.lastDay)}` : ''} · gift of up to{' '}
        {offer.gift.maxMinutes} minutes on a job of {pounds(offer.gift.minQuotePence)} or more
      </Muted>
      {editing ? (
        <OfferForm initial={draftOf(offer)} termsFixed={offer.termsFixed} onDone={() => setEditing(false)} />
      ) : confirming ? (
        <div className="hs-stack">
          <p>
            End {offer.name} now? The website, the desk and new quotes stop offering it at once. Quotes
            already sent keep the gift until {prettyDay(offer.endDay)}. Advertising rules expect a closing
            date to hold, so end an offer early only when you have to.
          </p>
          <div className="hs-row">
            <Button
              size="sm"
              variant="dark"
              block={false}
              disabled={end.isPending}
              onClick={() =>
                end.mutate(
                  {},
                  {
                    onSuccess: () => setConfirming(false),
                    onError: (error) => setRefused(refusalOf(error) ?? 'failed'),
                  },
                )
              }
            >
              End it now
            </Button>
            <Button size="sm" variant="ghost" block={false} onClick={() => setConfirming(false)}>
              Keep it
            </Button>
          </div>
        </div>
      ) : over ? null : (
        <div className="hs-row">
          <Button size="sm" block={false} onClick={() => setEditing(true)}>
            Change
          </Button>
          {offer.status === 'live' ? (
            <Button size="sm" variant="ghost" block={false} onClick={() => setConfirming(true)}>
              End now
            </Button>
          ) : null}
        </div>
      )}
      {refused ? <p role="alert">{refusalWords(refused)}</p> : null}
    </li>
  );
}

const REMINDER_WORDS: Record<ReminderRowView['status'], string> = {
  draft: 'Draft: sends to no one',
  approved: 'Approved',
  paused: 'Paused',
};

/**
 * A seasonal maintenance reminder: drafted here, sent only after the founder's yes, and only to
 * Your homes account holders who agreed to offers. Pausing stops the next send.
 */
function ReminderCard({ reminder, canDecide }: { reminder: ReminderRowView; canDecide: boolean }) {
  const decide = usePost('deskReminderDecide', { key: reminder.key }, ['deskReminders']);
  const [refused, setRefused] = useState<string | null>(null);
  const approved = reminder.status === 'approved';
  return (
    <li className="hs-card hs-stack" aria-label={reminder.name}>
      <p>
        <strong>{reminder.name}</strong>{' '}
        <Chip tone={approved ? 'g' : 's'}>{REMINDER_WORDS[reminder.status]}</Chip>
      </p>
      <p>{reminder.words}</p>
      <Muted>Goes out in {MONTHS[reminder.month - 1]}, once a year to each person.</Muted>
      {canDecide ? (
        <div className="hs-row">
          <Button
            size="sm"
            block={false}
            variant={approved ? 'ghost' : undefined}
            disabled={decide.isPending}
            onClick={() =>
              decide.mutate(
                { decision: approved ? 'pause' : 'approve' },
                { onError: (error) => setRefused(refusalOf(error) ?? 'failed') },
              )
            }
          >
            {approved ? 'Pause' : 'Approve'}
          </Button>
        </div>
      ) : (
        <Muted>Only the founder approves or pauses a reminder.</Muted>
      )}
      {refused ? <p role="alert">That did not go through. Reload the page and try again.</p> : null}
    </li>
  );
}

function Reminders() {
  const reminders = useRoute('deskReminders');
  const me = useRoute('me');
  const canDecide = me.data?.capabilities.includes('business.manage') ?? false;
  if (reminders.isPending) return <Loading label="Loading the reminders" />;
  if (reminders.isError) return <Failed what="the reminders" onRetry={() => void reminders.refetch()} />;
  return (
    <div className="hs-stack">
      {!reminders.data.templateConfigured && (
        <p role="status">
          The WhatsApp message these go out on is not set up yet, so an approved reminder sends to no one
          until it is.
        </p>
      )}
      <ul className="hs-stack">
        {reminders.data.reminders.map((reminder) => (
          <ReminderCard key={reminder.key} reminder={reminder} canDecide={canDecide} />
        ))}
      </ul>
    </div>
  );
}

export function DeskOffers() {
  const offers = useRoute('deskOffers');
  const [adding, setAdding] = useState(false);
  if (offers.isPending) return <Loading label="Loading the offers" />;
  if (offers.isError) return <Failed what="the offers" onRetry={() => void offers.refetch()} />;
  const view = offers.data;
  return (
    <div className="hs-stack hs-span">
      <PageTitle
        level={2}
        title="Offers"
        about="Seasonal offers switch on and off by their dates. The website, the quote and the desk all follow what is live here."
      />
      <Section title="Calendar">
        <Calendar view={view} />
      </Section>
      <Section title="Offers" count={view.offers.length}>
        {view.offers.length ? (
          <ul className="hs-stack">
            {view.offers.map((offer) => (
              <OfferCard key={offer.key} offer={offer} />
            ))}
          </ul>
        ) : (
          <Empty title="No offers yet" />
        )}
      </Section>
      <Section title="Seasonal reminders">
        <Reminders />
      </Section>
      <Section title="Add an offer">
        {adding ? (
          <OfferForm initial={blank(view.today)} termsFixed={false} onDone={() => setAdding(false)} />
        ) : (
          <Button size="sm" block={false} onClick={() => setAdding(true)}>
            Add an offer
          </Button>
        )}
      </Section>
    </div>
  );
}
