/**
 * THE BOOKING SKILL'S DAY-OF-JOB QUESTIONS (rule B8, ruling 203: "a short named list, asked after
 * booking"). The clock wakes it. For a job that is booked and whose visit has not yet passed it sends
 * the customer one message that names what her handyman needs on the day: where to park, how to get
 * in, who to ring, whether someone will be in, and who brings materials. It asks only what the record
 * does not already hold: a property with parking or access notes, or a scoping chat that already
 * asked and had her answer, drops that question; with nothing left to ask it sends nothing.
 *
 * It asks once (a decision of `ask_day_of_job` on the job stands for it), leaves a customer a person
 * is on, a tenant's repair, a landlord and a thread a person holds alone, and stands down at never.
 * Her reply is her handyman's like any message on a booked job (rule B4): the skill answers nothing.
 */
import {
  conversationOf,
  customerContactHeld,
  customerInputSequence,
  customerWhatsappWindowOpen,
  sendMessage,
  type GateDeps,
} from '@handy-os/comms';
import { greetingFirstName, systemActor } from '@handy-os/contracts';
import { schema, withBusiness, type BusinessContext, type BusinessScope, type Database } from '@handy-os/db';
import { caseFileOfJob, type StoredCaseFile } from '@handy-os/desk';
import {
  bookingStanding,
  hasBookingDecision,
  visitOf,
  recordBookingDecision,
  type BookingStanding,
} from '@handy-os/orchestration';
import { loadJobBooking, ukDay } from '@handy-os/scheduling';
import { and, asc, eq, gt, isNull, sql } from 'drizzle-orm';
import { StaleDeskInputError } from './desk-currentness';

const { exceptions, jobs, landlords, parties, properties } = schema;

/** How often the worker runs the day-of-job questions. */
export const DAY_OF_JOB_INTERVAL_MS = 5 * 60_000;

const PAGE = 200;

export type DayOfJobQuestion = 'parking' | 'access' | 'contact' | 'someone_in' | 'materials';

/** The words of each question, in the order they are asked. */
const QUESTION_WORDS: Record<DayOfJobQuestion, string> = {
  parking: 'where your handyman can park',
  access: 'how they get in (a key, a code or someone to let them in)',
  contact: 'who to ring on the day, and on what number',
  someone_in: 'whether someone will be in',
  materials: 'who is bringing any materials',
};

/** The message: the questions still open, named in one short list. */
export function dayOfJobWords(firstName: string | null, open: readonly DayOfJobQuestion[]): string {
  const names = open.map((question) => QUESTION_WORDS[question]);
  const list = names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : (names[0] ?? '');
  return `Hi ${firstName ?? 'there'}, it's Handy Services. Your job is booked in. To help your handyman on the day, could you tell us ${list}? Just reply here and it goes straight to them.`;
}

/**
 * The questions the record has not answered. Parking and access are known from the property's own
 * notes or from the scoping chat's ledger; whether someone will be in, from the ledger alone. Who to
 * ring and who brings materials are never on the record before the visit.
 */
export function openQuestions(known: {
  parkingNotes: boolean;
  accessNotes: boolean;
  ledgerAnswered: readonly string[];
}): DayOfJobQuestion[] {
  const parkingKnown = known.parkingNotes || known.ledgerAnswered.includes('access');
  const someoneInKnown = known.ledgerAnswered.includes('someone_in');
  return (
    [
      parkingKnown ? null : 'parking',
      known.accessNotes ? null : 'access',
      'contact',
      someoneInKnown ? null : 'someone_in',
      'materials',
    ] as const
  ).filter((question): question is DayOfJobQuestion => question !== null);
}

/** Whether a person is on this job: any card open on it or on her conversation, or a thread a person holds. */
export async function personIsOn(
  scope: BusinessScope,
  jobId: string,
  conversationId: string | null,
): Promise<boolean> {
  const [card] = await scope.tx
    .select({ id: exceptions.id })
    .from(exceptions)
    .where(
      and(
        eq(exceptions.businessId, scope.businessId),
        isNull(exceptions.resolvedAt),
        conversationId
          ? sql`(${exceptions.jobId} = ${jobId} or ${exceptions.conversationId} = ${conversationId})`
          : eq(exceptions.jobId, jobId),
      ),
    )
    .limit(1);
  return !!card || (await customerContactHeld(scope, jobId));
}

interface Due {
  jobId: string;
  conversationId: string | null;
  caseFileId: string;
  partyId: string;
  firstName: string | null;
  preparedThrough: number;
  standing: BookingStanding;
  visit: string;
  open: DayOfJobQuestion[];
  windowOpen: boolean;
}

const answeredSubjects = (file: StoredCaseFile) =>
  file.file.ledger.filter((entry) => entry.answeredAt).map((entry) => entry.subject);

async function dueFor(scope: BusinessScope, jobId: string, now: Date): Promise<Due | null> {
  const [job] = await scope.tx
    .select({
      stage: jobs.stage,
      partyId: jobs.customerPartyId,
      tenant: jobs.tenantPartyId,
      propertyId: jobs.propertyId,
      name: parties.displayName,
      erasedAt: parties.erasedAt,
    })
    .from(jobs)
    .innerJoin(parties, and(eq(parties.businessId, jobs.businessId), eq(parties.id, jobs.customerPartyId)))
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId)));
  if (!job || job.tenant || job.stage !== 'scheduled') return null;
  const booking = await loadJobBooking(scope, jobId);
  if (!booking || booking.status !== 'confirmed' || booking.firstDay < ukDay(now)) return null;
  const [landlord] = await scope.tx
    .select({ id: landlords.id })
    .from(landlords)
    .where(and(eq(landlords.businessId, scope.businessId), eq(landlords.partyId, job.partyId)))
    .limit(1);
  if (landlord || (await hasBookingDecision(scope, jobId, 'ask_day_of_job', await visitOf(scope, jobId))))
    return null;
  const file = await caseFileOfJob(scope, jobId);
  if (!file) return null;
  const conversation = await conversationOf(scope, job.partyId);
  if (await personIsOn(scope, jobId, conversation?.conversationId ?? null)) return null;
  const standing = await bookingStanding(scope, 'ask_day_of_job', jobId);
  if (!standing) return null;
  const [property] = job.propertyId
    ? await scope.tx
        .select({ parking: properties.parkingNotes, access: properties.accessNotes })
        .from(properties)
        .where(and(eq(properties.businessId, scope.businessId), eq(properties.id, job.propertyId)))
    : [];
  const open = openQuestions({
    parkingNotes: !!property?.parking?.trim(),
    accessNotes: !!property?.access?.trim(),
    ledgerAnswered: answeredSubjects(file),
  });
  return {
    jobId,
    conversationId: conversation?.conversationId ?? null,
    caseFileId: file.file.id,
    partyId: job.partyId,
    firstName: job.erasedAt ? null : greetingFirstName(job.name),
    preparedThrough: await customerInputSequence(scope, job.partyId),
    standing,
    visit: await visitOf(scope, jobId),
    open,
    windowOpen: await customerWhatsappWindowOpen(scope, job.partyId, now),
  };
}

async function ask(
  db: Database,
  context: BusinessContext,
  deps: { gate: GateDeps },
  jobId: string,
  now: Date,
): Promise<boolean> {
  const due = await withBusiness(db, context, (scope) => dueFor(scope, jobId, now));
  if (!due?.open.length) return false;
  const assertCurrent = async (scope: BusinessScope) => {
    if (!(await bookingStanding(scope, 'ask_day_of_job', due.jobId))) throw new StaleDeskInputError();
    if (await personIsOn(scope, due.jobId, due.conversationId)) throw new StaleDeskInputError();
  };
  let sent;
  try {
    sent = await sendMessage(
      db,
      context,
      {
        sender: 'system.booking',
        preparedThrough: due.preparedThrough,
        approver: systemActor('booking'),
        toPartyId: due.partyId,
        // Free words go on WhatsApp only inside its window; otherwise the same words by SMS.
        channel: due.windowOpen ? 'whatsapp' : 'sms',
        body: dayOfJobWords(due.firstName, due.open),
        jobId: due.jobId,
        idempotencyKey: `booking:ask_day_of_job:${due.jobId}`,
      },
      { ...deps.gate, now: () => now, assertCurrent },
    );
  } catch (error) {
    if (error instanceof StaleDeskInputError) return false;
    throw error;
  }
  if (sent.outcome !== 'sent') return false;
  await withBusiness(db, context, (scope) =>
    recordBookingDecision(scope, {
      tool: 'ask_day_of_job',
      jobId: due.jobId,
      standing: due.standing,
      rationale: 'the job is booked, so the customer is asked once what her handyman needs on the day',
      visit: due.visit,
      key: due.jobId,
      at: now,
      arguments: { questions: due.open.length },
    }),
  );
  return true;
}

export interface DayOfJobPass {
  asked: number;
  /** Jobs whose work failed, each told to `onError`; the next pass meets them again. */
  failed: number;
  complete: boolean;
}

/** One pass: each booked job not yet asked runs in its own transaction; a stop ends the pass between jobs. */
export async function runDayOfJobAsks(
  db: Database,
  context: BusinessContext,
  deps: { gate: GateDeps },
  {
    now = new Date(),
    onError,
    draining = () => false,
    pageSize = PAGE,
  }: { now?: Date; onError?: (error: unknown) => void; draining?: () => boolean; pageSize?: number } = {},
): Promise<DayOfJobPass> {
  let asked = 0;
  let failed = 0;
  let stopped = false;
  let after: string | null = null;
  while (!stopped) {
    const cursor: string | null = after;
    const rows: Array<{ id: string }> = await withBusiness(db, context, (scope) =>
      scope.tx
        .select({ id: jobs.id })
        .from(jobs)
        .where(
          and(
            eq(jobs.businessId, scope.businessId),
            eq(jobs.stage, 'scheduled'),
            cursor ? gt(jobs.id, cursor) : undefined,
            sql`not exists (select 1 from events d where d.business_id = ${jobs.businessId}
              and d.job_id = ${jobs.id} and d.type = 'agent.decided' and d.payload->>'tool' = 'ask_day_of_job')`,
          ),
        )
        .orderBy(asc(jobs.id))
        .limit(pageSize),
    );
    for (const row of rows) {
      if (draining()) stopped = true;
      if (stopped) break;
      try {
        if (await ask(db, context, deps, row.id, now)) asked += 1;
      } catch (error) {
        failed += 1;
        onError?.(error);
      }
    }
    if (rows.length < pageSize) break;
    after = rows.at(-1)!.id;
  }
  return { asked, failed, complete: !stopped && failed === 0 };
}
