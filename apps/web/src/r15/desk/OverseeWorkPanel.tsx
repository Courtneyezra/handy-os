import {
  OVERSEE_LEAD_STAGES,
  OVERSEE_WORK_STATES,
  type OverseeWork,
  type OverseeWorkItem,
  type OverseeWorkState,
  type SkillId,
} from '@handy-os/contracts';
import { PillButton } from '@handy-os/ui';
import { useEffect, useState } from 'react';
import { Link } from 'wouter';
import { OutreachRecord } from './OutreachRecord';
import { TeamRecord } from './TeamRecord';
import './desk.css';

export const WORK_PAGE_SIZE = 8;
const MEMORY_KEY = 'handy.oversee.work';

export const SKILL_WORD: Record<SkillId, string> = {
  scoping: 'Scoping',
  quoted: 'Quoting',
  job_day: 'Job day',
  landlord: 'Landlord',
  booking: 'Booking',
  aftercare: 'Aftercare',
  money: 'Money',
  team: 'Team',
  watch: 'Watch',
  outreach_prep: 'Outreach',
  growth: 'Growth',
};
export const WORK_STATE_WORD: Record<OverseeWorkState, string> = {
  queued: 'Queued',
  running: 'Running',
  needs_person: 'Needs a person',
  waiting: 'Waiting on others',
  done: 'Done',
  stopped: 'Stopped',
};
const STAGE_WORD = { enquiry: 'Enquiry', quoted: 'Quoted', booked: 'Booked', done: 'Done' } as const;

interface Memory {
  selected: string | null;
  q: string;
  skill: SkillId | 'all';
  state: OverseeWorkState | 'all';
}
const FRESH: Memory = { selected: null, q: '', skill: 'all', state: 'all' };

/** Where the person left off, so coming back from a job opens the same record. A tab's own memory, never stored by the business. */
function recall(): Memory {
  try {
    return { ...FRESH, ...(JSON.parse(sessionStorage.getItem(MEMORY_KEY) ?? '{}') as Partial<Memory>) };
  } catch {
    return FRESH;
  }
}

/** Make the next Work by skill open this job's record, with the filters cleared so the job is in the list. */
export function rememberJob(id: string) {
  sessionStorage.setItem(MEMORY_KEY, JSON.stringify({ ...FRESH, selected: id }));
}

export function filterWork(items: readonly OverseeWorkItem[], m: Memory): OverseeWorkItem[] {
  const needle = m.q.trim().toLowerCase();
  return items.filter(
    (i) =>
      (m.skill === 'all' || i.skill === m.skill) &&
      (m.state === 'all' || i.state === m.state) &&
      (!needle || [i.title, i.person ?? '', i.place ?? ''].some((v) => v.toLowerCase().includes(needle))),
  );
}

function Detail({ item, onBack }: { item: OverseeWorkItem; onBack: () => void }) {
  const rows: [string, string][] = [
    ['Skill', item.skill ? SKILL_WORD[item.skill] : 'None: nobody holds it now'],
    ['Done by', item.doneBy ?? 'Nothing recorded yet'],
    ['Next', item.nextHolder ? `${item.nextHolder}: ${item.nextStep}` : item.nextStep],
    ['Due', item.dueLabel ?? 'No time set'],
    ['Closes with', item.closes],
  ];
  return (
    <section className="bk-card r15d-card r15d-ow-detail" aria-label="Work record">
      <button type="button" className="r15d-ow-back" onClick={onBack}>
        ← All work
      </button>
      <div className="r15d-head">
        <div>
          <div className="bk-eyebrow">
            {
              { job: 'Job', chat: 'Conversation', visit: 'Home visit', outreach: 'Outreach', team: 'Team' }[
                item.kind
              ]
            }
          </div>
          <h2 className="bk-title">
            {item.kind === 'job' ? <Link href={`/jobs/${item.id}`}>{item.title}</Link> : item.title}
          </h2>
          <p className="r15d-meta">
            {[item.person, item.place].filter(Boolean).join(' · ') || 'No name or place'}
          </p>
        </div>
        <span className={`r15d-state r15d-ow-${item.state}`}>{WORK_STATE_WORD[item.state]}</span>
      </div>
      <dl className="r15d-ob" aria-label="Work facts">
        {rows.map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
      {item.kind === 'outreach' ? <OutreachRecord /> : null}
      {item.kind === 'team' ? <TeamRecord /> : null}
      {item.lead ? (
        <div aria-label="Lead overview">
          <ol className="r15d-ow-stages" aria-label="Stage overview">
            {OVERSEE_LEAD_STAGES.map((s) => (
              <li key={s} aria-current={item.lead!.stage === s ? 'step' : undefined}>
                {STAGE_WORD[s]}
              </li>
            ))}
          </ol>
          <ul className="r15d-ow-chat" aria-label="Conversation overview">
            {item.lead.overview.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </div>
      ) : null}
      {item.receipt ? (
        <p className="r15d-note" aria-label="Delivery receipt">
          Last message: {item.receipt.label}
        </p>
      ) : null}
      {item.steps.length ? (
        <ul className="r15d-ow-steps" aria-label="Steps">
          {item.steps.map((s, i) => (
            <li key={i}>
              <b>{s.label}</b> · {s.holder} · {s.state}
              {s.dueLabel ? ` · ${s.dueLabel}` : ''}
              {s.closedBy ? ` · ${s.closedBy}` : ''}
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

/**
 * Handy's work by skill: a searchable list of every piece of work beside the record of the one chosen.
 * On a phone one pane shows at a time, and the chosen record is remembered for the way back.
 */
export function OverseeWorkPanel({ work }: { work: OverseeWork }) {
  const [m, setM] = useState<Memory>(recall);
  const [page, setPage] = useState(0);
  const [pane, setPane] = useState<'list' | 'detail'>(() => (m.selected ? 'detail' : 'list'));
  useEffect(() => sessionStorage.setItem(MEMORY_KEY, JSON.stringify(m)), [m]);

  const rows = filterWork(work.items, m);
  const pages = Math.max(1, Math.ceil(rows.length / WORK_PAGE_SIZE));
  const at = Math.min(page, pages - 1);
  const shown = rows.slice(at * WORK_PAGE_SIZE, (at + 1) * WORK_PAGE_SIZE);
  const selected = work.items.find((i) => i.id === m.selected) ?? null;
  const change = (next: Partial<Memory>) => {
    setM({ ...m, ...next });
    setPage(0);
  };
  const counts = (s: OverseeWorkState) => work.items.filter((i) => i.state === s).length;

  return (
    <div className="r15d-ow" data-pane={pane}>
      <p className="r15d-meta" aria-label="Skills and workload">
        {work.activeSkills.length} active {work.activeSkills.length === 1 ? 'skill' : 'skills'} ·{' '}
        {work.needsPerson} {work.needsPerson === 1 ? 'job needs' : 'jobs need'} a person
      </p>
      <div className="r15d-filters" role="group" aria-label="Filter work by state">
        <PillButton
          ghost={m.state !== 'all'}
          pressed={m.state === 'all'}
          onClick={() => change({ state: 'all' })}
        >
          {`All ${work.items.length}`}
        </PillButton>
        {OVERSEE_WORK_STATES.map((s) => (
          <PillButton
            key={s}
            ghost={m.state !== s}
            pressed={m.state === s}
            onClick={() => change({ state: s })}
          >
            {`${WORK_STATE_WORD[s]} ${counts(s)}`}
          </PillButton>
        ))}
      </div>
      <div className="r15d-ow-tools">
        <input
          type="search"
          aria-label="Search by job, name or place"
          placeholder="Search by job, name or place"
          value={m.q}
          onChange={(e) => change({ q: e.target.value })}
        />
        <select
          aria-label="Filter by skill"
          value={m.skill}
          onChange={(e) => change({ skill: e.target.value as Memory['skill'] })}
        >
          <option value="all">All skills</option>
          {Object.entries(SKILL_WORD).map(([id, word]) => (
            <option key={id} value={id}>
              {word}
            </option>
          ))}
        </select>
      </div>
      <div className="r15d-ow-panes">
        <div className="r15d-ow-list">
          {shown.length ? (
            <ul className="r15d-ow-rows" aria-label="Work">
              {shown.map((i) => (
                <li key={i.id}>
                  <button
                    type="button"
                    className="bk-card r15d-ow-row"
                    aria-pressed={i.id === m.selected}
                    onClick={() => {
                      setM({ ...m, selected: i.id });
                      setPane('detail');
                    }}
                  >
                    <b>{i.title}</b>
                    <span className="r15d-meta">{[i.person, i.place].filter(Boolean).join(' · ')}</span>
                    <span className="r15d-meta">
                      {WORK_STATE_WORD[i.state]}
                      {i.skill ? ` · ${SKILL_WORD[i.skill]}` : ''} · Next: {i.nextStep}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <section className="bk-card r15d-card" aria-label="Nothing here">
              <h2 className="bk-title">Nothing here</h2>
              <p className="r15d-meta">No work matches these filters.</p>
            </section>
          )}
          <nav className="r15d-filters" aria-label="Pages">
            <PillButton ghost disabled={at === 0} onClick={() => setPage(at - 1)}>
              Previous
            </PillButton>
            <span className="r15d-meta">{`Page ${at + 1} of ${pages}`}</span>
            <PillButton ghost disabled={at >= pages - 1} onClick={() => setPage(at + 1)}>
              Next
            </PillButton>
          </nav>
        </div>
        {selected ? (
          <Detail item={selected} onBack={() => setPane('list')} />
        ) : (
          <section className="bk-card r15d-card r15d-ow-detail" aria-label="Work record">
            <p className="r15d-meta">Choose a piece of work to see who did what and who is next.</p>
          </section>
        )}
      </div>
    </div>
  );
}
