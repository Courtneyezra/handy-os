// Same-origin API proxy and the immutable web build from the shared image.
import { createServer, request } from 'node:http';
import { URL, fileURLToPath } from 'node:url';
import { readFile } from 'node:fs/promises';
import { resolve, extname } from 'node:path';

export function startWeb({
  port = Number(process.env.PORT ?? 8080),
  apiUrl = process.env.API_INTERNAL_URL ?? 'http://api.railway.internal:3000',
  root = '/srv/web',
} = {}) {
  const upstream = new URL(apiUrl);
  if (upstream.protocol !== 'http:') throw new Error('API_INTERNAL_URL must use private HTTP');
  const types = {
    '.html': 'text/html',
    '.js': 'text/javascript',
    '.css': 'text/css',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.ico': 'image/x-icon',
  };
  return createServer((req, res) => {
    const pathname = new URL(req.url ?? '/', 'http://web').pathname;
    if (/^\/(v1|webhooks|public|q|health|ready)(\/|$)/.test(pathname)) {
      const proxy = request(
        new URL(pathname + new URL(req.url ?? '/', 'http://web').search, upstream),
        { method: req.method, headers: { ...req.headers, host: upstream.host } },
        (reply) => {
          reply.on('error', () => res.destroy());
          res.writeHead(reply.statusCode ?? 502, reply.headers);
          reply.pipe(res);
        },
      );
      proxy.on('error', () => {
        if (res.headersSent) {
          res.destroy();
          return;
        }
        res.writeHead(502);
        res.end();
      });
      req.on('error', () => proxy.destroy());
      req.pipe(proxy);
      return;
    }
    void (async () => {
      if (!['GET', 'HEAD'].includes(req.method)) {
        res.writeHead(405);
        res.end();
        return;
      }
      const path = resolve(root, '.' + decodeURIComponent(pathname));
      if (!path.startsWith(root + '/') && path !== root) {
        res.writeHead(400);
        res.end();
        return;
      }
      let data;
      let file = path;
      try {
        data = await readFile(file);
      } catch {
        file = root + '/index.html';
        data = await readFile(file);
      }
      res.writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream' });
      res.end(req.method === 'HEAD' ? undefined : data);
    })().catch(() => {
      res.writeHead(400);
      res.end();
    });
  }).listen(port, '0.0.0.0');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) startWeb();
