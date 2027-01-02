/**
 * Intent (the road-times step, STRATEGY.md booking engine step 6): a month the bench books on the
 * estimate never inherits a road table from the shell it runs in, and every request the app sends a
 * table is counted, with whether it was answered. The bench's own reads of the real drives keep
 * working when the table closes the connection a read would reuse, as osrm-routed does to one idle
 * five seconds, which the first real-image run of the quiet month met ("fetch failed: other side closed");
 * and a table that goes silent fails the read, named, within its deadline instead of holding the
 * month until the job's own time limit.
 */
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, expect, it, vi } from 'vitest';
import type { LatLng } from '@handy-os/scheduling';
import { roadDrive, withRoadTable } from './road-table';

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

it('reads the real drives again after the table closed the connection of the last read', async () => {
  const sherwood: LatLng = { latitude: 52.9877, longitude: -1.1526 };
  const carlton: LatLng = { latitude: 52.9658, longitude: -1.0798 };
  // A stand-in answering as osrm-routed does: it promises to keep a connection five seconds, and its
  // idle timer closes one just as a late request arrives on it, as a busy month's client sends them.
  const idleSince = new WeakMap<object, number>();
  const table = createServer((request, response) => {
    const since = idleSince.get(request.socket);
    if (since !== undefined && performance.now() - since > 100) {
      request.socket.destroy();
      return;
    }
    response.setHeader('Connection', 'keep-alive');
    response.setHeader('Keep-Alive', 'timeout=5, max=512');
    response.setHeader('Content-Type', 'application/json');
    response.end(
      JSON.stringify({
        code: 'Ok',
        durations: [
          [0, 714.3],
          [702.9, 0],
        ],
      }),
      () => idleSince.set(request.socket, performance.now()),
    );
  });
  await new Promise<void>((listening) => table.listen(0, '127.0.0.1', listening));
  const base = `http://127.0.0.1:${(table.address() as AddressInfo).port}`;
  try {
    const first = await roadDrive(base, [sherwood, carlton]);
    await new Promise((later) => setTimeout(later, 200));
    const second = await roadDrive(base, [sherwood, carlton]);
    // 714.3 s is 11.905 minutes; 702.9 s is 11.715.
    expect([first(sherwood, carlton), second(sherwood, carlton), second(carlton, sherwood)]).toEqual([
      11.905, 11.905, 11.715,
    ]);
  } finally {
    table.close();
  }
});

it('fails a read the table never finishes answering within its deadline, naming it, and drops the connection', async () => {
  const sherwood: LatLng = { latitude: 52.9877, longitude: -1.1526 };
  const carlton: LatLng = { latitude: 52.9658, longitude: -1.0798 };
  // Two ways a table can go silent: it takes the request and never answers, or it starts the answer
  // and stops. Each holds its connection open until the client lets go.
  for (const stall of ['silent', 'stalled'] as const) {
    let dropped = false;
    const table = createServer((request, response) => {
      request.socket.on('close', () => (dropped = true));
      if (stall === 'stalled') {
        response.writeHead(200, { 'Content-Type': 'application/json' });
        response.write('{"code":"Ok","durations":[[0,');
      }
    });
    await new Promise<void>((listening) => table.listen(0, '127.0.0.1', listening));
    const base = `http://127.0.0.1:${(table.address() as AddressInfo).port}`;
    try {
      await expect(roadDrive(base, [sherwood, carlton], 200)).rejects.toThrow(
        `the road table did not answer within 200 ms: ${base}/table/v1/driving/-1.1526,52.9877;`,
      );
      await expect.poll(() => dropped).toBe(true);
    } finally {
      table.closeAllConnections();
      table.close();
    }
  }
});
