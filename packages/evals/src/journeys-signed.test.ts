/**
 * The journey catalogue is the signed specification: every file under journeys/ is the file that was
 * signed, and nothing has been added or dropped without the manifest saying so.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { JOURNEYS_DIR } from './journey-schema';

const MANIFEST_FILE = fileURLToPath(new URL('../journeys.signed.json', import.meta.url));

const sha256Of = (dir: string): Record<string, string> =>
  Object.fromEntries(
    fs
      .readdirSync(dir, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => path.join(entry.parentPath, entry.name))
      .sort()
      .map((file) => [
        path.relative(dir, file).split(path.sep).join('/'),
        createHash('sha256').update(fs.readFileSync(file)).digest('hex'),
      ]),
  );

describe('the signed journey catalogue', () => {
  const manifest = JSON.parse(fs.readFileSync(MANIFEST_FILE, 'utf8')) as {
    source: { repository: string; branch: string; commit: string };
    files: Record<string, string>;
  };

  it('says where it was copied from', () => {
    expect(manifest.source).toMatchObject({
      repository: 'handyservices-app',
      branch: 'fm/hsa-journey-catalogue',
    });
    expect(manifest.source.commit).toMatch(/^[0-9a-f]{40}$/);
  });

  it('is forty-eight journeys (the fifteen signed, the six desk-audit scenarios, the handyman Feed, the six of customer picks the night make-safe visit the landlord asking about their home and filing a paper, the watch skill’s two, the Ask the desk bar, the aftercare skill’s seven, the growth skill’s weekly draft to a paid job, the email conversation, the booking skill’s five) and their test photos, each byte for byte the file that was signed', () => {
    expect(sha256Of(JOURNEYS_DIR)).toEqual(manifest.files);
    expect(Object.keys(manifest.files).filter((f) => f.endsWith('.json') && !f.includes('/'))).toHaveLength(
      48,
    );
  });
});
