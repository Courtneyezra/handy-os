import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const at = (p: string) => fileURLToPath(new URL(p, import.meta.url));
const web = at('../../apps/web/node_modules');

// The host lives outside the production build and the workspace, so React and the fonts resolve through
// the web app's own install, the same copies the r15 screens import.
export default defineConfig({
  root: at('.'),
  base: './',
  plugins: [react()],
  resolve: {
    alias: [
      { find: /^react(\/.*)?$/, replacement: `${web}/react$1` },
      { find: /^react-dom(\/.*)?$/, replacement: `${web}/react-dom$1` },
      { find: /^@handy-os\/(ui|contracts|domain)(\/.*)?$/, replacement: `${web}/@handy-os/$1$2` },
    ],
    dedupe: ['react', 'react-dom'],
  },
  // The mock-up page and its fonts are served from the stage folder as the build's own files.
  publicDir: at('../../mock-ups/stages/04_r15-screens/output'),
  server: { fs: { allow: [at('../..')] } },
  build: { outDir: at('dist'), emptyOutDir: true },
});
