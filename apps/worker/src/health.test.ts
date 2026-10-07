import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import type { Database } from '@handy-os/db';
import { startHealthServer } from './health';

function db(up: boolean): Pick<Database, 'execute'> {
  return {
    execute: () => (up ? Promise.resolve({ rows: [] }) : Promise.reject(new Error('down'))),
  } as unknown as Pick<Database, 'execute'>;
}

async function ask(port: number, path: string): Promise<{ status: number; body: unknown }> {
  const response = await fetch(`http://127.0.0.1:${port}${path}`);
  return { status: response.status, body: await response.json() };
}

describe('worker health', () => {
  it('is healthy before it is ready, and ready once the loop has started and the database answers', async () => {
    let started = false;
    const server = startHealthServer({ port: 0, db: db(true), started: () => started });
    await once(server, 'listening');
    const port = (server.address() as AddressInfo).port;
    try {
      expect(await ask(port, '/health')).toEqual({ status: 200, body: { status: 'ok' } });
      expect(await ask(port, '/ready')).toEqual({ status: 503, body: { status: 'not_ready' } });
      started = true;
      expect(await ask(port, '/ready')).toEqual({ status: 200, body: { status: 'ready' } });
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('is not ready when the database is down', async () => {
    const server = startHealthServer({ port: 0, db: db(false), started: () => true });
    await once(server, 'listening');
    const port = (server.address() as AddressInfo).port;
    try {
      expect(await ask(port, '/ready')).toEqual({ status: 503, body: { status: 'not_ready' } });
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
