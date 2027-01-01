// @vitest-environment jsdom
import { expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { limitToPlayground } from './limit';

// The playground must not call the routes it does not serve: /desk, /desk/review, and free chat's send.
it('hides what calls an unserved or refused route and opens the journey inspector', () => {
  document.documentElement.innerHTML = readFileSync(join(import.meta.dirname, 'index.html'), 'utf8');
  let opened = false;
  document.querySelector('[data-pane=trace]')!.addEventListener('click', () => (opened = true));
  limitToPlayground(document);
  for (const id of ['form', 'attach', 'camera', 'record', 'wall', 'reload'])
    expect(document.getElementById(id)!.hidden, id).toBe(true);
  for (const pane of ['desk', 'review'])
    expect(document.querySelector<HTMLElement>(`[data-pane=${pane}]`)!.hidden, pane).toBe(true);
  expect(document.querySelector<HTMLElement>('[data-pane=trace]')!.hidden).toBe(false);
  expect(opened).toBe(true);
});
