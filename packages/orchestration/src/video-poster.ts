/**
 * A gallery video's first frame, read out with ffmpeg so the quote page can paint a reel card before
 * the clip loads. The frame comes back as PNG bytes and is then made into a web-sized WebP copy like
 * any photo (`image-variants.ts`).
 *
 * ffmpeg is a program on the machine, not a package: the deployment image installs it, and
 * `FFMPEG_PATH` names another one. It is run directly with its arguments (never through a shell), on
 * a private temporary copy of the file, because an MP4 whose index is at its end cannot be read from
 * a pipe. A machine without ffmpeg, or a file it cannot read, makes no poster: the page then paints a
 * dark card, and nothing is refused.
 */
import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** The longest ffmpeg may take over one frame before it is stopped. */
const FRAME_TIMEOUT_MS = 20_000;
/** A first frame of a 720p clip is well under this as PNG; anything larger is not one. */
const MAX_FRAME_BYTES = 16 * 1024 * 1024;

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
