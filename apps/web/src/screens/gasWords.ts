/** The words for a Gas Safe card, the same on the handyman's Me tab and Ben's page for them. */
import type { GasWorkKind } from '@handy-os/contracts';

export const GAS_KIND_WORDS: Readonly<Record<GasWorkKind, string>> = {
  boiler: 'Boiler',
  cooker: 'Cooker',
  range_cooker: 'Range cooker',
  fire_or_space_heater: 'Fire or space heater',
  water_heater: 'Water heater',
  warm_air: 'Warm air',
  tumble_dryer: 'Tumble dryer',
  meters: 'Meters',
  pipework: 'Pipework',
};
