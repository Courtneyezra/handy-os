/**
 * The worker's video decoder: ffmpeg, run as a child process on files in a private temporary
 * directory that is removed afterwards. It makes the two variants of a stored video
 * (`prepareVideoVariants` in @handy-os/orchestration):
 *
 *  - the copy for phones: H.264 and AAC in an MP4, its shorter side at most 720 pixels, its index
 *    (the moov atom) at the front so it plays before it has all arrived;
 *  - the still image: a JPEG frame of that copy, from one second in, or its first frame when the
 *    video is shorter.
 *
 * ffmpeg and ffprobe are in the deployment image (deploy/Dockerfile). A file ffmpeg cannot decode
 * is `unreadable`; ffmpeg missing, killed or out of time is thrown, so the job is tried again.
 */
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PreparedVideo, VideoPreparer } from '@handy-os/orchestration';

/** The shorter side of the copy for phones. */
export const PLAYBACK_SHORT_SIDE = 720;
/** Each ffmpeg run's limit. Three runs at most, inside the slow worker's lease (`SLOW_LEASE_MS`). */
const TIMEOUT_MS = 3 * 60 * 1000;

/** Never upscaled, the shorter side at most 720, both sides even as H.264 requires. */
const SCALE =
  `scale=w='if(gt(iw,ih),-2,trunc(min(${PLAYBACK_SHORT_SIDE},iw)/2)*2)'` +
  `:h='if(gt(iw,ih),trunc(min(${PLAYBACK_SHORT_SIDE},ih)/2)*2,-2)'`;

interface Ran {
  code: number | null;
  stdout: string;
}

function run(command: string, args: string[], timeoutMs: number): Promise<Ran> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'ignore'] });
    let stdout = '';
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, timeoutMs);
    child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString('utf8')));
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      if (timedOut) reject(new Error(`${command} ran out of time`));
      else if (signal) reject(new Error(`${command} was stopped by ${signal}`));
      else resolve({ code, stdout });
    });
  });
}

const exists = (path: string) =>
  stat(path).then(
    (found) => found.size > 0,
    () => false,
  );

export interface FfmpegOptions {
  ffmpeg?: string;
  ffprobe?: string;
  /** Encoder threads: kept low, the worker has the desk to run as well. */
  threads?: number;
  timeoutMs?: number;
}

export function ffmpegVideoPreparer(options: FfmpegOptions = {}): VideoPreparer {
  const ffmpeg = options.ffmpeg ?? 'ffmpeg';
  const ffprobe = options.ffprobe ?? 'ffprobe';
  const threads = String(options.threads ?? 2);
  const timeoutMs = options.timeoutMs ?? TIMEOUT_MS;
  return async (video): Promise<PreparedVideo | 'unreadable'> => {
    const dir = await mkdtemp(join(tmpdir(), 'handy-video-'));
    try {
      const source = join(dir, 'source');
      const playback = join(dir, 'playback.mp4');
      const poster = join(dir, 'poster.jpg');
      await writeFile(source, video.bytes);
      const quiet = ['-nostdin', '-hide_banner', '-loglevel', 'error', '-y'];
      const encoded = await run(
        ffmpeg,
        [
          ...quiet,
          '-i',
          source,
          '-map',
          '0:v:0',
          '-map',
          '0:a:0?',
          '-vf',
          SCALE,
          '-c:v',
          'libx264',
          '-preset',
          'veryfast',
          '-crf',
          '26',
          '-maxrate',
          '2500k',
          '-bufsize',
          '5000k',
          '-profile:v',
          'main',
          '-pix_fmt',
          'yuv420p',
          '-c:a',
          'aac',
          '-b:a',
          '96k',
          '-ac',
          '2',
          '-movflags',
          '+faststart',
          '-threads',
          threads,
          playback,
        ],
        timeoutMs,
      );
      if (encoded.code !== 0 || !(await exists(playback))) return 'unreadable';
      for (const from of ['1', '0']) {
        await run(
          ffmpeg,
          [...quiet, '-ss', from, '-i', playback, '-frames:v', '1', '-q:v', '4', poster],
          timeoutMs,
        );
        if (await exists(poster)) break;
      }
      if (!(await exists(poster))) return 'unreadable';
      const probed = await run(
        ffprobe,
        [
          '-v',
          'error',
          '-select_streams',
          'v:0',
          '-show_entries',
          'stream=width,height',
          '-of',
          'csv=p=0',
          playback,
        ],
        timeoutMs,
      );
      const [width, height] = probed.stdout.trim().split(',').map(Number);
      if (probed.code !== 0 || !width || !height) throw new Error('ffprobe could not read the copy it made');
      return {
        playback: { bytes: await readFile(playback), width, height },
        poster: { bytes: await readFile(poster), width, height },
      };
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  };
}
