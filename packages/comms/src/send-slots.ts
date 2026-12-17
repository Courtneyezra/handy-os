import type { SendResult } from './gate';

/**
 * Retrying a send that failed, through the one gate, without ever sending it twice.
 *
 * The gate keeps one outcome per idempotency key: a key that failed answers "failed" however often
 * it is asked again. A send worth retrying therefore takes a fresh key for each try, a numbered
 * slot of its base key. Slot 0 is the base key itself, so the first try is the send the caller always
 * made. The next slot is taken from the record, never from a queue attempt: every earlier slot is
 * asked again (the gate answers a used key from its record without sending) before a fresh one is
 * tried, and two workers that reach the same fresh slot share its key, so the gate sends it once.
 */

/** The key of one try. Slot 0 is the base key, unchanged. */
export const slotKey = (key: string, slot: number): string => (slot === 0 ? key : `${key}:retry${slot}`);

/** Every key a send can have taken, for reading whether it went. */
export const slotKeys = (key: string, slots: number): string[] =>
  Array.from({ length: slots }, (_, slot) => slotKey(key, slot));

/**
 * What a send's outcome means for trying it again:
 * - `sent`: it went.
 * - `refused`: the gate decided not to send it, for a reason another try does not change.
 * - `in_flight`: a provider has it and has not said; another key now could send it twice.
 * - `failed`: it did not go, and another try may.
 */
export function sendDisposition(result: SendResult): 'sent' | 'refused' | 'in_flight' | 'failed' {
  switch (result.outcome) {
    case 'sent':
      return 'sent';
    case 'pending':
    case 'unknown':
      return 'in_flight';
    case 'failed':
      return 'failed';
    case 'refused':
      // New customer input overtook the words; a later try is prepared after it.
      return result.reason === 'superseded' ? 'failed' : 'refused';
  }
}

/**
 * Try a send slot by slot. `run` makes the try for one slot, keying every message it sends with
 * `slotKey(base, slot)` (or a suffix of it). Earlier slots answer from the record; at most one
 * fresh try is made, so a queue's backoff spaces the retries.
 *
 * - `sent` / `refused`: settled; nothing more to do.
 * - `retry`: not sent yet; try again later.
 * - `exhausted`: every slot has been tried and failed.
 *
 * `pastRefusals` is for a send a person asks for again: what barred an earlier try may be gone, so
 * a refusal on the record leaves that slot behind as a failure does.
 *
 * `everyTry` says `slots` holds a key for every try the send is given, as a queued send's does for
 * each try of its job. A fresh try that fails on the last slot then answers `exhausted`, as the next
 * try would. Without it, `slots` may be only the keys usable now (a first try made at once, with its
 * retries queued), and that failure answers `retry`.
 */
export async function sendInSlots(
  slots: number,
  run: (slot: number) => Promise<SendResult>,
  { pastRefusals = false, everyTry = false } = {},
): Promise<'sent' | 'refused' | 'retry' | 'exhausted'> {
  for (let slot = 0; slot < slots; slot++) {
    const result = await run(slot);
    const disposition = sendDisposition(result);
    if (pastRefusals && disposition === 'refused' && 'duplicate' in result && result.duplicate) continue;
    if (disposition === 'sent' || disposition === 'refused') return disposition;
    if (disposition === 'in_flight') return 'retry';
    // A fresh try that failed: leave the next slot for the next attempt.
    if (!('duplicate' in result && result.duplicate))
      return everyTry && slot === slots - 1 ? 'exhausted' : 'retry';
  }
  return 'exhausted';
}
