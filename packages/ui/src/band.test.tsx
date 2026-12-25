// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { BandFrame, BandTabs, BarCounts, CountTiles, Facts, Options, PartsList, StepTimeline } from './band';

afterEach(() => cleanup());

// Intent: HAO-1654 part band-kit: one component per screen block, typed after the Revision 15
// obligation fields, binding no data.
describe('the Headline band kit', () => {
  it('draws the band with the headline, its amber part and the cards after it', () => {
    render(
      <BandFrame headline={{ label: 'Oversee', lead: 'All jobs,', accent: 'with the proof.' }}>
        <CountTiles tiles={[{ label: 'Calls', count: 1 }]} />
      </BandFrame>,
    );
    const heading = screen.getByRole('heading', { level: 1 });
    expect(heading).toHaveTextContent('All jobs, with the proof.');
    expect(heading.querySelector('em')).toHaveTextContent('with the proof.');
    expect(screen.getByText('Oversee')).toBeInTheDocument();
  });

  it('shows every obligation field a block is given, subjects as a list', () => {
    render(
      <Facts
        eyebrow="Call"
        facts={[{ text: 'Guarantee applies' }]}
        obligation={{
          subjects: ['Test Customer', '14 Elm Road'],
          accountableRole: 'Operator',
          dueAt: 'Today 14:00',
          nextAction: 'Return the call',
          closureEvidence: 'A call note',
        }}
      />,
    );
    const strip = screen.getByLabelText('Obligation');
    expect(within(strip).getByText('Test Customer, 14 Elm Road')).toBeInTheDocument();
    for (const text of ['Operator', 'Today 14:00', 'Return the call', 'A call note'])
      expect(within(strip).getByText(text)).toBeInTheDocument();
  });

  it('reports the option pressed and only that one', async () => {
    const onChoose = vi.fn();
    render(
      <Options
        options={[
          { id: 'call', label: 'Return call' },
          { id: 'other', label: 'Handled another way', quiet: true },
        ]}
        onChoose={onChoose}
      />,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Handled another way' }));
    expect(onChoose).toHaveBeenCalledExactlyOnceWith('other');
  });

  it('sizes bars against the largest count and shows a zero count as zero', () => {
    const { container } = render(
      <BarCounts
        bars={[
          { label: 'Sent', count: 6 },
          { label: 'Paid', count: 3 },
          { label: 'Late', count: 0 },
        ]}
      />,
    );
    const shares = [...container.querySelectorAll<HTMLElement>('.bk-bar')].map((bar) =>
      bar.style.getPropertyValue('--bk-share'),
    );
    expect(shares).toEqual(['100%', '50%', '0%']);
  });

  it('numbers timeline steps and names their state in words', () => {
    render(
      <StepTimeline
        steps={[
          { label: 'Hang mirror', state: 'done' },
          { label: 'Mount TV', state: 'waiting' },
        ]}
      />,
    );
    const items = screen.getAllByRole('listitem');
    expect(items[1]).toHaveTextContent('2');
    expect(items[1]).toHaveTextContent('Waiting');
  });

  it('marks only the current tab', () => {
    render(<BandTabs tabs={['Feed', 'Today']} active="Today" />);
    expect(screen.getByText('Today')).toHaveAttribute('aria-current', 'page');
    expect(screen.getByText('Feed')).not.toHaveAttribute('aria-current');
  });

  it('lists parts by merchant with a quantity and no price', () => {
    render(
      <PartsList merchants={[{ name: 'Test Merchant', lines: [{ item: 'PTFE tape', quantity: 2 }] }]} />,
    );
    expect(screen.getByText('Test Merchant')).toBeInTheDocument();
    expect(screen.getByText('× 2')).toBeInTheDocument();
    expect(screen.queryByText(/£/)).toBeNull();
  });
});
