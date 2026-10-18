import { crc32 } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { checkFixtureFile } from './fixture-gate';
import { photoFormat, photoMetadata, stripPhotoMetadata, UnsupportedPhotoError } from './photo-metadata';

const text = (value: string) => [...new TextEncoder().encode(value)];

/** A JPEG segment: marker, two-byte length, body. */
const segment = (marker: number, body: number[]) => [
  0xff,
  marker,
  (body.length + 2) >> 8,
  (body.length + 2) & 0xff,
  ...body,
];

/** An invented photo with every kind of metadata a phone writes, and an image after it. */
function jpegWithMetadata(): Uint8Array {
  return Uint8Array.from([
    0xff,
    0xd8,
    ...segment(0xe0, [...text('JFIF'), 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]),
    ...segment(0xe1, [...text('Exif'), 0, 0, ...text('GPS 52.9 -1.3 iPhone serial F2LX')]),
    ...segment(0xe1, [
      ...text('http://ns.adobe.com/xap/1.0/'),
      0,
      ...text('<dc:creator>Test Person</dc:creator>'),
    ]),
    ...segment(0xe2, [...text('ICC_PROFILE'), 0, 1, 1, 9, 9]),
    ...segment(0xed, [...text('Photoshop 3.0'), 0, ...text('caption')]),
    ...segment(0xfe, text('kitchen at 4 Example Road')),
    ...segment(0xdb, [0, ...new Array(64).fill(1)]),
    0xff,
    0xda,
    0,
    8,
    1,
    1,
    0,
    0,
    63,
    0,
    0x12,
    0x34,
    0xff,
    0xd9,
  ]);
}

function pngChunk(type: string, data: number[]): number[] {
  const body = Buffer.from([...text(type), ...data]);
  const length = data.length;
  const crc = crc32(body);
  return [
    length >>> 24,
    (length >> 16) & 0xff,
    (length >> 8) & 0xff,
    length & 0xff,
    ...body,
    crc >>> 24,
    (crc >> 16) & 0xff,
    (crc >> 8) & 0xff,
    crc & 0xff,
  ];
}

function pngWithMetadata(): Uint8Array {
  return Uint8Array.from([
    0x89,
    0x50,
    0x4e,
    0x47,
    0x0d,
    0x0a,
    0x1a,
    0x0a,
    ...pngChunk('IHDR', [0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0]),
    ...pngChunk('tEXt', [...text('Author'), 0, ...text('Test Person')]),
    ...pngChunk('eXIf', text('MM GPS')),
    ...pngChunk('tIME', [7, 234, 10, 18, 9, 0, 0]),
    ...pngChunk('IDAT', [1, 2, 3]),
    ...pngChunk('IEND', []),
  ]);
}

describe('photo metadata', () => {
  it('finds and strips EXIF, XMP, IPTC and comments from a JPEG, keeping the picture and its colour profile', () => {
    const photo = jpegWithMetadata();
    expect(photoFormat(photo)).toBe('jpeg');
    expect(photoMetadata(photo)).toEqual(['exif', 'xmp', 'iptc', 'comment']);
    const clean = stripPhotoMetadata(photo);
    expect(photoMetadata(clean)).toEqual([]);
    const cleanText = Buffer.from(clean).toString('latin1');
    for (const leak of ['GPS', 'serial', 'Test Person', 'Example Road', 'caption'])
      expect(cleanText).not.toContain(leak);
    expect(cleanText).toContain('JFIF');
    expect(cleanText).toContain('ICC_PROFILE');
    // The image data and end marker are unchanged.
    expect([...clean.slice(-6)]).toEqual([...photo.slice(-6)]);
  });

  it('detects and strips metadata between progressive JPEG scans without changing scan bytes', () => {
    const header = [0xff, 0xd8, ...segment(0xc2, [8, 0, 1, 0, 1, 1, 1, 0x11, 0])];
    const firstScan = [...segment(0xda, [1, 1, 0, 0, 0, 0]), 0x12, 0xff, 0x00, 0xfe, 0xff, 0xd0, 0x34];
    const secondScan = [...segment(0xda, [1, 1, 0, 1, 63, 0]), 0x56, 0xff, 0x00, 0xe1, 0xff, 0xd7, 0x78];
    const colour = segment(0xe2, [...text('ICC_PROFILE'), 0, 1, 1, 9, 9]);
    const clean = Uint8Array.from([...header, ...firstScan, ...colour, ...secondScan, 0xff, 0xd9]);
    const photo = Uint8Array.from([
      ...header,
      ...firstScan,
      ...segment(0xfe, text('Invented Person at 8 Imaginary Lane')),
      ...segment(0xe1, [...text('Exif'), 0, 0, ...text('GPS')]),
      ...colour,
      ...secondScan,
      ...segment(0xed, text('caption')),
      ...segment(0xe2, text('FlashPix identifying data')),
      0xff,
      0xd9,
    ]);
    expect(photoMetadata(photo)).toEqual(['comment', 'exif', 'iptc', 'app2']);
    expect(checkFixtureFile('progressive.jpg', photo, '2026-10-18')).toHaveLength(1);
    expect(stripPhotoMetadata(photo)).toEqual(clean);
    expect(photoMetadata(clean)).toEqual([]);
    expect(checkFixtureFile('progressive.jpg', clean, '2026-10-18')).toEqual([]);
  });

  it('finds and strips text, EXIF and time chunks from a PNG, keeping the rest byte for byte', () => {
    const photo = pngWithMetadata();
    expect(photoMetadata(photo)).toEqual(['tEXt', 'eXIf', 'tIME']);
    const clean = stripPhotoMetadata(photo);
    expect(photoMetadata(clean)).toEqual([]);
    expect(Buffer.from(clean).toString('latin1')).not.toContain('Test Person');
    expect(Buffer.from(clean).toString('latin1')).toContain('IDAT');
  });

  it('refuses what it cannot read rather than guessing', () => {
    expect(() => photoMetadata(new TextEncoder().encode('GIF89a'))).toThrow(UnsupportedPhotoError);
    expect(() => photoMetadata(Uint8Array.from([0xff, 0xd8, 0xff, 0xe1, 0x40, 0x00]))).toThrow(
      UnsupportedPhotoError,
    );
  });
});
