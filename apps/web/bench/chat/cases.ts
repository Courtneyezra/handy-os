/**
 * Mark bad on the playground: the form that asks what went wrong and the list of saved cases. The
 * ticks, skills and tools come from the bench (`GET /__bench/cases`), which owns the vocabulary, so
 * `apps/web` imports nothing from the tools.
 */
import { escapeHtml } from './inspector';

export interface CaseConfig {
  ticks: { id: string; label: string; needs: 'skill' | 'tool' | null }[];
  skills: string[];
  tools: string[];
  cases: CaseRow[];
}
export interface CaseRow {
  id: string;
  title: string;
  state: 'saved' | 'fix_open' | 'fixed' | 'unreadable';
  turns: number;
}

const options = (values: string[]) =>
  values.map((v) => `<option value="${escapeHtml(v)}">${escapeHtml(v)}</option>`).join('');

/**
 * `pre` is the check a step opens the form with. A check that needs a skill or tool is ticked only when
 * the step's own is on the list, so a step the case cannot name never saves a check about another.
 */
export function renderMarkForm(
  config: CaseConfig,
  turn: number,
  pre?: { id: string; value?: string },
): string {
  const ticks = config.ticks
    .map((t) => {
      const list = t.needs === 'skill' ? config.skills : config.tools;
      const picked = pre?.id === t.id && (!t.needs || (pre.value !== undefined && list.includes(pre.value)));
      const pick = t.needs
        ? `<select data-pick="${t.id}" aria-label="${escapeHtml(t.label)}">${options(list).replace(`value="${escapeHtml(picked ? pre!.value! : '')}"`, (m) => `${m} selected`)}</select>`
        : '';
      return `<label class="tick"><input type="checkbox" data-tick="${t.id}"${picked ? ' checked' : ''}> ${escapeHtml(t.label)}</label>${pick}`;
    })
    .join('');
  return `<form method="dialog" data-turn="${turn}"><h3>Mark turn ${turn} bad</h3>
    <label>What went wrong (required)<textarea name="note" rows="3" required></textarea></label>
    <label>What a good reply says (optional, one bubble to a line)<textarea name="goodReply" rows="3"></textarea></label>
    <fieldset><legend>Tick what applies</legend>${ticks}</fieldset>
    <label class="tick"><input type="checkbox" name="confirm"> These words are invented and name no real person.</label>
    <p class="mark-error" role="alert"></p>
    <div class="actions"><button type="button" data-cancel>Cancel</button><button type="submit" class="amber">Save as a failing case</button></div></form>`;
}

/** The body the bench saves from: the ticks that are ticked, each with the skill or tool picked beside it. */
export function readMarkForm(form: HTMLFormElement): {
  note: string;
  goodReply: string;
  ticks: { id: string; value?: string }[];
  confirmedInvented: boolean;
} {
  const field = (name: string) => (form.elements.namedItem(name) as HTMLTextAreaElement).value;
  const ticks = Array.from(form.querySelectorAll<HTMLInputElement>('[data-tick]'))
    .filter((box) => box.checked)
    .map((box) => {
      const pick = form.querySelector<HTMLSelectElement>(`[data-pick="${box.dataset.tick}"]`);
      return { id: box.dataset.tick!, ...(pick ? { value: pick.value } : {}) };
    });
  return {
    note: field('note'),
    goodReply: field('goodReply'),
    ticks,
    confirmedInvented: (form.elements.namedItem('confirm') as HTMLInputElement).checked,
  };
}

const STATE_LABEL: Record<CaseRow['state'], string> = {
  saved: 'Saved, waiting for a fix',
  fix_open: 'Fix open',
  fixed: 'Fixed',
  unreadable: 'Unreadable',
};

export function renderCases(rows: CaseRow[]): string {
  if (!rows.length) return '<p>No saved cases yet. Press Mark bad on a turn.</p>';
  return `<ul class="cases">${rows
    .map(
      (c) =>
        `<li><code>${escapeHtml(c.id)}</code> ${escapeHtml(c.title)} <span class="pill ${c.state === 'unreadable' ? 'none' : ''}">${STATE_LABEL[c.state]}</span> <small>${c.turns} turn${c.turns === 1 ? '' : 's'}</small></li>`,
    )
    .join('')}</ul>`;
}
