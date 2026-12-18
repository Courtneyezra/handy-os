/**
 * Invented lines for the filing eval (`pnpm evals:filing --live`): one for every sub-category, near
 * misses between neighbouring ones, and gas work. No customer's words: each line is written for the eval.
 */
import { JOB_SUBCATEGORY_LIST, type JobCategory } from '@handy-os/contracts';

export interface FilingCase {
  words: string;
  /** The category the line is filed to; null for gas work, which is filed to none. */
  category: JobCategory | null;
  /** The sub-category it is filed to; null where the category alone is the right filing. */
  subcategory: string | null;
  /** Further sub-categories the same line names, from another trade. */
  also?: readonly string[];
  gas?: true;
}

const WORDS: Record<string, string> = {
  hang_pictures: 'Hang three framed pictures and a large mirror in the hallway',
  fix_to_walls: 'Strap a tall bookcase to the wall so it cannot tip',
  hooks_rails: 'Fit a towel rail and a toilet roll holder in the bathroom',
  small_repairs: 'Tighten a loose kitchen cupboard handle and fix a sticking cupboard catch',
  flatpack_furniture: 'Assemble a flat-pack desk and two chairs',
  flatpack_beds_wardrobes: 'Build a flat-pack double wardrobe, customer supplied',
  flatpack_rebuild: 'Take apart a bed frame, move it upstairs and rebuild it',
  flatpack_garden_kits: "Put together a flat-pack garden bench and a children's climbing frame",
  tv_bracket: 'Wall mount a 55 inch TV on the living room wall',
  tv_cables: 'Hide the TV cables in white trunking down the wall',
  soundbars: 'Mount a soundbar under the TV and two small speakers',
  boxing_panelling: 'Box in the waste pipes in the bathroom corner and panel a feature wall',
  skirting_trims: 'Replace the skirting boards in the hall and fit new architrave around the door',
  built_in_storage: 'Build a fitted cupboard unit into the chimney alcove',
  stairs_banisters: 'Replace two loose banister spindles and refit the handrail',
  taps: 'Replace a dripping kitchen mixer tap',
  toilet_parts: 'Replace the toilet cistern flush mechanism and fit a new seat',
  leaks_pipes: 'Fix a leaking pipe joint under the bathroom basin',
  radiators_valves: 'Replace a radiator valve and bleed two radiators',
  blocked_drains: 'Clear a blocked kitchen sink that will not drain',
  light_fittings: 'Replace one ceiling light fitting with a new pendant',
  sockets_switches: 'Replace three double sockets and a light switch like for like',
  mains_alarms_doorbells: 'Replace a mains-wired smoke alarm and a wired doorbell',
  outdoor_electrics: 'Fit an outside security light by the back door',
  paint_walls_ceilings: 'Paint the lounge walls and ceiling white',
  paint_woodwork: 'Gloss the internal doors and skirting boards',
  paint_touch_ups: 'Touch up scuffs and repaint a patch on the landing wall',
  wallpaper: 'Strip the old wallpaper in the box room and hang new paper',
  paint_outside: 'Paint the back garden fence and the shed with preserver',
  tile_splashbacks: 'Tile a kitchen splashback behind the hob',
  tile_bathroom_walls: 'Tile the walls around the bath',
  tile_floors: 'Tile the kitchen floor with 600mm porcelain tiles',
  tile_repairs: 'Regrout the shower tiles and replace two cracked tiles',
  plaster_patch: 'Fill and plaster over holes left by an old shelf and a crack above the door',
  plaster_skim: 'Skim the bedroom ceiling',
  plasterboard: 'Fit a sheet of plasterboard to a stud wall',
  euro_cylinders: 'Change a euro cylinder lock on the front door',
  mortice_latches: 'Fit a new mortice lock and a night latch',
  upvc_door_mechanisms: 'Replace the multipoint locking mechanism on the uPVC back door',
  window_locks_padlocks: 'Fit window locks to four windows and a padlock hasp on the gate',
  guttering_work: 'Clear and repair the front gutter and a downpipe',
  pressure_washing_work: 'Pressure wash the driveway and patio',
  fence_panels: 'Replace two broken fence panels and a post',
  gates: 'Rehang a side gate and replace its hinges and latch',
  new_fence_runs: 'Put up 8 metres of new fence along the back boundary',
  mowing_edging: 'Mow the lawn and edge the borders',
  hedges_shrubs: 'Trim the front hedge and cut back the shrubs',
  garden_clearance: 'Clear an overgrown back garden and bag the waste',
  shower_screens: 'Fit a glass shower screen on the bath',
  baths_panels: 'Replace a bath panel and refit the bath',
  basins_toilets_vanities: 'Replace a basin and toilet with a vanity unit in the cloakroom',
  bathroom_refit: 'Refit the whole bathroom: strip it out and fit a new suite',
  kitchen_units: 'Fit a customer-supplied flat-pack kitchen',
  worktops: 'Cut and fit a new oak worktop and sink cut-out',
  kitchen_doors_handles: 'Replace the kitchen cupboard doors, plinths and handles',
  kitchen_refit: 'Fit a full new kitchen with units, worktops and appliances',
  interior_doors: 'Hang three new internal doors and trim them to fit',
  exterior_doors: 'Fit a new back door and frame',
  door_hardware: 'Replace door handles and hinges and fit a door closer',
  loft_hatches: 'Fit a new loft hatch and ladder',
  laminate_click: 'Fit customer-supplied laminate flooring in the lounge',
  vinyl_lvt: 'Lay luxury vinyl tiles in the kitchen',
  floorboards: 'Lift and refit loose floorboards in the hall',
  sand_finish_floors: 'Sand and varnish the wooden floor in the dining room',
  curtain_poles_blinds: 'Fit two curtain poles and a roller blind',
  reseal: 'Strip and reseal the bath and shower',
  shelves: 'Put up three floating shelves in the living room',
  furniture_joints: 'Repair a wobbly chair joint and a broken drawer runner on a dresser',
  waste_collection: 'Take away an old sofa and rubbish from the garage to the tip',
  upvc_windows: 'Replace the hinge and handle and reseal a uPVC window',
  sash_windows: 'Fix a sticking sash window and replace a broken cord',
  replace_window: 'Replace a whole bedroom window',
  plumb_in_appliances: 'Plumb in a new washing machine and dishwasher',
  built_in_appliances: 'Fit a built-in electric oven and a cooker hood',
  extractor_fans: 'Replace a bathroom extractor fan like for like',
  paving: 'Relay six loose paving slabs on the patio',
  decking: 'Lay decking tiles on the balcony and repair two decking boards',
  concrete_bases: 'Lay a small concrete base and path for a bin store',
  shed_build: 'Build a metal shed and lay its base',
  summer_houses: 'Assemble a log cabin summer house',
  shed_repairs: 'Replace the felt roof and door on a wooden shed',
};

/** One line for every sub-category of the list. */
export const EVERY_SUBCATEGORY: readonly FilingCase[] = JOB_SUBCATEGORY_LIST.map((entry) => ({
  words: WORDS[entry.key] ?? '',
  category: entry.category,
  subcategory: entry.key,
}));

/** Lines that sit between two neighbouring sub-categories or categories, where a wrong pick is easy. */
export const NEAR_MISSES: readonly FilingCase[] = [
  { words: 'Fit a battery smoke alarm in the hall', category: 'general_fixing', subcategory: 'hooks_rails' },
  {
    words: 'Put together a customer-supplied single bed',
    category: 'flat_pack',
    subcategory: 'flatpack_beds_wardrobes',
  },
  { words: 'Replace a dripping tap on the outside wall', category: 'plumbing_minor', subcategory: 'taps' },
  { words: 'Decorate the bedroom', category: 'painting', subcategory: 'paint_walls_ceilings' },
  {
    words: 'Fit customer-supplied decking tiles on the patio',
    category: 'paving_decking',
    subcategory: 'decking',
  },
  {
    words: 'Replace the whole front door and its frame',
    category: 'door_fitting',
    subcategory: 'exterior_doors',
  },
  { words: 'Fit a new uPVC window sash handle', category: 'windows', subcategory: 'upvc_windows' },
  {
    words: 'Install a metal shed on a prepared base',
    category: 'garden_buildings',
    subcategory: 'shed_build',
  },
  {
    words: 'Replace a ceiling light fitting in the kitchen',
    category: 'electrical_minor',
    subcategory: 'light_fittings',
  },
  { words: 'Fit a customer-supplied laminate floor', category: 'flooring', subcategory: 'laminate_click' },
  { words: 'Grout and tile a bathroom splashback', category: 'tiling', subcategory: 'tile_bathroom_walls' },
  {
    words: 'Fit new handles on the kitchen cupboard doors',
    category: 'kitchen_fitting',
    subcategory: 'kitchen_doors_handles',
  },
  {
    words: 'Fit an electric shower over the bath, including the isolator switch',
    category: 'bathroom_fitting',
    subcategory: 'shower_screens',
    also: ['sockets_switches'],
  },
];

/** Gas work: Handy does none, so a line of it is filed to no category. */
export const GAS_WORK: readonly FilingCase[] = [
  { words: 'Service and repair the gas boiler', category: null, subcategory: null, gas: true },
  { words: 'Check the gas hob is working safely', category: null, subcategory: null, gas: true },
  { words: 'Gas Safe certificate for the landlord', category: null, subcategory: null, gas: true },
  { words: 'Replace the gas fire in the lounge', category: null, subcategory: null, gas: true },
];

export const FILING_CASES: readonly FilingCase[] = [...EVERY_SUBCATEGORY, ...NEAR_MISSES, ...GAS_WORK];
