import { PillButton, type Obligation } from '@handy-os/ui';
import type { Action, Chip, ScopeItem } from './types';

export function Chips({ chips }: { chips: readonly Chip[] }) {
  return (
    <ul className="r15h-chips">
      {chips.map((chip) => (
        <li key={chip.text} className={`r15h-chip r15h-${chip.tone}`}>
          <b aria-hidden>
            {chip.tone === 'ok' ? '✓' : chip.tone === 'bad' ? '✕' : chip.tone === 'warn' ? '●' : '–'}
          </b>
          {chip.text}
        </li>
      ))}
    </ul>
  );
}

export function Buttons({
  actions,
  onAction,
  busy,
}: {
  actions: readonly Action[];
  onAction?: (id: string) => void;
  busy?: boolean;
}) {
  if (actions.length === 0) return null;
  return (
    <div className="r15h-actions">
      {actions.map((a) => (
        <PillButton
          key={a.id}
          ghost={a.quiet}
          {...(onAction ? { onClick: () => onAction(a.id), disabled: busy ?? false } : {})}
        >
          {a.label}
        </PillButton>
      ))}
    </div>
  );
}

/** The obligation fields as a list, drawn the same on every card. */
export function Fields({ o, label }: { o: Obligation; label: string }) {
  const rows: [string, string][] = [
    ['Subjects', o.subjects.join(', ')],
    ['Owner', o.accountableRole],
  ];
  if (o.dueAt) rows.push(['Due', o.dueAt]);
  if (o.nextAction) rows.push(['Next', o.nextAction]);
  if (o.closureEvidence) rows.push(['Closes with', o.closureEvidence]);
  return (
    <dl className="r15h-ob" aria-label={`Obligation: ${label}`}>
      {rows.map(([k, v]) => (
        <div key={k}>
          <dt>{k}</dt>
          <dd>{v}</dd>
        </div>
      ))}
    </dl>
  );
}

const STATUS_WORD: Record<ScopeItem['status'], string> = {
  agreed: 'Carries on',
  proposed: 'To confirm',
  waiting: 'Waiting for the customer',
  approved: 'Approved',
  declined: 'Declined',
  'pending-send': 'Pending on this phone',
};

const STATUS_TONE: Record<ScopeItem['status'], string> = {
  agreed: 'ok',
  proposed: 'warn',
  waiting: 'warn',
  approved: 'ok',
  declined: 'bad',
  'pending-send': 'warn',
};

/** The scope: agreed work carries on, and only the changed lines wait. No amounts anywhere. */
export function ScopeList({ version, items }: { version: number; items: readonly ScopeItem[] }) {
  const agreed = items.filter((i) => !i.changed);
  const changed = items.filter((i) => i.changed);
  const row = (i: ScopeItem) => (
    <li key={i.id} className={`r15h-scope r15h-scope-${STATUS_TONE[i.status]}`} data-status={i.status}>
      <div>
        <b>{i.title}</b>
        {i.detail ? <span>{i.detail}</span> : null}
      </div>
      <span className="r15h-tag">
        {i.time ? `${i.time} · ` : ''}
        {STATUS_WORD[i.status]}
      </span>
    </li>
  );
  return (
    <section className="bk-card r15h-card" aria-label="Scope">
      <div className="bk-eyebrow">{`Scope · version ${version}`}</div>
      {agreed.length > 0 ? (
        <>
          <h3 className="r15h-sub">Agreed work, as booked</h3>
          <ul className="r15h-list">{agreed.map(row)}</ul>
        </>
      ) : null}
      {changed.length > 0 ? (
        <>
          <h3 className="r15h-sub">Changed or added</h3>
          <ul className="r15h-list">{changed.map(row)}</ul>
        </>
      ) : null}
    </section>
  );
}
