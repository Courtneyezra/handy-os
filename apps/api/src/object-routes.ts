/**
 * The memory store's upload and read URLs. The token is the credential, so these sit outside the
 * session. They are mounted only with the memory store; an S3 store's URLs are on the bucket.
 *
 * The browser PUTs from the web app's origin, so the token routes allow any origin. The token is
 * the secret. The bucket's own CORS is hosting, not a second store.
 */
import { FOUND_WORK_VIDEO_MAX_BYTES, FOUND_WORK_VOICE_MAX_BYTES } from '@handy-os/contracts';
import type { MemoryObjectStore } from '@handy-os/orchestration';
import type { Env, Hono } from 'hono';

const MAX_OBJECT_BYTES = 15_000_000;

/** The upload token has already bound the size and type it was signed for; this only bounds memory. */
const maxBytesOf = (contentType: string): number =>
  contentType.startsWith('video/')
    ? FOUND_WORK_VIDEO_MAX_BYTES
    : contentType.startsWith('audio/')
      ? FOUND_WORK_VOICE_MAX_BYTES
      : MAX_OBJECT_BYTES;

function allow(headers: Headers): void {
  headers.set('access-control-allow-origin', '*');
  headers.set('access-control-allow-methods', 'PUT, GET, OPTIONS');
  headers.set('access-control-allow-headers', 'content-type');
  headers.set('access-control-max-age', '600');
}

export function mountObjectRoutes<E extends Env>(app: Hono<E>, photos: MemoryObjectStore): void {
  app.options('/object-uploads/:token', (c) => {
    allow(c.res.headers);
    return c.body(null, 204);
  });
  app.options('/object-reads/:token', (c) => {
    allow(c.res.headers);
    return c.body(null, 204);
  });
  app.put('/object-uploads/:token', async (c) => {
    allow(c.res.headers);
    const contentType = (c.req.header('content-type') ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
    const max = maxBytesOf(contentType);
    const claimed = Number(c.req.header('content-length'));
    if (Number.isFinite(claimed) && claimed > max) return c.json({ error: 'too_large' }, 413);
    const bytes = new Uint8Array(await c.req.arrayBuffer());
    if (bytes.byteLength > max) return c.json({ error: 'too_large' }, 413);
    const ok = await photos.receive(c.req.param('token'), bytes, contentType);
    if (!ok) return c.json({ error: 'forbidden' }, 403);
    return c.body(null, 204);
  });
  app.get('/object-reads/:token', async (c) => {
    const granted = await photos.readGranted(c.req.param('token'));
    if (!granted) return c.json({ error: 'not_found' }, 404);
    const headers = new Headers({
      'content-type': granted.contentType,
      'cache-control': 'private, no-store',
    });
    allow(headers);
    return new Response(granted.bytes, { status: 200, headers });
  });
}
