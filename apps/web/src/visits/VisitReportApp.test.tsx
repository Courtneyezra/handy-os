// @vitest-environment jsdom
/**
 * The landlord's visit report page. The intent is piece 5 of the approved landlord offer plan (video
 * visit): each room's clip is played on the report, and the tenant's upkeep score is shown to the
 * landlord when the report carries one.
 */
import '@testing-library/jest-dom/vitest';
import type { VisitReportView } from '@handy-os/contracts';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { VisitReportApp } from './VisitReportApp';

afterEach(cleanup);

const TOKEN = 'A'.repeat(44);
const report = (upkeep: number | null): VisitReportView => ({
  business: 'Handy Test Services',
  address: '14 Test Road, Beeston, NG9 2AB',
  visitedOn: '2026-12-01',
  nextVisitDue: null,
  checks: [
    {
      kind: 'room',
      name: 'Kitchen',
      state: 'good',
      note: '',
      photos: [],
      video: 'https://files.example.invalid/kitchen',
    },
    { kind: 'room', name: 'Bedroom', state: 'good', note: '', photos: [], video: null },
  ],
  upkeep,
});

const open = (view: VisitReportView) =>
  render(
    <VisitReportApp
      token={TOKEN}
      api={{
        fetch: async () =>
          new Response(JSON.stringify(view), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
      }}
    />,
  );

describe('a visit report with a clip and the tenant’s upkeep', () => {
  it('plays the room’s clip and shows the score out of five', async () => {
    open(report(4));
    expect(await screen.findByText('Upkeep 4 of 5')).toBeInTheDocument();
    expect(screen.getByLabelText('Video of Kitchen')).toHaveAttribute(
      'src',
      'https://files.example.invalid/kitchen',
    );
    expect(screen.queryByLabelText('Video of Bedroom')).not.toBeInTheDocument();
  });

  it('shows no score where the report has none', async () => {
    open(report(null));
    expect(
      await screen.findByRole('heading', { name: '14 Test Road, Beeston, NG9 2AB' }),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Upkeep/)).not.toBeInTheDocument();
  });
});

/** The captain's pick 6 of the landlord-pages review: a fault on the report is amber, not black. */
describe('a check that needs work on the visit report', () => {
  it('wears the warning chip, and a good check does not', async () => {
    const view = report(null);
    open({
      ...view,
      checks: [
        { ...view.checks[0]!, video: null },
        { kind: 'room', name: 'Bathroom', state: 'needs_work', note: '', photos: [], video: null },
      ],
    });
    expect(await screen.findByText('Needs work')).toHaveClass('hs-chip-a', 'hs-chip-warn');
    expect(screen.getByText('Good')).not.toHaveClass('hs-chip-warn');
  });
});
