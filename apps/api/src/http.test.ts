import type { AddressInfo } from 'node:net';
import { once } from 'node:events';
import { request as httpRequest } from 'node:http';
import { describe, expect, it } from 'vitest';
import { listenHttp, MAX_HTTP_BYTES } from './http';
import { publicMessage } from './public-error';

describe('the HTTP listener', () => {
  it('serves a request, refuses an oversized body, and hides the error', async () => {
    const server = listenHttp(
      {
        fetch: async (request) => {
          const url = new URL(request.url);
          if (url.pathname === '/boom')
            throw new Error('sk_live_secretvalue postgres://handy:secret@db/handy');
          return Response.json({ ok: true });
        },
      },
      0,
    );
    await once(server, 'listening');
    const port = (server.address() as AddressInfo).port;
    try {
      expect(await (await fetch(`http://127.0.0.1:${port}/health`)).json()).toEqual({ ok: true });
      const status = await new Promise<number>((resolve, reject) => {
        const req = httpRequest(
          {
            hostname: '127.0.0.1',
            port,
            path: '/big',
            method: 'POST',
            headers: { 'content-length': String(MAX_HTTP_BYTES + 1) },
          },
          (res) => {
            res.resume();
            resolve(res.statusCode ?? 0);
          },
        );
        req.on('error', reject);
        req.end();
      });
      expect(status).toBe(413);
      const boom = await fetch(`http://127.0.0.1:${port}/boom`);
      expect(boom.status).toBe(500);
      const body = await boom.text();
      expect(body).toContain('"error":"internal"');
      expect(body).not.toContain('sk_live_secretvalue');
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('redacts a database url from a printed error', () => {
    const printed = publicMessage(
      new Error('connect postgres://handy:secret@ep-prod-marker.example/handy failed'),
    );
    expect(printed).toContain('postgres://redacted');
    expect(printed).not.toContain('secret');
  });
});
