import { appendEvent, schema, withBusiness, type Database } from '@handy-os/db';
import { ensureBusiness, openDatabase } from '@handy-os/db/production';
import {
  loadProductionConfig,
  reportAndExit,
  systemActor,
  type ProductionConfig,
  type Role,
} from '@handy-os/contracts';
import { addIdentifier, assignRole, findPartyByAddress, linkLogin, parseAddress } from '@handy-os/identity';
import { setContractorProfile } from '@handy-os/orchestration';
import { setStandingDay } from '@handy-os/scheduling';
import { and, eq } from 'drizzle-orm';

const demos: readonly [string, Role][] = [
  ['00000000-0000-4000-8000-000000000001', 'owner'],
  ['00000000-0000-4000-8000-000000000002', 'operator'],
  ['00000000-0000-4000-8000-000000000003', 'contractor'],
  ['00000000-0000-4000-8000-000000000004', 'customer'],
];

/**
 * The demo handyman's phone, from `STAGING_TEST_HANDYMAN_PHONE`, so masked messaging can be tried
 * from a consenting tester's handset. Absent, the demo handyman has no phone. A number that is not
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
          throw new Error('STAGING_TEST_HANDYMAN_PHONE is already another party\'s number');
        if (!holder) await addIdentifier(scope, { partyId: id, address: handymanPhone, source: 'staff', by });
      }
      if (role === 'contractor') {
        const [profile] = await scope.tx
          .select({ id: schema.contractorProfiles.id })
          .from(schema.contractorProfiles)
          .where(
            and(
              eq(schema.contractorProfiles.businessId, scope.businessId),
              eq(schema.contractorProfiles.partyId, id),
            ),
          );
        if (!profile)
          await setContractorProfile(scope, {
            partyId: id,
            // Matcher's quote fallback strips `_minor`; these are its exact skill names.
            skills: [
              'plumbing',
              'carpentry',
              'mounting',
              'tv_mounting',
              'general_repairs',
              'general_fixing',
              'flat_pack',
            ],
            base: { latitude: 52.9548, longitude: -1.1581 },
            radiusMiles: 30,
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
        for (const dayOfWeek of [1, 2, 3, 4, 5]) {
          if (days.some((day) => day.dayOfWeek === dayOfWeek)) continue;
          await setStandingDay(scope, {
            partyId: id,
            dayOfWeek,
            startTime: '09:00',
            endTime: '17:00',
            isActive: true,
            by,
          });
        }
      }
    }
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
