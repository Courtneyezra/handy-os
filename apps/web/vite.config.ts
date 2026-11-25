import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// index.html's quote boot script reads the API's origin as %VITE_API_BASE_URL%. Unset, it is the
// web app's own origin, as in src/main.tsx: an empty value, so the build has nothing to warn about.
process.env.VITE_API_BASE_URL ??= '';

export default defineConfig({
  plugins: [react()],
  server: { port: 5173 },
});
