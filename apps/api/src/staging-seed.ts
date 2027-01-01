import { appendEvent, schema, withBusiness, type Database } from '@handy-os/db';
import { ensureBusiness, openDatabase } from '@handy-os/db/production';
import {
  JOB_CATEGORIES,
  loadProductionConfig,
  reportAndExit,
  systemActor,
  type ProductionConfig,
  type Role,
} from '@handy-os/contracts';
import { addIdentifier, assignRole, findPartyByAddress, linkLogin, parseAddress } from '@handy-os/identity';
import {
  readHandycamStored,
  setContractorProfile,
  setHandycamEnabled,
  vetHandyman,
} from '@handy-os/orchestration';
import { loadEmergencyRate, setQuotingSetting } from '@handy-os/quoting';
import { addDays, setOnCallNight, setStandingDay, ukDay } from '@handy-os/scheduling';
import { and, eq } from 'drizzle-orm';

/**
 * The demo handyman does every kind of job Handy does, so a drafted quote in any category finds him
 * (the local messaging bench, 23 Oct 2026: a door-planing quote stopped at nobody to offer). The
 * matcher reads a quote line's category with `_minor` stripped as the skill it needs
 * (`jobNeeds` in @handy-os/scheduling). The first seed's `mounting` and `general_repairs` stay.
 */
export const DEMO_SKILLS: readonly string[] = [
  ...new Set([
    ...JOB_CATEGORIES.map((category) => category.replace(/_minor$/, '')),
    'mounting',
    'general_repairs',
  ]),
];

/** The skills the first seed gave him, which matched 5 of the 24 categories. */
const FIRST_SEED_SKILLS = [
  'carpentry',
  'flat_pack',
  'general_fixing',
  'general_repairs',
  'mounting',
  'plumbing',
  'tv_mounting',
];

/** Staging's emergency attendance rate, invented like the rest of its data: £84 an hour, £120 at least. */
export const DEMO_EMERGENCY_RATE = { version: 1, hourlyPence: 8400, minimumChargePence: 12_000 } as const;

/** How many nights ahead the demo handyman is marked on call; each seed run marks the nights now in reach. */
export const DEMO_ON_CALL_NIGHTS = 30;

/** His insurance runs a year from the seed, so a job any time that year finds him insured. */
const DEMO_INSURED_DAYS = 365;

const demos: readonly [string, Role][] = [
  ['00000000-0000-4000-8000-000000000001', 'owner'],
  ['00000000-0000-4000-8000-000000000002', 'operator'],
  ['00000000-0000-4000-8000-000000000003', 'contractor'],
  ['00000000-0000-4000-8000-000000000004', 'customer'],
];

/**
 * The demo handyman's phone, from `STAGING_TEST_HANDYMAN_PHONE`, so masked messaging can be tried
 * from a consenting tester's handset. Absent, no phone is added or removed. A number that is not
 * one of `STAGING_ALLOWED_PHONES` is refused before anything is written.
 */
function testHandymanPhone(config: ProductionConfig, env: Record<string, string | undefined>) {
  const given = env.STAGING_TEST_HANDYMAN_PHONE?.trim();
  if (!given) return null;
  const address = parseAddress(given);
  if (address?.kind !== 'phone_e164' || !config.stagingAllowlist?.phones.includes(address.value))
    throw new Error('STAGING_TEST_HANDYMAN_PHONE must be one of STAGING_ALLOWED_PHONES');
  return address;
}

/** Invented demo parties, repeatable through the event, role and login paths. */
export async function seedStaging(
  db: Database,
  config: ProductionConfig,
  subjects: Record<string, string | undefined>,
  now: Date = new Date(),
): Promise<void> {
  if (!config.staging) throw new Error('demo seed requires validated staging configuration');
  const handymanPhone = testHandymanPhone(config, subjects);
  await ensureBusiness(db, {
    id: config.businessId,
    slug: config.businessSlug,
    tradingName: config.businessTradingName,
    isTest: config.staging ?? false,
  });
  await withBusiness(db, { businessId: config.businessId }, async (scope) => {
    const by = systemActor('staging-seed');
    for (const [id, role] of demos) {
      const [existing] = await scope.tx
        .select()
        .from(schema.parties)
        .where(and(eq(schema.parties.businessId, scope.businessId), eq(schema.parties.id, id)));
      if (!existing) {
        await scope.tx.insert(schema.parties).values({
          id,
          businessId: scope.businessId,
          kind: 'person',
          displayName: `Demo ${role}`,
          createdFrom: 'seed',
        });
        await appendEvent(scope, {
          type: 'party.created',
          actor: by,
          subjectId: id,
          payload: { kind: 'person', createdFrom: 'seed' },
          idempotencyKey: `staging-party:${id}`,
          partyId: id,
        });
      }
      await assignRole(scope, { partyId: id, role, by });
      const subject = subjects[`STAGING_CLERK_${role.toUpperCase()}_SUBJECT`];
      if (subject && role !== 'customer')
        await linkLogin(scope, { partyId: id, provider: 'clerk', subject, by });
      if (role === 'contractor' && handymanPhone) {
        const holder = await findPartyByAddress(scope, handymanPhone);
        if (holder && holder.partyId !== id)
          throw new Error("STAGING_TEST_HANDYMAN_PHONE is already another party's number");
        if (!holder) await addIdentifier(scope, { partyId: id, address: handymanPhone, source: 'staff', by });
      }
      if (role === 'contractor') {
        const [profile] = await scope.tx
          .select()
          .from(schema.contractorProfiles)
          .where(
            and(
              eq(schema.contractorProfiles.businessId, scope.businessId),
              eq(schema.contractorProfiles.partyId, id),
            ),
          );
        // A profile still as the first seed left it gains every category; one edited since is left alone.
        const firstSeed =
          profile?.skills.length === FIRST_SEED_SKILLS.length &&
          FIRST_SEED_SKILLS.every((skill) => profile.skills.includes(skill));
        if (!profile || firstSeed)
          await setContractorProfile(scope, {
            partyId: id,
            skills: DEMO_SKILLS,
            accreditations: profile?.accreditations ?? [],
            base: profile
              ? profile.baseLatitude !== null && profile.baseLongitude !== null
                ? { latitude: profile.baseLatitude, longitude: profile.baseLongitude }
                : null
              : { latitude: 52.9548, longitude: -1.1581 },
            radiusMiles: profile?.radiusMiles ?? 30,
            rating: profile?.rating ?? null,
            by,
          });
        const days = await scope.tx
          .select({ dayOfWeek: schema.availabilityPatterns.dayOfWeek })
          .from(schema.availabilityPatterns)
          .where(
            and(
              eq(schema.availabilityPatterns.businessId, scope.businessId),
              eq(schema.availabilityPatterns.partyId, id),
            ),
          );
        // A normal trade day: his hours are a morning and an afternoon, so it sells either, or a full day.
        for (const dayOfWeek of [1, 2, 3, 4, 5]) {
          if (days.some((day) => day.dayOfWeek === dayOfWeek)) continue;
          await setStandingDay(scope, {
            partyId: id,
            dayOfWeek,
            startTime: '08:00',
            endTime: '17:00',
            isActive: true,
            by,
          });
        }
        // Handy's prices go to a customer only for a handyman Ben has vetted. Only one with neither an
        // approval nor an insurance date is vetted here; what Ben has set stays.
        const [vetted] = await scope.tx
          .select({
            approvedAt: schema.contractorProfiles.approvedAt,
            insuredUntil: schema.contractorProfiles.insuredUntil,
          })
          .from(schema.contractorProfiles)
          .where(
            and(
              eq(schema.contractorProfiles.businessId, scope.businessId),
              eq(schema.contractorProfiles.partyId, id),
            ),
          );
        if (vetted && !vetted.approvedAt && !vetted.insuredUntil)
          await vetHandyman(
            scope,
            {
              partyId: id,
              approved: true,
              insuredUntil: addDays(ukDay(now), DEMO_INSURED_DAYS),
              by,
            },
            now,
          );
        for (let ahead = 0; ahead < DEMO_ON_CALL_NIGHTS; ahead++)
          await setOnCallNight(scope, { partyId: id, night: addDays(ukDay(now), ahead), by }, now);
      }
    }
    // A night make-safe visit is priced at the business's emergency rate, so one must be set; a rate
    // the business has already set stays.
    if (!(await loadEmergencyRate(scope)))
      await setQuotingSetting(scope, 'quoting.emergency_rate', DEMO_EMERGENCY_RATE, by, 'staging demo rate');
    // HandyCam's button is on in staging so the captain can try it; a later off stays off.
    if ((await readHandycamStored(scope)) === undefined) await setHandycamEnabled(scope, true, by);
  });
}

export async function runStagingSeed(): Promise<void> {
  const config = loadProductionConfig(process.env);
  if (!config.staging) throw new Error('demo seed requires staging');
  const handle = openDatabase(config.databaseUrl);
  try {
    await seedStaging(handle.db, config, process.env);
  } finally {
    await handle.close();
  }
}

if (process.argv[1]?.endsWith('staging-seed.js')) runStagingSeed().catch(reportAndExit);
