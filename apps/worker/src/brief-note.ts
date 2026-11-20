/**
 * Ben's morning note on the queue. The brief asks for it the first time it is read once it has
 * opened (a `brief.note` job named for its London day, carrying that brief's figures), and this
 * writes it: the agent's three sentences, checked against the figures, stored once for the day.
 *
 * A note the check refuses is discarded and the day has none: the screen keeps its fixed phrasing.
 * A provider that gave no answer throws, so the queue tries again.
 */
import { writeBriefNote, type ModelClient } from '@handy-os/agents';
import { agentActor, type QueueJobPayload } from '@handy-os/contracts';
import { withBusiness, type Database } from '@handy-os/db';
import { readBriefNote, storeBriefNote } from '@handy-os/desk';

export const BRIEF_NOTE_ACTOR = agentActor('brief_note');

export type BriefNoteOutcome = 'written' | 'already_written' | 'discarded';

export async function writeMorningNote(
  db: Database,
  business: { businessId: string },
  payload: QueueJobPayload<'brief.note'>,
  now: Date,
  client: ModelClient,
): Promise<BriefNoteOutcome> {
  const existing = await withBusiness(db, business, (scope) => readBriefNote(scope, payload.day));
  if (existing) return 'already_written';
  // The model is called outside any transaction: a slow provider holds no row.
  const writing = await writeBriefNote(client, payload.figures);
  if (writing.outcome === 'failed')
    throw new Error(`the morning note's model gave no answer: ${writing.error}`);
  if (writing.outcome === 'discarded') {
    console.warn(`[brief-note] ${payload.day}: discarded (${writing.faults.join('; ')})`);
    return 'discarded';
  }
  const { stored } = await withBusiness(db, business, (scope) =>
    storeBriefNote(scope, {
      day: payload.day,
      sentences: writing.sentences,
      figures: payload.figures,
      model: writing.model,
      by: BRIEF_NOTE_ACTOR,
      at: now,
    }),
  );
  return stored ? 'written' : 'already_written';
}
