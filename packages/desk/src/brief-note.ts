/**
 * Ben's morning note, stored: one per business per London day, with the figures it was written
 * from. The worker writes it once the agent's sentences have passed their check; the brief reads it.
 * The event names the day and the model. The note's words stay on the row.
 */
import { BriefNoteFigures, BriefNoteSentences, type Actor } from '@handy-os/contracts';
import { appendEvent, schema, type BusinessScope } from '@handy-os/db';
import { and, eq } from 'drizzle-orm';

const { briefNotes } = schema;

export interface StoredBriefNote {
  day: string;
  sentences: BriefNoteSentences;
  figures: BriefNoteFigures;
  model: string;
  writtenAt: Date;
}

/** The note for a London day, or null when none was written or the row no longer reads as one. */
export async function readBriefNote(scope: BusinessScope, day: string): Promise<StoredBriefNote | null> {
  const [row] = await scope.tx
    .select()
    .from(briefNotes)
    .where(and(eq(briefNotes.businessId, scope.businessId), eq(briefNotes.day, day)));
  if (!row) return null;
  const sentences = BriefNoteSentences.safeParse(row.sentences);
  const figures = BriefNoteFigures.safeParse(row.figures);
  if (!sentences.success || !figures.success) return null;
  return {
    day: row.day,
    sentences: sentences.data,
    figures: figures.data,
    model: row.model,
    writtenAt: row.writtenAt,
  };
}

/** Keep the day's note. The first one stands: a second for the same day writes nothing. */
export async function storeBriefNote(
  scope: BusinessScope,
  input: {
    day: string;
    sentences: BriefNoteSentences;
    figures: BriefNoteFigures;
    model: string;
    by: Actor;
    at: Date;
  },
): Promise<{ stored: boolean }> {
  const [row] = await scope.tx
    .insert(briefNotes)
    .values({
      businessId: scope.businessId,
      day: input.day,
      sentences: [...BriefNoteSentences.parse(input.sentences)],
      figures: BriefNoteFigures.parse(input.figures),
      model: input.model,
      writtenAt: input.at,
    })
    .onConflictDoNothing({ target: [briefNotes.businessId, briefNotes.day] })
    .returning({ id: briefNotes.id });
  if (!row) return { stored: false };
  await appendEvent(scope, {
    type: 'brief.note_written',
    subjectId: row.id,
    actor: input.by,
    payload: { day: input.day, model: input.model },
    idempotencyKey: `brief.note:${scope.businessId}:${input.day}`,
    occurredAt: input.at,
  });
  return { stored: true };
}
