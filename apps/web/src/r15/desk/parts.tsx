import { PillButton } from '@handy-os/ui';
import { useState } from 'react';
import type { Acknowledgement, DeskObligation, Fact } from './types';

const ROLE_WORD = { person: 'person', agent: 'Handy' } as const;

export function Facts({ facts }: { facts: readonly Fact[] }) {
  return (
    <ul className="r15d-chips">
      {facts.map((fact) => (
        <li key={fact.text} className={`r15d-chip r15d-${fact.tone}`}>
          <b aria-hidden>
            {fact.tone === 'ok' ? '✓' : fact.tone === 'bad' ? '✕' : fact.tone === 'warn' ? '●' : '–'}
          </b>
          {fact.text}
        </li>
      ))}
    </ul>
  );
}

function ackLine(ack: Acknowledgement, backup?: string): string {
  if (ack.status === 'recorded') return `Acknowledged ${ack.at ?? ''}`.trim();
  const by = ack.deadline ? `by ${ack.deadline}` : 'when the holder takes it';
  return backup ? `Held by nobody yet. Acknowledge ${by}, or ${backup} is alerted` : `Acknowledge ${by}`;
}

/** Owner, due, next and closing evidence of one obligation, with the holder and acknowledgement where it has them. */
export function Fields({ o }: { o: DeskObligation }) {
  const holder = o.holder
    ? `${o.holder.name}${o.holder.since ? `, since ${o.holder.since}` : ''}`
    : 'Nobody yet';
  const rows: [string, string][] = [
    [
      'Owner',
      `${o.accountable.name}${o.accountable.backup ? `. ${o.accountable.backup} is the backup.` : ''}`,
    ],
    ['Holder', holder],
  ];
  if (o.acknowledgement) rows.push(['Acknowledge', ackLine(o.acknowledgement, o.accountable.backup)]);
  rows.push(['Due', o.dueAt], ['Next', o.nextAction], ['Closes with', o.closureEvidence]);
  return (
    <dl className="r15d-ob" aria-label={`Obligation: ${o.title}`}>
      {rows.map(([key, value]) => (
        <div key={key}>
          <dt>{key}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function Actions({
  o,
  onAction,
  disabled,
}: {
  o: DeskObligation;
  onAction?: ((obligationId: string, actionId: string) => void) | undefined;
  disabled?: boolean | undefined;
}) {
  if (!o.actions?.length) return null;
  return (
    <div className="r15d-actions">
      {o.actions.map((action) => (
        <PillButton
          key={action.id}
          ghost={action.quiet}
          {...(onAction ? { onClick: () => onAction(o.id, action.id) } : {})}
          {...(disabled ? { disabled } : {})}
        >
          {action.label}
        </PillButton>
      ))}
    </div>
  );
}

export function roleWord(kind: keyof typeof ROLE_WORD): string {
  return ROLE_WORD[kind];
}

/** Ben's decision in his own words: the one thing a card cannot be closed without. */
export function DecisionNote({
  busy,
  onSave,
  onCancel,
}: {
  busy: boolean;
  onSave: (note: string) => void;
  onCancel: () => void;
}) {
  const [note, setNote] = useState('');
  return (
    <form
      className="r15d-decision"
      onSubmit={(event) => {
        event.preventDefault();
        if (note.trim()) onSave(note.trim());
      }}
    >
      <label>
        <span className="bk-eyebrow">How you settled it</span>
        <textarea value={note} maxLength={500} rows={3} onChange={(event) => setNote(event.target.value)} />
      </label>
      <div className="r15d-actions">
        <PillButton disabled={busy || !note.trim()} onClick={() => note.trim() && onSave(note.trim())}>
          Save decision
        </PillButton>
        <PillButton ghost onClick={onCancel} disabled={busy}>
          Back
        </PillButton>
      </div>
    </form>
  );
}
