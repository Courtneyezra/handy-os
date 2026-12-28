// Photographs every moment of the Revision 15 founder screens (HAO-1755, part founder-screens) at
// 1280x800 and 390x844, from the *.preview.tsx files next to the components. No data, API or sign-in.
// Usage: node tools/photos/r15-founder.mjs <output folder>
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../apps/web');
const fromWeb = createRequire(join(root, 'package.json'));
const { createServer } = fromWeb('vite');
const react = fromWeb('@vitejs/plugin-react').default;
const { chromium } = createRequire(import.meta.url)('@playwright/test');
const out = resolve(process.argv[2] ?? 'photos/r15-founder');
const tmp = join(root, '.r15-founder-photo');
const SIZES = { computer: [1280, 800], phone: [390, 844] };

const screens = [
  ['controls', '../src/r15/founder/ControlsScreen.preview', ['off', 'previewing', 'goodwill-on']],
  ['week', '../src/r15/founder/WeekScreen.preview', ['steady', 'drifting']],
];

mkdirSync(tmp, { recursive: true });
mkdirSync(out, { recursive: true });
writeFileSync(
  join(tmp, 'index.html'),
  '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"></head><body><div id="root"></div><script type="module" src="./entry.tsx"></script></body></html>',
);
writeFileSync(
  join(tmp, 'entry.tsx'),
  `import '@fontsource/poppins/latin-400.css';
import '@fontsource/poppins/latin-600.css';
import '@fontsource/poppins/latin-700.css';
import '@fontsource/poppins/latin-800.css';
import '@handy-os/ui/tokens.css';
import '@handy-os/ui/band.css';
import { createRoot } from 'react-dom/client';
import * as controls from '${screens[0][1]}';
import * as week from '${screens[1][1]}';
const p = new URLSearchParams(location.search);
const mod = p.get('screen') === 'week' ? week : controls;
document.body.style.margin = '0';
document.getElementById('root')!.style.cssText = 'height:100vh';
createRoot(document.getElementById('root')!).render(<mod.Preview moment={p.get('moment') ?? ''} />);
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
try {
  for (const [name, , moments] of screens) {
    for (const moment of moments) {
      for (const [size, [width, height]] of Object.entries(SIZES)) {
        const page = await browser.newPage({ viewport: { width, height } });
        await page.goto(`${base}?screen=${name}&moment=${moment}`);
        await page.evaluate('document.fonts.ready');
        await page.waitForSelector('.bk-frame');
        await page.screenshot({ path: join(out, `${name}-${moment}-${size}.png`), fullPage: true });
        await page.close();
      }
    }
  }
} finally {
  await browser.close();
  await server.close();
  rmSync(tmp, { recursive: true, force: true });
}
