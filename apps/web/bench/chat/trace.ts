/**
 * The playground's trace timeline: one customer turn's spans drawn as lanes, a waterfall and a step
 * story, under a strip with one block per turn. Everything is read from the spans the bench records
 * (start, end, parent, kind, cost, flag, error) and the turn view's own reading of the record, by
 * code; no model words anything here.
 */
import { escapeHtml } from './inspector';
import type { RecordedInspection, RecordedSpan, Turn } from './turns';

export type TraceView = 'lanes' | 'waterfall' | 'story';
export const TRACE_VIEWS: { id: TraceView; label: string }[] = [
  { id: 'lanes', label: 'Lanes' },
  { id: 'waterfall', label: 'Waterfall' },
  { id: 'story', label: 'Step story' },
];

export const LANES = [
  { id: 'customer', label: 'Customer' },
  { id: 'router', label: 'Case router' },
  { id: 'agent', label: 'Handy agent' },
  { id: 'quote', label: 'Quote agent' },
  { id: 'tools', label: 'Tools' },
  { id: 'gate', label: 'Gate' },
  { id: 'record', label: 'Record' },
] as const;
export type LaneId = (typeof LANES)[number]['id'];

const startOf = (s: RecordedSpan) => Date.parse(s.startedAt ?? '') || 0;
const endOf = (s: RecordedSpan) => Math.max(Date.parse(s.endedAt ?? '') || 0, startOf(s));
const costOf = (s: RecordedSpan) => (s.kind === 'model' ? Number(s.metadata?.['handy.cost_pence'] ?? 0) : 0);
const pence = (n: number) => `${n.toFixed(2)}p`;
export const duration = (ms: number) => (ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${Math.round(ms)}ms`);

/** The turn's own window: its first span's start to its last span's end. */
function windowOf(turn: Turn): { from: number; ms: number } {
  const from = Math.min(...turn.spans.map(startOf));
  const to = Math.max(...turn.spans.map(endOf));
  return Number.isFinite(from) ? { from, ms: Math.max(to - from, 1) } : { from: 0, ms: 1 };
}

export type TurnState = 'ok' | 'flag' | 'error';
export const stateOf = (turn: Turn): TurnState =>
  turn.spans.some((s) => s.error) ? 'error' : turn.spans.some((s) => s.flag) ? 'flag' : 'ok';

/** One block per turn, as wide as the turn took, red when a span of it errored and amber when one was flagged. */
export function renderStrip(turns: Turn[], selected: number): string {
  const blocks = turns.map((t) => {
    const ms = windowOf(t).ms;
    const state = stateOf(t);
    const mark = state === 'error' ? ' · error' : state === 'flag' ? ' · flagged' : '';
    return `<button type="button" class="blk ${state}" data-turn-pick="${t.n}" data-state="${state}" data-ms="${Math.round(ms)}" aria-pressed="${t.n === selected}" style="flex:${Math.round(ms)} 1 74px"><b>Turn ${t.n}</b><span>${duration(ms)} · ${pence(t.costPence)}${mark}</span></button>`;
  });
  return `<div class="chat-strip" role="group" aria-label="Chat, one block per turn">${blocks.join('')}</div>`;
}

const byIdOf = (spans: RecordedSpan[]) => new Map(spans.map((s) => [s.id, s]));
function underSpecialist(span: RecordedSpan, byId: Map<string, RecordedSpan>): boolean {
  for (let at = span; at.parentId;) {
    const parent = byId.get(at.parentId);
    if (!parent) return false;
    if (parent.kind === 'specialist') return true;
    at = parent;
  }
  return false;
}

/** The lane a span is drawn in: tools and gate checks keep theirs even when the quote agent called them. */
export function laneOf(span: RecordedSpan, byId: Map<string, RecordedSpan>): LaneId {
  switch (span.kind) {
    case 'door':
      return 'customer';
    case 'router':
      return 'router';
    case 'tool':
      return 'tools';
    case 'guards':
    case 'sender':
    case 'template':
      return 'gate';
    case 'workflow':
    case 'hold':
    case 'human':
    case 'clock':
      return 'record';
    default:
      return span.kind === 'specialist' || underSpecialist(span, byId) ? 'quote' : 'agent';
  }
}

/** A tool step that changed something shows as a marker on the record row. */
const NO_EFFECT = new Set(['Brief unchanged', 'No change recorded']);
const effectsOf = (turn: Turn) => turn.calls.filter((c) => !NO_EFFECT.has(c.effect));

const at = (span: RecordedSpan, w: { from: number; ms: number }) => startOf(span) - w.from;
const pct = (n: number) => `${Math.max(0, Math.min(100, n)).toFixed(3)}%`;

export function renderLanes(turn: Turn): string {
  const w = windowOf(turn);
  const byId = byIdOf(turn.spans);
  const skill = turn.skills.length ? ` · skill: ${turn.skills.join(', ')}` : '';
  const rows = LANES.map((lane) => {
    const bars = turn.spans
      .filter((s) => laneOf(s, byId) === lane.id)
      .map((s) => {
        const state = s.error ? ' error' : s.flag ? ' flag' : '';
        return `<button type="button" class="bar${state}" data-span="${s.id}" data-lane="${lane.id}" data-start="${at(s, w)}" style="left:${pct((at(s, w) / w.ms) * 100)};width:${pct(Math.max(((endOf(s) - startOf(s)) / w.ms) * 100, 0.8))}" title="${escapeHtml(`${s.kind} ${s.name}`)}"><span>${escapeHtml(s.name)}</span></button>`;
      });
    const marks =
      lane.id === 'record'
        ? effectsOf(turn).flatMap((c) => {
            const s = byId.get(c.spanId);
            return s
              ? [
                  `<i class="mk${c.refused ? ' error' : ''}" data-effect="${s.id}" data-start="${at(s, w)}" style="left:${pct((at(s, w) / w.ms) * 100)}" title="${escapeHtml(c.effect)}"></i>`,
                ]
              : [];
          })
        : [];
    const label = lane.id === 'agent' ? `${lane.label}${skill}` : lane.label;
    return `<div class="lane" data-lane-row="${lane.id}"><div class="lane-name">${escapeHtml(label)}</div><div class="lane-track">${bars.join('')}${marks.join('')}</div></div>`;
  });
  return `<div class="tl-scroll"><div class="tl-inner lanes"><div class="axis"><span>0</span><span>${duration(w.ms)}</span></div>${rows.join('')}</div></div>`;
}

export function renderWaterfall(turn: Turn): string {
  const w = windowOf(turn);
  const ids = new Set(turn.spans.map((s) => s.id));
  const kids = new Map<string | null, RecordedSpan[]>();
  for (const s of turn.spans) {
    // A parent the collector dropped, or one of an earlier turn, leaves its child at the top.
    const key = s.parentId && ids.has(s.parentId) ? s.parentId : null;
    kids.set(key, [...(kids.get(key) ?? []), s]);
  }
  const rows: string[] = [];
  const walk = (parent: string | null, depth: number) => {
    for (const s of kids.get(parent) ?? []) {
      const cost = costOf(s);
      const state = s.error ? ' error' : s.flag ? ' flag' : '';
      rows.push(
        `<div class="wf-row${state}" data-span="${s.id}" data-depth="${depth}" data-parent="${parent ?? ''}" data-cost="${cost}" tabindex="0"><div class="wf-name" style="padding-left:${depth * 14}px"><b>${escapeHtml(s.kind)}</b> ${escapeHtml(s.name)}</div><div class="wf-track"><i style="left:${pct((at(s, w) / w.ms) * 100)};width:${pct(Math.max(((endOf(s) - startOf(s)) / w.ms) * 100, 0.8))}"></i></div><div class="wf-ms">${duration(endOf(s) - startOf(s))}</div><div class="wf-cost">${s.kind === 'model' ? pence(cost) : ''}</div></div>`,
      );
      walk(s.id, depth + 1);
    }
  };
  walk(null, 0);
  return `<div class="tl-scroll"><div class="tl-inner waterfall">${rows.join('')}<div class="wf-total"><b>Turn ${turn.n} total</b><span>${duration(w.ms)} · ${pence(turn.costPence)}</span></div></div></div>`;
}

/** What the step did to the record, as one plain sentence; null when it changed nothing. */
export function sentenceOf(span: RecordedSpan, turn: Turn): string | null {
  const out = (span.output ?? {}) as Record<string, unknown>;
  if (span.error) return `A ${span.kind} step failed: ${span.name}: ${span.error}.`;
  if (span.flag) return `A ${span.kind} step was flagged: ${span.flag}.`;
  if (span.kind === 'tool') {
    const effect = turn.calls.find((c) => c.spanId === span.id)?.effect;
    return effect && !NO_EFFECT.has(effect) ? `${effect}.` : null;
  }
  if (span.kind === 'sender' && out.delivered === true) return 'The gate let the reply through.';
  if (span.kind === 'guards' && out.accepted === false)
    return `A check refused: ${typeof out.reason === 'string' ? out.reason : span.name}.`;
  if (span.kind === 'workflow') {
    const known: Record<string, string> = {
      'feed.post_job': 'The job was posted to the Feed.',
      'quote.send_link': 'The quote link was sent to the customer.',
    };
    return known[span.name] ?? `The ${span.name} workflow ran.`;
  }
  return null;
}

export function renderStory(turn: Turn): string {
  const items = turn.spans.flatMap((s) => {
    const sentence = sentenceOf(s, turn);
    return sentence
      ? [
          `<li><button type="button" class="step-link" data-span="${s.id}">${escapeHtml(sentence)}</button></li>`,
        ]
      : [];
  });
  const said = turn.customer.length
    ? `<p class="said">The customer said ${turn.customer.map((c) => `“${escapeHtml(c)}”`).join(' ')}</p>`
    : '';
  return `${said}<ol class="story">${items.join('') || '<li><i>This turn changed nothing.</i></li>'}</ol>`;
}

/**
 * The check Mark bad should open with for a step: the tool it called, the skill that should have acted, or
 * the send left waiting. Null where no check names the step; the note alone is then asked.
 */
export function tickForStep(span: RecordedSpan, turn: Turn): { id: string; value?: string } | null {
  if (span.kind === 'tool') return { id: 'no_tool', value: span.name };
  if (['turn', 'model', 'router', 'specialist', 'composer'].includes(span.kind) && turn.skills[0])
    return { id: 'wrong_skill', value: turn.skills[0] };
  if (span.kind === 'sender' || span.kind === 'guards') return { id: 'dropped' };
  return null;
}

const json = (v: unknown) => (typeof v === 'string' ? v : (JSON.stringify(v, null, 2) ?? 'none recorded'));

/** One step in full: its input and output as recorded, and Mark this step bad when the customer spoke in the turn. */
export function renderStepDetail(span: RecordedSpan, turn: Turn, source: string): string {
  const w = windowOf(turn);
  const tick = tickForStep(span, turn);
  const mark = turn.customer.length
    ? `<button type="button" class="mark" data-mark="${turn.n}" data-source="${escapeHtml(source)}"${tick ? ` data-tick="${tick.id}"${tick.value ? ` data-tick-value="${escapeHtml(tick.value)}"` : ''}` : ''}>Mark this step bad</button>`
    : '';
  return `<section class="step-detail" data-detail="${span.id}"><div class="turn-head"><b>${escapeHtml(span.kind)}</b> ${escapeHtml(span.name)}<span class="cost">+${duration(at(span, w))} · ${duration(endOf(span) - startOf(span))}${span.kind === 'model' ? ` · ${pence(costOf(span))}` : ''}</span></div>${span.error ? `<div class="refused"><b>Error</b> ${escapeHtml(span.error)}</div>` : ''}${span.flag ? `<div class="flagged"><b>Flag</b> ${escapeHtml(span.flag)}</div>` : ''}<h5>Input</h5><pre>${escapeHtml(json(span.input))}</pre><h5>Output</h5><pre>${escapeHtml(json(span.output))}</pre>${mark}<button type="button" class="close" data-close-step>Close</button></section>`;
}

/** The timeline panel: the strip, the picked view of the picked turn, and the open step. */
export function renderTrace(
  inspection: RecordedInspection,
  turns: Turn[],
  opts: { turn: number; view: TraceView; step: string | null; source: string },
): string {
  const dropped = inspection.coverage?.droppedSpans ?? 0;
  const banner = dropped
    ? `<p class="dropped" role="status">The collector dropped ${dropped} span${dropped === 1 ? '' : 's'}: this timeline is missing ${dropped === 1 ? 'it' : 'them'}.</p>`
    : '';
  const turn = turns.find((t) => t.n === opts.turn) ?? turns.at(-1);
  if (!turn || !turn.spans.length) return `${banner}<p>No spans recorded yet.</p>`;
  const tabs = TRACE_VIEWS.map(
    (v) =>
      `<button type="button" class="amber" data-trace-view="${v.id}" aria-pressed="${v.id === opts.view}">${v.label}</button>`,
  ).join('');
  const body =
    opts.view === 'lanes'
      ? renderLanes(turn)
      : opts.view === 'waterfall'
        ? renderWaterfall(turn)
        : renderStory(turn);
  const step = opts.step ? turn.spans.find((s) => s.id === opts.step) : undefined;
  return `${banner}${renderStrip(turns, turn.n)}<div class="modes" role="group" aria-label="Timeline view">${tabs}</div>${body}${step ? renderStepDetail(step, turn, opts.source) : ''}`;
}
