// @vitest-environment jsdom
/**
 * Recording the video of extra or changed work. The captain: "not a video upload but an in browser
 * video recording with upload".
 */
import '@testing-library/jest-dom/vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { standInCamera } from '../test/recorder';
import { VideoRecorder } from './VideoRecorder';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const mount = () => {
  const ended = vi.fn<(video: File | null) => void>();
  const view = render(
    <VideoRecorder
      label="Video of the work"
      describedBy="hint"
      busy={false}
      onStart={() => undefined}
      onEnd={ended}
    />,
  );
  return { ...view, ended };
};

describe('recording a video of the work', () => {
  it('records in the page and hands over the clip, releasing the camera', async () => {
    const { tracks } = standInCamera();
    const { ended, container } = mount();
    await userEvent.click(screen.getByRole('button', { name: 'Record video' }));
    expect(screen.getByRole('status')).toHaveTextContent('Recording 0:00 of 3:00');
    expect(screen.getByLabelText('Camera preview')).toBeInTheDocument();
    expect(container.querySelector('input[type="file"]')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Stop recording' }));
    const [video] = ended.mock.calls[0]!;
    expect(video).toMatchObject({ name: 'extra-work.mp4', type: 'video/mp4', size: 3 });
    for (const track of tracks) expect(track.stop).toHaveBeenCalled();
    expect(screen.getByLabelText('Your recording')).toHaveAttribute('src', 'blob:recording');
    expect(screen.getByRole('button', { name: 'Record again' })).toBeEnabled();
  });

  it('stops itself at three minutes, which is as far as Handy reads', async () => {
    vi.useFakeTimers();
    standInCamera();
    const { ended } = mount();
    await act(async () => screen.getByRole('button', { name: 'Record video' }).click());
    await act(() => vi.advanceTimersByTimeAsync(179_000));
    expect(screen.getByRole('status')).toHaveTextContent('Recording 2:59 of 3:00');
    expect(ended).not.toHaveBeenCalled();
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    expect(ended).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('button', { name: 'Stop recording' })).not.toBeInTheDocument();
  });

  it('says what to do when the camera is blocked', async () => {
    standInCamera({ refused: true });
    const { ended } = mount();
    await userEvent.click(screen.getByRole('button', { name: 'Record video' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Allow both for this site, then record again.',
    );
    expect(ended).toHaveBeenCalledWith(null);
    expect(screen.getByRole('button', { name: 'Record video' })).toBeEnabled();
  });

  it('turns the camera off when he leaves while recording, and hands nothing over', async () => {
    const { tracks } = standInCamera();
    const { ended, unmount } = mount();
    await userEvent.click(screen.getByRole('button', { name: 'Record video' }));
    unmount();
    for (const track of tracks) expect(track.stop).toHaveBeenCalled();
    expect(ended).not.toHaveBeenCalled();
  });
});
