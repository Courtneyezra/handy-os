// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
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

// The page is served with its playground flag, so the routes stay uncalled even while state is slow or failing.
it('calls neither /desk/review nor /__bench/send from a playground page whose state never arrives', async () => {
  document.documentElement.innerHTML = readFileSync(join(import.meta.dirname, 'index.html'), 'utf8');
  document.documentElement.dataset.playground = '1';
  const calls: string[] = [];
  vi.stubGlobal('fetch', (url: string) => {
    calls.push(String(url));
    return new Promise(() => undefined);
  });
  await import('./chat');
  const form = document.getElementById('form') as HTMLFormElement;
  const text = document.getElementById('text') as HTMLTextAreaElement;
  text.value = 'hello';
  form.requestSubmit();
  text.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  document.querySelector<HTMLElement>('[data-pane=review]')!.click();
  for (const id of ['attach', 'camera', 'wall', 'record']) document.getElementById(id)!.click();
  expect(document.getElementById('toDesk')!.textContent).toBe('Inspector ›');
  expect(calls.filter((c) => c.includes('/desk') || c.includes('/__bench/send'))).toEqual([]);
  expect(document.getElementById('reviewFrame')!.getAttribute('src')).toBe('about:blank');
});
