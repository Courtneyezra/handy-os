/**
 * What is cut from a gallery video with ffmpeg: its first frame, so the quote page can paint a reel
 * card before any clip loads, and a short muted preview clip, so the card can move without fetching
 * the whole upload. The frame comes back as PNG bytes and is then made into a web-sized WebP copy
 * like any photo (`image-variants.ts`).
 *
 * ffmpeg is a program on the machine, not a package: the deployment image installs it, and
 * `FFMPEG_PATH` names another one. It is run directly with its arguments (never through a shell), on
 * a private temporary copy of the file, because an MP4 whose index is at its end cannot be read from
 * a pipe. A machine without ffmpeg, or a file it cannot read, makes neither: the page then paints a
 * dark card and plays the whole clip, and nothing is refused.
 */
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FOUND_WORK_VIDEO_MAX_SECONDS, VIDEO_CLIP } from '@handy-os/contracts';

/** The longest ffmpeg may take over one frame before it is stopped. */
const FRAME_TIMEOUT_MS = 20_000;
/** A first frame of a 720p clip is well under this as PNG; anything larger is not one. */
const MAX_FRAME_BYTES = 16 * 1024 * 1024;

/** The longest ffmpeg may take over a preview clip before it is stopped. */
const CLIP_TIMEOUT_MS = 60_000;

const ffmpegPath = (): string => process.env['FFMPEG_PATH'] || 'ffmpeg';

/** The video's first frame as PNG bytes, or null when ffmpeg is missing or cannot read the file. */
export async function videoFirstFrame(bytes: Uint8Array): Promise<Uint8Array | null> {
  const dir = await mkdtemp(join(tmpdir(), 'handy-poster-'));
  try {
    const input = join(dir, 'clip');
    await writeFile(input, bytes, { mode: 0o600 });
    const frame = await new Promise<Buffer | null>((resolve) => {
      execFile(
        ffmpegPath(),
        [
          '-hide_banner',
          '-loglevel',
          'error',
          '-nostdin',
          '-i',
          input,
          // No sound, subtitles or data streams are read: only the first video frame.
          '-map',
          '0:v:0',
          '-frames:v',
          '1',
          '-f',
          'image2pipe',
          '-c:v',
          'png',
          'pipe:1',
        ],
        { encoding: 'buffer', timeout: FRAME_TIMEOUT_MS, maxBuffer: MAX_FRAME_BYTES, windowsHide: true },
        (error, stdout) => resolve(error || !stdout.byteLength ? null : stdout),
      );
    });
    return frame ? new Uint8Array(frame.buffer, frame.byteOffset, frame.byteLength) : null;
  } catch {
    return null;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/**
 * The video's first seconds as a muted H.264 MP4 no wider than a reel card needs, with its index at
 * the front so a browser can start it at once. Null when ffmpeg is missing or cannot read the file.
 */
export async function videoPreviewClip(bytes: Uint8Array): Promise<Uint8Array | null> {
  const dir = await mkdtemp(join(tmpdir(), 'handy-preview-'));
  try {
    const input = join(dir, 'clip');
    const output = join(dir, 'preview.mp4');
    await writeFile(input, bytes, { mode: 0o600 });
    const made = await new Promise<boolean>((resolve) => {
      execFile(
        ffmpegPath(),
        [
          ...['-hide_banner', '-loglevel', 'error', '-nostdin', '-i', input],
          // The picture only: no sound, and none of the phone's data streams or location tags.
          ...['-map', '0:v:0', '-map_metadata', '-1', '-t', String(VIDEO_CLIP.seconds)],
          // H.264 takes even sides only.
          ...['-vf', `scale='trunc(min(${VIDEO_CLIP.width},iw)/2)*2':-2`],
          // yuv420p is the one pixel format an iPhone plays.
          ...['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '28', '-pix_fmt', 'yuv420p'],
          ...['-movflags', '+faststart', output],
        ],
        { timeout: CLIP_TIMEOUT_MS, windowsHide: true },
        (error) => resolve(!error),
      );
    });
    if (!made) return null;
    const clip = await readFile(output);
    return clip.byteLength ? new Uint8Array(clip.buffer, clip.byteOffset, clip.byteLength) : null;
  } catch {
    return null;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** The longest ffmpeg may take over a video made for reading. */
const READING_TIMEOUT_MS = 90_000;

/**
 * A video as a model is sent it: small enough to send whole, with what is said kept. Made for a
 * handyman's video of found work, and for a customer's video too large to send whole. Null when
 * ffmpeg is missing or cannot read the file.
 */
export async function videoForReading(bytes: Uint8Array): Promise<Uint8Array | null> {
  const dir = await mkdtemp(join(tmpdir(), 'handy-reading-'));
  try {
    const input = join(dir, 'clip');
    const output = join(dir, 'reading.mp4');
    await writeFile(input, bytes, { mode: 0o600 });
    const made = await new Promise<boolean>((resolve) => {
      execFile(
        ffmpegPath(),
        [
          ...['-hide_banner', '-loglevel', 'error', '-nostdin', '-i', input],
          // The first picture and sound tracks: none of the phone's data streams or location tags.
          ...[
            '-map',
            '0:v:0',
            '-map',
            '0:a:0?',
            '-map_metadata',
            '-1',
            '-t',
            String(FOUND_WORK_VIDEO_MAX_SECONDS),
          ],
          ...['-vf', "fps=10,scale='trunc(min(480,iw)/2)*2':-2"],
          ...['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '32', '-pix_fmt', 'yuv420p'],
          ...['-c:a', 'aac', '-ac', '1', '-b:a', '48k'],
          ...['-movflags', '+faststart', output],
        ],
        { timeout: READING_TIMEOUT_MS, windowsHide: true },
        (error) => resolve(!error),
      );
    });
    if (!made) return null;
    const small = await readFile(output);
    return small.byteLength ? new Uint8Array(small.buffer, small.byteOffset, small.byteLength) : null;
  } catch {
    return null;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
