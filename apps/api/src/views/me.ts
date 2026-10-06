import { CAPABILITIES, type MeView } from '@handy-os/contracts';
import { schema, type BusinessScope } from '@handy-os/db';
import { can, type Principal } from '@handy-os/identity';
import { and, eq } from 'drizzle-orm';

const { businesses, parties } = schema;

/** Who is asking, by name, and what they may do here: every capability, as `can` answers it. */
export async function me(scope: BusinessScope, principal: Principal): Promise<MeView | null> {
  const [row] = await scope.tx
    .select({ displayName: parties.displayName, businessName: businesses.tradingName })
    .from(parties)
    .innerJoin(businesses, eq(businesses.id, parties.businessId))
    .where(and(eq(parties.businessId, scope.businessId), eq(parties.id, principal.partyId)));
  if (!row) return null;
  return {
    businessId: principal.businessId,
    businessName: row.businessName,
    partyId: principal.partyId,
    displayName: row.displayName,
    roles: [...principal.roles],
    capabilities: CAPABILITIES.filter((capability) => can(principal, capability)),
  };
}
