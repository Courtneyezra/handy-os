import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { parse } from 'yaml';

const root = join(import.meta.dirname, '..', '..');

// The iPhone lane runs in Playwright's image, whose browsers are built for one Playwright version.
it('runs the iPhone lane in the Playwright image of the locked version', () => {
  const workflow = parse(readFileSync(join(root, '.github/workflows/ci.yml'), 'utf8')) as {
    jobs: { iphone: { container: string | { image: string } } };
  };
  const container = workflow.jobs.iphone.container;
  const image = typeof container === 'string' ? container : container.image;
  const { version } = createRequire(import.meta.url)('@playwright/test/package.json') as { version: string };
  expect(image).toBe(`mcr.microsoft.com/playwright:v${version}-noble`);
});
