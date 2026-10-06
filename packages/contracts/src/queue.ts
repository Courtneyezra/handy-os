import { z } from 'zod';
import { ESCALATION_REASONS } from './vocabulary';

/**
 * The work the queue can carry: closed, like the event vocabulary.
 *
 * A queue job is something to do later or apart from the request that asked for it: a clock running
 * out, a message to hand to a channel. It is enqueued in the same transaction as the state change
 * that caused it (`enqueueJob` in @handy-os/db), and only apps/worker runs it. It is delivered at
 * least once, so every handler is safe to run twice.
 *
 * A payload carries ids and state, never contact details or words a person wrote: the handler reads
 * the rows the ids point at, inside the business the job belongs to.
 */
export interface QueueJobDefinition {
  readonly payload: z.ZodType;
}

const id = z.uuid();

export const QUEUE_REGISTRY = {
  /** Tell the handyman a job has been offered to him. */
  'offer.notify': { payload: z.strictObject({ offerId: id }) },
  /** The offer's clock has run out: if he has not answered, it goes to the next handyman. */
  'offer.expire': { payload: z.strictObject({ offerId: id }) },
  /** Tell the operator a job has nobody to do it. */
  'escalation.notify': {
    payload: z.strictObject({ jobId: id, reason: z.enum(ESCALATION_REASONS) }),
  },
  /**
   * Tell the handyman a quote is ready for him, or that a job of his has changed. An offer uses
   * `offer.notify`. The handler reads the rows and sends through the outbound gate; the payload
   * is ids only, never a price or an address.
   */
  'handyman.notify': {
    payload: z.strictObject({
      jobId: id,
      contractorPartyId: id,
      kind: z.enum(['quote_to_approve', 'job_change']),
      subjectId: id,
    }),
  },
  /** A checkout's payment window has ended: if it is still open, it is closed. */
  'checkout.expire': { payload: z.strictObject({ checkoutId: id }) },
  /** A checkout was closed: its payment at the provider is withdrawn, so nobody can pay it. */
  'checkout.cancel_payment': { payload: z.strictObject({ checkoutId: id }) },
} as const satisfies Record<string, QueueJobDefinition>;

export type QueueJobType = keyof typeof QUEUE_REGISTRY;
export const QUEUE_JOB_TYPES = Object.keys(QUEUE_REGISTRY) as QueueJobType[];
export type QueueJobPayload<T extends QueueJobType> = z.infer<(typeof QUEUE_REGISTRY)[T]['payload']>;

export const isQueueJobType = (value: unknown): value is QueueJobType =>
  typeof value === 'string' && Object.hasOwn(QUEUE_REGISTRY, value);
