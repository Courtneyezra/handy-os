/**
 * Every markdown link, and every citation of a markdown file's heading, in the repository resolves to
 * a file and, where it names one, to a heading in that file. Rules moved out of the old front-end brief
 * are reached through such links, so a dead one would lose a rule. The walk is tools/doc-links.mjs.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ROOT } from './eslint/boundaries.mjs';
import { brokenLinks, listFiles } from './doc-links.mjs';

describe('markdown links and citations resolve', () => {
  it('reads the repository it is meant to check', () => {
    expect(listFiles(ROOT).filter((f) => f.endsWith('.md')).length).toBeGreaterThan(100);
  });

  it('finds no link to a missing file or heading', () => {
    expect(brokenLinks(ROOT)).toEqual([]);
  });

  describe('when a link is dead', () => {
    let dir: string;

    beforeAll(() => {
      dir = fs.mkdtempSync(path.join(os.tmpdir(), 'doc-links-'));
      fs.mkdirSync(path.join(dir, 'docs'));
      fs.writeFileSync(
        path.join(dir, 'docs', 'guide.md'),
        '# Guide\n\n## Real heading\n\nSee [the gone file](missing.md), [a missing heading](#no-such-heading), [the real one](#real-heading) and [the moved rule](../README.md#gone).\n',
      );
      fs.writeFileSync(
        path.join(dir, 'README.md'),
        '# Front door\n\nSee [the guide](docs/guide.md#real-heading).\n',
      );
      fs.writeFileSync(path.join(dir, 'src.ts'), '// The rule is in docs/guide.md#gone.\n');
    });

    afterAll(() => {
      fs.rmSync(dir, { recursive: true, force: true });
    });

    it('names each dead file and dead heading, and passes the live ones', () => {
      expect(brokenLinks(dir)).toEqual([
        'docs/guide.md:5 -> missing.md (no such file)',
        'docs/guide.md:5 -> #no-such-heading (no such anchor)',
        'docs/guide.md:5 -> ../README.md#gone (no such anchor)',
        'src.ts:1 -> docs/guide.md#gone (no such anchor)',
      ]);
    });
  });
});
