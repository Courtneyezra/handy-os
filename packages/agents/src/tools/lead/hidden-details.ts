/**
 * The hidden detail each job's price turns on (ruling 268; the captain, 30 Oct 2026: "for 4 are
 * these hard coded questions?"): an isolation valve, the wall, the paint there now, wired or
 * battery, a fire door. Until taxonomy version 7 they were a paragraph of the lead's prompt, so code
 * could not tell whether one had been asked. They are now the categories' optional fields
 * (`hiddenDetails` in @handy-os/domain): the lead still words the question, and code knows, from the
 * brief and the thread, which one is still open. None ever holds the quote. A detail the taxonomy
 * assumes (a solid wall above a window) is left out until the customer's words put it in doubt, and
 * one a new build settles is left out altogether.
 */
import { contentWords } from '@handy-os/desk';
import { GATE_TAXONOMY } from '@handy-os/contracts';
import { hiddenDetails, listedJobs, type GateFieldRule } from '@handy-os/domain';
import { jobDetailAsks } from './tools';
import { scopingBriefOf } from './new-build';
import type { LeadCase } from './types';

/** One job's hidden detail and where it stands. */
export interface HiddenDetail {
  field: GateFieldRule;
  job: string | null;
  position: number | null;
  /** Recorded on the brief, or a customer reply follows our settled question about this detail. */
  said: boolean;
  /** The message the desk asked about this job's hidden detail in, or null when it has not. */
  askedIn: number | null;
}

const about = (field: GateFieldRule, text: string) => new RegExp(field.askMatch ?? '$^', 'i').test(text);

/**
 * Each job's hidden details as they stand. A job's details are asked about once between them (at
 * most one such question per job), so once one was asked every detail of that job carries its message.
 */
export function hiddenDetailsOf(c: Pick<LeadCase, 'brief' | 'thread' | 'settledQuestions'>): HiddenDetail[] {
  const asks = c.thread
    .filter((m) => m.from === 'agent')
    .flatMap((m) => jobDetailAsks(m.text).map((q) => ({ n: m.n, q })));
  const jobs = hiddenDetails(GATE_TAXONOMY, scopingBriefOf(c));
  const listed = listedJobs(GATE_TAXONOMY, c.brief.category, c.brief.fields.job_type?.value);
  const evidenceFor = (text: string, position: number | null, field: GateFieldRule, doubt = false) => {
    const candidates =
      doubt && listed.length > 1
        ? listed
        : jobs.filter((j) => j.fields.some((f) => f.askMatch === field.askMatch));
    return text.split(/[.;!?]|\bbut\b/i).some((part) => {
      if (doubt ? !new RegExp(field.askWhenSaid!, 'i').test(part) : !about(field, part)) return false;
      if (candidates.length === 1) return true;
      const words = contentWords(part);
      const scores = candidates.map((j) => ({
        position: j.position,
        score: [...contentWords(j.job ?? '')].filter((word) => words.has(word)).length,
      }));
      const best = Math.max(...scores.map((j) => j.score));
      return (
        best > 0 &&
        scores.filter((j) => j.score === best).length === 1 &&
        scores.some((j) => j.position === position && j.score === best)
      );
    });
  };
  return jobs.flatMap(({ job, position, fields: allFields }) => {
    const fields = allFields.filter(
      (field) =>
        !field.askWhenSaid ||
        c.thread.some((m) => m.from !== 'agent' && evidenceFor(m.text, position, field, true)),
    );
    const askedIn = asks.find(({ q }) => fields.some((f) => evidenceFor(q, position, f)))?.n ?? null;
    return fields.map((field) => ({
      field,
      job,
      position,
      said:
        c.brief.fields[field.key] !== undefined ||
        asks.some(
          ({ n, q }) =>
            evidenceFor(q, position, field) &&
            c.settledQuestions?.some((id) => id.startsWith(`q${n}.`)) &&
            c.thread.some((m) => m.from === 'customer' && m.n > n),
        ),
      askedIn,
    }));
  });
}

/**
 * The hidden details still to ask about, one per job at most: neither recorded, said nor asked. The
 * first is the one to ask next; a job whose detail was asked or said is done.
 */
export function hiddenDetailsOpen(
  c: Pick<LeadCase, 'brief' | 'thread' | 'settledQuestions'>,
): HiddenDetail[] {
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
