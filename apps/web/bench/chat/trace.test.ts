// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { renderMarkForm, type CaseConfig } from './cases';
import { renderStepDetail, renderTrace, tickForStep } from './trace';
import { turnsOf, type RecordedInspection } from './turns';

// HAO-1855, part playground-trace-timeline: recorded scripted journeys of the bench (golden conversations
// 01-two-jobs-has-parts and 134-stop-and-unsubscribe), with the start and end each span recorded.
const recorded = (name: string) =>
  JSON.parse(readFileSync(join(__dirname, 'fixtures', `${name}.json`), 'utf8')) as RecordedInspection;
const multiJob = recorded('multi-job-quote');
const stop = recorded('stop');

const draw = (
  inspection: RecordedInspection,
  turn: number,
  view: 'lanes' | 'waterfall' | 'story',
  step: string | null = null,
) => {
  document.body.innerHTML = renderTrace(inspection, turnsOf(inspection), {
    turn,
    view,
    step,
    source: '{"phone":"+447700900123"}',
  });
};
const ms = (iso: string | undefined) => Date.parse(iso!);
const window = (spans: { startedAt?: string; endedAt?: string }[]) => ({
  from: Math.min(...spans.map((s) => ms(s.startedAt))),
  to: Math.max(...spans.map((s) => ms(s.endedAt))),
});

// Acceptance 1.
it('draws one block per turn as wide as the turn took, with its cost', () => {
  const costed = structuredClone(multiJob);
  costed.spans.filter((s) => s.kind === 'model')[2]!.metadata = { 'handy.cost_pence': 1.25 };
  draw(costed, 1, 'lanes');
  const blocks = Array.from(document.querySelectorAll<HTMLElement>('.chat-strip .blk'));
  const turns = turnsOf(costed);
  expect(blocks).toHaveLength(8);
  turns.forEach((t, i) => {
    const w = window(t.spans);
    expect(Number(blocks[i]!.dataset.ms)).toBe(w.to - w.from);
    expect(blocks[i]!.style.flexGrow).toBe(String(w.to - w.from));
  });
  expect(blocks.map((b) => b.textContent!.match(/\d+\.\d\dp/)![0])).toEqual(
    turns.map((t) => `${t.costPence.toFixed(2)}p`),
  );
  expect(blocks.some((b) => b.textContent!.includes('1.25p'))).toBe(true);
});

it('marks a turn with an errored span red and one with a flagged span amber', () => {
  // The recorded journey already has refused transitions in five of its eight turns; turn 1 is clean.
  const states = (inspection: RecordedInspection) => {
    draw(inspection, 1, 'lanes');
    return Array.from(document.querySelectorAll<HTMLElement>('.chat-strip .blk'), (b) => b.dataset.state);
  };
  expect(states(multiJob)).toEqual(['ok', 'error', 'error', 'error', 'error', 'error', 'ok', 'ok']);
  const broken = structuredClone(multiJob);
  broken.spans.find((s) => s.id === turnsOf(broken)[0]!.spans.find((x) => x.kind === 'model')!.id)!.error =
    'model did not answer';
  expect(states(broken)[0]).toBe('error');
  expect(document.querySelector('.chat-strip .blk.error')!.textContent).toContain('error');

  // The STOP journey's refused turns carry a flag, not an error.
  const stopStates = states(stop);
  expect(stopStates).toEqual(['ok', 'flag', 'flag', 'flag']);
  expect(document.querySelector('.chat-strip .blk.flag')!.textContent).toContain('flagged');
});

// Acceptance 2.
it('puts every span in its lane at its start, and effects as markers on the record row', () => {
  const turn = turnsOf(multiJob)[6]!;
  const t0 = window(turn.spans).from;
  draw(multiJob, 7, 'lanes');
  const expectLane: Record<string, string> = {
    door: 'customer',
    router: 'router',
    tool: 'tools',
    guards: 'gate',
    sender: 'gate',
    workflow: 'record',
  };
  const bars = Array.from(document.querySelectorAll<HTMLElement>('.bar[data-span]'));
  expect(bars).toHaveLength(turn.spans.length);
  for (const span of turn.spans) {
    const bar = document.querySelector<HTMLElement>(`.bar[data-span="${span.id}"]`)!;
    const quoting = span.kind === 'specialist' || span.kind === 'model';
    expect(bar.dataset.lane, `${span.kind} ${span.name}`).toBe(
      expectLane[span.kind] ?? (bar.dataset.lane === 'quote' && quoting ? 'quote' : 'agent'),
    );
    expect(Number(bar.dataset.start)).toBe(ms(span.startedAt) - t0);
    expect(bar.closest('[data-lane-row]')!.getAttribute('data-lane-row')).toBe(bar.dataset.lane);
  }
  expect(document.querySelector('[data-lane-row=quote] .bar')).not.toBeNull();
  expect(document.querySelector('[data-lane-row=agent]')!.textContent).toContain('skill: scoping');
  const markers = Array.from(document.querySelectorAll<HTMLElement>('[data-lane-row=record] .mk'));
  expect(markers.map((m) => m.title)).toContain('Quote version 1 drafted, total £129.00');
  expect(
    Array.from(document.querySelectorAll('[data-lane-row]'), (r) => r.getAttribute('data-lane-row')),
  ).toEqual(['customer', 'router', 'agent', 'quote', 'tools', 'gate', 'record']);
});

// Acceptance 3.
it('nests every span under its parent and adds the costs up to the turn’s', () => {
  const costed = structuredClone(multiJob);
  const models = turnsOf(costed)[1]!.spans.filter((s) => s.kind === 'model');
  models.forEach(
    (m, i) => (costed.spans.find((s) => s.id === m.id)!.metadata = { 'handy.cost_pence': 0.5 + i }),
  );
  const turn = turnsOf(costed)[1]!;
  draw(costed, 2, 'waterfall');
  const rows = Array.from(document.querySelectorAll<HTMLElement>('.wf-row'));
  expect(rows).toHaveLength(turn.spans.length);
  const depth = new Map(rows.map((r) => [r.dataset.span, Number(r.dataset.depth)]));
  const order = rows.map((r) => r.dataset.span);
  for (const span of turn.spans) {
    const row = document.querySelector<HTMLElement>(`.wf-row[data-span="${span.id}"]`)!;
    const parentInTurn = turn.spans.some((p) => p.id === span.parentId);
    expect(row.dataset.parent).toBe(parentInTurn ? span.parentId : '');
    if (parentInTurn) {
      expect(depth.get(span.id)).toBe(depth.get(span.parentId!)! + 1);
      expect(order.indexOf(span.id)).toBeGreaterThan(order.indexOf(span.parentId!));
    } else expect(depth.get(span.id)).toBe(0);
  }
  expect(rows.some((r) => Number(r.dataset.depth) > 0)).toBe(true);
  const total = rows.reduce((n, r) => n + Number(r.dataset.cost), 0);
  expect(total).toBeCloseTo(
    models.reduce((n, _, i) => n + 0.5 + i, 0),
    6,
  );
  expect(total).toBeCloseTo(turn.costPence, 6);
  expect(document.querySelector('.wf-total')!.textContent).toContain(`${turn.costPence.toFixed(2)}p`);
  expect(rows.every((r) => /\d(ms|s)$/.test(r.querySelector('.wf-ms')!.textContent!))).toBe(true);
});

// Acceptance 4.
it('tells the turn as numbered plain sentences, one per step that changed something', () => {
  draw(multiJob, 7, 'story');
  const items = Array.from(document.querySelectorAll('ol.story > li'), (li) => li.textContent);
  expect(items).toContain('Quote version 1 drafted, total £129.00.');
  expect(items).toContain('The job was posted to the Feed.');
  expect(items).toContain('The quote link was sent to the customer.');
  const turn = turnsOf(multiJob)[6]!;
  // A model call or a router pass changes nothing, so no sentence is written for one.
  const changed = turn.spans.filter(
    (s) =>
      s.kind === 'workflow' ||
      (s.kind === 'tool' && !/unchanged|No change/.test(turn.calls.find((c) => c.spanId === s.id)!.effect)),
  );
  expect(items).toHaveLength(changed.length + turn.spans.filter((s) => s.kind === 'sender').length);
  draw(stop, 2, 'story');
  expect(document.querySelector('ol.story')!.textContent).toMatch(/was flagged: nothing was sent/);
});

// Acceptance 5.
it('opens a step in full and opens Mark bad with that step’s check ticked', () => {
  const turns = turnsOf(multiJob);
  const turn = turns[1]!;
  const tool = turn.spans.find((s) => s.kind === 'tool' && s.name === 'update_brief')!;
  draw(multiJob, 2, 'waterfall', tool.id);
  const detail = document.querySelector('.step-detail')!;
  const pres = Array.from(detail.querySelectorAll('pre'), (p) => p.textContent);
  expect(pres).toEqual([JSON.stringify(tool.input, null, 2), JSON.stringify(tool.output, null, 2)]);
  const mark = detail.querySelector<HTMLElement>('[data-mark]')!;
  expect(mark.textContent).toBe('Mark this step bad');
  expect(mark.dataset).toMatchObject({
    mark: '2',
    tick: 'no_tool',
    tickValue: 'update_brief',
    source: '{"phone":"+447700900123"}',
  });
  const config: CaseConfig = {
    ticks: [
      { id: 'wrong_skill', label: 'Wrong skill', needs: 'skill' },
      { id: 'no_tool', label: 'Should not have used a tool', needs: 'tool' },
      { id: 'dropped', label: 'Left the customer waiting', needs: null },
    ],
    skills: ['scoping', 'quoted'],
    tools: ['send_message', 'update_brief'],
    cases: [],
  };
  document.body.innerHTML = renderMarkForm(config, 2, {
    id: mark.dataset.tick!,
    value: mark.dataset.tickValue,
  });
  const ticked = Array.from(document.querySelectorAll<HTMLInputElement>('[data-tick]'))
    .filter((b) => b.checked)
    .map((b) => b.dataset.tick);
  expect(ticked).toEqual(['no_tool']);
  expect(document.querySelector<HTMLSelectElement>('[data-pick=no_tool]')!.value).toBe('update_brief');
  // A tool the case cannot name is not ticked, so no check about another tool is saved in its place.
  document.body.innerHTML = renderMarkForm(config, 2, { id: 'no_tool', value: 'describe_media' });
  expect(document.querySelector<HTMLInputElement>('[data-tick=no_tool]')!.checked).toBe(false);
  // A step of a turn the customer did not speak in offers no Mark bad.
  const silent = { ...turn, customer: [] };
  expect(renderStepDetail(tool, silent, '{}')).not.toContain('data-mark');
});

it('ticks the skill for an agent step and the waiting send for a gate step', () => {
  const turn = turnsOf(multiJob)[1]!;
  const model = turn.spans.find((s) => s.kind === 'model')!;
  const sender = turn.spans.find((s) => s.kind === 'sender')!;
  expect(tickForStep(model, turn)).toEqual({ id: 'wrong_skill', value: 'scoping' });
  expect(tickForStep(sender, turn)).toEqual({ id: 'dropped' });
});

// Acceptance 7.
it('says how many spans the collector dropped', () => {
  const lossy = structuredClone(multiJob);
  lossy.coverage = { complete: false, droppedSpans: 3 };
  draw(lossy, 7, 'lanes');
  expect(document.querySelector('.dropped')!.textContent).toBe(
    'The collector dropped 3 spans: this timeline is missing them.',
  );
  lossy.coverage = { complete: true, droppedSpans: 0 };
  draw(lossy, 7, 'lanes');
  expect(document.querySelector('.dropped')).toBeNull();
});

it('writes span words into the page as text, never as markup', () => {
  const unsafe = structuredClone(multiJob);
  unsafe.spans[0]!.name = '<img src=x onerror=alert(1)>';
  for (const view of ['lanes', 'waterfall', 'story'] as const) {
    draw(unsafe, 1, view, unsafe.spans[0]!.id);
    expect(document.querySelector('img')).toBeNull();
  }
});
