/**
 * The fixture pipeline and the gate on `packages/evals/fixtures` (WP11: "a fixture cannot enter
 * packages/evals/fixtures without passing the pipeline test"). The last test runs the gate over the
 * real directory, so a fixture that skipped the pipeline fails `pnpm test`.
 *
 * The production-like thread below is invented. Its one number outside the UK drama range is in the
 * North American fictional range (555-01xx) and its one ordinary-looking email address is under the
 * reserved `example.com`, so the pipeline has something to replace and nothing real is written here.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { checkFixture, checkFixtureFile, checkFixtureTree } from './fixture-gate';
import { stripPhotoMetadata } from './photo-metadata';
import { pseudonymiseFixture, stampReviewed } from './pseudonymise';

const EVALS_FIXTURES = fileURLToPath(new URL('../../evals/fixtures', import.meta.url));
const TODAY = '2026-10-18';

const taken = () => ({
  id: 'scoping-tap-swap-007',
  suite: 'regression',
  source: 'production',
  added: '2026-10-18',
  category: 'tap_replacement',
  notes: 'kitchen mixer swap; the customer sent the access details unprompted',
  thread: [
    {
      from: 'customer',
      text: 'Hi, Odalys Brankworth here. Kitchen mixer tap needs swapping at 14 Wharfdale Close, DE72 3ZZ.',
    },
    { from: 'agent', text: 'Thanks Odalys, is there an isolation valve under the sink?' },
    {
      from: 'customer',
      text: 'Yes. Ring me on +1 202 555 0143 or my office 07700 900 123, or email odalys@example.com',
    },
  ],
  call_transcript: 'Brankworth speaking. The tap at Wharfdale Close drips.',
  expected_brief: { fields: { tap_type: { value: 'mixer', min_confidence: 0.8 } } },
});

describe('the pseudonymisation pipeline', () => {
  it('lists every remaining string with its path for human review', () => {
    const result = pseudonymiseFixture({
      name: 'Alice',
      nested: { nickname: 'Al' },
      words: ['hello', 'two words', ''],
    });
    expect(result.review).toEqual([
      { path: '$.name', text: 'Alice' },
      { path: '$.nested.nickname', text: 'Al' },
      { path: '$.words[0]', text: 'hello' },
      { path: '$.words[1]', text: 'two words' },
      { path: '$.words[2]', text: '' },
      { path: '$.source', text: 'production' },
    ]);
  });

  it('replaces names, numbers, email addresses, street addresses and postcodes, consistently', () => {
    const { fixture, review } = pseudonymiseFixture(taken(), {
      names: ['Odalys Brankworth'],
      addresses: ['Wharfdale Close'],
    });
    const text = JSON.stringify(fixture);
    for (const gone of ['Odalys', 'Brankworth', 'Wharfdale', '555 0143', 'example.com', '3ZZ'])
      expect(text).not.toContain(gone);
    // The drama number was already safe and is left as it was; the district stays for scoping.
    expect(text).toContain('07700 900 123');
    expect(text).toContain('DE72');
    const thread = fixture.thread as Array<{ text: string }>;
    // The same person is the same stand-in throughout.
    const standIn = /^Hi, (\w+) (\w+) here/.exec(thread[0]!.text)!;
    expect(thread[1]!.text).toContain(`Thanks ${standIn[1]}`);
    expect(fixture.call_transcript).toContain(`${standIn[2]} speaking`);
    expect(thread[2]!.text).toMatch(/\+447700900\d{3}/);
    expect(thread[2]!.text).toMatch(/person1@example\.invalid/);
    expect(review.length).toBeGreaterThan(0);
  });

  it('stamps a reviewed fixture so the gate admits it, and refuses one that still identifies someone', () => {
    const { fixture } = pseudonymiseFixture(taken(), { names: ['Odalys Brankworth'] });
    const stamped = stampReviewed(fixture, { by: 'ben', on: '2026-10-18', retentionDays: 365 });
    expect(stamped.compliance).toMatchObject({ reviewed_by: 'ben', retain_until: '2027-10-18' });
    expect(checkFixture(stamped, TODAY)).toEqual([]);

    expect(() => stampReviewed({ ...taken() }, { by: 'ben', on: '2026-10-18', retentionDays: 365 })).toThrow(
      /still carries personal data/,
    );
    expect(() => stampReviewed(fixture, { by: ' ', on: '2026-10-18', retentionDays: 365 })).toThrow(/who/);
  });

  it('refuses a production fixture that skipped the pipeline, changed after review, or outlived its period', () => {
    const { fixture } = pseudonymiseFixture(taken(), { names: ['Odalys Brankworth'] });
    expect(checkFixture(fixture, TODAY)).toEqual([
      'a production fixture has not been through the pipeline (no compliance stamp)',
    ]);
    const stamped = stampReviewed(fixture, { by: 'ben', on: '2026-10-18', retentionDays: 365 });
    expect(checkFixture({ ...stamped, notes: 'edited later' }, TODAY)).toEqual([
      'compliance.digest does not match: the fixture changed after it was reviewed',
    ]);
    expect(checkFixture(stamped, '2027-10-19')).toEqual([
      'compliance.retain_until 2027-10-18 has passed: the fixture must be removed',
    ]);
    expect(checkFixture(taken(), TODAY)).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/phone "\+1 202 555 0143"/),
        expect.stringMatching(/email "odalys@example.com"/),
        expect.stringMatching(/postcode "DE72 3ZZ"/),
        expect.stringMatching(/street_address "14 Wharfdale Close"/),
      ]),
    );
  });

  it('lets an invented fixture name a place, but never a real-looking number or email address', () => {
    const invented = {
      id: 'x',
      suite: 'regression',
      source: 'invented',
      text: 'Gutters at 2 Mill Lane, NG10 3PQ',
    };
    expect(checkFixture(invented, TODAY)).toEqual([]);
    expect(checkFixture({ ...invented, text: 'call +1 202 555 0143' }, TODAY)).toHaveLength(1);
    expect(checkFixture({ ...invented, source: 'scraped' }, TODAY)).toEqual([
      'source must be one of production, invented, simulated',
    ]);
  });
});

describe('the gate on the fixtures directory', () => {
  const jpeg = Uint8Array.from([
    0xff, 0xd8, 0xff, 0xe1, 0x00, 0x0c, 0x45, 0x78, 0x69, 0x66, 0x00, 0x00, 0x47, 0x50, 0x53, 0x21, 0xff,
    0xda, 0x00, 0x02, 0x01, 0xff, 0xd9,
  ]);

  it('refuses a photo with metadata or a file of another kind, and admits a stripped photo', () => {
    expect(checkFixtureFile('tap.jpg', jpeg, TODAY)).toEqual([
      'photo metadata left in: exif (run stripPhotoMetadata)',
    ]);
    expect(checkFixtureFile('tap.jpg', stripPhotoMetadata(jpeg), TODAY)).toEqual([]);
    expect(checkFixtureFile('conversation.md', new TextEncoder().encode('alice'), TODAY)).toHaveLength(1);
    expect(checkFixtureFile('note.ogg', Uint8Array.from([1]), TODAY)).toEqual([
      'only JSON fixtures and JPEG or PNG photos are allowed',
    ]);
  });

  it('reports every problem under a directory by its path', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fixture-gate-'));
    try {
      fs.mkdirSync(path.join(dir, 'scoping'));
      fs.writeFileSync(path.join(dir, 'scoping', 'raw.json'), JSON.stringify(taken()));
      fs.writeFileSync(path.join(dir, 'scoping', 'photo.jpg'), jpeg);
      const problems = checkFixtureTree(dir, TODAY);
      expect(problems).toContain(
        `${path.join('scoping', 'raw.json')}: a production fixture has not been through the pipeline (no compliance stamp)`,
      );
      expect(problems).toContain(
        `${path.join('scoping', 'photo.jpg')}: photo metadata left in: exif (run stripPhotoMetadata)`,
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('admits nothing under packages/evals/fixtures that did not pass the pipeline', () => {
    expect(checkFixtureTree(EVALS_FIXTURES, new Date().toISOString().slice(0, 10))).toEqual([]);
  });
});
