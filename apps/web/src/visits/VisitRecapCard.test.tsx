// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { VisitRecapCard } from './VisitRecapCard';

afterEach(cleanup);
describe('HAO-568 visit recap', () => {
  it('summarises what was fixed and what still needs attention', () => {
    render(
      <VisitRecapCard
        checks={[
          { name: 'Kitchen', state: 'fixed' },
          { name: 'Bedroom', state: 'needs_work' },
          { name: 'Hall', state: 'good' },
        ]}
      />,
    );
    expect(screen.getByText('Fixed during the visit:').parentElement).toHaveTextContent('Kitchen');
    expect(screen.getByText('Needs attention:').parentElement).toHaveTextContent('Bedroom');
    expect(screen.queryByText('Nothing was marked as needing further work.')).not.toBeInTheDocument();
  });
  it('does not claim checks found nothing when the report has no checks', () => {
    render(<VisitRecapCard checks={[]} />);
    expect(screen.getByText('The visit is complete.')).toBeInTheDocument();
    expect(screen.queryByText('Nothing was marked as needing further work.')).not.toBeInTheDocument();
  });
});
