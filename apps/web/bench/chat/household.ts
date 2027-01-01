/**
 * The playground's household pane (HAO-1855, part playground-property-flow): the pages the desk linked
 * to, opened in a phone frame as the party they were sent to; the handyman's steps; Play whole repair
 * and its steps; and the household's timeline. Renderers only; the page fetches and draws them.
 */
import { escapeHtml } from './inspector';

export interface PageOpen {
  label: string;
  page: string;
}
export interface LinksView {
  links: (PageOpen & { kind: string; sent: string })[];
  /** The stub credential that signs the open party in, for pages behind a sign-in; null where the party has none. */
  as: string | null;
  pages: PageOpen[];
}
export interface RepairStep {
  id: string;
  label: string;
  ok: boolean;
  detail: string;
}
export interface TimelineEntry {
  at: string;
  kind: 'message' | 'payment' | 'booking' | 'step';
  who: string;
  text: string;
}

/** The address a frame loads: a landlord's own pages carry the credential the stub signs them in with. */
export const frameSrc = (page: string, as: string | null) =>
  as ? `${page}${page.includes('?') ? '&' : '?'}as=${encodeURIComponent(as)}` : page;

/** One button for each page the open party can be shown: the links it was sent, then the landlord's own pages. */
export function renderLinks(view: LinksView): string {
  const button = (o: PageOpen, as: string | null) =>
    `<button type="button" class="amber" data-open="${escapeHtml(frameSrc(o.page, as))}">${escapeHtml(o.label)}</button>`;
  const html = [...view.links.map((l) => button(l, null)), ...view.pages.map((p) => button(p, view.as))].join(
    ' ',
  );
  return html || '<i>Nothing has been sent to this number that opens as a page.</i>';
}

/** The ten steps of Play whole repair: each done one, the one that failed with why, and the rest waiting. */
export function renderSteps(steps: RepairStep[], all: readonly (readonly [string, string])[]): string {
  return `<ol class="repair-steps">${all
    .map(([id, label]) => {
      const done = steps.find((s) => s.id === id);
      const state = !done ? 'waiting' : done.ok ? 'ok' : 'failed';
      return `<li class="${state}" data-step="${escapeHtml(id)}"><b>${escapeHtml(label)}</b>${done ? `<br><small>${done.ok ? '' : 'Failed: '}${escapeHtml(done.detail)}</small>` : ''}</li>`;
    })
    .join('')}</ol>`;
}

const time = (iso: string) =>
  new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit' });

/** The record's changes and every party's messages in one list, each row naming who it is to or from. */
export function renderHousehold(entries: TimelineEntry[]): string {
  if (!entries.length) return '<i>Nothing has happened in this household yet.</i>';
  return `<ul class="household-timeline">${entries
    .map(
      (e) =>
        `<li class="${e.kind}"><code>${time(e.at)}</code> <b>${escapeHtml(e.who)}</b> ${escapeHtml(e.text.length > 200 ? `${e.text.slice(0, 199)}…` : e.text)}</li>`,
    )
    .join('')}</ul>`;
}
