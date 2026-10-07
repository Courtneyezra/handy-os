/**
 * Health for the worker. The API speaks Hono; this process does not, so the listener is Node's.
 * `/health` does not touch the database. `/ready` does, and only after the loop has started.
 */
import { createServer, type Server } from 'node:http';
import { databaseReady, type Database } from '@handy-os/db';

export function startHealthServer(options: {
  port: number;
  db: Pick<Database, 'execute'>;
  started: () => boolean;
}): Server {
  const server = createServer((req, res) => {
    const path = req.url?.split('?')[0];
    const send = (status: number, body: unknown) => {
      if (res.headersSent) return;
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (req.method !== 'GET' || (path !== '/health' && path !== '/ready')) {
      send(404, { error: 'not_found' });
      return;
    }
    if (path === '/health') {
      send(200, { status: 'ok' });
      return;
    }
    void databaseReady(options.db)
      .then((up) => {
        const ready = options.started() && up;
        send(ready ? 200 : 503, { status: ready ? 'ready' : 'not_ready' });
      })
      .catch(() => send(503, { status: 'not_ready' }));
  });
  server.listen(options.port, '0.0.0.0');
  return server;
}
