/**
 * The travel provider refuses an outside routing company before it asks, and reads a self-hosted
 * table. No network.
 */
import { describe, expect, it, vi } from 'vitest';
import { assertSelfHosted, osrmTravelTime, OutsideRoutingError } from './travel';

const HERE = { latitude: 52.95, longitude: -1.16 };
const THERE = { latitude: 53.05, longitude: -1.2 };

const REFUSED = [
  'https://router.project-osrm.org',
  'https://project-osrm.org/route',
  'https://api.mapbox.com/directions/v5',
  'https://api.mapbox.cn',
  'https://maps.googleapis.com/maps/api',
  'https://routes.googleapis.com',
  'https://router.hereapi.com',
  'https://matrix.router.hereapi.com',
  'https://api.openrouteservice.org',
  'https://api.traveltime.com',
  'https://api.traveltimeapp.com',
  'https://graphhopper.com',
  'https://api.graphhopper.com',
  'ftp://10.0.0.8/osrm',
];

describe('a self-hosted routing table', () => {
  it('refuses an outside company before any request', async () => {
    for (const base of REFUSED) {
      const fetch = vi.fn();
      await expect(osrmTravelTime(base, fetch).legs([HERE, THERE])).rejects.toBeInstanceOf(
        OutsideRoutingError,
      );
      expect(fetch, base).not.toHaveBeenCalled();
    }
  });

  it('allows an address of our own', () => {
    expect(assertSelfHosted('http://10.0.0.8:5000').hostname).toBe('10.0.0.8');
    expect(assertSelfHosted('https://osrm.handy.internal/').protocol).toBe('https:');
  });

  it('reads minutes and metres from the table, and an unknown drive stays unknown', async () => {
    const fetch = vi.fn(async (url: string) => {
      expect(url).toContain('annotations=duration,distance');
      expect(url).toContain('-1.16,52.95;-1.2,53.05');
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
