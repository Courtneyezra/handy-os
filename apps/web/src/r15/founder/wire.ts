/**
 * Maps the screen contract's founder view to the props of the founder screens (HAO-1755, part
 * wire-founder). Every function checks the view against the trusted projection first, so the role
 * and readable-subject refusals of the contract hold here. The screens' words that no fact carries,
 * such as what a power does while it is off, are kept in this file. Nothing here reads data or writes
 * a setting.
 */
import {
  checkScreenView,
  type ScreenSubject,
  type ScreenView,
  type TrustedProjection,
} from '@handy-os/contracts';
import type {
  BandWords,
  ControlsScreenProps,
  LimitPreview,
  MoneyPower,
  PowerId,
  SuggestionRow,
  UntouchedShare,
  WeekFigure,
  WeekScreenProps,
} from './types';

export class FounderViewRefused extends Error {
  constructor(readonly issues: readonly { code: string; at: string; message: string }[]) {
    super(`the founder view was refused: ${issues.map((i) => `${i.code} at ${i.at}`).join(', ')}`);
  }
}

type Founder = NonNullable<ScreenSubject['facts']['founder']>;

interface Read {
  view: ScreenView;
  money: ScreenSubject;
  facts: Founder;
}

function read(input: unknown, projection: TrustedProjection): Read {
  const checked = checkScreenView(input, projection);
  if (!checked.ok) throw new FounderViewRefused(checked.issues);
  const view = checked.view;
  const money = view.subjects.find((s) => s.kind === 'founder_money');
  if (view.surface !== 'founder' || !money?.facts.founder)
    throw new FounderViewRefused([{ code: 'bad_shape', at: 'surface', message: 'not a founder view' }]);
  return { view, money, facts: money.facts.founder };
}

const pounds = (pence: number) => `£${pence % 100 === 0 ? pence / 100 : (pence / 100).toFixed(2)}`;

const DATE = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'long',
  year: 'numeric',
  timeZone: 'Europe/London',
});

const FOUNDER = 'You (founder)';
const NEEDS_LIMIT = 'A limit and a review date';
const NEEDS_CLOSURE = 'A saved limit and a review date';

interface PowerCopy {
  id: PowerId;
  name: string;
  subjects: string;
  offWord: string;
  nextWhenOff: string;
}

const POWERS: readonly PowerCopy[] = [
  {
    id: 'quote-discount',
    name: 'Quote discount',
    subjects: 'Cap per quote, never under the contribution floor',
    offWord: 'Handy only suggests',
    nextWhenOff: 'Give it a cap per quote',
  },
  {
    id: 'goodwill',
    name: 'Goodwill',
    subjects: 'Cap per incident and per month, counted once across calls, chat and the desk',
    offWord: 'Handy only suggests',
    nextWhenOff: 'Give it a cap per incident and per month',
  },
  {
    id: 'refund',
    name: 'Refund',
    subjects: 'Limit per refund; disputes and bigger amounts go to Ben',
    offWord: 'Ben decides',
    nextWhenOff: 'Give it a limit per refund',
  },
  {
    id: 'return-visit',
    name: 'Return visit',
    subjects: 'Labour, travel and parts beyond the guarantee',
    offWord: 'Guarantee only',
    nextWhenOff: 'Give it a limit beyond the guarantee',
  },
];

/** The limit a power reads once on, or undefined while its fact is absent. */
function limitOf(id: PowerId, f: Founder): string | undefined {
  switch (id) {
    case 'quote-discount':
      return f.quote_discount_cap_pence === undefined
        ? undefined
        : `${pounds(f.quote_discount_cap_pence)} per quote`;
    case 'goodwill':
      return f.goodwill_pence === undefined
        ? undefined
        : `${pounds(f.goodwill_pence)} per incident, ${pounds(f.goodwill_month_pence ?? 0)} a month`;
    case 'refund':
      return f.refund_limit_pence === undefined ? undefined : `${pounds(f.refund_limit_pence)} per refund`;
    case 'return-visit':
      return f.return_visit_limit_pence === undefined
        ? undefined
        : `${pounds(f.return_visit_limit_pence)} beyond the guarantee`;
  }
}

const ROLE_WORDS = { owner: FOUNDER } as const;

function powersOf({ view, money, facts }: Read): MoneyPower[] {
  const obligation = view.obligations.find((o) => o.subjects.some((s) => s.id === money.id));
  const accountable = ROLE_WORDS[obligation?.accountableRole as keyof typeof ROLE_WORDS] ?? FOUNDER;
  return POWERS.map((power) => {
    const limit = limitOf(power.id, facts);
    if (limit === undefined)
      return {
        id: power.id,
        name: power.name,
        subjects: power.subjects,
        state: 'off',
        offWord: power.offWord,
        accountable,
        dueAt: NEEDS_LIMIT,
        nextAction: power.nextWhenOff,
        closureEvidence: NEEDS_CLOSURE,
      };
    return {
      id: power.id,
      name: power.name,
      subjects: power.subjects,
      state: 'on',
      offWord: power.offWord,
      limit,
      accountable,
      dueAt: obligation?.dueAt ? DATE.format(new Date(obligation.dueAt)) : NEEDS_LIMIT,
      nextAction: obligation?.nextAction?.label ?? power.nextWhenOff,
      closureEvidence: obligation?.closingEvidence ?? NEEDS_CLOSURE,
    };
  });
}

function untouchedOf({ view, facts }: Read, open: boolean): UntouchedShare {
  return {
    percent: facts.untouched_percent ?? 0,
    period: facts.untouched_period ?? '',
    open,
    touchedCount: facts.touched_count ?? 0,
    jobs: view.subjects
      .filter((s) => s.kind === 'job')
      .map((s) => ({ ref: s.id, title: s.label, paidAt: s.facts.founder?.paid_label ?? '' })),
  };
}

function suggestionsOf({ view }: Read): SuggestionRow[] {
  return view.subjects
    .filter((s) => s.kind === 'complaint')
    .map((s) => ({
      id: s.id,
      subject: s.label,
      handySuggested: s.facts.founder?.handy_suggested ?? '',
      benDecision: s.facts.founder?.ben_decision ?? null,
    }));
}

const MONEY_LABEL = 'What Handy may do with money';

export interface ControlsOptions {
  /** A limit the founder is typing but has not saved; nothing is written. */
  preview?: LimitPreview;
  /** Whether the jobs behind the untouched share are open. */
  untouchedOpen?: boolean;
}

export function controlsPropsFromView(
  input: unknown,
  projection: TrustedProjection,
  options: ControlsOptions = {},
): ControlsScreenProps {
  const r = read(input, projection);
  const powers = powersOf(r);
  const on = powers.filter((p) => p.state === 'on');
  const suggestions = suggestionsOf(r);
  const preview = options.preview;
  const previewed = preview ? powers.find((p) => p.id === preview.powerId) : undefined;

  let band: BandWords;
  if (preview && previewed)
    band = {
      label: MONEY_LABEL,
      lead: `${previewed.name} is previewed.`,
      accent: 'Nothing is saved.',
      sub: `This shows how the limit would read. ${previewed.name} stays off until you save it.`,
    };
  else if (on.length === 0)
    band = {
      label: MONEY_LABEL,
      lead: 'No live limits.',
      accent: 'Handy only suggests.',
      sub: 'Each power stays off until you give it a limit and a review date. Ben decides meanwhile.',
    };
  else {
    const first = on[0]!;
    const limit = first.limit ?? '';
    const headline = limit.split(' per ')[0] ?? limit;
    band = {
      label: MONEY_LABEL,
      lead: `${first.name} is on,`,
      accent: `up to ${headline}.`,
      sub: `Handy may offer up to ${limit}. Review on ${first.dueAt}.`,
    };
  }

  const facts = r.facts;
  const suggestionsNote =
    facts.goodwill_pence !== undefined
      ? `${facts.goodwill_offers_month ?? 0} offers this month, ${pounds(facts.goodwill_month_spent_pence ?? 0)} of ${pounds(facts.goodwill_month_pence ?? 0)}. Each one has its reason and evidence.`
      : `Handy’s suggestion shows here only after Ben has decided, so his call is never steered. Case ${
          suggestions.findIndex((s) => s.benDecision === null) + 1
        } is still waiting on him.`;

  return {
    band,
    powers,
    ...(preview ? { preview } : {}),
    untouched: untouchedOf(r, options.untouchedOpen ?? false),
    suggestions,
    suggestionsNote,
  };
}

export function weekPropsFromView(input: unknown, projection: TrustedProjection): WeekScreenProps {
  const r = read(input, projection);
  const f = r.facts;
  const touched = f.touched_count ?? 0;
  const untouchedPercent = f.untouched_percent ?? 0;
  const drifting = untouchedPercent < 60;
  const complaints = f.complaints ?? 0;
  const open = f.complaints_open ?? 0;
  const figures: WeekFigure[] = [
    {
      label: 'Paid jobs',
      value: String(f.paid_jobs ?? 0),
      note: `£${((f.taken_pence ?? 0) / 100).toLocaleString('en-GB')} taken`,
    },
    {
      label: 'Needed a person',
      value: String(touched),
      note: `Ben touched ${touched} paid jobs`,
      ...(drifting ? { lit: true } : {}),
    },
    {
      label: 'Complaints',
      value: String(complaints),
      note: open > 0 ? `${open} still open` : `${complaints === 2 ? 'Both' : 'All'} closed with evidence`,
    },
  ];
  const goodwill = limitOf('goodwill', f);
  return {
    band: {
      label: `Week of ${f.week_of ?? ''} · sample`,
      lead: drifting ? 'Fewer jobs ran alone.' : 'A steady week.',
      accent: drifting ? `${untouchedPercent}% untouched.` : `${untouchedPercent}% ran untouched.`,
      sub: drifting
        ? 'Ben touched more paid jobs than usual. Open the jobs to see why.'
        : 'Handy ran most paid jobs without a person. Nothing needs you.',
    },
    figures,
    untouched: untouchedOf(r, drifting),
    powersLine: goodwill
      ? `Goodwill is on, up to ${pounds(f.goodwill_pence ?? 0)}. Review on ${DATE.format(new Date(r.view.obligations[0]?.dueAt ?? ''))}.`
      : 'No live limits. Handy only suggests; Ben decides.',
    powersLink: 'Open Controls ›',
  };
}
