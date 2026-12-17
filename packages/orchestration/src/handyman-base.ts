import { schema, type BusinessScope } from '@handy-os/db';
import { and, eq } from 'drizzle-orm';
import type { TravelPlace } from './travel';

const { contractorProfiles } = schema;

/** The place id of a handyman's base in a drive table. */
export const BASE = '__base';

/** Where a handyman starts and ends his day, or null when no base is kept. */
export async function handymanBase(scope: BusinessScope, partyId: string): Promise<TravelPlace | null> {
  const [row] = await scope.tx
    .select({ latitude: contractorProfiles.baseLatitude, longitude: contractorProfiles.baseLongitude })
    .from(contractorProfiles)
    .where(and(eq(contractorProfiles.businessId, scope.businessId), eq(contractorProfiles.partyId, partyId)));
  if (row?.latitude == null || row.longitude == null) return null;
  return { id: BASE, latitude: row.latitude, longitude: row.longitude };
}
