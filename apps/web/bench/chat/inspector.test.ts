// @vitest-environment jsdom
import { expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderTimeline } from './inspector';
import { renderTurns, turnsOf, type RecordedInspection } from './turns';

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

/**
 * Recorded scripted journeys of the bench, trimmed to what the turn view reads (the golden
 * conversations 01-two-jobs-has-parts and 134-stop-and-unsubscribe, from tools/bench/journeys.ts).
 */
const recorded = (name: string) =>
  JSON.parse(readFileSync(join(__dirname, 'fixtures', `${name}.json`), 'utf8')) as RecordedInspection;

const multiJob = recorded('multi-job-quote');

// d:d-mdgtc5 / HAO-1855 acceptance 1: everything sits under the customer turn that caused it.
it('groups every span and message of the multi-job quote journey under exactly one turn', () => {
  const turns = turnsOf(multiJob);
  expect(turns).toHaveLength(8);
  expect(turns.reduce((n, t) => n + t.spanCount, 0)).toBe(multiJob.spans.length);
  const inbound = multiJob.checkpoints.at(-1)!.state.messages.filter((m) => m.direction === 'inbound');
  expect(turns.flatMap((t) => t.customer)).toEqual(inbound.map((m) => m.body));
  expect(turns[0]!.customer).toEqual(['Hi']);
  expect(turns[0]!.replies).toHaveLength(1);
});

// HAO-1855 acceptance 2.
it('names the skill from the decision log on each turn, and says so when none acted', () => {
  const turns = turnsOf(multiJob);
  expect(turns[0]!.skills).toEqual([]);
  expect(turns[1]!.skills).toEqual(['scoping']);
  expect(turns[7]!.skills).toEqual(['scoping', 'quoted']);
  const none = structuredClone(multiJob);
  for (const c of none.checkpoints)
    for (const k of c.state.cases) for (const d of k.decisions) d.skill = null;
  document.body.innerHTML = renderTurns(turnsOf(none));
  expect(document.querySelector('[data-turn="2"]')!.textContent).toContain('No skill acted');
  document.body.innerHTML = renderTurns(turns);
  expect(document.querySelector('[data-turn="2"]')!.textContent).toContain('Skill: scoping');
});

// HAO-1855 acceptance 3: the turn that drafts the quote.
it('shows each tool call with its input and the effect read from the record, quote total included', () => {
  const turns = turnsOf(multiJob);
  const brief = turns[1]!.calls.find((c) => c.name === 'update_brief')!;
  expect(brief.input).toBe('odd_jobs');
  expect(brief.effect).toBe('Brief changed: job_type');
  const drafting = turns.find((t) => t.quotes.length)!;
  expect(drafting.n).toBe(7);
  expect(drafting.quotes[0]!.totalPence).toBe(12900);
  expect(drafting.calls.map((c) => c.effect)).toContain('Quote version 1 drafted, total £129.00');
  document.body.innerHTML = renderTurns(turns);
  expect(document.querySelector('[data-turn="7"]')!.textContent).toContain('total £129.00');
});

// Hold for Ben and the call task have no recorded journey in the bench, so these are real tool spans'
// shapes from the lead tools (flag_human and offer_call results), read through the same reader.
it('reads a hold for Ben and a call task from the tool results', () => {
  const span = (seq: number, name: string, input: object, result: object) => ({
    id: `s${seq}`,
    seq,
    kind: 'tool',
    name,
    parentId: null,
    input,
    output: { name, args: input, result },
  });
  const state = { cases: [], messages: [], quotes: [] };
  const turns = turnsOf({
    checkpoints: [{ n: 1, spanCursor: 2, state }],
    spans: [
      span(1, 'flag_human', { reason: 'question_for_ben', note: 'asks about a discount' }, { noted: true }),
      span(2, 'offer_call', { when: 'now' }, { offered: 'now' }),
    ],
  });
  expect(turns[0]!.calls.map((c) => c.effect)).toEqual([
    'Hold for Ben: question_for_ben',
    'Call task: call offered now',
  ]);
});

// HAO-1855 acceptance 4: the curated STOP case.
it('shows a send the gate refused as refused, with the reason the record gives', () => {
  const turns = turnsOf(recorded('stop'));
  const refused = turns.filter((t) => t.refusals.length);
  expect(refused.length).toBeGreaterThan(0);
  expect(refused[0]!.refusals[0]).toContain('nothing was sent');
  document.body.innerHTML = renderTurns(turns);
  expect(document.querySelector('.refused')!.textContent).toMatch(/^Refused nothing was sent/);
});

// HAO-1855 acceptance 5.
it('shows each turn’s model cost in pence', () => {
  const costed = structuredClone(multiJob);
  const models = costed.spans.filter((s) => s.kind === 'model').slice(0, 2);
  models[0]!.metadata = { 'handy.cost_pence': 1.25 };
  models[1]!.metadata = { 'handy.cost_pence': 0.5 };
  const total = turnsOf(costed).reduce((n, t) => n + t.costPence, 0);
  expect(total).toBeCloseTo(1.75, 6);
  document.body.innerHTML = renderTurns(turnsOf(costed));
  expect(document.body.textContent).toContain('model cost 1.75p');
});

it('writes customer words into the page as text, never as markup', () => {
  const unsafe = structuredClone(multiJob);
  unsafe.checkpoints[0]!.state.messages[0]!.body = '<img src=x onerror=alert(1)>';
  document.body.innerHTML = renderTurns(turnsOf(unsafe));
  expect(document.querySelector('img')).toBeNull();
});
