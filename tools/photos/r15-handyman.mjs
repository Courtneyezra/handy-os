// Photographs every moment of the Revision 15 handyman screens (HAO-1755, part handyman-screens) and
// the payer's page at 390x844 (phone) and 1280x800, from the *.preview.tsx files next to the
// components, then each payer moment beside the handyman state it answers. No data, API or sign-in.
// Usage: node tools/photos/r15-handyman.mjs <output folder>
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../apps/web');
const fromWeb = createRequire(join(root, 'package.json'));
const { createServer } = fromWeb('vite');
const react = fromWeb('@vitejs/plugin-react').default;
const { chromium } = createRequire(import.meta.url)('@playwright/test');
const out = resolve(process.argv[2] ?? 'photos/r15-handyman');
const tmp = join(root, '.r15-photo-handyman');
const SIZES = { computer: [1280, 800], phone: [390, 844] };

const dir = '../src/r15/handyman';
const screens = {
  today: ['TodayScreen', ['busy', 'on-site', 'done', 'quiet']],
  handycam: ['HandyCamScreen', ['record', 'read', 'waiting', 'approved', 'declined', 'no-signal', 'checked']],
  found: ['FoundWorkScreen', ['film', 'asked', 'waiting', 'approved', 'declined', 'no-signal']],
  payer: ['PayerApprovalPage', ['ask', 'approved', 'declined']],
};
// A payer moment drawn beside the handyman state it answers, both at phone width.
const pairs = [
  ['ask', 'waiting'],
  ['approved', 'approved'],
  ['declined', 'declined'],
];

mkdirSync(tmp, { recursive: true });
mkdirSync(out, { recursive: true });
writeFileSync(
  join(tmp, 'index.html'),
  '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"></head><body><div id="root"></div><script type="module" src="./entry.tsx"></script></body></html>',
);
const imports = Object.entries(screens)
  .map(([k, [file]]) => `import * as ${k} from '${dir}/${file}.preview';`)
  .join('\n');
writeFileSync(
  join(tmp, 'entry.tsx'),
  `import '@fontsource/poppins/latin-400.css';
import '@fontsource/poppins/latin-600.css';
import '@fontsource/poppins/latin-700.css';
import '@fontsource/poppins/latin-800.css';
import '@handy-os/ui/tokens.css';
import '@handy-os/ui/band.css';
import { createRoot } from 'react-dom/client';
${imports}
const all: Record<string, any> = { today, handycam, found, payer };
const draw = (name: string, id: string, size: 'phone' | 'computer') =>
  all[name].default.moments.find((m: any) => m.id === id).render(size);
const p = new URLSearchParams(location.search);
document.body.style.margin = '0';
const pair = p.get('pair');
const root = document.getElementById('root')!;
if (pair) {
  const [payerId, camId] = pair.split(',');
  root.style.cssText = 'display:flex;gap:24px;width:804px;align-items:flex-start;background:#e2e8f0;padding:12px';
  createRoot(root).render(
    <>
      <div style={{ width: 390 }}>{draw('handycam', camId, 'phone')}</div>
      <div style={{ width: 390 }}>{draw('payer', payerId, 'phone')}</div>
    </>,
  );
} else {
  root.style.cssText = 'height:100vh';
  createRoot(root).render(draw(p.get('screen')!, p.get('moment')!, p.get('size') as 'phone'));
}
`,
);

const server = await createServer({
  root: tmp,
  configFile: false,
  plugins: [react()],
  server: { port: 0, fs: { allow: [resolve(root, '../..')] } },
  logLevel: 'error',
});
await server.listen();
const base = server.resolvedUrls.local[0];
const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH || undefined });
async function shoot(url, width, height, file) {
  const page = await browser.newPage({ viewport: { width, height } });
  await page.goto(url);
  await page.evaluate('document.fonts.ready');
  await page.waitForSelector('[data-screen]');
  await page.screenshot({ path: join(out, file), fullPage: true });
  await page.close();
}
try {
  for (const [name, [, moments]] of Object.entries(screens)) {
    for (const moment of moments) {
      for (const [size, [width, height]] of Object.entries(SIZES)) {
        await shoot(
          `${base}?screen=${name}&moment=${moment}&size=${size}`,
          width,
          height,
          `${name}-${moment}-${size}.png`,
        );
      }
    }
  }
  for (const [payerId, camId] of pairs) {
    await shoot(`${base}?pair=${payerId},${camId}`, 828, 900, `pair-${payerId}.png`);
  }
} finally {
  await browser.close();
  await server.close();
  rmSync(tmp, { recursive: true, force: true });
}
