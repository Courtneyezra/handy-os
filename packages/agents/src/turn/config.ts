/**
 * The repository's state config (`./state-config.json`): the lead agent's instruction block, tools,
 * budgets and nudges per state. Data, reviewed like code (docs/handover/README.md rule 7). The worker
 * syncs it into the `state_config` table (@handy-os/desk `syncStateConfig`) and the turn loop reads
 * the table; the eval binding reads the file directly, which is the same entries. An entry's
 * version only rises: `chat_scoping` starts at 2 because the test seed writes a version 1 of it.
 */
import { readFileSync } from 'node:fs';
import { StateConfigFile, type LeadState, type StateConfigEntry } from '@handy-os/contracts';

export const STATE_CONFIG_PATH = new URL('./state-config.json', import.meta.url);

/** The repository's state config, checked against its schema: every state present once. */
export function loadStateConfigFile(path: URL | string = STATE_CONFIG_PATH): StateConfigFile {
  return StateConfigFile.parse(JSON.parse(readFileSync(path, 'utf8')));
}

/** The entries by state. */
export function stateConfigMap(
  file: StateConfigFile = loadStateConfigFile(),
): Map<LeadState, StateConfigEntry> {
  return new Map(file.entries.map((entry) => [entry.state, entry]));
}
