import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { checkBind } from './playground';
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
  server: {
    host:
      process.env.BENCH_PLAYGROUND === '1'
        ? checkBind(process.env.BENCH_HOST ?? '127.0.0.1')
        : (process.env.BENCH_HOST ?? '127.0.0.1'),
    port: Number(process.env.BENCH_WEB_PORT ?? 4396),
    strictPort: true,
    allowedHosts: process.env.BENCH_ALLOWED_HOST ? [process.env.BENCH_ALLOWED_HOST] : [],
    hmr: false,
    proxy: Object.fromEntries(paths.map((p) => [p, api])),
  },
});
