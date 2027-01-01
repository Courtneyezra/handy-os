/**
 * Google's traffic check (HAO-1822 part 6, the captain's HAO-876 answer): what is sent, what is read
 * back, and the cases that leave a day on our own table. A fake Routes API stands in for Google.
 */
import type { DriveTable } from '@handy-os/domain';
import { describe, expect, it } from 'vitest';
import {
  googleTrafficCheck,
  ROUTES_MATRIX_URL,
  trafficBudgetOf,
  trafficCheckedDrive,
  type TrafficCheck,
} from './traffic';

const NOW = new Date('2026-11-09T09:00:00Z');
const OWN: DriveTable = { minutes: (from, to) => (from === to ? 0 : 5) };
const PLACES = [
  { id: 'base', latitude: 52.95481, longitude: -1.15814 },
  { id: 'a', latitude: 52.98673, longitude: -1.14622 },
  { id: 'b', latitude: 52.9899, longitude: -1.1399 },
];

describe('googleTrafficCheck', () => {
  it('sends rounded cells, a departure time and a field mask to the Routes API, nothing else', async () => {
    let seen: { url: string; headers: Record<string, string>; body: unknown } | null = null;
    const check = googleTrafficCheck('test-key', async (url, init) => {
      seen = { url, headers: init.headers, body: JSON.parse(init.body) };
      return {
        ok: true,
        status: 200,
        json: async () => [
          { originIndex: 0, destinationIndex: 1, duration: '601s', condition: 'ROUTE_EXISTS' },
          { originIndex: 1, destinationIndex: 0, duration: '120s', condition: 'ROUTE_EXISTS' },
          { originIndex: 0, destinationIndex: 0, duration: '0s', condition: 'ROUTE_EXISTS' },
        ],
      };
    });
    const grid = await check.legs(
      [
        { latitude: 52.95481, longitude: -1.15814 },
        { latitude: 52.98673, longitude: -1.14622 },
      ],
      new Date('2026-11-12T08:00:00Z'),
    );
    expect(seen).toEqual({
      url: ROUTES_MATRIX_URL,
      headers: {
        'content-type': 'application/json',
        'x-goog-api-key': 'test-key',
        'x-goog-fieldmask': 'originIndex,destinationIndex,duration,condition',
      },
      body: {
        origins: [
          { waypoint: { location: { latLng: { latitude: 52.95, longitude: -1.16 } } } },
          { waypoint: { location: { latLng: { latitude: 52.99, longitude: -1.15 } } } },
        ],
        destinations: [
          { waypoint: { location: { latLng: { latitude: 52.95, longitude: -1.16 } } } },
          { waypoint: { location: { latLng: { latitude: 52.99, longitude: -1.15 } } } },
        ],
        travelMode: 'DRIVE',
        routingPreference: 'TRAFFIC_AWARE',
        departureTime: '2026-11-12T08:00:00.000Z',
      },
    });
    expect(grid).toEqual([
      [0, 11],
      [2, null],
    ]);
  });

  it('rejects when Google answers an error, so the day stays on our own table', async () => {
    const check = googleTrafficCheck('test-key', async () => ({
      ok: false,
      status: 403,
      json: async () => ({}),
    }));
    await expect(check.legs([{ latitude: 52.95, longitude: -1.16 }], NOW)).rejects.toThrow('403');
  });
});

describe('trafficCheckedDrive', () => {
  const slow = (minutes: number): { calls: number; check: TrafficCheck } => {
    const state = { calls: 0, check: null as unknown as TrafficCheck };
    state.check = {
      async legs(points) {
        state.calls += 1;
        return points.map((_, i) => points.map((__, j) => (i === j ? 0 : minutes)));
      },
    };
    return state;
  };

  it('raises a drive to the traffic time when that is longer, and never lowers one', async () => {
    const heavy = slow(17);
    const drive = await trafficCheckedDrive(OWN, PLACES, '2026-11-12', NOW, heavy.check);
    expect(drive.minutes('base', 'a')).toBe(17);
    const light = slow(2);
    const same = await trafficCheckedDrive(OWN, PLACES, '2026-11-12', NOW, light.check);
    expect(same.minutes('base', 'a')).toBe(5);
  });

  it('asks nothing for a day already past, one too far ahead, or without a key', async () => {
    const heavy = slow(17);
    expect(await trafficCheckedDrive(OWN, PLACES, '2026-11-09', NOW, heavy.check)).toBe(OWN);
    expect(await trafficCheckedDrive(OWN, PLACES, '2027-06-01', NOW, heavy.check)).toBe(OWN);
    expect(await trafficCheckedDrive(OWN, PLACES, '2026-11-12', NOW, null)).toBe(OWN);
    expect(heavy.calls).toBe(0);
  });

  it('asks nothing for more stops than one matrix holds, and falls back when Google fails', async () => {
    const many = Array.from({ length: 26 }, (_, i) => ({
      id: `p${i}`,
      latitude: 52 + i * 0.02,
      longitude: -1,
    }));
    const heavy = slow(17);
    expect(await trafficCheckedDrive(OWN, many, '2026-11-12', NOW, heavy.check)).toBe(OWN);
    expect(heavy.calls).toBe(0);
    const broken: TrafficCheck = {
      async legs() {
        throw new Error('down');
      },
    };
    expect((await trafficCheckedDrive(OWN, PLACES, '2026-11-12', NOW, broken)).minutes('base', 'a')).toBe(5);
  });

  it('shares one answer and one wait across the days of a booking operation', async () => {
    const heavy = slow(17);
    const operation = {};
    const budget = trafficBudgetOf(operation);
    expect(trafficBudgetOf(operation)).toBe(budget);
    await trafficCheckedDrive(OWN, PLACES, '2026-11-12', NOW, heavy.check, budget);
    await trafficCheckedDrive(OWN, PLACES, '2026-11-12', NOW, heavy.check, budget);
    expect(heavy.calls).toBe(1);
    await trafficCheckedDrive(OWN, PLACES, '2026-11-13', NOW, heavy.check, budget);
    expect(heavy.calls).toBe(2);
    const spent = { ...budget, signal: AbortSignal.abort() };
    expect(await trafficCheckedDrive(OWN, PLACES, '2026-11-14', NOW, heavy.check, spent)).toBe(OWN);
    expect(heavy.calls).toBe(2);
  });
});
