/**
 * Ben's morning note: a few casual sentences the desk's agent writes from the 8am brief's figures.
 *
 * The figures are all the agent is given: counts and exception kinds, never a customer's name, a
 * contact detail or a word anybody wrote. The note is stored with the figures it was written from,
 * and it is shown only while the brief still reads the same (`sameBriefFigures`).
 */
import { z } from 'zod';
import { EXCEPTION_KINDS, type ExceptionKind } from './exceptions';

const count = z.number().int().nonnegative();

export const BriefNoteFigures = z.strictObject({
  /** How many things on the queue are Ben's to decide. */
  needsYou: count,
  /** Those things by kind, in the queue's own order of kinds. Every count is at least one. */
  kinds: z.array(z.strictObject({ kind: z.enum(EXCEPTION_KINDS), count: z.number().int().positive() })),
  overnight: z.strictObject({ enquiries: count, scoped: count, waiting: count }),
  today: z.strictObject({ jobs: count, everyOneHasAHandyman: z.boolean() }),
});
export type BriefNoteFigures = z.infer<typeof BriefNoteFigures>;

/** The sentences of a note, in order: what came in overnight, what is on today, what needs Ben. */
export const BriefNoteSentences = z.tuple([z.string().min(1), z.string().min(1), z.string().min(1)]);
export type BriefNoteSentences = z.infer<typeof BriefNoteSentences>;

/** The note as the desk's Today screen reads it. */
export const BriefNote = z.strictObject({
  /** "Morning, Ben": the reader's first name, put there by the API. No closing punctuation. */
  greeting: z.string().min(1),
  /** Overnight, today, what needs him: three plain sentences. */
  sentences: BriefNoteSentences,
});
export type BriefNote = z.infer<typeof BriefNote>;

/** The figures a note is written from, read off the brief. */
export function briefNoteFigures(brief: {
  needsYou: number;
  items: ReadonlyArray<{ kind: ExceptionKind; assignee: string }>;
  overnight: BriefNoteFigures['overnight'];
  today: BriefNoteFigures['today'];
}): BriefNoteFigures {
  const counts = new Map<ExceptionKind, number>();
  for (const item of brief.items) {
    if (item.assignee !== 'desk') continue;
    counts.set(item.kind, (counts.get(item.kind) ?? 0) + 1);
  }
  return {
    needsYou: brief.needsYou,
    kinds: EXCEPTION_KINDS.flatMap((kind) => {
      const n = counts.get(kind);
      return n ? [{ kind, count: n }] : [];
    }),
    overnight: { ...brief.overnight },
    today: { ...brief.today },
  };
}

/** Whether the brief still reads as it did when a note was written from it. */
export function sameBriefFigures(a: BriefNoteFigures, b: BriefNoteFigures): boolean {
  return (
    a.needsYou === b.needsYou &&
    a.overnight.enquiries === b.overnight.enquiries &&
    a.overnight.scoped === b.overnight.scoped &&
    a.overnight.waiting === b.overnight.waiting &&
    a.today.jobs === b.today.jobs &&
    a.today.everyOneHasAHandyman === b.today.everyOneHasAHandyman &&
    a.kinds.length === b.kinds.length &&
    a.kinds.every((k, i) => k.kind === b.kinds[i]?.kind && k.count === b.kinds[i]?.count)
  );
}
