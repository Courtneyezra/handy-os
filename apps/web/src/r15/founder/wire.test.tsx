/**
 * Intent: HAO-1755 wire-founder. The founder screens read the screen contract's fixture adapter
 * through wire.ts and draw the same screen as before the switch. BEFORE holds the props the preview
 * files typed by hand before it, copied unchanged, so a drift in the mapping or the fixture fails here.
 * The mapping keeps the contract's role check and writes no setting.
 */
// @vitest-environment jsdom
import { checkScreenView, fixtureProjection, screenViewFixture, type ScreenView } from '@handy-os/contracts';
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { ControlsScreen } from './ControlsScreen';
import { moments as controlsNow } from './ControlsScreen.preview';
import type {
  ControlsScreenProps,
  MoneyPower,
  SuggestionRow,
  UntouchedShare,
  WeekScreenProps,
} from './types';
import { WeekScreen } from './WeekScreen';
import { moments as weekNow } from './WeekScreen.preview';
import { controlsPropsFromView, FounderViewRefused, weekPropsFromView } from './wire';

afterEach(cleanup);

const founder = 'You (founder)';
const needsLimit = 'A limit and a review date';

export const powersOff: readonly MoneyPower[] = [
  {
    id: 'quote-discount',
    name: 'Quote discount',
    subjects: 'Cap per quote, never under the contribution floor',
    state: 'off',
    offWord: 'Handy only suggests',
    accountable: founder,
    dueAt: needsLimit,
    nextAction: 'Give it a cap per quote',
    closureEvidence: 'A saved limit and a review date',
  },
  {
    id: 'goodwill',
    name: 'Goodwill',
    subjects: 'Cap per incident and per month, counted once across calls, chat and the desk',
    state: 'off',
    offWord: 'Handy only suggests',
    accountable: founder,
    dueAt: needsLimit,
    nextAction: 'Give it a cap per incident and per month',
    closureEvidence: 'A saved limit and a review date',
  },
  {
    id: 'refund',
    name: 'Refund',
    subjects: 'Limit per refund; disputes and bigger amounts go to Ben',
    state: 'off',
    offWord: 'Ben decides',
    accountable: founder,
    dueAt: needsLimit,
    nextAction: 'Give it a limit per refund',
    closureEvidence: 'A saved limit and a review date',
  },
  {
    id: 'return-visit',
    name: 'Return visit',
    subjects: 'Labour, travel and parts beyond the guarantee',
    state: 'off',
    offWord: 'Guarantee only',
    accountable: founder,
    dueAt: needsLimit,
    nextAction: 'Give it a limit beyond the guarantee',
    closureEvidence: 'A saved limit and a review date',
  },
];

export const powersGoodwillOn: readonly MoneyPower[] = powersOff.map((power) =>
  power.id === 'goodwill'
    ? {
        ...power,
        state: 'on' as const,
        limit: '£25 per incident, £200 a month',
        dueAt: '31 March 2027',
        nextAction: 'Read the month’s offers, each with its reason and evidence',
        closureEvidence: 'You renew the limit or turn it off at the review',
      }
    : power,
);

export const untouched: UntouchedShare = {
  percent: 71,
  period: 'last week · sample',
  open: false,
  touchedCount: 6,
  jobs: [
    { ref: 'JOB-101', title: 'Dripping tap, 4 Example Row', paidAt: 'Paid Mon' },
    { ref: 'JOB-104', title: 'Door handle, Flat 2 Test House', paidAt: 'Paid Tue' },
    { ref: 'JOB-109', title: 'Shelf fitting, 9 Sample Close', paidAt: 'Paid Wed' },
  ],
};

export const suggestionsBeforeDecision: readonly SuggestionRow[] = [
  {
    id: 's1',
    subject: 'Late arrival, 3 Test Lane',
    handySuggested: 'Goodwill £20',
    benDecision: 'Goodwill £25',
  },
  { id: 's2', subject: 'Marked wall, Flat 6', handySuggested: 'Refund £40', benDecision: 'No refund' },
  { id: 's3', subject: 'Second visit, 7 Sample Way', handySuggested: 'Goodwill £15', benDecision: null },
];

const suggestionsNote =
  'Handy’s suggestion shows here only after Ben has decided, so his call is never steered. Case 3 is still waiting on him.';

const controlsBefore: { id: string; label: string; props: ControlsScreenProps }[] = [
  {
    id: 'off',
    label: 'No live limits',
    props: {
      band: {
        label: 'What Handy may do with money',
        lead: 'No live limits.',
        accent: 'Handy only suggests.',
        sub: 'Each power stays off until you give it a limit and a review date. Ben decides meanwhile.',
      },
      powers: powersOff,
      untouched,
      suggestions: suggestionsBeforeDecision,
      suggestionsNote,
    },
  },
  {
    id: 'previewing',
    label: 'Previewing a goodwill limit',
    props: {
      band: {
        label: 'What Handy may do with money',
        lead: 'Goodwill is previewed.',
        accent: 'Nothing is saved.',
        sub: 'This shows how the limit would read. Goodwill stays off until you save it.',
      },
      powers: powersOff,
      preview: {
        powerId: 'goodwill',
        limitLabel: 'Limit per incident, per month',
        limit: '£25 per incident, £200 a month',
        reviewLabel: 'Review date',
        reviewOn: '31 March 2027',
        result: 'Previewed only. Goodwill is still off and no setting was written.',
      },
      untouched,
      suggestions: suggestionsBeforeDecision,
      suggestionsNote,
    },
  },
  {
    id: 'goodwill-on',
    label: 'Goodwill on, up to £25',
    props: {
      band: {
        label: 'What Handy may do with money',
        lead: 'Goodwill is on,',
        accent: 'up to £25.',
        sub: 'Handy may offer up to £25 per incident, £200 a month. Review on 31 March 2027.',
      },
      powers: powersGoodwillOn,
      untouched: { ...untouched, open: true },
      suggestions: suggestionsBeforeDecision.map((row) => ({
        ...row,
        benDecision: row.benDecision ?? 'Goodwill £15',
      })),
      suggestionsNote: '3 offers this month, £75 of £200. Each one has its reason and evidence.',
    },
  },
];

const weekBefore: { id: string; label: string; props: WeekScreenProps }[] = [
  {
    id: 'steady',
    label: 'A steady week',
    props: {
      band: {
        label: 'Week of 21 December · sample',
        lead: 'A steady week.',
        accent: '71% ran untouched.',
        sub: 'Handy ran most paid jobs without a person. Nothing needs you.',
      },
      figures: [
        { label: 'Paid jobs', value: '21', note: '£4,180 taken' },
        { label: 'Needed a person', value: '6', note: 'Ben touched 6 paid jobs' },
        { label: 'Complaints', value: '2', note: 'Both closed with evidence' },
      ],
      untouched,
      powersLine: 'No live limits. Handy only suggests; Ben decides.',
      powersLink: 'Open Controls ›',
    },
  },
  {
    id: 'drifting',
    label: 'Untouched share fell',
    props: {
      band: {
        label: 'Week of 28 December · sample',
        lead: 'Fewer jobs ran alone.',
        accent: '48% untouched.',
        sub: 'Ben touched more paid jobs than usual. Open the jobs to see why.',
      },
      figures: [
        { label: 'Paid jobs', value: '17', note: '£3,260 taken' },
        { label: 'Needed a person', value: '9', note: 'Ben touched 9 paid jobs', lit: true },
        { label: 'Complaints', value: '5', note: '2 still open' },
      ],
      untouched: { ...untouched, percent: 48, period: 'this week · sample', open: true, touchedCount: 9 },
      powersLine: 'Goodwill is on, up to £25. Review on 31 March 2027.',
      powersLink: 'Open Controls ›',
    },
  },
];

const htmlOf = (node: React.ReactElement) => {
  const { container } = render(node);
  const html = container.innerHTML;
  cleanup();
  return html;
};

describe('founder screens read the screen contract', () => {
  it.each(controlsBefore.map((m) => [m.id, m] as const))(
    'Controls %s has the props it had before',
    (id, before) => {
      const now = controlsNow.find((m) => m.id === id)!;
      expect(now.props).toEqual(before.props);
      expect(htmlOf(<ControlsScreen {...now.props} />)).toBe(htmlOf(<ControlsScreen {...before.props} />));
    },
  );

  it.each(weekBefore.map((m) => [m.id, m] as const))(
    'week band %s has the props it had before',
    (id, before) => {
      const now = weekNow.find((m) => m.id === id)!;
      expect(now.props).toEqual(before.props);
      expect(htmlOf(<WeekScreen {...now.props} />)).toBe(htmlOf(<WeekScreen {...before.props} />));
    },
  );

  it('turns a power on only when its limit is in the view', () => {
    const view = screenViewFixture({ screen: 'founder', moment: 'goodwill' });
    const money = view.subjects.find((s) => s.kind === 'founder_money')!;
    const withRefund: ScreenView = {
      ...view,
      subjects: view.subjects.map((s) =>
        s === money ? { ...s, facts: { founder: { ...s.facts.founder, refund_limit_pence: 4000 } } } : s,
      ),
    };
    const m = { screen: 'founder', moment: 'goodwill' } as const;
    const powers = controlsPropsFromView(withRefund, fixtureProjection(m)).powers;
    expect(powers.filter((p) => p.state === 'on').map((p) => [p.id, p.limit])).toEqual([
      ['goodwill', '£25 per incident, £200 a month'],
      ['refund', '£40 per refund'],
    ]);
  });

  it('keeps the contract role check: a contractor’s view with money facts is refused', () => {
    const m = { screen: 'founder', moment: 'goodwill' } as const;
    const view = { ...screenViewFixture(m), role: 'contractor' as const };
    const projection = { ...fixtureProjection(m), role: 'contractor' as const };
    expect(checkScreenView(view, projection).ok).toBe(false);
    expect(() => controlsPropsFromView(view, projection)).toThrow(FounderViewRefused);
    expect(() => weekPropsFromView(view, projection)).toThrow(FounderViewRefused);
  });

  it('refuses a view naming a subject the viewer may not read', () => {
    const m = { screen: 'founder', moment: 'shadow' } as const;
    const projection = { ...fixtureProjection(m), readable: fixtureProjection(m).readable.slice(1) };
    expect(() => controlsPropsFromView(screenViewFixture(m), projection)).toThrow(FounderViewRefused);
  });
});
