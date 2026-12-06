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
import { jobDetailAsks, mediaAnsweredAt, mediaAsksIn, scopingDoneAt } from './tools';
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
 * Whether the one photo or video ask stands for the hidden question: they answered it with one, or
 * it was made once scoping needed nothing more, where the hidden question would have been (ruling
 * 282: a video tells us far more). What it shows is read from it; the rest is checked on arrival.
 * Live runs of scenarios 204, 219 and 220 on main, 6 Dec 2026: the photo of the cupboard under the
 * sink showed both valves, and the reply asked whether they shut off in place of the quote.
 */
const mediaStandsFor = (c: Pick<LeadCase, 'brief' | 'thread' | 'settledQuestions'>): boolean => {
  if (mediaAnsweredAt(c.thread) !== null) return true;
  const done = scopingDoneAt(c);
  return done !== undefined && mediaAsksIn(c.thread.filter((m) => m.n > done)) > 0;
};

function openOf(c: Pick<LeadCase, 'brief' | 'thread' | 'settledQuestions'>): HiddenDetail[] {
  const details = hiddenDetailsOf(c);
  const done = new Set(details.filter((d) => d.said || d.askedIn !== null).map((d) => d.position ?? 0));
  const open: HiddenDetail[] = [];
  for (const detail of details)
    if (!done.has(detail.position ?? 0) && !open.some((d) => d.position === detail.position))
      open.push(detail);
  return open;
}

/**
 * The hidden details still to ask about, one per job at most: neither recorded, said nor asked, and
 * not left to the photo or video they were asked for (`mediaStandsFor`). The first is the one to ask
 * next; a job whose detail was asked or said is done.
 */
export function hiddenDetailsOpen(
  c: Pick<LeadCase, 'brief' | 'thread' | 'settledQuestions'>,
): HiddenDetail[] {
  return mediaStandsFor(c) ? [] : openOf(c);
}

/** The hidden details the photo or video ask stands for: read from what they sent, never asked. */
export function hiddenDetailsFromMedia(
  c: Pick<LeadCase, 'brief' | 'thread' | 'settledQuestions'>,
): HiddenDetail[] {
  return mediaStandsFor(c) ? openOf(c) : [];
}

/** A hidden detail as the case names it to the lead: its key and what to find out. */
export const hiddenDetailWords = (d: Pick<HiddenDetail, 'field'>): string =>
  `${d.field.key} (${d.field.label})`;
