// @vitest-environment jsdom
/** Video sound: muted until he taps the speaker, then on for every video in the app until tapped off. */
import { act, cleanup, render, screen, within } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { MediaStrip, type MediaItem } from './MediaStrip';
import { setSoundOn } from './sound';

const video = (n: number): MediaItem => ({
  url: `https://example.invalid/v${n}.mp4`,
  kind: 'video',
  label: `Video ${n} of 2`,
});
const photo: MediaItem = { url: 'https://example.invalid/p.jpg', kind: 'photo', label: 'Photo 2 of 2' };

afterEach(() => {
  cleanup();
  act(() => setSoundOn(false));
});

describe('video sound', () => {
  it('starts muted, and one tap turns sound on for every video in the app', async () => {
    render(
      <>
        <MediaStrip items={[video(1), photo]} hero />
        <MediaStrip items={[video(2)]} hero />
      </>,
    );
    const [first, second] = screen.getAllByLabelText(/^Video \d of 2$/) as HTMLVideoElement[];
    expect(first!.muted).toBe(true);
    expect(second!.muted).toBe(true);
    const speakers = screen.getAllByRole('button', { name: 'Turn sound on' });
    // A speaker sits on each video, and on no photo.
    expect(speakers).toHaveLength(2);
    expect(within(screen.getAllByRole('listitem')[1]!).queryByRole('button', { name: /sound/ })).toBeNull();
    await userEvent.click(speakers[0]!);
    expect(first!.muted).toBe(false);
    expect(second!.muted).toBe(false);
    expect(screen.getAllByRole('button', { name: 'Turn sound off' })).toHaveLength(2);
    await userEvent.click(screen.getAllByRole('button', { name: 'Turn sound off' })[1]!);
    expect(first!.muted).toBe(true);
    expect(screen.getAllByRole('button', { name: 'Turn sound on' })[0]).toHaveAttribute(
      'aria-pressed',
      'false',
    );
  });

  it('keeps the setting in the full-screen viewer of a job page video', async () => {
    render(<MediaStrip items={[video(1)]} />);
    await userEvent.click(screen.getByRole('button', { name: 'Enlarge video 1 of 2' }));
    const dialog = screen.getByRole('dialog');
    const player = within(dialog).getByLabelText('Video 1 of 2') as HTMLVideoElement;
    expect(player.muted).toBe(true);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Turn sound on' }));
    expect(player.muted).toBe(false);
  });
});
