/**
 * Run the development API: `pnpm --filter @handy-os/api dev`. The web app's development server
 * proxies /v1 and /dev to it (apps/web/vite.config.ts).
 */
import { serve } from '@hono/node-server';
import { createDevApp } from './dev-app';

const port = Number(process.env.PORT ?? 8787);
const { app, logins } = await createDevApp();
serve({ fetch: app.fetch, port, hostname: '127.0.0.1' }, () => {
  console.log(`Handy OS development API on http://127.0.0.1:${port}`);
  console.log(`In-memory database, invented people. Logins: ${logins.map((l) => l.label).join(', ')}.`);
});
