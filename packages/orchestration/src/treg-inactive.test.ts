/**
 * Intent: the treg caller ships inactive (engineering call at HAO-2147's stop). Nothing in the worker or the
 * API builds it, so no paid call can be made until HAO-2206 wires it under its own conditions.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const sourcesOf = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'node_modules' ? [] : sourcesOf(path);
    return /\.(ts|tsx)$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [path] : [];
  });

describe('the treg caller', () => {
  it('is built by nothing in the worker or the API, so no paid call can be made yet', () => {
    const root = resolve(__dirname, '../../..');
    const builders = ['apps/worker/src', 'apps/api/src']
      .flatMap((dir) => sourcesOf(join(root, dir)))
      .filter((file) => /\btregFromEnv\b/.test(readFileSync(file, 'utf8')));
    expect(builders).toEqual([]);
  });
});
