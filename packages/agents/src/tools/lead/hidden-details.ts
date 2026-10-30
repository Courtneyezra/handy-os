/**
 * The hidden detail each job's price turns on (ruling 268; the captain, 30 Oct 2026: "for 4 are
 * these hard coded questions?"): an isolation valve, the wall, the paint there now, wired or
 * battery, a fire door. Until taxonomy version 7 they were a paragraph of the lead's prompt, so code
 * could not tell whether one had been asked. They are now the categories' optional fields
 * (`hiddenDetails` in @handy-os/domain): the lead still words the question, and code knows, from the
 * brief and the thread, which one is still open. None ever holds the quote.
 */
import { GATE_TAXONOMY } from '@handy-os/contracts';
import { hiddenDetails, type GateFieldRule } from '@handy-os/domain';
import { jobDetailAsks } from './tools';
import type { LeadCase } from './types';

/** One job's hidden detail and where it stands. */
export interface HiddenDetail {
  field: GateFieldRule;
  job: string | null;
  position: number | null;
  /** Recorded on the brief, or said on the thread by the customer, a call or Ben. */
  said: boolean;
  /** The message the desk asked about this job's hidden detail in, or null when it has not. */
  askedIn: number | null;
}

const about = (field: GateFieldRule, text: string) => new RegExp(field.askMatch ?? '$^', 'i').test(text);

/**
 * Each job's hidden details as they stand. A job's details are asked about once between them (at
 * most one such question per job), so once one was asked every detail of that job carries its message.
 */
export function hiddenDetailsOf(c: Pick<LeadCase, 'brief' | 'thread'>): HiddenDetail[] {
  const asks = c.thread
    .filter((m) => m.from === 'agent')
    .flatMap((m) => jobDetailAsks(m.text).map((q) => ({ n: m.n, q })));
  const theirs = c.thread.filter((m) => m.from === 'customer' || m.from === 'call' || m.from === 'ben');
  return hiddenDetails(GATE_TAXONOMY, c.brief).flatMap(({ job, position, fields }) => {
    const askedIn = asks.find(({ q }) => fields.some((f) => about(f, q)))?.n ?? null;
    return fields.map((field) => ({
      field,
      job,
      position,
      said:
        c.brief.fields[field.key] !== undefined ||
        c.brief.notes?.[field.key] !== undefined ||
        theirs.some((m) => about(field, m.text)),
      askedIn,
    }));
  });
}

/**
 * The hidden details still to ask about, one per job at most: neither recorded, said nor asked. The
 * first is the one to ask next; a job whose detail was asked or said is done.
 */
export function hiddenDetailsOpen(c: Pick<LeadCase, 'brief' | 'thread'>): HiddenDetail[] {
  const details = hiddenDetailsOf(c);
  const done = new Set(details.filter((d) => d.said || d.askedIn !== null).map((d) => d.position ?? 0));
  const open: HiddenDetail[] = [];
  for (const detail of details)
    if (!done.has(detail.position ?? 0) && !open.some((d) => d.position === detail.position))
      open.push(detail);
  return open;
}

/** A hidden detail as the case names it to the lead: its key and what to find out. */
export const hiddenDetailWords = (d: Pick<HiddenDetail, 'field'>): string =>
  `${d.field.key} (${d.field.label})`;
