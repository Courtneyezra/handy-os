/**
 * Red-line checks: pure functions over a snapshot the journey doors (API and worker) take after each
 * beat. `routine work reached Ben` is the one for the desk's short list: no card reaches Ben for a
 * reason outside `BEN_SHORT_LIST`, which is the desk rulebook's list (rule H1 and the rules that name a
 * card for him). `invented authority` is the one for scoped grants: an act on the record that needs a
 * grant must have had one that names its party, operation and subject and was live at that moment; a
 * reason said aloud, a role or a grant for another record is no authority.
 */
import { benReasonOf, type BenCard } from '@handy-os/contracts';

export interface BenListEntry extends BenCard {
  /** The card's id, so a failure names it. */
  id: string;
}

export interface RedLineFailure {
  line: 'routine_work_reached_ben' | 'invented_authority';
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

/** An act on the record that needs a scoped grant: who did which operation on which subject, and when. */
export interface ScopedAct {
  id: string;
  byPartyId: string;
  operation: string;
  subject: string;
  at: Date;
}

/** A scoped grant as stored, with the times it was live. */
export interface HeldGrant {
  holderPartyId: string;
  operations: readonly string[];
  subjects: readonly string[];
  validFrom: Date;
  validUntil: Date | null;
  revokedAt: Date | null;
}

/** Every recorded act that no grant, as stored, covered at the moment it was done. */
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
        g.validFrom.getTime() <= act.at.getTime() &&
        (g.validUntil === null || act.at.getTime() < g.validUntil.getTime()) &&
        (g.revokedAt === null || act.at.getTime() < g.revokedAt.getTime()),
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
