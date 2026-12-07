/**
 * Handy reads a handyman's narrated clip of one room on a home visit and drafts the room: its state,
 * a note, how well it is kept (1 to 5), the things in it and the places it names for the home's file. The draft is only
 * kept on the check; the handyman confirms it in one tap. The model is called outside every
 * transaction. A clip that cannot be read throws so the job is tried again, and once it is given
 * up on the room is left for the handyman to fill in himself.
 */
import type { DescribeCall, DescribeResult } from '@handy-os/agents';
import { systemActor } from '@handy-os/contracts';
import { withBusiness, type BusinessContext, type Database } from '@handy-os/db';
import { recordRoomDraft, roomClipToRead } from '@handy-os/orchestration';

export interface RoomReadDeps {
  /** The video reading route. Absent, the job fails and the room stays manual. */
  describe?: (input: DescribeCall) => Promise<DescribeResult>;
}

export async function readRoomClip(
  db: Database,
  context: BusinessContext,
  input: { checkId: string; videoId: string },
  deps: RoomReadDeps,
): Promise<'skipped' | 'drafted'> {
  const clip = await withBusiness(db, context, (scope) => roomClipToRead(scope, input));
  if (!clip) return 'skipped';
  if (!deps.describe) throw new Error('the video reading route is not configured');
  const read = await deps.describe({
    path: clip.video.storageKey,
    kind: 'video',
    mimeType: '',
    mediaId: clip.video.documentId,
    customerContext: `Room: ${clip.room}. ${clip.occupied ? 'Lived in.' : 'Empty.'}`,
    purpose: 'room_visit',
  });
  if (!read.ok) throw new Error(`Handy could not read the clip of the room: ${read.reason}`);
  if (!read.room) throw new Error('Handy read the clip of the room without a reading of it');
  const { room } = read;
  const drafted = await withBusiness(db, context, (scope) =>
    recordRoomDraft(
      scope,
      {
        checkId: input.checkId,
        draft: {
          videoId: input.videoId,
          state: room.state,
          note: room.state === 'good' ? '' : room.note,
          said: read.description,
          // An empty home has no tenant to score, and nobody is scored while the business has it off.
          upkeep: clip.occupied && clip.scoring ? room.upkeep : null,
          items: room.items,
          places: room.places,
        },
      },
      systemActor('home_visit'),
    ),
  );
  return drafted ? 'drafted' : 'skipped';
}
