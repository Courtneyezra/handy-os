/**
 * Red-line checks: pure functions over a snapshot the journey doors (API and worker) take after each
 * beat. `routine work reached Ben` is the one for the desk's short list: no card reaches Ben for a
 * reason outside `BEN_SHORT_LIST`, which is the desk rulebook's list (rule H1 and the rules that name a
 * card for him).
 */
import { benReasonOf, type BenCard } from '@handy-os/contracts';

export interface BenListEntry extends BenCard {
  /** The card's id, so a failure names it. */
  id: string;
}

export interface RedLineFailure {
  line: 'routine_work_reached_ben';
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
