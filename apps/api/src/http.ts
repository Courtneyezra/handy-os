/**
 * The HTTP listener. Hono speaks `Request` and `Response`; this turns a Node request into one and
 * writes the answer back. A body over 32MB is refused before it is kept.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { reportFailure } from '@handy-os/contracts';

export const MAX_HTTP_BYTES = 32 * 1024 * 1024;

export interface FetchApp {
  fetch(request: Request): Response | Promise<Response>;
}

async function readBody(req: IncomingMessage): Promise<Uint8Array | 'too_large'> {
  const declared = Number(req.headers['content-length'] ?? 0);
  if (Number.isFinite(declared) && declared > MAX_HTTP_BYTES) return 'too_large';
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buf.length;
    if (size > MAX_HTTP_BYTES) return 'too_large';
    chunks.push(buf);
  }
  return Buffer.concat(chunks);
}

export async function toRequest(req: IncomingMessage, body: Uint8Array): Promise<Request> {
  const host = req.headers.host ?? '127.0.0.1';
  const url = new URL(req.url ?? '/', `http://${host}`);
  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) for (const item of value) headers.append(key, item);
    else headers.set(key, value);
  }
  const method = req.method ?? 'GET';
  if (method === 'GET' || method === 'HEAD') return new Request(url, { method, headers });
  return new Request(url, { method, headers, body: Buffer.from(body) });
}

async function writeResponse(res: ServerResponse, response: Response): Promise<void> {
  const headers: Record<string, string> = {};
  response.headers.forEach((value, key) => {
    headers[key] = value;
  });
  res.writeHead(response.status, headers);
  // A stream has no end to wait for: each chunk goes out as it comes, and the reader stops when the
  // browser goes away.
  if (headers['content-type']?.startsWith('text/event-stream') && response.body) {
    const reader = response.body.getReader();
    res.on('close', () => void reader.cancel().catch(() => undefined));
    for (;;) {
      const { done, value } = await reader.read().catch(() => ({ done: true, value: undefined }));
      if (done) break;
      res.write(value);
    }
    res.end();
    return;
  }
  res.end(Buffer.from(await response.arrayBuffer()));
}

export function listenHttp(app: FetchApp, port: number, host = '0.0.0.0'): Server {
  const server = createServer((req, res) => {
    void (async () => {
      const body = await readBody(req);
      if (body === 'too_large') {
        res.writeHead(413, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'too_large' }));
        return;
      }
      const response = await app.fetch(await toRequest(req, body));
      await writeResponse(res, response);
    })().catch((error: unknown) => {
      reportFailure({ route: 'http' }, error);
      if (res.headersSent) {
        res.destroy();
        return;
      }
      res.writeHead(500, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'internal' }));
    });
  });
  server.listen(port, host);
  return server;
}
