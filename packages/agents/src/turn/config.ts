/**
 * The repository's state config: the lead agent's instruction block, tools, budgets and nudges per
 * state, read from the skill folders (`../skills`), one folder per skill. Data, reviewed like code
 * (docs/handover/README.md rule 7). The worker syncs it into the `state_config` table (@handy-os/desk
 * `syncStateConfig`) and the turn loop reads the table; the eval binding reads the folders directly,
 * which are the same entries. An entry's
 * version only rises: `chat_scoping` starts at 2 because the test seed writes a version 1 of it.
 */
import { StateConfigFile, type LeadState, type StateConfigEntry } from '@handy-os/contracts';
import { SKILL_STAGES } from '../skills';

/**
 * The repository's state config, checked against its schema: every state present once. Imported
 * rather than read, so the server bundle carries it.
 */
export function loadStateConfigFile(): StateConfigFile {
  return StateConfigFile.parse({ version: 1, entries: Object.values(SKILL_STAGES).flat() });
}

/** The entries by state. */
export function stateConfigMap(
  file: StateConfigFile = loadStateConfigFile(),
): Map<LeadState, StateConfigEntry> {
  return new Map(file.entries.map((entry) => [entry.state, entry]));
}
