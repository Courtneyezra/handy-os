/**
 * The pieces the one desk layout is made of: what Ben decides, up to three facts, the panels holding
 * the thing itself, an opened job's stage track, and the one line that answers a press.
 */
import type { ConversationMessage, JobStage } from '@handy-os/contracts';
import { Photos } from '@handy-os/ui';
import type { ReactNode } from 'react';
import { useMediaQuery } from '../lib/useMediaQuery';
import { ThreadEntry } from './ThreadEntry';

export interface Fact {
  label: string;
  value: ReactNode;
}

/** A handyman is rung from a phone only: the desk at a computer does not draw his number as a button. */
export const usePhoneWidth = () => useMediaQuery('(max-width: 899.98px)');

export const Decision = ({ children }: { children: ReactNode }) => <p className="dp-decision">{children}</p>;

export function Facts({ facts }: { facts: Fact[] }) {
  if (!facts.length) return null;
  return (
    <dl className="dk-figures dp-facts">
      {facts.slice(0, 3).map((fact) => (
        <div key={fact.label}>
          <dt>{fact.label}</dt>
          <dd>{fact.value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function Panel({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="dp-panel" aria-label={title}>
      <h3>{title}</h3>
      {children}
    </section>
  );
}

export function Said({ title, words }: { title: string; words: string | undefined }) {
  if (!words) return null;
  return (
    <Panel title={title}>
      <blockquote>{words}</blockquote>
    </Panel>
  );
}

export interface Turn {
  conversationId: string;
  message: ConversationMessage;
}

export function latestFromThem(
  conversationId: string,
  messages: readonly ConversationMessage[],
): Turn | undefined {
  const message = messages.filter((one) => one.direction === 'inbound').at(-1);
  return message && { conversationId, message };
}

/** The customer's latest turn. A call keeps the chat's short box: its body is the whole transcript. */
export function Latest({ title, turn }: { title: string; turn: Turn | undefined }) {
  if (!turn) return null;
  if (turn.message.call) return <ThreadEntry conversationId={turn.conversationId} message={turn.message} />;
  return <Said title={title} words={turn.message.body} />;
}

export function Lines({ title, lines }: { title: string; lines: { label: string; value?: string }[] }) {
  if (!lines.length) return null;
  return (
    <Panel title={title}>
      <ul className="dp-lines">
        {lines.map((line, index) => (
          <li key={index}>
            <span>{line.label}</span>
            {line.value && <b>{line.value}</b>}
          </li>
        ))}
      </ul>
    </Panel>
  );
}

export function Pictures({ title, urls }: { title: string; urls: string[] }) {
  if (!urls.length) return null;
  return (
    <Panel title={title}>
      <Photos size={72} items={urls.map((src, index) => ({ src, alt: `Photo ${index + 1}` }))} />
    </Panel>
  );
}

/** The stages Ben reads a job along, in order, and which of them each stored stage stands in. */
const TRACK = ['New', 'Chatting', 'Priced', 'Quoted', 'Paid', 'Booked', 'On the day', 'Finished'] as const;
const AT: Partial<Record<JobStage, number>> = {
  enquiry: 0,
  scoping: 1,
  chat_scoping: 1,
  quoted: 3,
  accepted: 4,
  scheduled: 5,
  in_progress: 6,
  verifying: 6,
  done: 7,
};

/**
 * A closed job stands nowhere on the track, so it draws none. No stored stage says a price is drafted
 * and not yet sent, so the caller does.
 */
export function StageTrack({ stage, priced = false }: { stage: JobStage; priced?: boolean }) {
  const stored = AT[stage];
  if (stored === undefined) return null;
  const at = priced && stored < 2 ? 2 : stored;
  return (
    <ol className="dp-track" aria-label="Stage">
      {TRACK.map((name, index) => (
        <li
          key={name}
          aria-current={index === at ? 'step' : undefined}
          className={index < at ? 'dp-past' : undefined}
        >
          <span>{name}</span>
        </li>
      ))}
    </ol>
  );
}
