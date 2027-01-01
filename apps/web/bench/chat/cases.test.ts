// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { readMarkForm, renderCases, renderMarkForm, type CaseConfig } from './cases';
import { renderTurns, turnsOf, type RecordedInspection } from './turns';

// HAO-1855, part playground-save-case: the form and list the person sees.
const config: CaseConfig = {
  ticks: [
    { id: 'wrong_skill', label: 'Wrong skill', needs: 'skill' },
    { id: 'no_tool', label: 'Should not have used a tool', needs: 'tool' },
    { id: 'quote', label: 'Should have quoted', needs: null },
  ],
  skills: ['scoping', 'quoted'],
  tools: ['send_message', 'transition'],
  cases: [],
};

it('offers Mark bad on every turn the customer spoke in', () => {
  const recorded = JSON.parse(
    readFileSync(join(__dirname, 'fixtures', 'multi-job-quote.json'), 'utf8'),
  ) as RecordedInspection;
  const turns = turnsOf(recorded);
  document.body.innerHTML = renderTurns(turns, '{"phone":"+447700900123"}');
  const marks = Array.from(document.querySelectorAll<HTMLElement>('[data-mark]'));
  expect(marks.map((m) => m.dataset.mark)).toEqual(
    turns.filter((t) => t.customer.length).map((t) => String(t.n)),
  );
  expect(marks.length).toBeGreaterThan(0);
  // The chat is bound to the card, so switching customer or path before a refresh cannot change what is saved.
  expect(marks.every((m) => m.dataset.source === '{"phone":"+447700900123"}')).toBe(true);
});

it('asks what went wrong as a required field, with a pick beside each tick that needs one', () => {
  document.body.innerHTML = renderMarkForm(config, 3);
  expect(document.querySelector<HTMLTextAreaElement>('[name=note]')!.required).toBe(true);
  expect(document.querySelector<HTMLTextAreaElement>('[name=goodReply]')!.required).toBe(false);
  expect(
    Array.from(document.querySelectorAll('[data-pick=wrong_skill] option'), (o) => o.textContent),
  ).toEqual(['scoping', 'quoted']);
  expect(document.querySelector('[data-pick=quote]')).toBeNull();
});

it('reads only the ticked ticks, each with its pick, and the confirmation', () => {
  document.body.innerHTML = renderMarkForm(config, 2);
  const form = document.querySelector('form')!;
  form.querySelector<HTMLTextAreaElement>('[name=note]')!.value = 'Asked twice';
  form.querySelector<HTMLInputElement>('[data-tick=wrong_skill]')!.checked = true;
  form.querySelector<HTMLSelectElement>('[data-pick=wrong_skill]')!.value = 'quoted';
  form.querySelector<HTMLInputElement>('[data-tick=quote]')!.checked = true;
  expect(readMarkForm(form)).toEqual({
    note: 'Asked twice',
    goodReply: '',
    ticks: [{ id: 'wrong_skill', value: 'quoted' }, { id: 'quote' }],
    confirmedInvented: false,
  });
});

it('shows each saved case with its state, and says so when there are none', () => {
  expect(renderCases([])).toContain('No saved cases yet');
  document.body.innerHTML = renderCases([
    { id: '201-hi', title: 'Marked bad: hi', state: 'saved', turns: 2 },
    { id: '202-x', title: '202-x', state: 'unreadable', turns: 0 },
    { id: '203-y', title: 'Marked bad: y', state: 'fix_open', turns: 1 },
    { id: '204-z', title: 'Marked bad: z', state: 'fixed', turns: 1 },
  ]);
  expect(Array.from(document.querySelectorAll('li'), (li) => li.textContent)).toEqual([
    '201-hi Marked bad: hi Saved, waiting for a fix 2 turns',
    '202-x 202-x Unreadable 0 turns',
    '203-y Marked bad: y Fix open 1 turn',
    '204-z Marked bad: z Fixed 1 turn',
  ]);
});
