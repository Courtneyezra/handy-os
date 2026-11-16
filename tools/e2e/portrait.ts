/**
 * A synthetic portrait for a fixture handyman's quote-page photo: a drawn head and shoulders on a
 * plain ground, made here as a PNG; and drawn tiles for the fixture work gallery. Not a photograph and not anyone's likeness, so no real person's
 * image ever reaches the fixture app.
 */
import { deflateSync } from 'node:zlib';

const SIZE = 160;

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (bytes: Uint8Array): number => {
  let c = 0xffffffff;
  for (const byte of bytes) c = crcTable[(c ^ byte) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};

function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  out.set(new TextEncoder().encode(type), 4);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

type Rgb = readonly [number, number, number];

/** A head and shoulders in `figure` on a `ground` square. */
export function syntheticPortrait(ground: Rgb, figure: Rgb): Uint8Array {
  return syntheticPng((x, y) => {
    const head = (x - 80) ** 2 + (y - 62) ** 2 <= 30 ** 2;
    const shoulders = y >= 104 && (x - 80) ** 2 / 62 ** 2 + (y - 160) ** 2 / 56 ** 2 <= 1;
    return head || shoulders ? figure : ground;
  });
}

/**
 * A drawn grid of tiles in `tile` with `grout` lines, for a fixture work-gallery example: a pattern,
 * not a photograph of anyone's home.
 */
export function syntheticTiles(grout: Rgb, tile: Rgb, every = 32): Uint8Array {
  return syntheticPng((x, y) => (x % every < 3 || y % every < 3 ? grout : tile));
}

function syntheticPng(pixel: (x: number, y: number) => Rgb): Uint8Array {
  const rows = new Uint8Array(SIZE * (SIZE * 3 + 1));
  for (let y = 0; y < SIZE; y += 1) {
    rows[y * (SIZE * 3 + 1)] = 0;
    for (let x = 0; x < SIZE; x += 1) rows.set(pixel(x, y), y * (SIZE * 3 + 1) + 1 + x * 3);
  }
  const header = new Uint8Array(13);
  const view = new DataView(header.buffer);
  view.setUint32(0, SIZE);
  view.setUint32(4, SIZE);
  header.set([8, 2, 0, 0, 0], 8);
  const parts = [
    new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(rows)),
    chunk('IEND', new Uint8Array()),
  ];
  const png = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let at = 0;
  for (const part of parts) {
    png.set(part, at);
    at += part.length;
  }
  return png;
}
