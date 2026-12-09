/**
 * A tenant's link, sent when their landlord paid for a repair and chose that the tenant picks the
 * day. The page offers weekday daytimes and shows no price: the landlord already paid it.
 *
 * Imports only from ./vocabulary and zod. No sign-in: the link's token is the credential.
 */
import { z } from 'zod';
import { DIARY_SLOTS } from './vocabulary';

/** How long a tenant has to pick before the day we named stands. */
export const TENANT_PICK_DAYS = 3;

/** Where the tenant page reads and books: this plus the token. */
export const TENANT_PICK_API_PATH = '/public/v1/tenant-pick';

/** The characters of a tenant link's token, as a quote link's. */
const TENANT_PICK_TOKEN = /^[A-Za-z0-9_-]{38}$/;

/** The page of the app a tenant's link opens. */
export const tenantPickPath = (token: string): string => `/pick-a-day/${token}`;

/** The token in a tenant link's path, or null when the path is not one. */
export function tenantPickTokenOf(pathname: string): string | null {
  const match = /^\/pick-a-day\/([A-Za-z0-9_-]+)\/?$/.exec(pathname);
  return match && TENANT_PICK_TOKEN.test(match[1]!) ? match[1]! : null;
}

/** A tenant picks the morning, the afternoon or the whole of a weekday, as the visit needs. */
export const TenantPickChoice = z.strictObject({
  day: z.iso.date(),
  slot: z.enum(DIARY_SLOTS),
});
export type TenantPickChoice = z.infer<typeof TenantPickChoice>;

/**
 * What the tenant's page shows. No price, no payment and no name of the landlord: `open` offers days,
 * `booked` says the day that stands, `closed` that the days to pick have passed or the repair is
 * already done.
 */
export const TenantPickView = z.object({
  state: z.enum(['open', 'booked', 'closed']),
  /** The job as the tenant knows it. */
  jobTitle: z.string(),
  business: z.string(),
  /** The day that stands: the one we named, or the one the tenant picked. */
  booked: z
    .object({ day: z.iso.date(), slot: z.enum(DIARY_SLOTS), handymanFirstName: z.string().nullable() })
    .nullable(),
  /** Until when the tenant may pick, while they may. */
  pickBy: z.iso.datetime().nullable(),
  dates: z.array(z.object({ day: z.iso.date(), slots: z.array(z.enum(DIARY_SLOTS)).min(1) })),
});
export type TenantPickView = z.infer<typeof TenantPickView>;

/** What a tenant reads with their link: the day already named stands unless they pick another. */
export const TENANT_PICK_WORDS =
  "Hi {{1}}, your landlord has booked and paid for the repair at your home. We've pencilled in {{2}}. Pick the day that suits you best by {{3}}, or it stays as it is: {{4}}";
