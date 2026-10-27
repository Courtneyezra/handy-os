/**
 * What a handyman does and where: the profile the matcher reads for skills and area. When he works
 * is his diary, which belongs to @handy-os/scheduling.
 */
import { randomUUID } from 'node:crypto';
import { isUuid, type Actor } from '@handy-os/contracts';
import { appendEvent, schema, type BusinessScope } from '@handy-os/db';
import { MAX_RATING, MIN_RATING } from '@handy-os/domain';
import { and, eq } from 'drizzle-orm';
import type { LatLng } from './distance';

const { contractorProfiles } = schema;

/** A skill or accreditation as it is compared: trimmed and in lower case. */
export const normaliseSkill = (skill: string): string => skill.trim().toLowerCase();
const normalised = (values: readonly string[]): string[] =>
  [...new Set(values.map(normaliseSkill).filter(Boolean))].sort();

export interface ContractorProfile {
  partyId: string;
  skills: readonly string[];
  accreditations?: readonly string[];
  /** Where he sets out from. Without it he is matched on skills alone, whatever the distance. */
  base?: LatLng | null;
  /** The postcode Ben gave for his base, kept for Ben to read. Null clears it; absent keeps what is held. */
  basePostcode?: string | null;
  /** How far from his base he takes work, in miles. */
  radiusMiles: number;
  /** The business's rating of his work, 1 to 5; null or absent while nobody has rated him. */
  rating?: number | null;
  /**
   * His quote skin: the photo (an http or https address) and the short introduction the customer's
   * quote page shows for him. Null clears one; absent keeps what is held, so a caller setting his
   * skills never wipes them.
   */
  photoUrl?: string | null;
  intro?: string | null;
  by: Actor;
}

/** The longest introduction a quote page shows. */
export const MAX_INTRO_LENGTH = 400;

/** Set a handyman's matching profile, preserving omitted quote-skin fields. */
export async function setContractorProfile(
  scope: BusinessScope,
  input: ContractorProfile,
  now: Date = new Date(),
): Promise<{ profileId: string }> {
  if (!isUuid(input.partyId)) throw new TypeError('a profile belongs to a party: partyId must be a uuid');
  if (!(Number.isFinite(input.radiusMiles) && input.radiusMiles > 0))
    throw new TypeError('radiusMiles must be more than zero');
  const rating = input.rating ?? null;
  if (rating !== null && !(Number.isFinite(rating) && rating >= MIN_RATING && rating <= MAX_RATING))
    throw new TypeError(`a rating is from ${MIN_RATING} to ${MAX_RATING}`);
  const base = input.base ?? null;
  if (base && !(Math.abs(base.latitude) <= 90 && Math.abs(base.longitude) <= 180))
    throw new TypeError('a base is a latitude from -90 to 90 and a longitude from -180 to 180');
  if (input.photoUrl != null && !/^https?:\/\/\S+$/.test(input.photoUrl))
    throw new TypeError('a photo is an http or https address');
  const intro = input.intro === undefined ? undefined : input.intro?.trim() || null;
  if (intro && intro.length > MAX_INTRO_LENGTH)
    throw new TypeError(`an introduction is at most ${MAX_INTRO_LENGTH} characters`);

  const profile = {
    skills: normalised(input.skills),
    accreditations: normalised(input.accreditations ?? []),
    baseLatitude: base?.latitude ?? null,
    baseLongitude: base?.longitude ?? null,
    radiusMiles: input.radiusMiles,
    rating,
    ...(input.basePostcode !== undefined ? { basePostcode: input.basePostcode?.trim() || null } : {}),
    ...(input.photoUrl !== undefined ? { photoUrl: input.photoUrl } : {}),
    ...(intro !== undefined ? { intro } : {}),
    updatedBy: input.by,
    updatedAt: now,
  };
  const [held] = await scope.tx
    .select({ id: contractorProfiles.id })
    .from(contractorProfiles)
    .where(
      and(eq(contractorProfiles.businessId, scope.businessId), eq(contractorProfiles.partyId, input.partyId)),
    );
  const profileId = held?.id ?? randomUUID();
  if (held) {
    await scope.tx
      .update(contractorProfiles)
      .set(profile)
      .where(and(eq(contractorProfiles.businessId, scope.businessId), eq(contractorProfiles.id, profileId)));
  } else {
    await scope.tx
      .insert(contractorProfiles)
      .values({ id: profileId, businessId: scope.businessId, partyId: input.partyId, ...profile });
  }
  await appendEvent(scope, {
    type: 'contractor.profile_set',
    actor: input.by,
    subjectId: profileId,
    payload: { partyId: input.partyId },
    idempotencyKey: `contractor.profile_set:${profileId}:${now.toISOString()}`,
    occurredAt: now,
    partyId: input.partyId,
  });
  return { profileId };
}
