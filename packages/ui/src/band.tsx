/**
 * The Headline band: a dark band that says a screen in one line, with white cards overlapping it, and
 * one component per screen block (HAO-1654, part band-kit). Every block takes plain typed values and
 * draws them; none reads data, calls a model or knows a route. A later part binds the values to owner
 * facts through the operator projection, so the value shapes follow the Revision 15 obligation fields:
 * a list of subjects, the accountable role, the due time, the next permitted action and the closure
 * evidence.
 */
import type { CSSProperties, ReactNode } from 'react';

/** The obligation fields of Revision 15 that any block may carry. */
export interface Obligation {
  /** A list, never one routed case: a view binds every subject it concerns. */
  subjects: readonly string[];
  accountableRole: string;
  dueAt?: string;
  nextAction?: string;
  closureEvidence?: string;
}

/** The fields every block shares. */
export interface BlockProps {
  eyebrow?: string;
  obligation?: Obligation;
  className?: string;
}

export function ObligationStrip({ obligation }: { obligation: Obligation }) {
  const rows: [string, string][] = [
    ['Subjects', obligation.subjects.join(', ')],
    ['Role', obligation.accountableRole],
  ];
  if (obligation.dueAt) rows.push(['Due', obligation.dueAt]);
  if (obligation.nextAction) rows.push(['Next', obligation.nextAction]);
  if (obligation.closureEvidence) rows.push(['Closes with', obligation.closureEvidence]);
  return (
    <dl className="bk-obligation" aria-label="Obligation">
      {rows.map(([key, value]) => (
        <div key={key}>
          <dt>{key}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function Block({
  eyebrow,
  obligation,
  className,
  children,
  label,
}: BlockProps & { children: ReactNode; label?: string }) {
  return (
    <section className={`bk-card ${className ?? ''}`.trim()} aria-label={label ?? eyebrow}>
      {eyebrow ? <div className="bk-eyebrow">{eyebrow}</div> : null}
      {children}
      {obligation ? <ObligationStrip obligation={obligation} /> : null}
    </section>
  );
}

export interface HeadlineProps {
  /** The pill's words. */
  label: string;
  /** The headline up to its amber part. */
  lead?: string;
  /** The amber part. */
  accent?: string;
  sub?: string;
  /** A control that sits under the headline, such as a question field. */
  children?: ReactNode;
}

/** The band itself: pill with an amber dot, a Poppins 800 headline with an amber part, one line below. */
export function Headline({ label, lead, accent, sub, children }: HeadlineProps) {
  return (
    <header className="bk-band">
      <span className="bk-pill">
        <i aria-hidden />
        {label}
      </span>
      <h1 className="bk-headline">
        {lead}
        {lead && accent ? ' ' : null}
        {accent ? <em>{accent}</em> : null}
      </h1>
      {sub ? <p className="bk-sub">{sub}</p> : null}
      {children}
    </header>
  );
}

export interface BandFrameProps {
  headline: HeadlineProps;
  /** Cards of the screen; the first overlaps the band. */
  children: ReactNode;
  tabs?: BandTabsProps;
}

/** The screen frame: the band, then the cards over it, then the tab bar if the surface has one. */
export function BandFrame({ headline, children, tabs }: BandFrameProps) {
  return (
    <div className="bk-frame">
      <Headline {...headline} />
      <div className="bk-canvas">{children}</div>
      {tabs ? <BandTabs {...tabs} /> : null}
    </div>
  );
}

export interface BandTabsProps {
  tabs: readonly string[];
  active: string;
}

/** The staff tab bar: the current tab is cyan with a short cyan mark above it (HAO-1241). */
export function BandTabs({ tabs, active }: BandTabsProps) {
  return (
    <nav className="bk-tabs" aria-label="Tabs">
      {tabs.map((tab) => (
        <span key={tab} className="bk-tab" aria-current={tab === active ? 'page' : undefined}>
          {tab}
        </span>
      ))}
    </nav>
  );
}

/** A pill button: amber-400 with slate-900 text, or the quiet outline. */
export function PillButton({
  children,
  ghost,
  onClick,
  disabled,
  pressed,
}: {
  children: ReactNode;
  ghost?: boolean;
  onClick?: () => void;
  disabled?: boolean;
  /** A button that switches a choice on or off says which it is. */
  pressed?: boolean;
}) {
  return (
    <button
      type="button"
      className={`bk-btn${ghost ? ' bk-btn-ghost' : ''}`}
      onClick={onClick}
      disabled={disabled}
      aria-pressed={pressed}
    >
      {children}
    </button>
  );
}

export interface FactsProps extends BlockProps {
  title?: string;
  facts: readonly { text: string; done?: boolean }[];
}

export function Facts({ title, facts, ...block }: FactsProps) {
  return (
    <Block {...block}>
      {title ? <h2 className="bk-title">{title}</h2> : null}
      <ul className="bk-chips">
        {facts.map((fact) => (
          <li key={fact.text} className="bk-chip">
            {fact.done ? <b aria-label="Done">✓</b> : null}
            {fact.text}
          </li>
        ))}
      </ul>
    </Block>
  );
}

export interface KeyValuesProps extends BlockProps {
  title?: string;
  items: readonly { key: string; value: ReactNode }[];
}

export function KeyValues({ title, items, ...block }: KeyValuesProps) {
  return (
    <Block {...block}>
      {title ? <h2 className="bk-title">{title}</h2> : null}
      <dl className="bk-kv">
        {items.map((item) => (
          <div key={item.key}>
            <dt>{item.key}</dt>
            <dd>{item.value}</dd>
          </div>
        ))}
      </dl>
    </Block>
  );
}

export interface ReadNoteProps extends BlockProps {
  /** Whose reading it is, such as "Handy's read". */
  by: string;
  text: string;
}

export function ReadNote({ by, text, ...block }: ReadNoteProps) {
  return (
    <Block {...block} label={by}>
      <div className="bk-key">{by}</div>
      <p className="bk-body">{text}</p>
    </Block>
  );
}

export interface EvidenceProps extends BlockProps {
  items: readonly { caption: string; src?: string; alt?: string }[];
}

export function Evidence({ items, ...block }: EvidenceProps) {
  return (
    <Block {...block}>
      <ul className="bk-photos">
        {items.map((item) => (
          <li key={item.caption} className="bk-photo">
            {item.src ? <img src={item.src} alt={item.alt ?? item.caption} /> : null}
            <span>{item.caption}</span>
          </li>
        ))}
      </ul>
    </Block>
  );
}

export interface MessageQuoteProps extends BlockProps {
  from: string;
  at?: string;
  text: string;
}

export function MessageQuote({ from, at, text, ...block }: MessageQuoteProps) {
  return (
    <Block {...block} label={`Message from ${from}`}>
      <blockquote className="bk-quote">
        <p>{text}</p>
        <footer>
          {from}
          {at ? ` · ${at}` : ''}
        </footer>
      </blockquote>
    </Block>
  );
}

export interface OptionsProps extends BlockProps {
  title?: string;
  note?: string;
  options: readonly { id: string; label: string; quiet?: boolean; disabled?: boolean }[];
  onChoose?: (id: string) => void;
}

export function Options({ title, note, options, onChoose, ...block }: OptionsProps) {
  return (
    <Block {...block}>
      {title ? <h2 className="bk-title">{title}</h2> : null}
      <div className="bk-actions">
        {options.map((option) => (
          <PillButton
            key={option.id}
            ghost={option.quiet}
            disabled={option.disabled}
            onClick={() => onChoose?.(option.id)}
          >
            {option.label}
          </PillButton>
        ))}
        {note ? <span className="bk-muted">{note}</span> : null}
      </div>
    </Block>
  );
}

export interface JobTableProps extends BlockProps {
  title?: string;
  columns: readonly string[];
  rows: readonly { id: string; cells: readonly string[]; openLabel?: string }[];
}

export function JobTable({ title, columns, rows, ...block }: JobTableProps) {
  return (
    <Block {...block}>
      {title ? <h2 className="bk-title">{title}</h2> : null}
      <div className="bk-scroll">
        <table className="bk-table">
          <thead>
            <tr>
              {columns.map((column) => (
                <th key={column}>{column}</th>
              ))}
              <th />
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.id}>
                {row.cells.map((cell, index) => (
                  <td key={`${row.id}-${columns[index] ?? index}`}>{cell}</td>
                ))}
                <td>
                  <span className="bk-open">{row.openLabel ?? 'Open ›'}</span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Block>
  );
}

export interface CountTilesProps extends BlockProps {
  tiles: readonly { label: string; count: number }[];
}

export function CountTiles({ tiles, ...block }: CountTilesProps) {
  return (
    <Block {...block} className="bk-plain">
      <ul className="bk-tiles">
        {tiles.map((tile) => (
          <li key={tile.label} className="bk-tile">
            <span className={`bk-n${tile.count === 0 ? ' bk-zero' : ''}`}>{tile.count}</span>
            <span className="bk-tile-label">{tile.label}</span>
          </li>
        ))}
      </ul>
    </Block>
  );
}

export interface BarCountsProps extends BlockProps {
  bars: readonly { label: string; count: number }[];
}

export function BarCounts({ bars, ...block }: BarCountsProps) {
  const max = Math.max(1, ...bars.map((bar) => bar.count));
  return (
    <Block {...block}>
      <ul className="bk-bars">
        {bars.map((bar) => (
          <li key={bar.label}>
            <span>{bar.label}</span>
            <span
              className="bk-bar"
              role="img"
              aria-label={`${bar.count}`}
              style={{ '--bk-share': `${(bar.count / max) * 100}%` } as CSSProperties}
            />
            <b>{bar.count}</b>
          </li>
        ))}
      </ul>
    </Block>
  );
}

export type StepState = 'done' | 'waiting' | 'running' | 'next';

export interface StepTimelineProps extends BlockProps {
  steps: readonly { label: string; detail?: string; at?: string; state: StepState }[];
}

const STATE_WORDS: Record<StepState, string> = {
  done: 'Done',
  waiting: 'Waiting',
  running: 'Running',
  next: 'Next',
};

export function StepTimeline({ steps, ...block }: StepTimelineProps) {
  return (
    <Block {...block}>
      <ol className="bk-steps">
        {steps.map((step, index) => (
          <li key={step.label}>
            <span className="bk-num">{index + 1}</span>
            <span>
              {step.label}
              {step.detail || step.at ? (
                <span className="bk-muted bk-line2">
                  {[step.detail, step.at].filter(Boolean).join(' · ')}
                </span>
              ) : null}
            </span>
            <span className={`bk-status bk-${step.state}`}>{STATE_WORDS[step.state]}</span>
          </li>
        ))}
      </ol>
    </Block>
  );
}

export interface ChecklistProps extends BlockProps {
  lines: readonly { text: string; done?: boolean; source?: string }[];
}

export function Checklist({ lines, ...block }: ChecklistProps) {
  return (
    <Block {...block}>
      <ul className="bk-checks">
        {lines.map((line) => (
          <li key={line.text}>
            <span className={`bk-box${line.done ? ' bk-box-on' : ''}`} aria-hidden />
            <span>
              {line.text}
              {line.source ? <span className="bk-muted"> ({line.source})</span> : null}
            </span>
          </li>
        ))}
      </ul>
    </Block>
  );
}

export interface ProofSlotsProps extends BlockProps {
  slots: readonly { label: string; src?: string; alt?: string }[];
}

/** The pictures a finished job must show; an empty slot is a dashed box. */
export function ProofSlots({ slots, ...block }: ProofSlotsProps) {
  return (
    <Block {...block}>
      <ul className="bk-slots">
        {slots.map((slot) => (
          <li key={slot.label} className={slot.src ? 'bk-slot bk-slot-full' : 'bk-slot'}>
            {slot.src ? <img src={slot.src} alt={slot.alt ?? slot.label} /> : null}
            <span>{slot.label}</span>
          </li>
        ))}
      </ul>
    </Block>
  );
}

export interface PartsListProps extends BlockProps {
  /** By merchant, with no cost: the handyman's view never shows one. */
  merchants: readonly {
    name: string;
    branch?: string;
    lines: readonly { item: string; quantity: number }[];
  }[];
}

export function PartsList({ merchants, ...block }: PartsListProps) {
  return (
    <Block {...block}>
      {merchants.map((merchant) => (
        <div key={merchant.name} className="bk-merchant">
          <div className="bk-merchant-name">
            {merchant.name}
            {merchant.branch ? <span className="bk-muted"> · {merchant.branch}</span> : null}
          </div>
          <ul className="bk-lines">
            {merchant.lines.map((line) => (
              <li key={line.item}>
                <span>{line.item}</span>
                <b>× {line.quantity}</b>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </Block>
  );
}
