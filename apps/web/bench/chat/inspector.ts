/** Rendering keeps the complete text in the DOM; long rows start collapsed. */
export interface TimelineRow {
  id: string;
  kind: string;
  title: string;
  at: string;
  detail: unknown;
}
export const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
export function renderTimeline(rows: TimelineRow[]): string {
  return rows
    .map((row, index) => {
      const detail =
        typeof row.detail === 'string' ? row.detail : (JSON.stringify(row.detail, null, 2) ?? 'null');
      const span = row.detail as { metadata?: Record<string, unknown>; error?: string | null } | null;
      const cost = span?.metadata?.['handy.cost_pence'];
      return `<details class="row" data-row="${index}" ${detail.length <= 400 ? 'open' : ''}><summary><b>${escapeHtml(row.kind)}</b> ${escapeHtml(row.title)}${typeof cost === 'number' ? ` · ${cost.toFixed(4)}p` : ''}${span?.error ? ' · error' : ''}<small> ${escapeHtml(row.at)}</small></summary><pre>${escapeHtml(detail)}</pre></details>`;
    })
    .join('');
}
