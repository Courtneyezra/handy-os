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
import { HOME_VISIT_VIDEO_MAX_BYTES, HOME_VISIT_VIDEO_MAX_SECONDS } from '@handy-os/contracts';
import { AUDIO_BITRATE, VIDEO_BITRATE, VideoRecorder } from './VideoRecorder';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const mount = (maxSeconds?: number) => {
  const ended = vi.fn<(video: File | null) => void>();
  const view = render(
    <VideoRecorder
      label="Video of the work"
      {...(maxSeconds === undefined ? {} : { maxSeconds })}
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

/** Piece 5 of the landlord offer plan: a room's clip is up to 60 seconds and 20 MiB, and the app has no size check before upload. */
describe('a room clip at the recorder’s own rate', () => {
  it('stays inside the 20 MiB a clip may be, for the longest minute it may run', () => {
    const bytes = ((VIDEO_BITRATE + AUDIO_BITRATE) * HOME_VISIT_VIDEO_MAX_SECONDS) / 8;
    expect(bytes).toBeLessThan(HOME_VISIT_VIDEO_MAX_BYTES);
  });

  it('stops itself at a minute, as far as a room’s clip may run', async () => {
    vi.useFakeTimers();
    standInCamera();
    const { ended } = mount(HOME_VISIT_VIDEO_MAX_SECONDS);
    await act(async () => screen.getByRole('button', { name: 'Record video' }).click());
    await act(() => vi.advanceTimersByTimeAsync(59_000));
    expect(screen.getByRole('status')).toHaveTextContent('Recording 0:59 of 1:00');
    expect(ended).not.toHaveBeenCalled();
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    expect(ended).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('button', { name: 'Stop recording' })).not.toBeInTheDocument();
  });
});
