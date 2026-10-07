import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
export default defineConfig({
  root: new URL('../../apps/web/e2e', import.meta.url).pathname,
  plugins: [react()],
  server: {
    host: '127.0.0.1',
    port: 4173,
    strictPort: true,
    proxy: {
      '/v1': 'http://127.0.0.1:4174',
      '/object-uploads': 'http://127.0.0.1:4174',
      '/object-reads': 'http://127.0.0.1:4174',
      '/public': 'http://127.0.0.1:4174',
      '/__e2e': 'http://127.0.0.1:4174',
    },
  },
});
