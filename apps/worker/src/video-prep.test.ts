/**
 * The real decoder, on the drawn test pattern (tools/e2e/media/README.md): the copy for phones is an
 * H.264 MP4 whose index comes before its data, never upscaled and at most 720 on its shorter side,
 * and the still is a JPEG. CI installs ffmpeg and must run this; a machine without ffmpeg skips it.
 */
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ffmpegVideoPreparer } from './video-prep';

const installed = spawnSync('ffmpeg', ['-version']).status === 0;
if (!installed && process.env.CI) throw new Error('CI must have ffmpeg: the video decoder is proved here');

const PATTERN = new URL('../../../tools/e2e/media/synthetic-pattern.mp4', import.meta.url);

/** The order of an MP4's top-level boxes. */
function boxes(bytes: Uint8Array): string[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out: string[] = [];
  for (let at = 0; at + 8 <= bytes.byteLength;) {
    const size = view.getUint32(at);
    out.push(new TextDecoder().decode(bytes.subarray(at + 4, at + 8)));
    if (size < 8) break;
    at += size;
  }
  return out;
}

function probe(path: string): { codec: string; width: number; height: number; audio: string } {
  const read = (stream: string, entries: string) =>
    spawnSync('ffprobe', [
      '-v',
      'error',
      '-select_streams',
      stream,
      '-show_entries',
      `stream=${entries}`,
      '-of',
      'csv=p=0',
      path,
    ])
      .stdout.toString()
      .trim();
  const [codec, width, height] = read('v:0', 'codec_name,width,height').split(',');
  return { codec: codec!, width: Number(width), height: Number(height), audio: read('a:0', 'codec_name') };
}

describe.skipIf(!installed)("the worker's video decoder", () => {
  it('makes a still and a copy that plays before it has all arrived', async () => {
    const made = await ffmpegVideoPreparer()({ bytes: await readFile(PATTERN), contentType: 'video/mp4' });
    if (made === 'unreadable') throw new Error('the test pattern was not decoded');
    const order = boxes(made.playback.bytes);
    expect(order.indexOf('moov')).toBeGreaterThan(-1);
    expect(order.indexOf('moov')).toBeLessThan(order.indexOf('mdat'));
    // JPEG's first bytes.
    expect([...made.poster.bytes.subarray(0, 3)]).toEqual([0xff, 0xd8, 0xff]);
    const dir = await mkdtemp(join(tmpdir(), 'handy-video-test-'));
    try {
      const path = join(dir, 'playback.mp4');
      await writeFile(path, made.playback.bytes);
      // The pattern is 320 by 180: smaller than the limit, so it is not made bigger.
      expect(probe(path)).toEqual({ codec: 'h264', width: 320, height: 180, audio: 'aac' });
      expect(made.playback).toMatchObject({ width: 320, height: 180 });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('brings a large upright video down to 720 across', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'handy-video-test-'));
    try {
      const tall = join(dir, 'tall.mp4');
      // Drawn by ffmpeg itself: an upright 1080 by 1920 pattern, half a second, no sound.
      const drawn = spawnSync('ffmpeg', [
        '-loglevel',
        'error',
        '-f',
        'lavfi',
        '-i',
        'testsrc2=size=1080x1920:rate=10',
        '-t',
        '0.5',
        '-pix_fmt',
        'yuv420p',
        tall,
      ]);
      expect(drawn.status).toBe(0);
      const made = await ffmpegVideoPreparer()({ bytes: await readFile(tall), contentType: 'video/mp4' });
      if (made === 'unreadable') throw new Error('the upright pattern was not decoded');
      expect(made.playback).toMatchObject({ width: 720, height: 1280 });
      expect(made.poster).toMatchObject({ width: 720, height: 1280 });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('says a file that is not a video cannot be decoded', async () => {
    const made = await ffmpegVideoPreparer()({
      bytes: new TextEncoder().encode('not a video at all'),
      contentType: 'video/mp4',
    });
    expect(made).toBe('unreadable');
  });

  it('throws when the decoder is not there, so the job is tried again', async () => {
    const prepare = ffmpegVideoPreparer({ ffmpeg: 'handy-no-such-decoder' });
    await expect(prepare({ bytes: await readFile(PATTERN), contentType: 'video/mp4' })).rejects.toThrow();
  });
});
