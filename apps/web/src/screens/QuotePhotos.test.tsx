// @vitest-environment jsdom
/** Real media failures, whole-photo presentation and video playback do not invent line evidence. */
import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import '../test/harness';
import { QuotePhotos } from './QuotePhotos';

describe('quote job media', () => {
  it('steps through photos and videos, opens the selected original, and restores focus', async () => {
    render(
      <QuotePhotos
        photos={[
          { url: 'https://files.example.invalid/portrait.jpg', label: 'Job photo 1', kind: 'photo' },
          { url: 'https://files.example.invalid/video.mp4', label: 'Job video 2', kind: 'video' },
        ]}
      />,
    );
    expect(screen.getByRole('img', { name: 'Job photo 1' })).toHaveAttribute(
      'src',
      'https://files.example.invalid/portrait.jpg',
    );
    expect(screen.getByRole('button', { name: 'Previous job photo' })).toBeDisabled();
    await userEvent.click(screen.getByRole('button', { name: 'Next job photo' }));
    expect(screen.getByLabelText('Job video 2')).toHaveAttribute('controls');
    const open = screen.getByRole('button', { name: 'Full screen: Job video 2' });
    await userEvent.click(open);
    expect(
      within(screen.getByRole('dialog', { name: 'Job video 2' })).getByLabelText('Job video 2'),
    ).toHaveAttribute('src', 'https://files.example.invalid/video.mp4');
    await userEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(open).toHaveFocus();
  });
  it('reports failed images without a fabricated replacement or broken full-screen control', () => {
    render(
      <QuotePhotos
        photos={[{ url: 'https://files.example.invalid/missing.jpg', label: 'Job photo 1', kind: 'photo' }]}
      />,
    );
    fireEvent.error(screen.getByRole('img', { name: 'Job photo 1' }));
    expect(screen.getByText('Photo unavailable')).toBeInTheDocument();
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Full screen/ })).not.toBeInTheDocument();
  });
});
