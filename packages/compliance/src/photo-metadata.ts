/**
 * Photo metadata: what a camera or phone writes into a picture besides the picture. EXIF carries the
 * place it was taken (GPS), the time, the device and its serial number; XMP and IPTC carry names and
 * captions; a comment or text chunk can carry anything. None of it is needed to look at the photo.
 *
 * `stripPhotoMetadata` returns the same picture without it, byte for byte otherwise, for the two
 * formats a fixture may hold: JPEG (only the JFIF header, the colour profile and Adobe's colour marker
 * are kept before the image data) and PNG (text, EXIF and time chunks dropped). `photoMetadata` says
 * what a file still carries, which is how the fixture gate refuses one that skipped the strip.
 * Anything that is not a JPEG or a PNG is refused rather than guessed at.
 */

export type PhotoFormat = 'jpeg' | 'png';

export class UnsupportedPhotoError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UnsupportedPhotoError';
  }
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
/** PNG chunks that carry metadata rather than picture. */
const PNG_METADATA_CHUNKS = new Set(['tEXt', 'zTXt', 'iTXt', 'eXIf', 'tIME']);

/** JPEG markers kept before the image data: JFIF (APP0), the ICC colour profile (APP2) and Adobe (APP14). */
const JPEG_KEPT_APP = new Set([0xe0, 0xe2, 0xee]);

export function photoFormat(bytes: Uint8Array): PhotoFormat | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'jpeg';
  if (bytes.length >= 8 && PNG_SIGNATURE.every((b, i) => bytes[i] === b)) return 'png';
  return null;
}

const ascii = (bytes: Uint8Array, start: number, length: number): string =>
  String.fromCharCode(...bytes.subarray(start, start + length));

/** The JPEG segment an APP2 is, by its identifier: a colour profile is kept, anything else (FlashPix, MPF) is not. */
function isIccProfile(bytes: Uint8Array, at: number, length: number): boolean {
  return length >= 14 && ascii(bytes, at + 4, 11) === 'ICC_PROFILE';
}

interface Walk {
  kept: Uint8Array;
  found: string[];
}

function walkJpeg(bytes: Uint8Array): Walk {
  const out: number[] = [0xff, 0xd8];
  const found: string[] = [];
  let at = 2;
  while (at < bytes.length) {
    if (bytes[at] !== 0xff) throw new UnsupportedPhotoError('a JPEG segment does not start with a marker');
    const marker = bytes[at + 1]!;
    if (marker === 0xff) {
      at += 1; // fill byte
      continue;
    }
    if (marker === 0xd9) {
      out.push(0xff, 0xd9);
      break;
    }
    if (at + 4 > bytes.length)
      throw new UnsupportedPhotoError('a JPEG segment runs past the end of the file');
    const length = (bytes[at + 2]! << 8) | bytes[at + 3]!;
    const end = at + 2 + length;
    if (length < 2 || end > bytes.length)
      throw new UnsupportedPhotoError('a JPEG segment runs past the end of the file');
    if (marker === 0xda) {
      for (let i = at; i < end; i += 1) out.push(bytes[i]!);
      let scanEnd = end;
      while (scanEnd < bytes.length) {
        if (bytes[scanEnd] !== 0xff) {
          scanEnd += 1;
          continue;
        }
        const next = bytes[scanEnd + 1];
        if (next === 0x00 || (next !== undefined && next >= 0xd0 && next <= 0xd7)) {
          scanEnd += 2;
          continue;
        }
        if (next === 0xff) {
          scanEnd += 1;
          continue;
        }
        break;
      }
      for (let i = end; i < scanEnd; i += 1) out.push(bytes[i]!);
      at = scanEnd;
      continue;
    }
    const isApp = marker >= 0xe0 && marker <= 0xef;
    const keep =
      marker === 0xfe
        ? false
        : !isApp || (JPEG_KEPT_APP.has(marker) && (marker !== 0xe2 || isIccProfile(bytes, at, length)));
    if (keep) for (let i = at; i < end; i += 1) out.push(bytes[i]!);
    else found.push(marker === 0xfe ? 'comment' : jpegAppName(bytes, at, marker));
    at = end;
  }
  return { kept: Uint8Array.from(out), found };
}

function jpegAppName(bytes: Uint8Array, at: number, marker: number): string {
  const id = ascii(bytes, at + 4, 4);
  if (marker === 0xe1) return id === 'Exif' ? 'exif' : 'xmp';
  if (marker === 0xed) return 'iptc';
  return `app${marker - 0xe0}`;
}

function walkPng(bytes: Uint8Array): Walk {
  const out: number[] = [...PNG_SIGNATURE];
  const found: string[] = [];
  let at = 8;
  while (at < bytes.length) {
    if (at + 12 > bytes.length) throw new UnsupportedPhotoError('a PNG chunk runs past the end of the file');
    const length =
      ((bytes[at]! << 24) | (bytes[at + 1]! << 16) | (bytes[at + 2]! << 8) | bytes[at + 3]!) >>> 0;
    const type = ascii(bytes, at + 4, 4);
    const end = at + 12 + length;
    if (end > bytes.length) throw new UnsupportedPhotoError('a PNG chunk runs past the end of the file');
    if (PNG_METADATA_CHUNKS.has(type)) found.push(type);
    else for (let i = at; i < end; i += 1) out.push(bytes[i]!);
    at = end;
    if (type === 'IEND') break;
  }
  return { kept: Uint8Array.from(out), found };
}

function walk(bytes: Uint8Array): Walk {
  const format = photoFormat(bytes);
  if (format === 'jpeg') return walkJpeg(bytes);
  if (format === 'png') return walkPng(bytes);
  throw new UnsupportedPhotoError('only JPEG and PNG photos can be checked for metadata');
}

/** The metadata a photo carries, by kind (`exif`, `xmp`, `iptc`, `comment`, `tEXt`, …). Empty when clean. */
export function photoMetadata(bytes: Uint8Array): string[] {
  return walk(bytes).found;
}

/** The same photo without its metadata. */
export function stripPhotoMetadata(bytes: Uint8Array): Uint8Array {
  return walk(bytes).kept;
}
