/** Photographs each surface's screens and lists the text under 4.5:1 (tools/photos/README.md). */
import { test, type Browser, type Page, type TestInfo } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { collectText } from './collect.js';
import { hex, MINIMUM, textContrast, type Rgba } from './contrast';
import { SURFACES, type Fixture, type Shot } from './surfaces';

/** What a screen says when the picture would be of a failure, not of the screen. */
const BROKEN = [
  'There is nothing at this address',
  'This login has not been invited',
  'Handy could not be reached',
  // Also the quote page's and the privacy notice's "We could not load …".
  'Could not load',
  'This link does not open a quote',
  'This link has run out',
  'We could not open this page',
  'No such job',
];

interface Found {
  text: string;
  colour: Rgba;
  backgrounds: Rgba[];
  picture: boolean;
}

/** Wait until the reads are answered and no loading line is left. */
async function settle(page: Page, pending: Set<unknown>) {
  let quiet = 0;
  for (const until = Date.now() + 30_000; quiet < 5;) {
    if (Date.now() > until) throw new Error(`${page.url()} never finished loading`);
    // The quote page's skeleton says what it is preparing, not that it is loading.
    const loading = await page
      .getByRole('status')
      .filter({ hasText: /^(Loading|Opening)/ })
      .or(page.locator('.ex-skeleton'))
      .count();
    quiet = pending.size === 0 && loading === 0 ? quiet + 1 : 0;
    await page.waitForTimeout(100);
  }
  await page.evaluate('document.fonts.ready');
}

const signedInAs = (person: NonNullable<Shot['person']>) =>
  `localStorage.setItem('iphone-person', ${JSON.stringify(person)})`;

/** What the browser keeps once the desk's light colours are chosen from its Settings. */
async function lightColours(browser: Browser, info: TestInfo, person: Shot['person']) {
  const context = await browser.newContext(info.project.use);
  try {
    if (person) await context.addInitScript(signedInAs(person));
    const page = await context.newPage();
    // Chosen as Ben chooses it, so this command keeps no copy of where the desk remembers it.
    await page.goto('/desk/settings');
    await page.getByRole('button', { name: 'Light colours' }).click();
    await page.getByRole('button', { name: 'Dark colours' }).waitFor();
    return await context.storageState();
  } finally {
    await context.close();
  }
}

const escapeRegExp = (words: string) => words.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

async function shoot(browser: Browser, info: TestInfo, shot: Shot, fixture: Fixture, folder: string) {
  // The colours are chosen in a browser of their own, so the screen photographed is the first this
  // one opens, as for every other shot: opened after Settings in the same page, it never settled.
  const context = await browser.newContext({
    ...info.project.use,
    ...(shot.light ? { storageState: await lightColours(browser, info, shot.person) } : {}),
  });
  try {
    if (shot.person) await context.addInitScript(signedInAs(shot.person));
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    const pending = new Set<unknown>();
    // The desk's live stream stays open for as long as the desk does.
    page.on('request', (request) => {
      if (!request.url().includes('/v1/desk/live')) pending.add(request);
    });
    page.on('requestfinished', (request) => pending.delete(request));
    page.on('requestfailed', (request) => pending.delete(request));
    for (const [address, json] of Object.entries(shot.answers ?? {}))
      await page.route(`**${address}`, (route) =>
        route.fulfill({ json: typeof json === 'function' ? json() : json }),
      );
    for (const [address, path] of Object.entries(shot.pictures ?? {}))
      await page.route(`**${address}`, (route) => route.fulfill({ path }));
    for (const [address, change] of Object.entries(shot.changes ?? {}))
      await page.route(`**${address}`, async (route) => {
        const response = await route.fetch();
        // A page may ask before it is signed in; that refusal is passed on as it is.
        if (!response.ok()) return route.fulfill({ response });
        await route.fulfill({ response, json: change(await response.json(), fixture) });
      });
    await page.goto(shot.path(fixture));
    await settle(page, pending);
    for (const words of BROKEN)
      if (await page.getByText(words).count()) throw new Error(`${shot.name}: the screen says "${words}"`);
    for (const name of shot.press ?? []) {
      // A name ending in an ellipsis is a start: a button that carries a price the shot cannot know.
      const wanted = name.endsWith('…')
        ? { name: new RegExp(`^${escapeRegExp(name.slice(0, -1))}`) }
        : { name, exact: true };
      await page.getByRole('button', wanted).or(page.getByRole('menuitem', wanted)).first().click();
    }
    for (const words of shot.open ?? []) await page.locator('summary', { hasText: words }).first().click();
    // A press or a fold can ask for more (Oversee's Team record reads its own route once opened); the page
    // is measured for the picture only after that answer is drawn, or the picture is cut at the old height.
    if (shot.press?.length || shot.open?.length) await settle(page, pending);
    if (shot.tall) {
      const { width, height } = page.viewportSize()!;
      const whole = (await page.evaluate('document.documentElement.scrollHeight')) as number;
      if (whole > height) await page.setViewportSize({ width, height: whole });
    }
    if (errors.length) throw new Error(`${shot.name}: ${errors.join('; ')}`);
    await page.screenshot({
      path: `${folder}/${shot.name}-${info.project.name}.png`,
      fullPage: true,
      animations: 'disabled',
    });
    return (await page.evaluate(collectText)) as Found[];
  } finally {
    await context.close();
  }
}

for (const [surface, shots] of Object.entries(SURFACES))
  test(surface, async ({ browser, request }, info) => {
    const fixture = (await (await request.get('/__e2e/fixture')).json()) as Fixture;
    const folder = `photos/${surface}`;
    await mkdir(folder, { recursive: true });
    const low: string[] = [];
    const unchecked: string[] = [];
    const failures: string[] = [];
    for (const shot of shots) {
      try {
        const seen = new Set<string>();
        for (const { text, colour, backgrounds, picture } of await shoot(
          browser,
          info,
          shot,
          fixture,
          folder,
        )) {
          const words = text.replaceAll('|', '/').replaceAll(/\s+/g, ' ');
          if (picture) unchecked.push(`- ${shot.name}: ${words}`);
          else {
            const ratio = textContrast(colour, backgrounds);
            const pair = `${hex(colour)} ${backgrounds.map(hex).join(' ')}`;
            if (ratio >= MINIMUM || seen.has(pair)) continue;
            seen.add(pair);
            const behind = backgrounds.length ? backgrounds.map(hex).join(' over ') : 'white';
            low.push(`| ${shot.name} | ${words} | ${hex(colour)} | ${behind} | ${ratio.toFixed(2)} |`);
          }
        }
      } catch (error) {
        failures.push((error as Error).message);
      }
    }
    // A low contrast is listed, not failed: today's screens are what the rounds are there to change.
    await writeFile(
      `${folder}/contrast-${info.project.name}.md`,
      [
        `# ${surface} at ${info.project.name}px: text under ${MINIMUM}:1`,
        '',
        low.length
          ? ['| Screen | Text | Colour | Behind | Ratio |', '| --- | --- | --- | --- | --- |', ...low].join(
              '\n',
            )
          : 'None.',
        '',
        '## Over a picture or gradient, so not measured',
        '',
        unchecked.length ? [...new Set(unchecked)].join('\n') : 'None.',
        '',
      ].join('\n'),
    );
    if (failures.length) throw new Error(failures.join('\n'));
  });
