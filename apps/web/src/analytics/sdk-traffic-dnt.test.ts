// @vitest-environment jsdom
import { expect, it } from 'vitest';
import { bookAgainCountLeavesPage } from './sdk-traffic';

// Intent: the live app's counts honour the browser's do-not-track setting, the one choice a visitor
// has over being counted. The real SDK runs; only the network is watched. One file each, because the
// SDK keeps state on the page between starts.
it('sends nothing for a visitor whose browser says do not track', async () => {
  expect(await bookAgainCountLeavesPage('1')).toBe(false);
}, 15_000);
