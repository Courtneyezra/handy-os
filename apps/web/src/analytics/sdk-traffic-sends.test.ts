// @vitest-environment jsdom
import { expect, it } from 'vitest';
import { bookAgainCountLeavesPage } from './sdk-traffic';

// Intent: the live app's counts honour the browser's do-not-track setting, the one choice a visitor
// has over being counted. The real SDK runs; only the network is watched. One file each, because the
// SDK keeps state on the page between starts.
it('sends the book-again count for a visitor who has not asked not to be tracked', async () => {
  expect(await bookAgainCountLeavesPage('0')).toBe(true);
}, 15_000);
