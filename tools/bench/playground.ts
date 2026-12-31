/**
 * The playground's rules, kept apart from the servers so a test can play each one: the one bind it
 * holds, when it stops for idleness, which checkout it runs and which page it serves. The launcher
 * (playground-launch.ts) and the bench server use them.
 */
import { existsSync, readFileSync, statSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { getRequestListener } from '@hono/node-server';
import { extname, resolve, sep } from 'node:path';

export const IDLE_STOP_MS = 2 * 60 * 60 * 1000;

/**
 * The playground's one instance: it binds loopback exclusively, and a bind that fails because the
 * port is taken means another playground runs. Requests wait with a 503 until `serveWith` hands the
 * server its handler, so the bind can be taken before the database is touched.
 */
export function claimPort(
  host: string,
  port: number,
): Promise<{ serveWith: (fetch: (request: Request) => Promise<Response>) => Server }> {
  let handle = getRequestListener(async () => new Response('starting', { status: 503 }));
  const server = createServer((req, res) => void handle(req, res));
  return new Promise((done, fail) => {
    server.once('error', (error: NodeJS.ErrnoException) =>
      fail(
        error.code === 'EADDRINUSE'
          ? new Error(`a playground is already running on ${host}:${port}; stop it first`)
          : error,
      ),
    );
    server.listen({ host, port, exclusive: true }, () =>
      done({
        serveWith: (fetch) => {
          handle = getRequestListener(fetch);
          return server;
        },
      }),
    );
  });
}

/** The shell variables the playground's processes may see; everything else, credentials included, is dropped. */
const SHELL_VARIABLES = ['PATH', 'HOME', 'LANG', 'TERM', 'TMPDIR'] as const;
/** The environment for every process the launcher starts: a few shell variables and the bench's own settings. */
export function playgroundEnv(
  source: NodeJS.ProcessEnv,
  settings: Record<string, string>,
): NodeJS.ProcessEnv {
  return {
    ...Object.fromEntries(SHELL_VARIABLES.flatMap((k) => (source[k] ? [[k, source[k]!]] : []))),
    ...settings,
  };
}
