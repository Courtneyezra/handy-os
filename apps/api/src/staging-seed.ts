import { appendEvent, schema, withBusiness, type Database } from '@handy-os/db';
import { ensureBusiness, openDatabase } from '@handy-os/db/production';
import {
  loadProductionConfig,
  reportAndExit,
  systemActor,
  type ProductionConfig,
  type Role,
} from '@handy-os/contracts';
import { assignRole, linkLogin } from '@handy-os/identity';
import { and, eq } from 'drizzle-orm';

const demos: readonly [string, Role][] = [
  ['00000000-0000-4000-8000-000000000001', 'owner'],
  ['00000000-0000-4000-8000-000000000002', 'operator'],
  ['00000000-0000-4000-8000-000000000003', 'contractor'],
  ['00000000-0000-4000-8000-000000000004', 'customer'],
];

/** Invented demo parties, repeatable through the event, role and login paths. */
export async function seedStaging(
  db: Database,
  config: ProductionConfig,
  subjects: Record<string, string | undefined>,
): Promise<void> {
  if (!config.staging) throw new Error('demo seed requires validated staging configuration');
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
