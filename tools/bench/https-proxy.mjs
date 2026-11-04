/**
 * Local messaging bench (scratch, never deployed): the chat page over HTTPS, so a browser lets it use
 * the microphone (MediaRecorder needs a secure page). A TLS front on BENCH_HTTPS_PORT that passes
 * every request through to the bench's Vite server, which keeps serving plain HTTP on its own port.
 * The certificate is self-signed for the tailnet name: the tailnet does not issue HTTPS certificates.
 */
import { readFileSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';

const HOST = process.env.BENCH_HOST ?? '127.0.0.1';
const PORT = Number(process.env.BENCH_HTTPS_PORT ?? 4397);
const UPSTREAM_HOST = process.env.BENCH_UPSTREAM_HOST ?? HOST;
const UPSTREAM_PORT = Number(process.env.BENCH_WEB_PORT ?? 4396);

const server = https.createServer(
  { cert: readFileSync(process.env.BENCH_TLS_CERT), key: readFileSync(process.env.BENCH_TLS_KEY) },
  (request, response) => {
    const upstream = http.request(
      {
        host: UPSTREAM_HOST,
        port: UPSTREAM_PORT,
        method: request.method,
        path: request.url,
        headers: { ...request.headers, 'x-forwarded-proto': 'https' },
      },
      (reply) => {
        response.writeHead(reply.statusCode ?? 502, reply.headers);
        reply.pipe(response);
      },
    );
    upstream.on('error', (error) => {
      if (!response.headersSent) response.writeHead(502, { 'content-type': 'text/plain' });
      response.end(`bench web server unavailable: ${error.message}`);
    });
    request.pipe(upstream);
  },
);
server.listen(PORT, HOST, () =>
  console.log(`[bench https] https://${HOST}:${PORT} -> http://${UPSTREAM_HOST}:${UPSTREAM_PORT}`),
);
for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => server.close(() => process.exit(0)));
