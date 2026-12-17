/**
 * The lead agent's state config: an entry is stored by state with its event, a change must bump the
 * version, the same entry twice is a no-op, and each business reads its own. Also the lead states'
 * reading of the desk's stages, and the domain's copy of the lead states held to the contracts'.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  LEAD_STATES,
  LEAD_TOOLS,
  systemActor,
  type StateConfigEntry,
  type StateConfigFile,
} from '@handy-os/contracts';
import { JOB_STAGE_ORDER } from '@handy-os/domain';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import { and, eq } from 'drizzle-orm';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { STAGES } from './case-file';
import { leadStateOf } from './lead-state';
import {
  loadStateConfig,
  putStateConfig,
  StateConfigRefusedError,
  stateConfigFor,
  syncStateConfig,
} from './state-config';

const BY = systemActor('state_config_sync');

let t: TestDatabase;
let seeded: SeededBusinesses;

beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
});
afterAll(() => t.close());

const entry = (over: Partial<StateConfigEntry> = {}): StateConfigEntry => ({
  state: 'ready',
  version: 1,
  instructions: 'The job is scoped. Say what happens next and wait for the quote.',
  tools: ['send_message', 'business_facts', 'flag_human'],
  toolBudget: 4,
  questionBudget: 0,
  nudges: [{ afterMinutes: 240, workingHoursOnly: true }],
  ...over,
});

const eventsOf = (businessId: string) =>
  withBusiness(t.db, { businessId }, ({ tx }) =>
    tx
      .select()
      .from(schema.events)
      .where(and(eq(schema.events.businessId, businessId), eq(schema.events.type, 'state_config.set'))),
  );

describe('the state config store', () => {
  it('reads the seeded entry, and writes a new one with its event', async () => {
    const { first } = seeded;
    const before = await withBusiness(t.db, first, (scope) => loadStateConfig(scope));
    expect([...before.keys()]).toEqual(['chat_scoping']);
    expect(before.get('chat_scoping')?.version).toBe(1);

    const put = await withBusiness(t.db, first, (scope) => putStateConfig(scope, entry(), BY));
    expect(put).toEqual({ changed: true });
    const stored = await withBusiness(t.db, first, (scope) => stateConfigFor(scope, 'ready'));
    expect(stored).toEqual(entry());
    expect(await withBusiness(t.db, first, (scope) => stateConfigFor(scope, 'booked'))).toBeNull();

    const [row] = await withBusiness(t.db, first, ({ tx }) =>
      tx.select().from(schema.stateConfig).where(eq(schema.stateConfig.state, 'ready')),
    );
    const recorded = (await eventsOf(first.businessId)).filter((e) => e.subjectId === row!.id);
    expect(recorded).toHaveLength(1);
    expect(recorded[0]).toMatchObject({
      actor: BY,
      subjectTable: 'state_config',
      payload: { state: 'ready', version: 1 },
      idempotencyKey: 'state_config.set:ready:1',
    });
  });

  it('changes nothing for the same version with the same content', async () => {
    const { first } = seeded;
    const events = (await eventsOf(first.businessId)).length;
    expect(await withBusiness(t.db, first, (scope) => putStateConfig(scope, entry(), BY))).toEqual({
      changed: false,
    });
    expect(await eventsOf(first.businessId)).toHaveLength(events);
  });

  it('refuses a change under the same version and an older version, and takes a bumped one', async () => {
    const { first } = seeded;
    const changed = entry({ toolBudget: 5 });
    await expect(withBusiness(t.db, first, (scope) => putStateConfig(scope, changed, BY))).rejects.toThrow(
      StateConfigRefusedError,
    );
    expect(
      await withBusiness(t.db, first, (scope) => putStateConfig(scope, { ...changed, version: 2 }, BY)),
    ).toEqual({ changed: true });
    await expect(withBusiness(t.db, first, (scope) => putStateConfig(scope, entry(), BY))).rejects.toThrow(
      /older than the stored version 2/,
    );
    const stored = await withBusiness(t.db, first, (scope) => stateConfigFor(scope, 'ready'));
    expect(stored).toMatchObject({ version: 2, toolBudget: 5 });
    const rows = await withBusiness(t.db, first, ({ tx }) =>
      tx.select().from(schema.stateConfig).where(eq(schema.stateConfig.state, 'ready')),
    );
    expect(rows).toHaveLength(1);
    expect(
      (await eventsOf(first.businessId)).filter((e) => e.subjectId === rows[0]!.id).map((e) => e.payload),
    ).toEqual([
      { state: 'ready', version: 1 },
      { state: 'ready', version: 2 },
    ]);
  });

  it('refuses an entry that does not fit the schema, and writes nothing', async () => {
    const { first } = seeded;
    const bad = [
      entry({ toolBudget: 0 }),
      entry({ instructions: '   ' }),
      { ...entry(), tools: ['set_price'] } as unknown as StateConfigEntry,
      { ...entry(), state: 'closed' } as unknown as StateConfigEntry,
      { ...entry(), extra: true } as unknown as StateConfigEntry,
    ];
    for (const e of bad)
      await expect(withBusiness(t.db, first, (scope) => putStateConfig(scope, e, BY))).rejects.toThrow();
    const stored = await withBusiness(t.db, first, (scope) => stateConfigFor(scope, 'ready'));
    expect(stored?.version).toBe(2);
  });

  it('keeps each business to its own entries', async () => {
    const { second } = seeded;
    const theirs = await withBusiness(t.db, second, (scope) => loadStateConfig(scope));
    expect([...theirs.keys()]).toEqual(['chat_scoping']);
    // The first business's ready entry is at version 2; the second starts its own at 1.
    expect(await withBusiness(t.db, second, (scope) => putStateConfig(scope, entry(), BY))).toEqual({
      changed: true,
    });
    expect(await withBusiness(t.db, second, (scope) => stateConfigFor(scope, 'ready'))).toEqual(entry());
    expect(await withBusiness(t.db, seeded.first, (scope) => stateConfigFor(scope, 'ready'))).toMatchObject({
      version: 2,
    });
  });

  it('syncs a whole file, returning the states that changed, and refuses one missing a state', async () => {
    const { second } = seeded;
    const seededScoping = await withBusiness(t.db, second, (scope) => stateConfigFor(scope, 'chat_scoping'));
    const file: StateConfigFile = {
      version: 1,
      entries: LEAD_STATES.map((state) =>
        state === 'chat_scoping'
          ? seededScoping!
          : state === 'ready'
            ? entry()
            : entry({ state, instructions: `Work the case while it is ${state}.`, tools: [...LEAD_TOOLS] }),
      ),
    };
    const changed = await withBusiness(t.db, second, (scope) => syncStateConfig(scope, file, BY));
    expect(changed).toEqual(['quoted', 'booked', 'post_job', 'not_serviceable', 'landlord']);
    expect(await withBusiness(t.db, second, (scope) => syncStateConfig(scope, file, BY))).toEqual([]);
    expect((await withBusiness(t.db, second, (scope) => loadStateConfig(scope))).size).toBe(
      LEAD_STATES.length,
    );
    await expect(
      withBusiness(t.db, second, (scope) =>
        syncStateConfig(scope, { version: 1, entries: file.entries.slice(1) }, BY),
      ),
    ).rejects.toThrow(/every lead state/);
  });

  it('reads a stored row that names a retired tool, and a sync replaces it', async () => {
    const { first } = seeded;
    // A row as a database synced before `analyse_media` was retired still holds it.
    await withBusiness(t.db, first, async (scope) => {
      const [row] = await scope.tx
        .insert(schema.stateConfig)
        .values({
          businessId: scope.businessId,
          state: 'post_job',
          version: 2,
          instructions: 'The job is done. Thank them.',
          tools: ['analyse_media', 'business_facts', 'send_message'],
          toolBudget: 5,
          questionBudget: 5,
          nudges: [],
          changedBy: BY,
        })
        .returning({ id: schema.stateConfig.id });
      await appendEvent(scope, {
        type: 'state_config.set',
        actor: BY,
        subjectId: row!.id,
        payload: { state: 'post_job', version: 2 },
        idempotencyKey: 'state_config.set:post_job:2',
      });
    });
    const stored = await withBusiness(t.db, first, (scope) => stateConfigFor(scope, 'post_job'));
    expect(stored?.tools).toEqual(['business_facts', 'send_message']);
    expect(
      (await withBusiness(t.db, first, (scope) => loadStateConfig(scope))).get('post_job')?.tools,
    ).toEqual(['business_facts', 'send_message']);

    const current = await withBusiness(t.db, first, (scope) => loadStateConfig(scope));
    const next = entry({
      state: 'post_job',
      version: 3,
      instructions: 'The job is done. Thank them and pass anything about the work to Ben.',
      tools: ['business_facts', 'send_message', 'flag_human'],
    });
    const file: StateConfigFile = {
      version: 1,
      entries: LEAD_STATES.map((state) =>
        state === 'post_job'
          ? next
          : (current.get(state) ?? entry({ state, instructions: `Work the case while it is ${state}.` })),
      ),
    };
    const changed = await withBusiness(t.db, first, (scope) => syncStateConfig(scope, file, BY));
    expect(changed).toContain('post_job');
    expect(await withBusiness(t.db, first, (scope) => stateConfigFor(scope, 'post_job'))).toEqual(next);
    const [row] = await withBusiness(t.db, first, ({ tx }) =>
      tx.select().from(schema.stateConfig).where(eq(schema.stateConfig.state, 'post_job')),
    );
    expect(row!.tools).toEqual(['business_facts', 'send_message', 'flag_human']);
  });
});

describe('the lead states', () => {
  it('keeps lead job stages in the job vocabulary', () => {
    expect(JOB_STAGE_ORDER).toContain('chat_scoping');
    expect(JOB_STAGE_ORDER).toContain('not_serviceable');
  });

  it('reads conversation stages independently of the terminal job stage', () => {
    const reached = new Set(STAGES.map((stage) => leadStateOf(stage)));
    // A landlord asking about their record is no piece of work, so no job stage reads as that state.
    expect([...reached].sort()).toEqual(
      LEAD_STATES.filter((s) => s !== 'not_serviceable' && s !== 'landlord').sort(),
    );
    expect(leadStateOf('first_contact')).toBe('chat_scoping');
    expect(leadStateOf('scoping')).toBe('chat_scoping');
    expect(leadStateOf('accepted')).toBe('quoted');
    expect(leadStateOf('done')).toBe('post_job');
    expect(leadStateOf('booked')).toBe('booked');
    expect(leadStateOf('booked', { jobDone: true })).toBe('post_job');
  });
});
