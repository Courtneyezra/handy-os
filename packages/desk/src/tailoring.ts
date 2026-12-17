/**
 * Placing a customer in the tailored or the standard version, once (HAO-1096, Part 1). The split is
 * `desk.tailoring`: the share of new customers who see the standard version, and the moment from which
 * a customer counts. A customer is placed when their first conversation opens, by a stable hash of
 * their party id, and every later conversation of theirs keeps that placement even after the share
 * moves. Nobody is placed while the test is off, or if they wrote before it counts from: they
 * stay tailored and are not counted.
 */
import {
  DEFAULT_TAILORING,
  TAILORING_SETTING,
  TailoringSetting,
  type Actor,
  type CasePlacement,
  type TailoringVersion,
} from '@handy-os/contracts';
import { schema, writeSetting, type BusinessScope } from '@handy-os/db';
import { assignWeightedVariant } from '@handy-os/domain';
import { and, eq, sql } from 'drizzle-orm';

const { caseFiles, settings } = schema;

export const TAILORING_TEST = 'desk.tailoring';

export async function readTailoring(scope: BusinessScope): Promise<TailoringSetting> {
  const [row] = await scope.tx
    .select({ value: settings.value })
    .from(settings)
    .where(and(eq(settings.businessId, scope.businessId), eq(settings.key, TAILORING_SETTING)));
  const read = TailoringSetting.safeParse(row?.value);
  return read.success ? read.data : DEFAULT_TAILORING;
}

/** Switch the test on or off and set the share. The moment it counts from is kept once set: the saved row's, else the default's. */
export async function setTailoring(
  scope: BusinessScope,
  input: { enabled: boolean; percent: number; by: Actor; reason?: string | null; at?: Date },
): Promise<{ changed: boolean }> {
  const before = await readTailoring(scope);
  const at = input.at ?? new Date();
  const next = TailoringSetting.parse({
    enabled: input.enabled,
    standardPercent: input.percent,
    since: before.since ?? (input.enabled ? at.toISOString() : null),
  });
  const { changed } = await writeSetting(scope, {
    key: TAILORING_SETTING,
    value: next,
    by: input.by,
    reason: input.reason,
    at,
  });
  return { changed };
}

/** The version a party's id falls in at this share: the same answer for the same party and share, on any process. */
export const versionOf = (partyId: string, standardPercent: number): TailoringVersion =>
  assignWeightedVariant(partyId, TAILORING_TEST, ['tailored', 'standard'] as const, {
    standard: standardPercent,
    tailored: 100 - standardPercent,
  });

/**
 * How a conversation that opens now is placed. A party with an earlier conversation keeps its
 * placement, or none where that one came before the test began; a new party is placed by the hash.
 */
export async function placementFor(
  scope: BusinessScope,
  input: { partyId: string; openedAt: Date },
): Promise<CasePlacement | undefined> {
  const setting = await readTailoring(scope);
  // Nobody has been placed before the first switch-on, so there is nothing earlier to read.
  if (!setting.since) return undefined;
  const earlier = await scope.tx
    .select({ version: sql<string | null>`${caseFiles.record} -> 'tailoring' ->> 'version'` })
    .from(caseFiles)
    .where(
      and(
        eq(caseFiles.businessId, scope.businessId),
        eq(caseFiles.partyId, input.partyId),
        // A landlord's account conversation is no piece of work: it neither places nor excludes.
        sql`${caseFiles.record} -> 'landlordAccount' is null`,
      ),
    );
  const kept = earlier.find((row) => row.version === 'tailored' || row.version === 'standard');
  if (kept) return { version: kept.version as TailoringVersion, at: input.openedAt.toISOString() };
  if (earlier.length) return undefined;
  if (!setting.enabled || !setting.since || input.openedAt.getTime() < Date.parse(setting.since))
    return undefined;
  return { version: versionOf(input.partyId, setting.standardPercent), at: input.openedAt.toISOString() };
}
