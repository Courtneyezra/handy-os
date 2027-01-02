/**
 * Intent: the treg caller ships inactive (engineering call at HAO-2147's stop). The API never builds it and
 * the worker builds it in one place, behind the GROWTH_AD_SCAN=on switch for the monthly rival-ad scan
 * (HAO-2138), so no paid call is made until someone switches that on and HAO-2206 wires the rest under its conditions.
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
  it('is built only by the worker, and only behind the GROWTH_AD_SCAN switch, so no paid call can be made yet', () => {
    const root = resolve(__dirname, '../../..');
    const builders = ['apps/worker/src', 'apps/api/src']
      .flatMap((dir) => sourcesOf(join(root, dir)))
      .filter((file) => /\btregFromEnv\b/.test(readFileSync(file, 'utf8')));
    expect(builders.map((file) => file.slice(root.length + 1))).toEqual(['apps/worker/src/production.ts']);
    expect(readFileSync(join(root, 'apps/worker/src/production.ts'), 'utf8')).toMatch(
      /GROWTH_AD_SCAN !== 'on' \? null : tregFromEnv/,
    );
  });
});
