/**
 * What the office writes down about a customer or a home: notes, and a home's getting-in and
 * parking words, which a customer may also write from their quote page while they are theirs to
 * write. The words stay on their rows, which erasure can reach; events carry ids only.
 */
import { randomUUID } from 'node:crypto';
import type { Actor } from '@handy-os/contracts';
import { appendEvent, schema, type BusinessScope } from '@handy-os/db';
import { and, asc, desc, eq, inArray, isNull, or } from 'drizzle-orm';

const { events, jobs, notes, parties, properties } = schema;

/** Exactly one of the two, as the row's own check requires. */
export type NoteSubject = { partyId: string } | { propertyId: string };

export interface Note {
  id: string;
  partyId: string | null;
  propertyId: string | null;
  text: string;
  by: string;
  at: Date;
}

/** No such customer or home, or one whose details have been erased. */
export class NoteSubjectNotFoundError extends Error {
  constructor() {
    super('no such customer or home');
    this.name = 'NoteSubjectNotFoundError';
  }
}

// The row is held so an erasure running beside this write cannot miss the note.
async function lockSubject(scope: BusinessScope, subject: NoteSubject): Promise<void> {
  const [row] =
    'partyId' in subject
      ? await scope.tx
          .select({ id: parties.id })
          .from(parties)
          .where(
            and(
              eq(parties.businessId, scope.businessId),
              eq(parties.id, subject.partyId),
              isNull(parties.erasedAt),
            ),
          )
          .for('update')
      : await scope.tx
          .select({ id: properties.id })
          .from(properties)
          .where(
            and(
              eq(properties.businessId, scope.businessId),
              eq(properties.id, subject.propertyId),
              isNull(properties.redactedAt),
            ),
          )
          .for('update');
  if (!row) throw new NoteSubjectNotFoundError();
}

export async function addNote(
  scope: BusinessScope,
  input: { about: NoteSubject; text: string; by: Actor; at?: Date },
): Promise<string> {
  await lockSubject(scope, input.about);
  const noteId = randomUUID();
  await scope.tx.insert(notes).values({
    id: noteId,
    businessId: scope.businessId,
    ...input.about,
    body: input.text,
    notedBy: input.by,
    ...(input.at ? { notedAt: input.at } : {}),
  });
  await appendEvent(scope, {
    type: 'note.added',
    actor: input.by,
    subjectId: noteId,
    payload: {},
    idempotencyKey: `note.added:${noteId}`,
    ...('partyId' in input.about ? { partyId: input.about.partyId } : {}),
  });
  return noteId;
}

/** The notes on any of these people or homes, oldest first. Erased ones are gone. */
export async function notesAbout(
  scope: BusinessScope,
  of: { partyIds?: readonly string[]; propertyIds?: readonly string[] },
): Promise<Note[]> {
  const subjects = [
    of.partyIds?.length ? inArray(notes.partyId, [...of.partyIds]) : undefined,
    of.propertyIds?.length ? inArray(notes.propertyId, [...of.propertyIds]) : undefined,
  ].filter((subject) => subject !== undefined);
  if (subjects.length === 0) return [];
  return scope.tx
    .select({
      id: notes.id,
      partyId: notes.partyId,
      propertyId: notes.propertyId,
      text: notes.body,
      by: notes.notedBy,
      at: notes.notedAt,
    })
    .from(notes)
    .where(and(eq(notes.businessId, scope.businessId), isNull(notes.redactedAt), or(...subjects)))
    .orderBy(asc(notes.notedAt), asc(notes.id));
}

/** Writes both of a home's door notes as given; a blank one clears. Nothing changed records nothing. */
export async function setAccessNotes(
  scope: BusinessScope,
  input: { propertyId: string; accessNotes: string; parkingNotes: string; by: Actor },
): Promise<void> {
  await lockSubject(scope, { propertyId: input.propertyId });
  const next = {
    accessNotes: input.accessNotes.trim() || null,
    parkingNotes: input.parkingNotes.trim() || null,
  };
  const home = and(eq(properties.businessId, scope.businessId), eq(properties.id, input.propertyId));
  const [held] = await scope.tx
    .select({ accessNotes: properties.accessNotes, parkingNotes: properties.parkingNotes })
    .from(properties)
    .where(home);
  if (held?.accessNotes === next.accessNotes && held?.parkingNotes === next.parkingNotes) return;
  await scope.tx.update(properties).set(next).where(home);
  await appendEvent(scope, {
    type: 'property.access_noted',
    actor: input.by,
    subjectId: input.propertyId,
    payload: {},
    idempotencyKey: `property.access_noted:${input.propertyId}:${randomUUID()}`,
  });
}

export interface DoorNotes {
  accessNotes: string | null;
  parkingNotes: string | null;
}

/** The home's door notes are not this customer's to see or change. */
export class DoorNotesNotTheirsError extends Error {
  constructor() {
    super('the home’s door notes are not this customer’s');
    this.name = 'DoorNotesNotTheirsError';
  }
}

/**
 * A home's door notes as a customer may see and change them from their own link, or null when they
 * may not. The notes are the home's, shared by everyone who works there: so they are the
 * customer's only while the home has none, or while the last person recorded writing them is that
 * customer. Words the office or anyone else wrote are never shown and never replaced.
 */
export async function customerDoorNotes(
  scope: BusinessScope,
  input: { propertyId: string; customer: Actor },
): Promise<DoorNotes | null> {
  const [home] = await scope.tx
    .select({ accessNotes: properties.accessNotes, parkingNotes: properties.parkingNotes })
    .from(properties)
    .where(
      and(
        eq(properties.businessId, scope.businessId),
        eq(properties.id, input.propertyId),
        isNull(properties.redactedAt),
      ),
    );
  if (!home) return null;
  if (home.accessNotes === null && home.parkingNotes === null) return home;
  const author = await doorNotesAuthor(scope, input.propertyId);
  return author === input.customer ? home : null;
}

/**
 * Who last wrote the home's door notes: the actor of the newest `property.access_noted` event on it.
 * Other events on the home (an address fix, a tenant added) do not change whose words these are.
 */
async function doorNotesAuthor(scope: BusinessScope, propertyId: string): Promise<string | null> {
  const [last] = await scope.tx
    .select({ actor: events.actor })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.subjectTable, 'properties'),
        eq(events.subjectId, propertyId),
        eq(events.type, 'property.access_noted'),
      ),
    )
    .orderBy(desc(events.seq))
    .limit(1);
  return last?.actor ?? null;
}

/**
 * Erasing a person takes the door notes they wrote off a home that stays (the home's address stays
 * too), and leaves words the office or anyone else wrote. Returns whether it cleared them.
 */
export async function clearDoorNotesWrittenBy(
  scope: BusinessScope,
  input: { propertyId: string; authors: readonly Actor[]; by: Actor },
): Promise<boolean> {
  await lockSubject(scope, { propertyId: input.propertyId });
  const author = await doorNotesAuthor(scope, input.propertyId);
  if (!author || !input.authors.includes(author as Actor)) return false;
  await setAccessNotes(scope, {
    propertyId: input.propertyId,
    accessNotes: '',
    parkingNotes: '',
    by: input.by,
  });
  return true;
}

/** The customer writes their home's door notes, where they are theirs to write (`customerDoorNotes`). */
export async function setCustomerDoorNotes(
  scope: BusinessScope,
  input: { propertyId: string; accessNotes: string; parkingNotes: string; customer: Actor },
): Promise<void> {
  // Held first, so nobody writes the notes between the check and this write.
  await lockSubject(scope, { propertyId: input.propertyId });
  if (!(await customerDoorNotes(scope, input))) throw new DoorNotesNotTheirsError();
  await setAccessNotes(scope, {
    propertyId: input.propertyId,
    accessNotes: input.accessNotes,
    parkingNotes: input.parkingNotes,
    by: input.customer,
  });
}

/** The words the customer left for this job's visit, or null where none were written. */
export async function jobDoorNotes(scope: BusinessScope, jobId: string): Promise<DoorNotes | null> {
  const [job] = await scope.tx
    .select({ accessNotes: jobs.visitAccessNotes, parkingNotes: jobs.visitParkingNotes })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId)));
  return job && (job.accessNotes !== null || job.parkingNotes !== null) ? job : null;
}

/**
 * The customer's words for this job's visit, written from its booked page. They stay on the job: the
 * home's own words change only from the customer's private page, which asks them to confirm.
 */
export async function setJobDoorNotes(
  scope: BusinessScope,
  input: { jobId: string; accessNotes: string; parkingNotes: string; by: Actor },
): Promise<void> {
  const next = {
    visitAccessNotes: input.accessNotes.trim() || null,
    visitParkingNotes: input.parkingNotes.trim() || null,
  };
  const where = and(eq(jobs.businessId, scope.businessId), eq(jobs.id, input.jobId));
  const [held] = await scope.tx
    .select({ a: jobs.visitAccessNotes, p: jobs.visitParkingNotes })
    .from(jobs)
    .where(where)
    .for('update');
  if (!held) throw new NoteSubjectNotFoundError();
  if (held.a === next.visitAccessNotes && held.p === next.visitParkingNotes) return;
  await scope.tx.update(jobs).set(next).where(where);
  await appendEvent(scope, {
    type: 'job.access_noted',
    actor: input.by,
    subjectId: input.jobId,
    payload: {},
    idempotencyKey: `job.access_noted:${input.jobId}:${randomUUID()}`,
    jobId: input.jobId,
  });
}
