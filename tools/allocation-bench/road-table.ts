/**
 * An invented road table for the bench: OSRM's table service answered from the straight line, made
 * longer by how roundabout roads are and slower by an average town speed. The app asks it through its
 * own travel provider (`HANDY_OSRM_URL`, then `fetch`), so the road-time path under test is the
 * production one; only the answer is made up. It is not real roads, and a bench result with it says
 * how the booking engine behaves given longer, road-shaped drives, never what a real road table gives.
 */
import { distanceMiles } from '@handy-os/scheduling';

export interface RoadTable {
  /** Road distance over straight-line distance. */
  circuity: number;
  /** Average speed on those roads, miles per hour. */
  mph: number;
}

/** The stand-in the road-time variant uses: 30 per cent more road than line, at 25 mph. */
export const BENCH_ROADS: RoadTable = { circuity: 1.3, mph: 25 };

const BASE = 'http://127.0.0.1:5000';
const METRES_PER_MILE = 1609.344;

/** Run `work` with the app's road table answered by `roads`, and put the environment back after. */
export async function withRoadTable<T>(roads: RoadTable | undefined, work: () => Promise<T>): Promise<T> {
  if (!roads) return work();
  const realFetch = globalThis.fetch;
  const before = process.env.HANDY_OSRM_URL;
  process.env.HANDY_OSRM_URL = BASE;
  globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const url = String(input);
    if (!url.startsWith(`${BASE}/table/v1/driving/`)) return realFetch(input, init);
    const coords = url
      .slice(`${BASE}/table/v1/driving/`.length)
      .split('?')[0]!
      .split(';')
      .map((pair) => {
        const [longitude, latitude] = pair.split(',').map(Number);
        return { latitude: latitude!, longitude: longitude! };
      });
    const leg = (from: (typeof coords)[number], to: (typeof coords)[number]) => {
      const miles = distanceMiles(from, to) * roads.circuity;
      return { seconds: (miles / roads.mph) * 3600, metres: miles * METRES_PER_MILE };
    };
    const body = {
      code: 'Ok',
      durations: coords.map((from) => coords.map((to) => leg(from, to).seconds)),
      distances: coords.map((from) => coords.map((to) => leg(from, to).metres)),
    };
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof fetch;
  try {
    return await work();
  } finally {
    globalThis.fetch = realFetch;
    if (before === undefined) delete process.env.HANDY_OSRM_URL;
    else process.env.HANDY_OSRM_URL = before;
  }
}
