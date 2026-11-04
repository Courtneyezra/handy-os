// @vitest-environment jsdom
import { expect, it } from 'vitest';
import { renderTimeline } from './inspector';

it('renders every step and every character, safely, with long steps collapsed and expandable', () => {
  const words = 'line item and note '.repeat(1000) + '<img src=x onerror=alert(1)> END OF NOTE';
  const rows = Array.from({ length: 85 }, (_, i) => ({
    id: String(i),
    kind: 'tool',
    title: `Step ${i}`,
    at: '',
    detail: i === 0 ? words : { result: i },
  }));
  document.body.innerHTML = renderTimeline(rows);
  expect(document.querySelectorAll('details')).toHaveLength(85);
  const first = document.querySelector('details')!;
  expect(first.open).toBe(false);
  expect(first.querySelector('pre')!.textContent).toBe(words);
  expect(document.querySelector('img')).toBeNull();
  first.querySelector('summary')!.click();
  expect(first.open).toBe(true);
  expect(document.body.textContent).toContain('Step 84');
});
