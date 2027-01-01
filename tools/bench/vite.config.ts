import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { buildPaths } from './playground';
const api = `http://127.0.0.1:${process.env.BENCH_API_PORT ?? 4395}`;
const paths = [
  '/v1',
  '/object-uploads',
  '/object-reads',
  '/public',
  '^/q/',
  '/webhooks',
  '/__bench',
  '/__e2e',
];
export default defineConfig({
  root: new URL('../../apps/web/bench', import.meta.url).pathname,
  plugins: [react()],
  // The playground builds only the chat page, once, into the folder its API process serves.
  ...(process.env.BENCH_WEB_DIR
    ? (() => {
        const { outDir, cacheDir } = buildPaths(process.env.BENCH_WEB_DIR);
        return {
          // Vite's dependency cache would otherwise land in the checkout's node_modules.
          cacheDir,
          build: {
            outDir,
            emptyOutDir: true,
            rollupOptions: {
              // The chat page, and the real app the desk's links open: price, day pick, recap and the landlord's pages.
              input: [
                new URL('../../apps/web/bench/chat/index.html', import.meta.url).pathname,
                new URL('../../apps/web/bench/index.html', import.meta.url).pathname,
              ],
            },
          },
        };
      })()
    : {}),
  server: {
    host: process.env.BENCH_HOST ?? '127.0.0.1',
    port: Number(process.env.BENCH_WEB_PORT ?? 4396),
    strictPort: true,
    allowedHosts: process.env.BENCH_ALLOWED_HOST ? [process.env.BENCH_ALLOWED_HOST] : [],
    hmr: false,
    proxy: Object.fromEntries(paths.map((p) => [p, api])),
  },
});
