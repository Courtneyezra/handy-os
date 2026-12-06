/**
 * A home's file: where the stopcock, meters, fuse box, boiler and alarms are, and an inventory of what
 * is in the home. Read by the desk, the job sheet, the landlord's page and Ben's; written by the
 * landlord and by Ben. Imports only ./vocabulary and zod.
 */
import { z } from 'zod';
import { HOME_PLACE_KINDS } from './vocabulary';

const id = z.uuid();
const at = z.iso.datetime();

export const HOME_FILE_WORDS_MAX = 300;
export const HOME_FILE_NAME_MAX = 80;

/** Where one thing is, as the home file holds it. */
export const HomePlaceView = z.object({
  kind: z.enum(HOME_PLACE_KINDS),
  where: z.string(),
  note: z.string(),
  updatedAt: at,
});
export type HomePlaceView = z.infer<typeof HomePlaceView>;

export const HomeItemView = z.object({
  itemId: id,
  item: z.string(),
  make: z.string(),
  model: z.string(),
  /** The year it was made or fitted, when known. */
  year: z.number().int().nullable(),
});
export type HomeItemView = z.infer<typeof HomeItemView>;

/** What is known about a home that somebody standing in it needs: where things are, and what is there. */
export const HomeFileView = z.object({
  places: z.array(HomePlaceView),
  inventory: z.array(HomeItemView),
});
export type HomeFileView = z.infer<typeof HomeFileView>;

export const SetPlaceRequest = z.strictObject({
  kind: z.enum(HOME_PLACE_KINDS),
  where: z.string().trim().min(1).max(HOME_FILE_WORDS_MAX),
  note: z.string().trim().max(HOME_FILE_WORDS_MAX).default(''),
});
export type SetPlaceRequest = z.infer<typeof SetPlaceRequest>;

export const AddItemRequest = z.strictObject({
  item: z.string().trim().min(1).max(HOME_FILE_NAME_MAX),
  make: z.string().trim().max(HOME_FILE_NAME_MAX).default(''),
  model: z.string().trim().max(HOME_FILE_NAME_MAX).default(''),
  year: z.number().int().min(1900).max(2100).nullable().default(null),
});
export type AddItemRequest = z.infer<typeof AddItemRequest>;

/** What each kind of place is called, wherever it is shown or said. */
export const HOME_PLACE_WORDS = {
  stopcock: 'Stopcock (water shut-off)',
  gas_meter: 'Gas meter',
  gas_shutoff: 'Gas shut-off',
  electricity_meter: 'Electricity meter',
  fuse_box: 'Fuse box',
  boiler: 'Boiler',
  smoke_alarms: 'Smoke alarms',
  co_alarms: 'Carbon monoxide alarms',
} as const satisfies Record<(typeof HOME_PLACE_KINDS)[number], string>;

/** One inventory line as it is read out: "Boiler, Worcester Greenstar 30i, 2019". */
export const itemWords = (item: Pick<HomeItemView, 'item' | 'make' | 'model' | 'year'>): string =>
  [item.item, [item.make, item.model].filter(Boolean).join(' '), item.year ? String(item.year) : '']
    .filter(Boolean)
    .join(', ');
