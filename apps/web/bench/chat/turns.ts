/**
 * The playground's turn view: a recorded inspection read as one card per customer turn, so staff read
 * what happened without the raw timeline. A checkpoint is taken after each turn settles, so what is new
 * at a checkpoint (spans, decisions, quote versions, messages) was caused by the turn before it.
 * Only the fields it reads are typed here: `apps/web` may not import the tools' inspection types.
 */
import { escapeHtml } from './inspector';

export interface RecordedSpan {
  id: string;
  seq: number;
  kind: string;
  name: string;
  parentId: string | null;
  startedAt?: string;
  endedAt?: string;
  error?: string | null;
  /** Set by a turn that sent nothing: why. */
  flag?: string | null;
  input?: unknown;
  output?: unknown;
  metadata?: Record<string, unknown>;
}
export interface RecordedInspection {
  checkpoints: {
    n: number;
    spanCursor: number;
    state: {
      cases: {
        decisions: { decisionId: string; agent: string; action: string; skill?: string | null }[];
        /** The record's own blocks tell whom the chat is with: a landlord's `landlord`, a tenant's `homes`. */
        file?: { landlord?: unknown; homes?: unknown[] };
      }[];
      messages: { id: string; at: string; direction: string; body: string; status: string }[];
      quotes: { version: { id: string; versionNo: number; status: string; totalPence: number } }[];
    };
  }[];
  spans: RecordedSpan[];
  /** What the collector kept; `droppedSpans` is how many it had to drop. */
  coverage?: { complete: boolean; droppedSpans: number };
}

export interface ToolCall {
  spanId: string;
  name: string;
  input: string;
  effect: string;
  refused: boolean;
}
/** Whom a turn's chat is with, read from the case file the desk was shown. */
export type PartyKind = 'customer' | 'tenant' | 'landlord';
export interface Turn {
  n: number;
  party: PartyKind;
  customer: string[];
  /** Skills named by this turn's decisions, in order; empty when none acted. */
  skills: string[];
  calls: ToolCall[];
  quotes: { versionNo: number; status: string; totalPence: number }[];
  replies: string[];
  /** Sends the gate refused, each with the reason the record gives. */
  refusals: string[];
  costPence: number;
  /** This turn's spans, in the order they began. */
  spans: RecordedSpan[];
  spanCount: number;
  decisionCount: number;
}

const obj = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
const pounds = (pence: number) => `£${(pence / 100).toFixed(2)}`;
const clip = (s: string, n = 90) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** The one input worth reading on a row: the first text-like value the call carried. */
function mainInput(input: unknown): string {
  const first = Object.values(obj(input)).find((v) => v !== null && v !== '' && !Array.isArray(v));
  if (first !== undefined) return clip(String(first));
  const list = Object.values(obj(input)).find((v) => Array.isArray(v) && v.length);
  return list ? clip(JSON.stringify(list)) : '';
}

function effectOf(
  span: RecordedSpan,
  quoted: { versionNo: number; totalPence: number }[],
  underQuoting: boolean,
): string {
  const out = obj(span.output);
  const result = obj(out.result);
  const input = obj(span.input);
  if (typeof out.refused === 'string') return `Refused: ${out.refused}`;
  if (underQuoting && quoted.length)
    return `Quote version ${quoted.at(-1)!.versionNo} drafted, total ${pounds(quoted.at(-1)!.totalPence)}`;
  switch (span.name) {
    case 'update_brief': {
      const recorded = Array.isArray(result.recorded) ? result.recorded.map(String) : [];
      return recorded.length ? `Brief changed: ${recorded.join(', ')}` : 'Brief unchanged';
    }
    case 'send_message':
      return `Reply staged, ${String(result.bubbles ?? 1)} bubble${result.bubbles === 1 ? '' : 's'}`;
    case 'transition':
      return `Case moved to ${String(input.to_stage ?? 'the next stage')}`;
    case 'flag_human':
    case 'escalate':
      return `Hold for Ben: ${String(input.reason ?? 'noted')}`;
    case 'visit_days': {
      const days = Array.isArray(result.days) ? result.days.map((d) => String(obj(d).say_as)) : [];
      return days.length ? `Free half days offered: ${days.join('; ')}` : 'No free day to offer';
    }
    case 'ask_visit_day':
    case 'ask_next_visit':
    case 'ask_home_place':
    case 'ask_home_item':
    case 'ask_file_paper':
      return `Nothing changed yet, asked for their yes: ${clip(String(result.say ?? ''), 120)}`;
    case 'read_paper':
      return `Paper read: ${clip(String(result.printed ?? ''), 120)}`;
    case 'send_homes_link':
      return `Their ${String(input.tab ?? 'home')} page link follows as its own message`;
    case 'offer_call':
      return `Call task: call offered ${String(result.offered ?? 'now')}`;
    default:
      return Object.keys(result).length ? clip(JSON.stringify(result)) : 'No change recorded';
  }
}

export function turnsOf(inspection: RecordedInspection): Turn[] {
  const spans = [...inspection.spans].sort((a, b) => a.seq - b.seq);
  const byId = new Map(spans.map((s) => [s.id, s]));
  const underQuoting = (s: RecordedSpan) => {
    for (
      let at = s.parentId ? byId.get(s.parentId) : undefined;
      at;
      at = at.parentId ? byId.get(at.parentId) : undefined
    )
      if (at.kind === 'specialist' && at.name === 'quoting') return true;
    return false;
  };
  const seenSpan = new Set<string>();
  const seenDecision = new Set<string>();
  const seenMessage = new Set<string>();
  const seenQuote = new Set<string>();
  const last = inspection.checkpoints.length - 1;
  return inspection.checkpoints.map((checkpoint, index) => {
    // Spans that finished after the last checkpoint belong to the last turn, so none is left out.
    const mine = spans.filter(
      (s) => !seenSpan.has(s.id) && (index === last || s.seq <= checkpoint.spanCursor),
    );
    for (const s of mine) seenSpan.add(s.id);
    const state = checkpoint.state;
    const decisions = state.cases.flatMap((c) => c.decisions).filter((d) => !seenDecision.has(d.decisionId));
    for (const d of decisions) seenDecision.add(d.decisionId);
    const messages = state.messages.filter((m) => !seenMessage.has(m.id));
    for (const m of messages) seenMessage.add(m.id);
    const quotes = state.quotes.map((q) => q.version).filter((v) => !seenQuote.has(v.id));
    for (const v of quotes) seenQuote.add(v.id);

    const cases = state.cases;
    const party: PartyKind = cases.some((c) => c.file?.landlord)
      ? 'landlord'
      : cases.some((c) => c.file?.homes?.length)
        ? 'tenant'
        : 'customer';
    const skills = [...new Set(decisions.flatMap((d) => (d.skill ? [d.skill] : [])))];
    const refusals: string[] = [];
    for (const s of mine) {
      const out = obj(s.output);
      if (s.kind === 'sender' && out.delivered === false && s.error) refusals.push(s.error);
      else if (s.kind === 'turn' && out.delivered === false && s.flag?.startsWith('nothing was sent'))
        refusals.push(s.flag);
      else if (s.kind === 'guards' && out.accepted === false && typeof out.reason === 'string')
        refusals.push(out.reason);
    }
    const costPence = mine
      .filter((s) => s.kind === 'model')
      .reduce((sum, s) => sum + Number(s.metadata?.['handy.cost_pence'] ?? 0), 0);
    return {
      n: index + 1,
      party,
      customer: messages.filter((m) => m.direction === 'inbound').map((m) => m.body),
      skills,
      calls: mine
        .filter((s) => s.kind === 'tool')
        .map((s) => ({
          spanId: s.id,
          name: s.name,
          input: mainInput(s.input),
          effect: effectOf(s, quotes, underQuoting(s)),
          refused: typeof obj(s.output).refused === 'string',
        })),
      quotes: quotes.map(({ versionNo, status, totalPence }) => ({ versionNo, status, totalPence })),
      replies: messages.filter((m) => m.direction === 'outbound').map((m) => m.body),
      refusals,
      costPence,
      spans: mine,
      spanCount: mine.length,
      decisionCount: decisions.length,
    };
  });
}

/** The skill as the turn view names it: a tenant's scoping reads the tenant's homes too. */
export const skillLabel = (skill: string, party: PartyKind) =>
  skill === 'scoping' && party === 'tenant' ? 'scoping with tenant context' : skill;

/** `source` names the chat these turns are read from, kept on each Mark bad button so a later switch cannot change what is saved. */
export function renderTurns(turns: Turn[], source = '', who = ''): string {
  const cost = turns.reduce((sum, t) => sum + t.costPence, 0);
  const band = `<div class="turn-band"><b>${turns.length} customer turn${turns.length === 1 ? '' : 's'}</b><span>model cost ${cost.toFixed(2)}p</span>${who ? `<span class="who-writes">${escapeHtml(who)}</span>` : ''}</div>`;
  const cards = turns.map((t) => {
    const skill = t.skills.length
      ? `<span class="pill">Skill: ${t.skills.map((k) => escapeHtml(skillLabel(k, t.party))).join(', ')}</span>`
      : '<span class="pill none">No skill acted</span>';
    const calls = t.calls
      .map(
        (c) =>
          `<li class="${c.refused ? 'bad' : ''}"><code>${escapeHtml(c.name)}</code> ${escapeHtml(c.input)}<br><small>${escapeHtml(c.effect)}</small></li>`,
      )
      .join('');
    const quotes = t.quotes
      .map(
        (q) =>
          `<li><code>quote</code> version ${q.versionNo}, ${escapeHtml(q.status)}<br><small>total ${pounds(q.totalPence)}</small></li>`,
      )
      .join('');
    // A refused tool call already shows its reason on its own row.
    const refused = t.refusals
      .filter((r) => !t.calls.some((c) => c.effect === `Refused: ${r}`))
      .map((r) => `<div class="refused"><b>Refused</b> ${escapeHtml(r)}</div>`)
      .join('');
    return `<section class="turn" data-turn="${t.n}"><div class="turn-head"><b>Turn ${t.n}</b><span class="pill party">${t.party}</span>${skill}<span class="cost">${t.costPence.toFixed(2)}p</span>${t.customer.length ? `<button type="button" class="mark" data-mark="${t.n}" data-source="${escapeHtml(source)}">Mark bad</button>` : ''}</div>
      <p class="said">${t.customer.length ? t.customer.map((c) => `“${escapeHtml(clip(c, 160))}”`).join(' ') : '<i>no customer message</i>'}</p>
      ${calls || quotes ? `<ul>${calls}${quotes}</ul>` : ''}${refused}
      ${t.replies.map((r) => `<p class="reply">Handy: ${escapeHtml(clip(r, 160))}</p>`).join('')}
      <small>${t.spanCount} spans · ${t.decisionCount} decisions</small></section>`;
  });
  return band + cards.join('');
}
