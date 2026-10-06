/**
 * The job queue's own table. It is plumbing, not state, so it lives in its own Postgres schema
 * (`queue`) apart from the domain tables in `public`: no event is recorded for a queue row, and the
 * guards that `handy_apply_guards()` puts on every domain table do not apply to it. What it carries
 * instead (migrations/0010):
 *
 *   - a business on every row, and row-level security that holds the application role to its own
 *     business, so a command can queue work only for the business it is acting for;
 *   - ids and state in the payload, never personal data (the vocabulary is in @handy-os/contracts).
 *
 * The worker reads it across businesses, as the role that owns the table: that is the one place a
 * query is not bound to a business, and each job it claims is then run inside `withBusiness`.
 */
import { sql } from 'drizzle-orm';
import { check, index, integer, jsonb, pgSchema, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
import { QUEUE_JOB_STATUSES } from '@handy-os/contracts';
import { businesses } from './schema';

export const QUEUE_SCHEMA = 'queue';
/** Exported so drizzle-kit creates the schema itself. */
export const queue = pgSchema(QUEUE_SCHEMA);

const at = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });
const statuses = QUEUE_JOB_STATUSES.map((v) => `'${v}'`).join(', ');

export const queueJobs = queue.table(
  'jobs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id),
    /** A type in the queue vocabulary (QUEUE_REGISTRY). */
    type: text('type').notNull(),
    payload: jsonb('payload').notNull(),
    /** What makes this piece of work this one and no other: queued twice, it is held once. */
    dedupeKey: text('dedupe_key').notNull(),
    status: text('status', { enum: QUEUE_JOB_STATUSES }).notNull().default('pending'),
    /** Not before this. A timer is a job whose time has not come. */
    runAt: at('run_at').notNull(),
    attempts: integer('attempts').notNull().default(0),
    maxAttempts: integer('max_attempts').notNull(),
    /** Held by a worker until then. A worker that dies lets go when the lease lapses. */
    lockedUntil: at('locked_until'),
    lastError: text('last_error'),
    createdAt: at('created_at').notNull().defaultNow(),
    finishedAt: at('finished_at'),
  },
  (t) => [
    unique('jobs_dedupe_key').on(t.businessId, t.dedupeKey),
    index('jobs_due_idx')
      .on(t.runAt)
      .where(sql`${t.status} = 'pending'`),
    check('jobs_status_check', sql`${t.status} in (${sql.raw(statuses)})`),
    check('jobs_attempts_check', sql`${t.attempts} >= 0 and ${t.maxAttempts} >= 1`),
  ],
);
