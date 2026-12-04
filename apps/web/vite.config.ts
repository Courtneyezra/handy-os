import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// index.html's quote boot script reads the API's origin as %VITE_API_BASE_URL%. Unset, it is the
// web app's own origin, as in src/main.tsx: an empty value, so the build has nothing to warn about.
process.env.VITE_API_BASE_URL ??= '';

export default defineConfig({
  plugins: [react()],
  // The Handy mark is inlined: the cold-start splash in index.html and the quote's loading screen show
  // it with no second request.
  build: {
    assetsInlineLimit: (file) => (/handy-mark(\.png|-large\.webp)$/.test(file) ? true : undefined),
  },
  server: { port: 5173 },
});
