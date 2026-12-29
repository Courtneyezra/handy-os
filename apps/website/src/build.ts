/**
 * Write the website to `dist/` (or the folder named by the first argument).
 *
 *   WEBSITE_ADDRESS=handyservices.app SITE_ADDRESS=my.handyservices.app ... tsx apps/website/src/build.ts
 */
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildRecordRenderer } from './build-server';
import { RECORD_RENDERER } from './routes';
import { buildSite } from './site';

const here = dirname(fileURLToPath(import.meta.url));
const out = resolve(process.argv[2] ?? join(here, '..', 'dist'));
rmSync(out, { recursive: true, force: true });
const files = await buildSite();
for (const [path, body] of files) {
  const file = join(out, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, body);
}
const renderer = join(out, RECORD_RENDERER);
mkdirSync(dirname(renderer), { recursive: true });
writeFileSync(renderer, await buildRecordRenderer());
console.log(`website: wrote ${files.size} files to ${out}`);
