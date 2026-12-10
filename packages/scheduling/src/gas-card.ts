/**
 * A handyman's current Gas Safe card: the one Ben checked last. It is the only source of his
 * gas_safe accreditation; the same word on his profile counts for nothing.
 */
import { GAS_SAFE_ACCREDITATION, type GasWorkKind } from '@handy-os/contracts';
import { schema, type BusinessScope } from '@handy-os/db';
import { gasKindsOn, type GasCardCover } from '@handy-os/domain';
import { and, eq, isNotNull } from 'drizzle-orm';
import { normaliseSkill } from './job-needs';

const { gasCards } = schema;

export interface CheckedGasCard extends GasCardCover {
  cardId: string;
  partyId: string;
  status: 'checked' | 'lapsed';
}

/** Each handyman's current card, whether it still covers anything or not. */
export async function currentGasCards(scope: BusinessScope): Promise<Map<string, CheckedGasCard>> {
  const rows = await scope.tx
    .select()
    .from(gasCards)
    .where(and(eq(gasCards.businessId, scope.businessId), isNotNull(gasCards.checkedAt)))
    .orderBy(gasCards.checkedAt);
  const current = new Map<string, CheckedGasCard>();
  for (const row of rows) {
    if ((row.status !== 'checked' && row.status !== 'lapsed') || !row.registrationEndsOn) continue;
    current.set(row.partyId, {
      cardId: row.id,
      partyId: row.partyId,
      status: row.status,
      registrationEndsOn: row.registrationEndsOn,
      kindEnds: row.kindEnds,
    });
  }
  return current;
}

/** The gas work his card gives him on the day. */
export const gasWorkOn = (card: CheckedGasCard | undefined, day: string): GasWorkKind[] =>
  card?.status === 'checked' ? (gasKindsOn(card, day) as GasWorkKind[]) : [];

/** His accreditations as matching reads them: gas_safe is there exactly while a checked card gives work. */
export function accreditationsOf(held: readonly string[], gasKinds: readonly GasWorkKind[]): string[] {
  const others = held.filter((one) => normaliseSkill(one) !== GAS_SAFE_ACCREDITATION);
  return gasKinds.length ? [...others, GAS_SAFE_ACCREDITATION] : others;
}
