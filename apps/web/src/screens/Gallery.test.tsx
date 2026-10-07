// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { meAs } from '../test/fixtures';
import { answer, renderApp } from '../test/harness';
import '@testing-library/jest-dom/vitest';
import { Gallery } from './Gallery';

afterEach(() => cleanup());

describe('the component gallery', () => {
  it('shows the components on invented data, and not the trust line', () => {
    render(<Gallery />);
    expect(screen.getByRole('heading', { name: 'Components' })).toBeInTheDocument();
    expect(screen.getByRole('img', { name: '24 minutes 18 seconds left' })).toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'Paused until 8am' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Pay £69 deposit' })).toBeInTheDocument();
    expect(document.body.textContent).not.toContain('ID checked');
    expect(document.body.textContent).not.toContain('rated 4.9');
  });

  it('opens for Ben, and is not there for a handyman', async () => {
    renderApp({ answers: answer('me', meAs('operator', 'Test Operator')), at: '/gallery' });
    expect(await screen.findByRole('heading', { name: 'Components' })).toBeInTheDocument();
    cleanup();
    renderApp({ answers: answer('me', meAs('contractor', 'Test Handyman')), at: '/gallery' });
    expect(await screen.findByText('There is nothing at this address')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Components' })).not.toBeInTheDocument();
  });
});
