/**
 * Intent (the road-times step, STRATEGY.md booking engine step 6): a month the bench books on the
 * estimate never inherits a road table from the shell it runs in, and every request the app sends a
 * table is counted, with whether it was answered, so a quote is called road-backed only when the
 * table answered it.
 */
import { afterEach, expect, it, vi } from 'vitest';
import { withRoadTable } from './road-table';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it('plays a month booked on the estimate with no road table, whatever the shell names, and puts it back', async () => {
  vi.stubEnv('HANDY_OSRM_URL', 'http://10.0.0.8:5000');
  const played = await withRoadTable(undefined, async () => process.env.HANDY_OSRM_URL);
  expect(played.result).toBeUndefined();
  expect(process.env.HANDY_OSRM_URL).toBe('http://10.0.0.8:5000');
});

it('counts each table request the app sends, answered or not, and nothing else it fetches', async () => {
  vi.stubGlobal('fetch', async (input: string) =>
    input.includes('1.16,52.95') ? new Response('{}', { status: 400 }) : new Response('{"code":"Ok"}'),
  );
  const played = await withRoadTable('http://127.0.0.1:5000', async () => {
    const base = process.env.HANDY_OSRM_URL;
    await fetch(`${base}/table/v1/driving/-1.15,52.99;-1.16,52.98?annotations=duration,distance`);
    await fetch(`${base}/table/v1/driving/-1.15,52.99;-1.16,52.95?annotations=duration,distance`);
    await fetch('http://127.0.0.1:3000/');
  });
  expect(played.watch).toEqual({ asks: 2, answered: 1, failed: 1, calls: null });
});
