/**
 * The travel provider asks only a routing table of our own, with a rounded cell rather than a door,
 * and reads it. No network.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { assertRoutingConfigured, assertSelfHosted, osrmTravelTime, OutsideRoutingError } from './travel';

const HERE = { latitude: 52.95, longitude: -1.16 };
const THERE = { latitude: 53.05, longitude: -1.2 };

const REFUSED = [
  'https://router.project-osrm.org',
  'https://routing.openstreetmap.de/routed-car',
  'https://api.mapbox.com/directions/v5',
  'https://maps.googleapis.com/maps/api',
  'https://api.tomtom.com',
  'https://api.stadiamaps.com',
  'https://osrm.handy.example',
  'http://8.8.8.8:5000',
  'http://172.32.0.1:5000',
  'http://[2001:db8::1]:5000',
  'http://osrm.railway.internal.handy.example:5000',
  'ftp://10.0.0.8/osrm',
  'not a url',
];

const OURS = [
  'http://localhost:5000',
  'http://127.0.0.1:5000',
  'http://10.0.0.8:5000',
  'http://172.16.4.2:5000',
  'http://192.168.1.20:5000',
  'http://100.101.102.103:5000',
  'http://osrm.railway.internal:5000',
  'http://[::1]:5000',
  'http://[fd12:3456::8]:5000',
];

describe('a self-hosted routing table', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('refuses any host that is not ours, before any request', async () => {
    for (const base of REFUSED) {
      const fetch = vi.fn();
      await expect(osrmTravelTime(base, fetch).legs([HERE, THERE]), base).rejects.toBeInstanceOf(
        OutsideRoutingError,
      );
      expect(fetch, base).not.toHaveBeenCalled();
    }
  });

  it('stops a process starting with a routing table that is not ours, and names the fix', () => {
    expect(() => assertRoutingConfigured()).not.toThrow();
    vi.stubEnv('HANDY_OSRM_URL', 'http://10.0.0.8:5000');
    expect(() => assertRoutingConfigured()).not.toThrow();
    vi.stubEnv('HANDY_OSRM_URL', 'https://routing.openstreetmap.de/routed-car');
    expect(() => assertRoutingConfigured()).toThrow(/HANDY_OSRM_ALLOWED_HOSTS/);
    expect(() => assertRoutingConfigured()).toThrow(OutsideRoutingError);
  });

  it('allows this machine and a private network, and a host the operator names', () => {
    for (const base of OURS) expect(() => assertSelfHosted(base), base).not.toThrow();
    expect(() => assertSelfHosted('https://osrm.handy.internal/')).toThrow(OutsideRoutingError);
    vi.stubEnv('HANDY_OSRM_ALLOWED_HOSTS', 'osrm.handy.internal, other.handy.internal');
    expect(assertSelfHosted('https://OSRM.handy.internal/').hostname).toBe('osrm.handy.internal');
    expect(() => assertSelfHosted('https://handy.internal/')).toThrow(OutsideRoutingError);
  });

  it('refuses on every call, so a host struck from the list is not asked again', async () => {
    vi.stubEnv('HANDY_OSRM_ALLOWED_HOSTS', 'osrm.handy.internal');
    const fetch = vi.fn();
    const provider = osrmTravelTime('https://osrm.handy.internal', fetch);
    vi.stubEnv('HANDY_OSRM_ALLOWED_HOSTS', '');
    await expect(provider.legs([HERE, THERE])).rejects.toBeInstanceOf(OutsideRoutingError);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('sends a cell of about a kilometre, never the door', async () => {
    const urls: string[] = [];
    const fetch = vi.fn(async (url: string) => {
      urls.push(url);
      return {
        ok: true,
        status: 200,
        json: async () => ({
          code: 'Ok',
          durations: [
            [0, 60],
            [60, 0],
          ],
        }),
      };
    });
    await osrmTravelTime('http://10.0.0.8:5000', fetch).legs([
      { latitude: 52.954831, longitude: -1.158102 },
      { latitude: 53.050417, longitude: -1.203391 },
    ]);
    expect(urls).toHaveLength(1);
    expect(urls[0]).toContain('/table/v1/driving/-1.16,52.95;-1.20,53.05?');
  });

  it('reads minutes and metres from the table, and an unknown drive stays unknown', async () => {
    const fetch = vi.fn(async (url: string) => {
      expect(url).toContain('annotations=duration,distance');
      expect(url).toContain('-1.16,52.95;-1.20,53.05');
      return {
        ok: true,
        status: 200,
        json: async () => ({
          code: 'Ok',
          durations: [
            [0, 600],
            [null, 0],
          ],
          distances: [
            [0, 4500],
            [null, 0],
          ],
        }),
      };
    });
    const matrix = await osrmTravelTime('http://10.0.0.8:5000', fetch).legs([HERE, THERE]);
    expect(matrix[0]?.[1]).toEqual({ minutes: 10, metres: 4500 });
    expect(matrix[1]?.[0]).toBeNull();
    expect(fetch).toHaveBeenCalledOnce();
  });
});
