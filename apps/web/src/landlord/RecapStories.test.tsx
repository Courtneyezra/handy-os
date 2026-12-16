// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import type { LandlordRecapView } from '@handy-os/contracts';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { RecapStories } from './RecapStories';

const view: LandlordRecapView = {
  business: 'Handy Test Services',
  from: '2026-10-07T00:00:00.000Z',
  until: '2027-08-31T00:00:00.000Z',
  homes: [
    {
      propertyId: '23b846ea-08da-441d-b376-0a0022c17ba0',
      address: '14 Test Road, Beeston',
      repairs: 7,
      sorted: 3,
      visits: 2,
      spentPence: 61200,
    },
    {
      propertyId: '9a8b86c7-1558-4270-b8bf-751cc80ea003',
      address: '16 Test Road, Beeston',
      repairs: 1,
      sorted: 0,
      visits: 0,
      spentPence: 12000,
    },
  ],
};
afterEach(cleanup);

describe('HAO-568 yearly recap stories', () => {
  it('lets a landlord step through portfolio and individual home facts', () => {
    render(<RecapStories view={view} />);
    expect(screen.getByText('All your homes', { selector: 'p' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Previous' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(screen.getByText('8')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Choose a home'), { target: { value: '1' } });
    expect(screen.getByText('14 Test Road, Beeston', { selector: 'p' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(screen.getByText('7')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(screen.getByText('3')).toBeInTheDocument();
  });

  it('moves through the story by swiping and reports the current card (HAO-568)', () => {
    render(<RecapStories view={view} />);
    const progress = screen.getByRole('progressbar', { name: 'Story card' });
    const card = progress.parentElement!;
    expect(progress).toHaveAttribute('aria-valuenow', '1');
    fireEvent.touchStart(card, { touches: [{ clientX: 300 }] });
    fireEvent.touchEnd(card, { changedTouches: [{ clientX: 100 }] });
    expect(screen.getByText('8')).toBeInTheDocument();
    expect(progress).toHaveAttribute('aria-valuenow', '2');
    fireEvent.touchStart(card, { touches: [{ clientX: 100 }] });
    fireEvent.touchEnd(card, { changedTouches: [{ clientX: 300 }] });
    expect(progress).toHaveAttribute('aria-valuenow', '1');
  });

  it('does not show an empty recap for a home with no activity', () => {
    const { container } = render(
      <RecapStories
        view={{ ...view, homes: [{ ...view.homes[0]!, repairs: 0, sorted: 0, visits: 0, spentPence: 0 }] }}
      />,
    );
    expect(container).toBeEmptyDOMElement();
  });
});
