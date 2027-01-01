import { appendEvent, schema, withBusiness, type Database } from '@handy-os/db';
import { ensureBusiness, openDatabase, type ProductionHandle } from '@handy-os/db/production';
import {
  JOB_CATEGORIES,
  loadProductionConfig,
  publicMessage,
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
  onStep: (step: string) => void = () => undefined,
): Promise<void> {
  if (!config.staging) throw new Error('demo seed requires validated staging configuration');
  const handymanPhone = testHandymanPhone(config, subjects);
  onStep('business');
  await ensureBusiness(db, {
    id: config.businessId,
    slug: config.businessSlug,
    tradingName: config.businessTradingName,
    isTest: config.staging ?? false,
  });
  await withBusiness(db, { businessId: config.businessId }, async (scope) => {
    const by = systemActor('staging-seed');
    for (const [id, role] of demos) {
      onStep(`${role} party`);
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
      onStep(`${role} role`);
      await assignRole(scope, { partyId: id, role, by });
      const subject = subjects[`STAGING_CLERK_${role.toUpperCase()}_SUBJECT`];
      if (subject && role !== 'customer') {
        onStep(`${role} login`);
        await linkLogin(scope, { partyId: id, provider: 'clerk', subject, by });
      }
      if (role === 'contractor' && handymanPhone) {
        onStep('handyman phone');
        const holder = await findPartyByAddress(scope, handymanPhone);
        if (holder && holder.partyId !== id)
          throw new Error("STAGING_TEST_HANDYMAN_PHONE is already another party's number");
        if (!holder) await addIdentifier(scope, { partyId: id, address: handymanPhone, source: 'staff', by });
      }
      if (role === 'contractor') {
        onStep('handyman profile');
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
        onStep('handyman weekdays');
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
        onStep('handyman vetting');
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
        onStep('on-call nights');
        for (let ahead = 0; ahead < DEMO_ON_CALL_NIGHTS; ahead++)
          await setOnCallNight(scope, { partyId: id, night: addDays(ukDay(now), ahead), by }, now);
      }
    }
    // A night make-safe visit is priced at the business's emergency rate, so one must be set; a rate
    // the business has already set stays.
    onStep('emergency rate');
    if (!(await loadEmergencyRate(scope)))
      await setQuotingSetting(scope, 'quoting.emergency_rate', DEMO_EMERGENCY_RATE, by, 'staging demo rate');
    // HandyCam's button is on in staging so the captain can try it; a later off stays off.
    if ((await readHandycamStored(scope)) === undefined) await setHandycamEnabled(scope, true, by);
  });
}

/**
 * How long the deployed seed waits for a database connection, and for any one lock, before it gives
 * up. Railway ends the whole pre-deploy (migrate, bootstrap, then this seed) at 300 s; a seed with
 * nothing in its way is done in seconds.
 */
export const SEED_WAIT_MS = 30_000;

/** The seed's sessions' `application_name`, by which its probe finds them waiting. */
const SEED_SESSION = 'handy-os:staging-seed';

/**
 * Who holds what the seed waits for. It reads state, not words: no query text, no address, no
 * user. `state` and `xact_start` read null for a session of another login unless this login may
 * read all statistics.
 */
const BLOCKERS = `
  select blocker.state, extract(epoch from now() - blocker.xact_start)::int as age_s, blocker.application_name
  from pg_stat_activity waiting
  cross join lateral unnest(pg_blocking_pids(waiting.pid)) as held(pid)
  join pg_stat_activity blocker on blocker.pid = held.pid
  where waiting.application_name = $1 and waiting.pid <> pg_backend_pid() and waiting.wait_event_type = 'Lock'`;

type Blocker = {
  state: string | null;
  age_s: number | null;
  application_name: string;
};

/**
 * Reads, every `everyMs`, who blocks the seed's sessions, keeping the last it saw. PostgreSQL
 * cancels a lock wait at `lock_timeout` without naming the holder, so the holder is caught while the
 * wait lasts. A tick skips while a read is still out, so reads on a connection that does not answer
 * do not pile up behind each other for `stop` to wait out.
 */
function watchBlockers(pool: ProductionHandle['pool'], everyMs: number) {
  let seen: Blocker[] = [];
  let unread: string | undefined;
  let reading: Promise<void> | undefined;
  const timer = setInterval(() => {
    reading ??= pool
      .query<Blocker>(BLOCKERS, [SEED_SESSION])
      .then(
        ({ rows }) => {
          if (rows.length) seen = rows;
        },
        (error: unknown) => {
          unread = publicMessage(error);
        },
      )
      .finally(() => {
        reading = undefined;
      });
  }, everyMs);
  return {
    describe(): string {
      if (!seen.length)
        return unread ? `its holder could not be read (${unread})` : 'its holder was not seen';
      return seen
        .map(({ state, age_s, application_name }) => {
          const age = state === null ? 'unreadable' : age_s === null ? 'none open' : `${age_s} s`;
          const name = application_name ? `"${application_name}"` : 'unnamed';
          return `held by a session in state "${state ?? 'unreadable'}", transaction ${age}, application ${name}`;
        })
        .join('; ');
    },
    async stop(): Promise<void> {
      clearInterval(timer);
      await reading;
    },
  };
}

/**
 * Which wait ran out, if the seed failed because one did. The query layer wraps the driver's error,
 * so the cause chain is walked. pg gives a connection timeout no code, only these messages: the
 * pool's when its timer fires, the client's own when its fires first.
 */
function waitThatRanOut(error: unknown): 'lock' | 'connection' | null {
  for (let at = error; at instanceof Error; at = at.cause) {
    if ((at as Error & { code?: unknown }).code === '55P03') return 'lock';
    if (/connection timeout|timeout exceeded when trying to connect|^timeout expired$/.test(at.message))
      return 'connection';
  }
  return null;
}

/**
 * The seed against the live staging database, giving up on any connection or lock it waits for
 * longer than `waitMs`. Giving up prints one line naming the step it was on, and for a lock who held
 * it, and resolves, so the pre-deploy exits 0 and the deploy goes on without the seed: migrate and
 * bootstrap still gate it. Its transaction is rolled back, and the next deploy seeds again. Any other
 * failure rejects, which fails the deploy.
 */
export async function seedWithinBounds(
  config: ProductionConfig,
  env: Record<string, string | undefined>,
  waitMs: number = SEED_WAIT_MS,
  now: Date = new Date(),
): Promise<'seeded' | 'gave_up'> {
  if (!config.staging) throw new Error('demo seed requires staging');
  const handle = openDatabase(config.databaseUrl, {
    connectMs: waitMs,
    lockMs: waitMs,
    applicationName: SEED_SESSION,
  });
  let step = 'start';
  // Several reads within one wait, so a holder of the whole wait is seen.
  const blockers = watchBlockers(handle.pool, Math.ceil(waitMs / 6));
  try {
    await seedStaging(handle.db, config, env, now, (next) => (step = next));
    return 'seeded';
  } catch (error) {
    const ranOut = waitThatRanOut(error);
    if (!ranOut) throw error;
    await blockers.stop();
    const waited = `${Math.round(waitMs / 1000)} s`;
    console.log(
      `staging seed gave up at step "${step}" after waiting ${waited} for ` +
        (ranOut === 'lock' ? `a lock, ${blockers.describe()}` : 'a database connection') +
        '; the deploy goes on without it, and the next deploy runs the seed again',
    );
    return 'gave_up';
  } finally {
    await blockers.stop();
    await handle.close();
  }
}

export async function runStagingSeed(): Promise<void> {
  await seedWithinBounds(loadProductionConfig(process.env), process.env);
}

if (process.argv[1]?.endsWith('staging-seed.js')) runStagingSeed().catch(reportAndExit);
