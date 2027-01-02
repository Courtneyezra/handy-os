/**
 * The closed list of sub-categories: the skills inside each job category, where the skills differ.
 * A quote line is filed to a category, which sets its price, and to one or more sub-categories,
 * which are meant only to decide who is offered the job, once matching reads them. Nothing outside this list is a sub-category.
 */
import type { JobCategory } from './vocabulary';

export interface JobSubcategoryEntry {
  key: string;
  category: JobCategory;
  /** What a handyman reads. */
  label: string;
  /** The AI's one-line guide: what belongs here and what does not. */
  guide: string;
}

const entry = (category: JobCategory, key: string, label: string, guide: string): JobSubcategoryEntry => ({
  key,
  category,
  label,
  guide,
});

export const JOB_SUBCATEGORY_LIST: readonly JobSubcategoryEntry[] = [
  entry(
    'general_fixing',
    'hang_pictures',
    'Hang pictures, mirrors and art',
    'Pictures, mirrors, clocks and art hung on a wall.',
  ),
  entry(
    'general_fixing',
    'fix_to_walls',
    'Fix furniture and cabinets to walls',
    'Anti-tip straps and brackets for wardrobes, bookcases, small cabinets (not kitchen units).',
  ),
  entry(
    'general_fixing',
    'hooks_rails',
    'Hooks, rails and bathroom accessories',
    'Coat hooks, towel rails, toilet roll holders, soap dishes, battery-powered smoke alarms and doorbells.',
  ),
  entry(
    'general_fixing',
    'small_repairs',
    'Small repairs: catches, hinges, loose handles',
    'Cupboard catches, hinges, loose handles, squeaks and other odd jobs with no trade of their own.',
  ),
  entry(
    'flat_pack',
    'flatpack_furniture',
    'Chairs, tables, drawers and cabinets',
    'Small flat-pack furniture: chairs, tables, desks, drawers, bookcases, TV units.',
  ),
  entry(
    'flat_pack',
    'flatpack_beds_wardrobes',
    'Beds and wardrobes',
    'Flat-pack beds, wardrobes and other large frames, including a supplied single bed.',
  ),
  entry(
    'flat_pack',
    'flatpack_rebuild',
    'Take apart, move and rebuild',
    'Dismantle furniture, move it and rebuild it.',
  ),
  entry(
    'flat_pack',
    'flatpack_garden_kits',
    'Garden furniture and play kits',
    'Garden furniture, swings, trampolines and play frames from a kit (not sheds).',
  ),
  entry('tv_mounting', 'tv_bracket', 'TV on a wall bracket', 'Mount a TV on a wall bracket.'),
  entry(
    'tv_mounting',
    'tv_cables',
    'Hide cables in trunking or the wall',
    'Trunking or in-wall cable runs for a TV (no new sockets).',
  ),
  entry('tv_mounting', 'soundbars', 'Soundbars and speakers', 'Mount a soundbar or speakers.'),
  entry(
    'carpentry',
    'boxing_panelling',
    'Boxing in and panelling',
    'Box in pipes, wall panelling and feature walls.',
  ),
  entry(
    'carpentry',
    'skirting_trims',
    'Skirting, architrave and trims',
    'Fit or replace skirting boards, architrave, coving and trims.',
  ),
  entry(
    'carpentry',
    'built_in_storage',
    'Built-in storage and alcove units',
    'Alcove cupboards, fitted shelving units and built-in storage.',
  ),
  entry(
    'carpentry',
    'stairs_banisters',
    'Stairs and banisters',
    'Repair or replace stair parts, handrails and banisters.',
  ),
  entry('plumbing_minor', 'taps', 'Taps and tap cartridges', 'Replace a tap or its cartridge.'),
  entry(
    'plumbing_minor',
    'toilet_parts',
    'Toilet seats, cisterns, flushes',
    'Toilet seats, cistern fittings and flush repairs.',
  ),
  entry(
    'plumbing_minor',
    'leaks_pipes',
    'Leaks and pipe repairs',
    'Fix a leak or repair a small run of pipe.',
  ),
  entry(
    'plumbing_minor',
    'radiators_valves',
    'Radiators and valves',
    'Radiator valves, bleeding, swapping a radiator like for like. No boilers.',
  ),
  entry(
    'plumbing_minor',
    'blocked_drains',
    'Blocked sinks and toilets',
    'Clear a blocked sink, basin, bath or toilet.',
  ),
  entry(
    'electrical_minor',
    'light_fittings',
    'Light fittings and shades',
    'Replace a light fitting, shade or bulb holder like for like.',
  ),
  entry(
    'electrical_minor',
    'sockets_switches',
    'Like-for-like sockets, switches',
    'Replace a socket or switch like for like. No new circuits.',
  ),
  entry(
    'electrical_minor',
    'mains_alarms_doorbells',
    'Mains smoke alarms, doorbells',
    'Mains-wired smoke alarms and doorbells.',
  ),
  entry(
    'electrical_minor',
    'outdoor_electrics',
    'Outdoor lights and sockets',
    'Outdoor lights and outdoor sockets.',
  ),
  entry(
    'painting',
    'paint_walls_ceilings',
    'Walls and ceilings',
    'Paint walls and ceilings, including decorating a room.',
  ),
  entry(
    'painting',
    'paint_woodwork',
    'Doors, skirting, woodwork',
    'Paint doors, skirting, frames and other woodwork.',
  ),
  entry('painting', 'paint_touch_ups', 'Touch-ups and patch repaints', 'Patch repaints and touch-ups.'),
  entry('painting', 'wallpaper', 'Wallpaper: hang or strip', 'Hang or strip wallpaper.'),
  entry(
    'painting',
    'paint_outside',
    'Outside walls, fences, sheds',
    'Paint or stain outside walls, fences and sheds. Mould and grime cleaning sits here too.',
  ),
  entry('tiling', 'tile_splashbacks', 'Splashbacks', 'Kitchen and basin splashbacks.'),
  entry('tiling', 'tile_bathroom_walls', 'Bathroom walls', 'Tile bathroom and shower walls.'),
  entry('tiling', 'tile_floors', 'Floors', 'Tile a floor.'),
  entry('tiling', 'tile_repairs', 'Regrout or replace cracked tiles', 'Regrout, or replace cracked tiles.'),
  entry('plastering', 'plaster_patch', 'Patch holes and cracks', 'Patch holes and cracks in plaster.'),
  entry('plastering', 'plaster_skim', 'Skim a wall or ceiling', 'Skim a wall or ceiling.'),
  entry('plastering', 'plasterboard', 'Fit or repair plasterboard', 'Fit or repair plasterboard.'),
  entry('lock_change', 'euro_cylinders', 'Euro cylinder locks', 'Euro cylinder locks.'),
  entry(
    'lock_change',
    'mortice_latches',
    'Mortice locks and night latches',
    'Mortice locks and night latches.',
  ),
  entry(
    'lock_change',
    'upvc_door_mechanisms',
    'uPVC door mechanisms',
    'uPVC door multipoint locks and mechanisms.',
  ),
  entry(
    'lock_change',
    'window_locks_padlocks',
    'Window locks and padlocks',
    'Window locks, padlocks and hasps.',
  ),
  entry(
    'guttering',
    'guttering_work',
    'Clear, repair and replace gutters',
    'Clear, repair or replace gutters and downpipes.',
  ),
  entry(
    'pressure_washing',
    'pressure_washing_work',
    'Driveways, patios, decking and walls',
    'Pressure wash driveways, patios, decking and walls.',
  ),
  entry('fencing', 'fence_panels', 'Fence panels and posts', 'Replace fence panels and posts.'),
  entry('fencing', 'gates', 'Gates and gate hinges', 'Gates, latches and gate hinges.'),
  entry('fencing', 'new_fence_runs', 'New fence runs', 'A new length of fence.'),
  entry('garden_maintenance', 'mowing_edging', 'Mowing and edging', 'Mow and edge lawns.'),
  entry('garden_maintenance', 'hedges_shrubs', 'Hedges and shrubs', 'Trim hedges, shrubs and trees.'),
  entry(
    'garden_maintenance',
    'garden_clearance',
    'Garden clearance',
    'Clear an overgrown garden. Decking tiles go to paving_decking.',
  ),
  entry(
    'bathroom_fitting',
    'shower_screens',
    'Showers over baths and shower screens',
    'Shower screens, and showers over baths. An electric shower is a plumbing and an electrical job: an old line naming both is filed here and to sockets_switches.',
  ),
  entry('bathroom_fitting', 'baths_panels', 'Baths and bath panels', 'Fit a bath or a bath panel.'),
  entry(
    'bathroom_fitting',
    'basins_toilets_vanities',
    'Basins, toilets and vanity units',
    'Basins, toilets and vanity units.',
  ),
  entry('bathroom_fitting', 'bathroom_refit', 'Full bathroom refit', 'A whole bathroom refitted.'),
  entry(
    'kitchen_fitting',
    'kitchen_units',
    'Flat-pack kitchen units',
    'Fit flat-pack kitchen units, including a supplied kitchen.',
  ),
  entry('kitchen_fitting', 'worktops', 'Cut and fit worktops', 'Cut and fit worktops.'),
  entry(
    'kitchen_fitting',
    'kitchen_doors_handles',
    'Doors, plinths and handles',
    'Replace kitchen doors, plinths and handles.',
  ),
  entry('kitchen_fitting', 'kitchen_refit', 'Full kitchen fit', 'A whole kitchen fitted.'),
  entry('door_fitting', 'interior_doors', 'Hang inside doors', 'Hang or trim inside doors.'),
  entry('door_fitting', 'exterior_doors', 'Back and outside doors', 'Fit back doors and outside doors.'),
  entry(
    'door_fitting',
    'door_hardware',
    'Handles, hinges and closers',
    'Door handles, hinges and door closers.',
  ),
  entry('door_fitting', 'loft_hatches', 'Loft hatches', 'Fit or replace a loft hatch.'),
  entry(
    'flooring',
    'laminate_click',
    'Laminate and click floors',
    'Laminate and click floors, including a supplied laminate floor.',
  ),
  entry('flooring', 'vinyl_lvt', 'Vinyl and LVT', 'Vinyl and luxury vinyl tiles.'),
  entry('flooring', 'floorboards', 'Lift and refit floorboards', 'Lift, repair and refit floorboards.'),
  entry('flooring', 'sand_finish_floors', 'Sand and finish floors', 'Sand and finish a wooden floor.'),
  entry(
    'curtain_blinds',
    'curtain_poles_blinds',
    'Curtain poles, rails and blinds',
    'Fit curtain poles, rails and blinds.',
  ),
  entry(
    'silicone_sealant',
    'reseal',
    'Reseal baths, showers, sinks and windows',
    'Strip and reseal baths, showers, sinks and windows.',
  ),
  entry('shelving', 'shelves', 'Floating and bracket shelves', 'Floating shelves and bracket shelves.'),
  entry(
    'furniture_repair',
    'furniture_joints',
    'Drawers, doors and joints on furniture',
    'Repair drawers, doors and joints on furniture. A supplied bed to put together is flat_pack.',
  ),
  entry(
    'waste_removal',
    'waste_collection',
    'Take away rubbish and old furniture, with a waste carrier licence',
    'Take away rubbish and old furniture.',
  ),
  entry(
    'windows',
    'upvc_windows',
    'uPVC window repairs: hinges, handles, seals',
    'Repair uPVC window hinges, handles and seals.',
  ),
  entry('windows', 'sash_windows', 'Sash window repairs', 'Repair sash windows: cords, beads, sticking.'),
  entry('windows', 'replace_window', 'Replace a whole window', 'Replace a whole window.'),
  entry(
    'appliances',
    'plumb_in_appliances',
    'Plumb in washing machines and dishwashers',
    'Plumb in a washing machine or dishwasher.',
  ),
  entry(
    'appliances',
    'built_in_appliances',
    'Fit built-in appliances and cooker hoods',
    'Fit built-in electric appliances and cooker hoods. Gas hobs, ovens and boilers are not ours.',
  ),
  entry(
    'appliances',
    'extractor_fans',
    'Extractor fans, like for like',
    'Replace an extractor fan like for like.',
  ),
  entry('paving_decking', 'paving', 'Relay or repair paving', 'Relay or repair paving slabs.'),
  entry(
    'paving_decking',
    'decking',
    'Build or repair decking',
    'Build or repair decking, including decking tiles.',
  ),
  entry(
    'paving_decking',
    'concrete_bases',
    'Small concrete bases and paths',
    'Small concrete bases and paths.',
  ),
  entry(
    'garden_buildings',
    'shed_build',
    'Build a shed and its base',
    'Build a shed and its base, including a metal shed.',
  ),
  entry('garden_buildings', 'summer_houses', 'Summer houses and log cabins', 'Summer houses and log cabins.'),
  entry(
    'garden_buildings',
    'shed_repairs',
    'Shed repairs: felt roofs, doors',
    'Repair a shed: felt roofs, doors.',
  ),
] as const;

export const JOB_SUBCATEGORIES = JOB_SUBCATEGORY_LIST.map((entry) => entry.key) as unknown as readonly [
  string,
  ...string[],
];
export type JobSubcategory = string;

const BY_KEY = new Map(JOB_SUBCATEGORY_LIST.map((entry) => [entry.key, entry]));

export const isJobSubcategory = (value: unknown): value is JobSubcategory =>
  typeof value === 'string' && BY_KEY.has(value);

/** The sub-category's entry, or undefined for a key outside the list. */
export const subcategoryEntry = (key: string): JobSubcategoryEntry | undefined => BY_KEY.get(key);

/** A category's sub-categories, in list order. Empty for `other`. */
export const subcategoriesOf = (category: JobCategory): readonly JobSubcategoryEntry[] =>
  JOB_SUBCATEGORY_LIST.filter((entry) => entry.category === category);

/**
 * The sub-categories a line may carry under its category: those named that exist and belong to it,
 * once each. A key outside the line's category is dropped, so the line falls back to its whole category.
 */
export const subcategoriesFor = (
  category: JobCategory,
  named: readonly unknown[] | null | undefined,
): string[] => [
  ...new Set(
    (named ?? []).filter(
      (key): key is string => typeof key === 'string' && BY_KEY.get(key)?.category === category,
    ),
  ),
];

/**
 * Every sub-category a moved-over line's words name, from any trade, once each. An old line can
 * describe work in two trades (an electric shower is plumbing and electrical); it keeps one
 * category for its price and all the skills its work needs, so one handyman must hold them all.
 */
export const subcategoriesAcross = (named: readonly unknown[] | null | undefined): string[] => [
  ...new Set((named ?? []).filter(isJobSubcategory)),
];

/**
 * Hours the work of a sub-category must stand, from the visit's scheduled finish, before the next trade
 * builds on it: skim coats, tile adhesive and concrete. Starting figures; a sub-category that is not here
 * needs no wait.
 */
export const DRYING_HOURS: Readonly<Record<string, number>> = {
  plaster_patch: 24,
  plaster_skim: 72,
  tile_splashbacks: 24,
  tile_bathroom_walls: 24,
  tile_floors: 24,
  concrete_bases: 48,
};

/** The hours the work of these sub-categories must dry before the next visit: the longest of them, 0 for none. */
export const dryingHoursOf = (subcategories: readonly string[]): number =>
  Math.max(0, ...subcategories.map((key) => DRYING_HOURS[key] ?? 0));
