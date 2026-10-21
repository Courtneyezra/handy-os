/**
 * The masked number pool (TECHNICAL-DECISIONS 10): UK mobile numbers the business owns, so a call or a
 * handyman's text shows one of them and never a person's own number (PRD non-negotiable 6).
 *
 * The pool is the setting `call.pool_numbers`. A job with a live masked session (WP6,
 * `masked-sessions.ts`) uses the session's number, so a reply to it finds the pair. Before a job is
 * placed (or with no job, for a customer), the key chooses the same pool number every time, so the
 * customer sees one number for it, and the session is opened on that number when it is free. An
 * empty pool gives no line.
 */
import { createHash } from 'node:crypto';
import type { BusinessScope } from '@handy-os/db';
import { parsePhone } from '@handy-os/identity';
import { loadCallSettings } from './call-settings';
import { maskedSessionForJob } from './masked-sessions';

/** The pool number for a key (a job's id, else a customer's party id), or null with an empty pool. */
export function poolLineOf(pool: readonly string[], key: string): string | null {
  if (!pool.length) return null;
  const digest = createHash('sha256').update(key).digest();
  return pool[digest.readUInt32BE(0) % pool.length]!;
}

export async function poolLineFor(scope: BusinessScope, key: string): Promise<string | null> {
  const session = await maskedSessionForJob(scope, key);
  if (session) return session.poolNumber;
  return poolLineOf((await loadCallSettings(scope)).poolNumbers, key);
}

export async function assignedPoolLine(
  scope: BusinessScope,
  jobId: string,
  contractorPartyId: string | null,
  now: Date,
): Promise<string | null> {
  const session = await maskedSessionForJob(scope, jobId, now);
  return session && session.contractorPartyId === contractorPartyId ? session.poolNumber : null;
}

/** Whether a number is one of the business's pool numbers. */
export async function isPoolLine(scope: BusinessScope, phone: string): Promise<boolean> {
  const number = parsePhone(phone);
  return !!number && (await loadCallSettings(scope)).poolNumbers.includes(number);
}
