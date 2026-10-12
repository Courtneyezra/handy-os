import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { apiOrigin, webPort } from './addresses';
export default defineConfig({
  root: new URL('../../apps/web/e2e', import.meta.url).pathname,
  plugins: [react()],
  server: {
    host: '127.0.0.1',
    port: webPort,
    strictPort: true,
    proxy: {
      '/v1': apiOrigin,
      '/object-uploads': apiOrigin,
      '/object-reads': apiOrigin,
      '/public': apiOrigin,
      '/__e2e': apiOrigin,
    },
  },
});
