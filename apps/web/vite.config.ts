import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react()],
  // The Handy mark is inlined: the cold-start splash in index.html shows it with no second request.
  build: { assetsInlineLimit: (file) => (file.endsWith('handy-mark.png') ? true : undefined) },
  server: { port: 5173 },
});
