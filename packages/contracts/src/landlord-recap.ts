import { z } from 'zod';

/** A home's recorded activity for a single recap period. A negative net means refunds exceeded payments. */
export const HomeRecapSnapshot = z.object({
  propertyId: z.uuid(),
  repairs: z.number().int().nonnegative(),
  sorted: z.number().int().nonnegative(),
  visits: z.number().int().nonnegative(),
  spentPence: z.number().int(),
});
export type HomeRecapSnapshot = z.infer<typeof HomeRecapSnapshot>;

/** The public story carries addresses only while the landlord still holds the homes. */
export const LandlordRecapView = z.object({
  business: z.string(),
  from: z.iso.datetime(),
  until: z.iso.datetime(),
  homes: z.array(HomeRecapSnapshot.extend({ address: z.string() })),
});
export type LandlordRecapView = z.infer<typeof LandlordRecapView>;

export const LANDLORD_RECAP_API_PATH = '/public/v1/landlord-recap';
export const landlordRecapPath = (token: string) => `/landlord-recap/${token}`;
export function landlordRecapTokenOf(pathname: string): string | null {
  const match = /^\/landlord-recap\/([A-Za-z0-9_-]{44})\/?$/.exec(pathname);
  return match?.[1] ?? null;
}
