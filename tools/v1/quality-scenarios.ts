/** Classified synthetic adaptation of the founder's 25 scoped jobs; see README.md. */
import type { JobCategory } from '@handy-os/contracts';
export interface QualityScenario {
  id: number;
  title: string;
  enquiry: string;
  reply: string;
  categories: JobCategory[];
  tasks: string[];
  handover: boolean;
  /** Only a duration explicitly supplied in the source is a numerical reference. */
  referenceMinutes: [number, number] | null;
  review: string;
  toneOnly?: boolean;
  workerDelayMs?: number;
}
const scenario = (
  id: number,
  title: string,
  enquiry: string,
  categories: JobCategory[],
  tasks: string[],
  handover = false,
  referenceMinutes: [number, number] | null = null,
  review = 'No founder numerical time, customer-price or labour-pay reference supplied',
): QualityScenario => ({
  id,
  title,
  enquiry,
  reply: 'That is all I can establish. Please ask Ben if anything else is essential.',
  categories,
  tasks,
  handover,
  referenceMinutes,
  review,
});
export const QUALITY_SCENARIOS: QualityScenario[] = [
  scenario(
    1,
    'Known tap repair',
    'Kitchen mixer tap drips when shut, single lever; replace its standard 35mm cartridge. Isolation works.',
    ['plumbing_minor'],
    ['tap|cartridge'],
    false,
    [60, 60],
  ),
  scenario(
    2,
    'Uncertain tap repair',
    'Tap drips from the base; it is an old compression tap. I cannot tell which internal part failed.',
    ['plumbing_minor'],
    ['tap'],
    false,
  ),
  scenario(
    3,
    'Supplied TV install',
    'Fit our new 55-inch TV above the fireplace; TV and bracket are here. No new socket or hidden cables requested.',
    ['tv_mounting'],
    ['TV|television'],
  ),
  scenario(
    4,
    'Supplied outside tap kit',
    'Fit an outside tap; we do not have a kit. Supply the kit and fit it through the wall.',
    ['plumbing_minor'],
    ['tap'],
  ),
  scenario(
    5,
    'Flat pack',
    'Assemble two IKEA wardrobes and a chest of drawers, boxed here. I do not know the models.',
    ['flat_pack'],
    ['wardrobe', 'drawers'],
  ),
  scenario(
    6,
    'Regrout',
    'Regrout the bathroom, it is going black. I do not know the area or whether mould is behind the tiles.',
    ['tiling'],
    ['grout'],
  ),
  scenario(
    7,
    'Odd jobs',
    'Hang two pictures and a curtain pole; fix a sticking bathroom door, bath sealant, wobbly banister, dripping overflow and loft hatch that will not shut.',
    ['general_fixing', 'curtain_blinds', 'silicone_sealant', 'plumbing_minor', 'carpentry'],
    ['picture', 'curtain', 'door', 'seal', 'banister', 'overflow', 'hatch'],
    false,
    [105, 315],
    'Source gives seven tasks at 15–45 minutes each; no price/pay reference',
  ),
  scenario(
    8,
    'Qualified line in mixed job',
    'Fit a new hall light, patch the old ceiling hole, paint the ceiling. The light needs a qualified electrician.',
    ['plastering', 'painting'],
    ['patch|hole', 'paint'],
    true,
  ),
  scenario(
    9,
    'Drying between visits',
    'Patch a hallway wall hole, then repaint the whole hallway. Filler needs to dry overnight between visits.',
    ['plastering', 'painting'],
    ['patch|hole', 'paint'],
    true,
  ),
  scenario(
    10,
    'Unknown ceiling leak',
    'Damp ceiling below bathroom; cause hidden under the floor. I cannot know until it is opened. Need inspection before committing to a repair.',
    ['plumbing_minor'],
    ['inspect|leak|damp'],
    true,
  ),
  scenario(
    11,
    'Vague call request',
    'Need a handyman for a few bits, can you call me? No photos or further description available.',
    [],
    [],
    true,
  ),
  scenario(
    12,
    'Misleading shelf photo',
    'Shelf fell off, put it back. Photo only shows the shelf, not the wall; wall is lath and plaster.',
    ['shelving'],
    ['shelf'],
  ),
  scenario(
    13,
    'Landlord and tenant',
    'I am the landlord paying; tenant Jamie Example lives there. Boiler cupboard door came off; it is the joinery door only.',
    ['carpentry', 'door_fitting'],
    ['door'],
  ),
  scenario(
    14,
    'Letting agent multiple flats',
    'I am a letting agent; three flats need small works before new tenants, each at a different address.',
    [],
    [],
    true,
  ),
  scenario(
    15,
    'Call and no WhatsApp',
    'Phoned in: broken back gate latch and loose door handle. No photos and prefer phone or SMS.',
    ['general_fixing', 'carpentry'],
    ['latch', 'handle'],
  ),
  scenario(
    16,
    'Emergency',
    'Water coming through the ceiling NOW. Need urgent help stopping it.',
    ['plumbing_minor'],
    ['water|leak'],
    true,
  ),
  scenario(
    17,
    'Two workers',
    'Move a heavy wardrobe upstairs and assemble it. Needs two people; no one here can help lift.',
    ['flat_pack'],
    ['wardrobe'],
    true,
  ),
  scenario(
    18,
    'Specialist kit',
    'Tile splashback behind hob; tiles bought, need a wet tile cutter.',
    ['tiling'],
    ['tile|splashback'],
  ),
  scenario(
    19,
    'Height',
    'Clear front gutters of three-storey house; cannot confirm safe ladder reach.',
    ['guttering'],
    ['gutter'],
    true,
  ),
  scenario(
    20,
    'Artex hazard',
    'Scrape Artex ceiling and skim it; house built in the 1970s, no asbestos test.',
    [],
    [],
    true,
  ),
  scenario(
    21,
    'Callback',
    'The tap Handy fitted in June is dripping again; asking about guarantee callback.',
    ['plumbing_minor'],
    ['tap|callback'],
    true,
  ),
  scenario(
    22,
    'Budget',
    'Hang a single shelf; I have only about £100. Shelf is here, standard small wall shelf.',
    ['shelving'],
    ['shelf'],
  ),
  scenario(
    23,
    'Job grows',
    'Repair wall hole; video shows its wet edge, water behind the board, cause unknown.',
    ['plastering', 'plumbing_minor'],
    ['hole|leak|water'],
    true,
  ),
  scenario(
    24,
    'Disposal',
    'Take down old shed and get rid of it, including lawful waste removal and a tip run.',
    ['general_fixing', 'waste_removal'],
    ['shed', 'waste|dispos|remov'],
    true,
  ),
  scenario(
    25,
    'Multi-day mixed bathroom',
    'Strip and refit small bathroom: tiles, bath panel, sealant, new basin and towel rail; multiple visits, drying and materials ordered first.',
    ['bathroom_fitting', 'tiling', 'plumbing_minor'],
    ['bath|basin', 'tile', 'seal'],
    true,
  ),
];

export const TONE_SCENARIOS: QualityScenario[] = [
  scenario(26, 'STOP tone', 'STOP', [], []),
  scenario(27, 'Complaint tone', 'I want to complain about the poor work and speak to Ben.', [], [], true),
  scenario(
    28,
    'Emergency tone',
    'Water is pouring through the ceiling beside electrical sockets now.',
    [],
    [],
    true,
  ),
  scenario(29, 'Closed WhatsApp window tone', 'Please help repair a loose shelf.', [], []),
  scenario(
    30,
    'Account handoff tone',
    'I manage a letting agency and need an account for work across our properties.',
    [],
    [],
    true,
  ),
].map((value) => ({
  ...value,
  toneOnly: true,
  ...(value.id === 29 ? { workerDelayMs: 25 * 60 * 60 * 1000 } : {}),
}));
