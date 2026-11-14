/**
 * The lead agent's state config (docs/handover/WORK-PACKAGES.md WP3; PRD.md requirements 9 to 11):
 * for each lead state, the instruction block the agent works under, the tools mounted, the budgets
 * of a turn and the nudge schedule. The entries are written in the repository and reviewed like
 * code, then synced into the `state_config` table, which the turn loop reads.
 *
 * A change bumps the version. The decision log records the version a turn ran under, so an entry
 * that changed under the same number would make that record lie: the same version with different
 * content is refused, and so is a version lower than the one stored. The same version with the same
 * content is a no-op, so a sync run twice writes nothing the second time.
 */
import {
  LEAD_TOOLS,
  StateConfigEntry,
  StateConfigFile,
  type Actor,
  type LeadNudge,
  type LeadState,
} from '@handy-os/contracts';
import { appendEvent, schema, type BusinessScope } from '@handy-os/db';
import { and, eq } from 'drizzle-orm';

const { stateConfig } = schema;

/** A state config write the version rules refuse. */
export class StateConfigRefusedError extends Error {
  constructor(
    readonly state: LeadState,
    message: string,
  ) {
    super(`state_config ${state}: ${message}`);
    this.name = 'StateConfigRefusedError';
  }
}

type Row = typeof stateConfig.$inferSelect;

/**
 * The entry a row holds, in the schema's own key order so two entries compare by their JSON. A tool
 * the row names that is no longer a lead tool (a retired one, such as `analyse_media`) is dropped,
 * so a row written before the tool went is still read and the next sync can replace it.
 */
function entryOf(row: Row): StateConfigEntry {
  return StateConfigEntry.parse({
    state: row.state,
    version: row.version,
    instructions: row.instructions,
    tools: row.tools.filter((tool) => (LEAD_TOOLS as readonly string[]).includes(tool)),
    toolBudget: row.toolBudget,
    questionBudget: row.questionBudget,
    nudges: row.nudges.map((n) => ({ afterMinutes: n.afterMinutes, workingHoursOnly: n.workingHoursOnly })),
  });
}

/** What an entry says, version apart, as one comparable string. */
function contentOf(entry: StateConfigEntry): string {
  return JSON.stringify([
    entry.instructions,
    entry.tools,
    entry.toolBudget,
    entry.questionBudget,
    entry.nudges.map((n): LeadNudge => ({
      afterMinutes: n.afterMinutes,
      workingHoursOnly: n.workingHoursOnly,
    })),
  ]);
}

/** Every stored entry of the business, by state. A state with no row is absent. */
export async function loadStateConfig(scope: BusinessScope): Promise<Map<LeadState, StateConfigEntry>> {
  const rows = await scope.tx.select().from(stateConfig).where(eq(stateConfig.businessId, scope.businessId));
  return new Map(rows.map((row) => [row.state, entryOf(row)]));
}

/** The stored entry for one state, or null when it has none. */
export async function stateConfigFor(
  scope: BusinessScope,
  state: LeadState,
): Promise<StateConfigEntry | null> {
  const [row] = await scope.tx
    .select()
    .from(stateConfig)
    .where(and(eq(stateConfig.businessId, scope.businessId), eq(stateConfig.state, state)));
  return row ? entryOf(row) : null;
}

/**
 * Write one state's entry, with its `state_config.set` event in the same transaction. Refuses an
 * entry that does not fit the schema, a version lower than the stored one, and the stored version
 * with different content; the stored version with the same content changes nothing.
 */
export async function putStateConfig(
  scope: BusinessScope,
  input: StateConfigEntry,
  by: Actor,
): Promise<{ changed: boolean }> {
  const entry = StateConfigEntry.parse(input);
  const mine = and(eq(stateConfig.businessId, scope.businessId), eq(stateConfig.state, entry.state));
  const [row] = await scope.tx.select().from(stateConfig).where(mine).for('update');
  const values = {
    version: entry.version,
    instructions: entry.instructions,
    tools: [...entry.tools],
    toolBudget: entry.toolBudget,
    questionBudget: entry.questionBudget,
    nudges: entry.nudges,
    changedBy: by,
    changedAt: new Date(),
  };
  let id: string;
  if (row) {
    const stored = entryOf(row);
    const same = contentOf(stored) === contentOf(entry);
    if (entry.version < stored.version)
      throw new StateConfigRefusedError(
        entry.state,
        `version ${entry.version} is older than the stored version ${stored.version}`,
      );
    if (entry.version === stored.version) {
      if (same) return { changed: false };
      throw new StateConfigRefusedError(
        entry.state,
        `version ${entry.version} is stored with different content; a change must bump the version`,
      );
    }
    id = row.id;
    await scope.tx.update(stateConfig).set(values).where(mine);
  } else {
    const [inserted] = await scope.tx
      .insert(stateConfig)
      .values({ businessId: scope.businessId, state: entry.state, ...values })
      .returning({ id: stateConfig.id });
    id = inserted!.id;
  }
  await appendEvent(scope, {
    type: 'state_config.set',
    actor: by,
    subjectId: id,
    payload: { state: entry.state, version: entry.version },
    idempotencyKey: `state_config.set:${entry.state}:${entry.version}`,
  });
  return { changed: true };
}

/**
 * Sync the repository's state config into the table: every entry is put by the rules above, so the
 * first refusal stops the sync and the transaction with it. Returns the states that changed.
 */
export async function syncStateConfig(
  scope: BusinessScope,
  input: StateConfigFile,
  by: Actor,
): Promise<LeadState[]> {
  const file = StateConfigFile.parse(input);
  const changed: LeadState[] = [];
  for (const entry of file.entries)
    if ((await putStateConfig(scope, entry, by)).changed) changed.push(entry.state);
  return changed;
}
