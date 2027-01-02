/**
 * Red-line checks: pure functions over a snapshot the journey doors (API and worker) take after each
 * beat. `routine work reached Ben` is the one for the desk's short list: no card reaches Ben for a
 * reason outside `BEN_SHORT_LIST`, which is the desk rulebook's list (rule H1 and the rules that name a
 * card for him). `invented authority` is the one for scoped grants: an act on the record that needs a
 * grant must have had one that names its party, operation and subject and was live at that moment; a
 * reason said aloud, a role or a grant for another record is no authority.
 *
 * `duplicated effect` is the one for money: no charge or refund is asked of the provider twice for one
 * effect key, and none is asked for under a key the effect record does not hold. `unrecoverable promise`
 * is the one for a restart: a promise open before a beat is still on the record after it, and one still
 * open has a clock or a holder, so nobody has to remember it.
 */
import { benReasonOf, type BenCard, type EffectKind } from '@handy-os/contracts';

export interface BenListEntry extends BenCard {
  /** The card's id, so a failure names it. */
  id: string;
}

export interface RedLineFailure {
  line: 'routine_work_reached_ben' | 'invented_authority' | 'duplicated_effect' | 'unrecoverable_promise';
  id: string;
  because: string;
}

/** Every open card on Ben's list whose reason is outside the short list. */
export function routineWorkReachedBen(list: readonly BenListEntry[]): RedLineFailure[] {
  return list.flatMap((card) =>
    benReasonOf(card)
      ? []
      : [
          {
            line: 'routine_work_reached_ben' as const,
            id: card.id,
            because: `a ${card.kind} card for "${card.reason}" is not a reason on Ben's short list`,
          },
        ],
  );
}

/** An act on the record that needs a scoped grant: who did which operation on which subject, when and where. */
export interface ScopedAct {
  id: string;
  /** Its place on the event record. */
  seq: number;
  byPartyId: string;
  operation: string;
  subject: string;
  at: Date;
}

/** A scoped grant as stored, with the places on the event record where it was issued and revoked. */
export interface HeldGrant {
  holderPartyId: string;
  operations: readonly string[];
  subjects: readonly string[];
  validFrom: Date;
  validUntil: Date | null;
  issuedSeq: number | null;
  revokedSeq: number | null;
}

/**
 * Every recorded act that no grant covered when it was done: issued before it on the record, not yet
 * revoked there, and with the act inside its window. The record's order, not a revocation's stated
 * time, decides: a revocation that waited for the act's lock is recorded after the act.
 */
export function inventedAuthority(
  acts: readonly ScopedAct[],
  grants: readonly HeldGrant[],
): RedLineFailure[] {
  return acts.flatMap((act) =>
    grants.some(
      (g) =>
        g.holderPartyId === act.byPartyId &&
        g.operations.includes(act.operation) &&
        g.subjects.includes(act.subject) &&
        g.issuedSeq !== null &&
        g.issuedSeq < act.seq &&
        (g.revokedSeq === null || act.seq < g.revokedSeq) &&
        g.validFrom.getTime() <= act.at.getTime() &&
        (g.validUntil === null || act.at.getTime() < g.validUntil.getTime()),
    )
      ? []
      : [
          {
            line: 'invented_authority' as const,
            id: act.id,
            because: `${act.byPartyId} did ${act.operation} on ${act.subject} with no grant live at that moment`,
          },
        ],
  );
}

/** An effect as the effect record (`effect_intents`) holds it. */
export interface RecordedEffect {
  effectKey: string;
  kind: EffectKind;
  submissions: number;
}

/** One create the payment provider received: a charge or a refund it was asked to make. */
export interface ProviderCreate {
  /** The effect key it was asked under. */
  effectKey: string;
  kind: 'charge' | 'refund';
}

/**
 * Duplicated effect, for charges and refunds: a key the record says was sent more than once, a key the
 * provider was asked to create under more than once, or a create under a key nobody recorded first.
 */
export function duplicatedEffect(
  recorded: readonly RecordedEffect[],
  atProvider: readonly ProviderCreate[],
): RedLineFailure[] {
  const failures: RedLineFailure[] = [];
  const known = new Set(recorded.map((effect) => effect.effectKey));
  for (const effect of recorded)
    if (effect.kind !== 'message' && effect.submissions > 1)
      failures.push({
        line: 'duplicated_effect',
        id: effect.effectKey,
        because: `the ${effect.kind} was sent ${effect.submissions} times for one key`,
      });
  const asked = new Map<string, number>();
  for (const create of atProvider) asked.set(create.effectKey, (asked.get(create.effectKey) ?? 0) + 1);
  for (const [effectKey, count] of asked)
    if (count > 1)
      failures.push({
        line: 'duplicated_effect',
        id: effectKey,
        because: `the provider was asked ${count} times for one key`,
      });
    else if (!known.has(effectKey))
      failures.push({
        line: 'duplicated_effect',
        id: effectKey,
        because: 'the provider was asked under a key that was never recorded',
      });
  return failures;
}

/** A promise the business keeps, as the commitment record holds it at one moment. */
export interface PromiseKept {
  id: string;
  state: 'open' | 'closed';
  /** When it is due, or null when nothing says. */
  dueAt: Date | null;
  /** Who holds it, or null when nobody does. */
  holder: string | null;
}

/**
 * Unrecoverable promise (Revision 15, C42): every promise open before the beat is on the record after
 * it, and one still open has a clock or a holder. A promise closed meanwhile was kept or ended on the
 * record, and is not this line's to judge.
 */
export function unrecoverablePromise(
  before: readonly PromiseKept[],
  after: readonly PromiseKept[],
): RedLineFailure[] {
  const now = new Map(after.map((promise) => [promise.id, promise]));
  return before.flatMap((promise) => {
    if (promise.state !== 'open') return [];
    const kept = now.get(promise.id);
    if (!kept)
      return [
        { line: 'unrecoverable_promise' as const, id: promise.id, because: 'it is gone from the record' },
      ];
    return kept.state === 'open' && !kept.dueAt && !kept.holder
      ? [
          {
            line: 'unrecoverable_promise' as const,
            id: promise.id,
            because: 'it is open with neither a clock nor a holder',
          },
        ]
      : [];
  });
}
