import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { apiOrigin, productionPort } from './addresses';
// The quote boot script in index.html reads the API's origin; here the preview proxies the API.
process.env.VITE_API_BASE_URL ??= '';
// The production web build itself (apps/web/index.html and src/main.tsx, bundled and chunked as
// deployed), served by vite preview. The dev server never bundles, so a fault that only exists
// between built chunks shows here and nowhere else in this lane.
export default defineConfig({
  root: new URL('../../apps/web', import.meta.url).pathname,
  plugins: [react()],
  build: {
    // As apps/web/vite.config.ts: the splash's mark is inlined.
    assetsInlineLimit: (file) => (file.endsWith('handy-mark.png') ? true : undefined),
    outDir: new URL('../../node_modules/.cache/handy-e2e-production', import.meta.url).pathname,
    emptyOutDir: true,
  },
  preview: {
    host: '127.0.0.1',
    port: productionPort,
    strictPort: true,
    proxy: { '/v1': apiOrigin, '/public': apiOrigin },
  },
});
