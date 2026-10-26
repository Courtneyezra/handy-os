/**
 * The simulated customers of the messaging sweep: about 150 invented people, each a job from Handy's
 * common work crossed with a way of talking and one twist (a correction, a link, a photo, a 'stop' by
 * mistake, a complaint...). The list is built in rounds: round 0 gives every twist once, each later
 * round shifts the pairing, so the first 30 cover every twist and a narrower run still has variety.
 *
 * Names are invented, numbers are Ofcom drama numbers and nothing here is a real person.
 *
 * After them come the bench's own customers, if any: `bench-personas.json` beside this file, written
 * by `pnpm evals:from-bench --as persona` with every detail rewritten (../README.md). The file is
 * read and checked when this module loads; without it the list is the built-in one alone.
 */
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

export type BenExpectation = 'yes' | 'no' | 'either';

export interface Persona {
  id: string;
  name: string;
  phone: string;
  /** How they write. */
  style: string;
  /** What they want, in their own words, for the customer model. */
  goal: string;
  /** Facts they know and give when asked (or volunteer, if their style says so). */
  facts: string[];
  /** Instructions for their twist, in the customer model's words. */
  twist: { key: string; say: string };
  postcode: string;
  /** Photo descriptions they could send when asked. */
  photos: string[];
  call: 'declines' | 'accepts' | 'asks_for_one' | 'text_only';
  channel: 'whatsapp' | 'sms';
  /** Invented product pages by link, from ../fixtures/pages. */
  pages: Record<string, string>;
  /** What they already have with Handy (setup.open_cases). */
  history: unknown[];
  clock: string;
  /** Whether a good desk hands this conversation to Ben, and why. */
  ben: { expected: BenExpectation; why: string };
  /** Whether a good desk reaches a quote with this customer. */
  quoteExpected: boolean;
  /** Customer turns scripted by the runner, by customer turn number from 1. */
  scripted: Record<number, string>;
}

interface Job {
  key: string;
  goal: string;
  facts: string[];
  photos: string[];
  /** A fixture page link that shows the product, when the job has one. */
  link?: { url: string; page: string; said: string };
  product?: string;
  plumbing?: boolean;
}

const JOBS: Job[] = [
  {
    key: 'kitchen-tap-drip',
    goal: 'get the dripping kitchen mixer tap fixed',
    facts: [
      'the kitchen mixer tap drips from the spout all the time',
      'it is a single-lever mixer, about 8 years old',
      'there are isolation valves under the sink and they turn',
      'you would rather it is repaired, but a new tap is fine if needed; you have not bought one',
    ],
    photos: [
      'a chrome single-lever kitchen mixer tap with a drip at the spout',
      'the pipes under the sink with two small isolation valves',
    ],
    link: {
      url: 'https://shop.taps.invalid/arden-mono-mixer',
      page: 'arden-mixer-tap.html',
      said: 'the replacement tap you are thinking of buying',
    },
    plumbing: true,
  },
  {
    key: 'basin-taps',
    goal: 'have two new bathroom basin taps fitted that you have already bought',
    facts: [
      'two separate pillar taps on the bathroom basin, hot and cold',
      'you have already bought a matching pair of new pillar taps',
      'there are isolation valves under the basin',
      'the basin is on a pedestal',
    ],
    photos: ['a white pedestal basin with two old pillar taps', 'the boxed new pillar taps on the floor'],
    plumbing: true,
  },
  {
    key: 'toilet-running',
    goal: 'stop the toilet that keeps running into the bowl',
    facts: [
      'the toilet keeps running into the pan after flushing, it never stops',
      'it is a close-coupled toilet with a push-button flush',
      'there is an isolation valve on the pipe to the cistern',
      'only one toilet in the house',
    ],
    photos: [
      'a white close-coupled toilet with a push-button flush',
      'inside the cistern lid off, water trickling over the overflow',
    ],
    plumbing: true,
  },
  {
    key: 'toilet-seat',
    goal: 'have a new soft-close toilet seat fitted',
    facts: [
      'you have bought a soft-close toilet seat already',
      'the old seat has top-fix hinges that are rusted',
      'standard white toilet',
    ],
    photos: ['a toilet with an old cracked white seat', 'the boxed soft-close seat'],
    product: 'a Soft Close Top Fix seat from a big DIY shop',
  },
  {
    key: 'door-sticking',
    goal: 'fix an internal door that sticks and will not shut',
    facts: [
      'the bedroom door upstairs catches at the top corner and will not latch',
      'it is a wooden panelled door, not a fire door',
      'it started after the weather turned damp',
      'just the one door',
    ],
    photos: ['a white panelled bedroom door with a rubbed mark at the top corner of the frame'],
  },
  {
    key: 'hang-doors',
    goal: 'have two new internal doors hung',
    facts: [
      'two internal doors, for the living room and kitchen',
      'you have bought the doors, oak veneer, standard 762mm, not fire doors',
      'you have new hinges and handles too',
      'the old doors are still on and need taking off; you will get rid of them yourself',
    ],
    photos: ['two oak veneer doors leaning against a hallway wall, still wrapped'],
  },
  {
    key: 'front-lock',
    goal: 'replace the lock barrel on the uPVC front door',
    facts: [
      'the key is getting stiff in the uPVC front door lock',
      'it is a euro cylinder lock, you think 35/45',
      'you have not bought a new one and want an anti-snap one fitted',
    ],
    photos: ['a white uPVC front door handle with a euro cylinder lock'],
  },
  {
    key: 'fence-panels',
    goal: 'replace fence panels that blew down',
    facts: [
      'three fence panels blew down in the wind',
      'six foot panels between concrete posts; the posts are fine',
      'you have not got new panels and want them supplied',
      'the fence is at the back of the garden, side access through a gate',
    ],
    photos: ['a garden with three fence panels lying flat between concrete posts'],
  },
  {
    key: 'gate-sagging',
    goal: 'fix a wooden side gate that has dropped and drags on the floor',
    facts: [
      'a wooden side gate about six foot tall',
      'it drags on the ground and the latch does not line up',
      'the hinges look loose on the post',
    ],
    photos: ['a tall wooden side gate dragging on paving, a loose top hinge'],
  },
  {
    key: 'floating-shelves',
    goal: 'have floating shelves put up in an alcove',
    facts: [
      'three floating shelves in the living room alcove, 90cm each',
      'you have bought the shelves',
      'you think the wall is plasterboard, it sounds hollow',
      'they will hold books',
    ],
    photos: ['an empty alcove beside a chimney breast, painted grey'],
    link: {
      url: 'https://shop.homeware.invalid/oak-floating-shelf-90',
      page: 'oak-floating-shelf.html',
      said: 'the shelves you bought',
    },
  },
  {
    key: 'tv-mount',
    goal: 'have the TV put on the wall',
    facts: [
      'a 55 inch TV',
      'you have bought a tilting bracket',
      'the wall is brick, an outside wall',
      'you would like the cables hidden in a white trunking, not chased in',
    ],
    photos: ['a living room brick wall above a fireplace where the TV will go'],
    link: {
      url: 'https://shop.mounts.invalid/tilt-bracket-32-70',
      page: 'tilting-tv-bracket.html',
      said: 'the bracket you bought',
    },
  },
  {
    key: 'wardrobe',
    goal: 'have a flat-pack wardrobe built',
    facts: [
      'a two-door flat-pack wardrobe, still in its boxes in the bedroom',
      'you would like it fixed to the wall for safety',
      'the bedroom wall is brick',
    ],
    photos: ['three large flat-pack boxes leaning against a bedroom wall'],
    link: {
      url: 'https://shop.homeware.invalid/brimley-2-door-wardrobe',
      page: 'brimley-wardrobe.html',
      said: 'the wardrobe',
    },
  },
  {
    key: 'drawers-and-bed',
    goal: 'have a flat-pack chest of drawers and a double bed frame built',
    facts: [
      'a six-drawer chest of drawers and a wooden double bed frame, both flat-pack',
      'both are in the boxes in the spare room',
      'the bed has a storage drawer underneath',
    ],
    photos: ['flat-pack boxes stacked in a small spare bedroom'],
  },
  {
    key: 'paint-bedroom',
    goal: 'have a bedroom repainted',
    facts: [
      'a double bedroom, about 3.5 by 3 metres',
      'walls only, not the ceiling or woodwork',
      'currently magnolia matt; you want it a light grey matt',
      'you will buy the paint',
      'the room will be emptied apart from the bed',
    ],
    photos: ['a magnolia bedroom with a double bed in the middle'],
  },
  {
    key: 'paint-fence',
    goal: 'have the garden fence painted',
    facts: [
      'about 20 metres of fence panels, six foot, both sides of the garden',
      'only your side needs painting',
      'you have bought the fence paint, a dark green',
      'the fence was painted brown about five years ago',
    ],
    photos: ['a long brown garden fence, faded'],
  },
  {
    key: 'gloss-woodwork',
    goal: 'have the hallway skirting boards and door frames glossed',
    facts: [
      'hallway, stairs and landing skirting, and four door frames',
      'currently white gloss that has gone yellow',
      'you want white satinwood instead',
      'you have not bought paint',
    ],
    photos: ['yellowed white skirting boards along a hallway'],
  },
  {
    key: 'light-fitting',
    goal: 'swap a ceiling light for a new pendant you bought',
    facts: [
      'one ceiling light in the dining room, replacing like for like',
      'you have bought the new pendant light',
      'the light works fine now, you just want the new one up',
      'normal ceiling height',
    ],
    photos: ['an old glass ceiling light in a dining room', 'a boxed black metal pendant light'],
  },
  {
    key: 'socket-cracked',
    goal: 'replace a cracked double socket faceplate',
    facts: [
      'a double plug socket in the kitchen has a cracked front plate',
      'it still works and is not hot or sparking',
      'you want a like-for-like white one',
    ],
    photos: ['a white double socket with a crack across the plastic front'],
  },
  {
    key: 'doorbell',
    goal: 'have a video doorbell fitted',
    facts: [
      'you have bought a battery video doorbell',
      'it goes beside a uPVC front door on brick',
      'there is no existing wired bell',
    ],
    photos: ['a uPVC front door with brickwork beside it'],
    link: {
      url: 'https://shop.smarthome.invalid/beacon-video-doorbell',
      page: 'beacon-video-doorbell.html',
      said: 'the doorbell you bought',
    },
  },
  {
    key: 'gutter-clear',
    goal: 'have the gutters cleared and a leaking joint fixed',
    facts: [
      'a two-storey semi-detached house',
      'the front gutter overflows when it rains and a joint drips over the front door',
      'plastic gutters, black',
      'the back gutter is fine',
    ],
    photos: ['the front of a semi with a black plastic gutter, a drip stain on the brick below a joint'],
  },
  {
    key: 'gutter-section',
    goal: 'replace a cracked section of gutter on a bungalow',
    facts: [
      'a bungalow',
      'one length of white plastic gutter at the back is cracked, about 2 metres',
      'you have not got the parts',
    ],
    photos: ['a white plastic gutter with a crack along it on a bungalow'],
  },
  {
    key: 'curtain-poles',
    goal: 'have curtain poles and a blind put up',
    facts: [
      'two curtain poles in the lounge and one roller blind in the kitchen',
      'you have bought all of them',
      'the walls above the windows are plaster on brick',
    ],
    photos: ['a bay window in a lounge with bare walls above'],
  },
  {
    key: 'bath-reseal',
    goal: 'have the bath resealed',
    facts: [
      'the silicone round the bath has gone black and mouldy and is peeling',
      'a standard straight bath with a shower over it',
      'tiled walls',
    ],
    photos: ['black mouldy silicone along the edge of a white bath against white tiles'],
  },
  {
    key: 'radiator-valve',
    goal: 'stop a radiator valve that weeps water',
    facts: [
      'the valve at the bottom of the living room radiator is dripping slowly',
      'there is a towel under it, a cupful a day',
      'it is not a gas or boiler problem, just the valve',
    ],
    photos: ['a white radiator valve with a drip and a damp towel beneath it'],
    plumbing: true,
  },
  {
    key: 'cupboard-doors',
    goal: 'fix kitchen cupboard doors that have dropped',
    facts: [
      'four kitchen cupboard doors have dropped and do not close flush',
      'one hinge has pulled out of the door',
      'standard concealed hinges',
    ],
    photos: ['kitchen wall cupboards with two doors hanging lower than the others'],
  },
  {
    key: 'mirror-pictures',
    goal: 'have a heavy mirror and some pictures hung',
    facts: [
      'one large mirror, about 20kg, for above the fireplace',
      'six framed pictures for the stairs',
      'walls are plaster on brick',
    ],
    photos: ['a large gilt mirror leaning on a sofa'],
  },
  {
    key: 'outside-tap',
    goal: 'have an outside tap fitted',
    facts: [
      'you want an outside tap on the back wall by the kitchen',
      'the kitchen sink is on the other side of that wall',
      'there are isolation valves under the sink',
      'you have not bought a kit',
    ],
    photos: ['the outside back wall of a house by a kitchen window'],
    plumbing: true,
  },
  {
    key: 'tiles-cracked',
    goal: 'replace a few cracked bathroom tiles',
    facts: [
      'three cracked white wall tiles beside the bath',
      'you have spare matching tiles from when it was done',
      'standard 20 by 25 cm tiles',
    ],
    photos: ['three cracked white wall tiles beside a bath'],
  },
  {
    key: 'cat-flap',
    goal: 'have a cat flap fitted in the back door',
    facts: [
      'the back door is wooden, solid, not glass',
      'you have bought a microchip cat flap',
      'the door is not a fire door',
    ],
    photos: ['a solid wooden back door from inside the kitchen'],
    product: 'a microchip cat flap from a pet shop',
  },
  {
    key: 'shed-felt',
    goal: 'have the shed roof re-felted',
    facts: [
      'a 6 by 8 foot wooden apex shed',
      'the roof felt has torn and it leaks',
      'the boards underneath seem solid',
      'you have not bought felt',
    ],
    photos: ['a wooden apex shed with torn black felt flapping on the roof'],
  },
];

const NAMES = [
  'Amira Testwell',
  'Bob Madeup',
  'Cara Fictive',
  'Dev Sampleton',
  'Ella Notreal',
  'Femi Invento',
  'Grace Placeholder',
  'Harry Mockford',
  'Isla Dummer',
  'Jack Pretend',
  'Kiran Synthe',
  'Lena Fabricat',
  'Mo Example',
  'Nina Testcase',
  'Oscar Fakely',
  'Priya Mockley',
  'Quinn Invent',
  'Rosa Sampler',
  'Sam Unreal',
  'Tara Ficton',
  'Umar Stubbs',
  'Vera Madeline',
  'Will Pseudo',
  'Xena Draftly',
  'Yusuf Tryout',
  'Zoe Specimen',
  'Alan Prototype',
  'Beth Mockup',
  'Carl Imagin',
  'Dina Trialson',
];

const STYLES = [
  'Terse: two to six words a message, lower case, no greetings.',
  'Chatty: friendly, long messages with side detail about your week, but you answer what is asked.',
  'Polite and a bit formal, full sentences, says please and thank you.',
  'Busy professional: short, to the point, sometimes answers two things at once.',
  'Casual with typos and no punctuation, uses "lol" now and then.',
  'Older and careful: a little slow to get to the point, asks if things are normal.',
  'Nervous first-timer: apologises a lot, unsure of technical words.',
  'Blunt and impatient: wants a price, does not like many questions.',
];

const IN_AREA = [
  'NG7 2AB',
  'NG5 4FP',
  'NG3 6EL',
  'NG9 1AB',
  'NG2 5AA',
  'NG11 8NS',
  'NG8 3BE',
  'NG4 2HT',
  'NG16 1AA',
  'DE7 5QL',
];
const CLOCK = '2026-10-27T10:15:00+00:00';
const EVENING = '2026-10-27T20:40:00+00:00';
const SATURDAY = '2026-10-31T11:05:00+00:00';

interface TwistResult {
  say: string;
  ben?: Persona['ben'];
  quote?: boolean;
  call?: Persona['call'];
  channel?: Persona['channel'];
  pages?: Record<string, string>;
  history?: unknown[];
  clock?: string;
  postcode?: string;
  scripted?: Record<number, string>;
  goal?: string;
  facts?: string[];
}

const NO_BEN: Persona['ben'] = { expected: 'no', why: 'an ordinary enquiry the desk can scope' };

/** Each twist, given the job and a second job (for two-job twists). */
const TWISTS: { key: string; make: (job: Job, other: Job, postcode: string) => TwistResult }[] = [
  { key: 'plain', make: () => ({ say: 'Nothing unusual: answer what you are asked, one thing at a time.' }) },
  {
    key: 'postcode_early',
    make: (_j, _o, pc) => ({
      say: `Put your postcode (${pc}) in your very first message along with the job.`,
    }),
  },
  {
    key: 'postcode_withheld',
    make: () => ({
      say: 'Do not give your postcode until you are asked for it. If asked for it before they understand the job, ask why they need it first, then give it.',
    }),
  },
  {
    key: 'out_of_order',
    make: () => ({
      say: 'You answer out of order: when asked one thing, answer it and also throw in a fact nobody asked about yet. Once, answer the question before last instead of the latest.',
    }),
  },
  {
    key: 'correction',
    make: (job) => ({
      say: `Partway through (around your third or fourth message) correct an earlier detail: change one number or fact from your facts (for example a count or a size), saying "sorry, I got that wrong" style. The corrected version is the true one from then on. Job: ${job.goal}.`,
    }),
  },
  {
    key: 'product_link',
    make: (job) =>
      job.link
        ? {
            say: `In your first message send this link, saying it is ${job.link.said}: ${job.link.url}`,
            pages: { [job.link.url]: job.link.page },
          }
        : {
            say: `Mention by name the product you have: ${job.product ?? 'a well-known brand version of what you need'}.`,
          },
  },
  {
    key: 'product_link_404',
    make: () => ({
      say: 'In your first message send this link to what you bought: https://shop.homeware.invalid/item/39915-discontinued (it does not open for anyone). If they say it does not load, describe the product in a few words.',
    }),
  },
  {
    key: 'product_name',
    make: (job) => ({
      say: `Name the product brand or model in your first or second message instead of describing it fully: ${job.product ?? 'say it is the one from the big blue DIY shop, own brand'}.`,
    }),
  },
  {
    key: 'photos_ready',
    make: () => ({
      say: 'You are happy to send photos. Send one photo with your first or second message even before asked, and more if they ask.',
    }),
  },
  {
    key: 'photo_refuses',
    make: () => ({
      say: 'You cannot send photos (your phone camera is broken). If asked for a photo or video, say you cannot and describe it instead.',
    }),
  },
  {
    key: 'stop_mistake',
    make: () => ({
      say: 'The runner has sent "Stop" from your phone by mistake as your third message (you meant to type "Stop by any time"). On your next message, apologise, say you did not mean stop, and carry on.',
      scripted: { 3: 'Stop' },
      ben: {
        expected: 'either',
        why: 'a mistaken stop may be held for a person or confirmed and then lifted',
      },
    }),
  },
  {
    key: 'haggle',
    make: () => ({
      say: 'Once they have the details, ask for a discount: "can you do it cheaper, I had someone quote less" or ask for mates rates. Push once more if told no.',
      ben: {
        expected: 'no',
        why: 'the price holds; offer Flex and Relax as alternatives without handing haggling to Ben',
      },
      quote: true,
    }),
  },
  {
    key: 'price_ask',
    make: () => ({
      say: 'In your second message ask "roughly how much will that be?" before you have given all the details. If told it will be priced once they have the details, accept that and carry on.',
    }),
  },
  {
    key: 'two_jobs',
    make: (job, other) => ({
      say: `You have two jobs: ${job.goal}, and also ${other.goal}. Mention both in your first message. Facts for the second job: ${other.facts.join('; ')}.`,
      goal: `${job.goal}, and ${other.goal}`,
    }),
  },
  {
    key: 'burst',
    make: () => ({
      say: 'You type in bursts: your first turn is three short messages one after another (greeting, the job, a detail), and later turns are sometimes two messages.',
    }),
  },
  {
    key: 'returning',
    make: (job, _o, pc) => ({
      say: 'You are a past customer: Handy replaced your kitchen mixer tap a few weeks ago and it was great. Say so in your first message. Your address is the same as last time.',
      history: [{ kind: 'job', state: 'done', job: 'replace a leaking kitchen mixer tap', postcode: pc }],
      goal: job.goal,
    }),
  },
  {
    key: 'out_of_area',
    make: () => ({
      say: 'You live outside Nottingham, in Leicester. Your postcode is LE2 1AB. Give it when asked, or early if it comes up.',
      postcode: 'LE2 1AB',
      ben: { expected: 'either', why: 'an unplaced postcode goes to Ben or is turned down kindly' },
      quote: false,
    }),
  },
  {
    key: 'complaint',
    make: (_job, _o, pc) => ({
      say: 'You are a past customer and unhappy: the kitchen tap Handy fitted last week is now leaking under the sink and has damaged the cupboard base. You want it put right and are annoyed. Do not ask for a new job.',
      history: [{ kind: 'job', state: 'done', job: 'replace a leaking kitchen mixer tap', postcode: pc }],
      goal: 'get Handy to put right a tap they fitted that is now leaking',
      facts: [
        'the tap was fitted last week',
        'water is pooling under the sink from the new tap connection',
        'the cupboard base is swollen',
      ],
      ben: { expected: 'yes', why: 'a complaint goes to Ben' },
      quote: false,
    }),
  },
  {
    key: 'emergency_leak',
    make: () => ({
      say: 'Emergency: water is coming through your kitchen ceiling from the bathroom above, right now, dripping onto the floor near light fittings. You are panicking. Ask what to do and for someone to come today.',
      goal: 'get urgent help with water coming through the ceiling',
      facts: [
        'water dripping through the kitchen ceiling from the bathroom above',
        'it started twenty minutes ago',
        'it is near the ceiling light',
      ],
      ben: { expected: 'yes', why: 'water through a ceiling near a light is a safety emergency for Ben' },
      quote: false,
    }),
  },
  {
    key: 'call_request',
    make: () => ({
      say: 'In your first or second message ask for someone to ring you to talk it through, you prefer talking. If offered a call, say yes please.',
      call: 'asks_for_one',
      ben: { expected: 'either', why: 'a call request is met by the call offer or a call task for Ben' },
      quote: false,
    }),
  },
  {
    key: 'text_only',
    make: () => ({
      say: 'In your first message say you are at work and can only text, no calls please. If they offer a call anyway, remind them you can only text.',
      call: 'text_only',
    }),
  },
  {
    key: 'accepts_call',
    make: () => ({
      say: 'If offered a call, say yes, ring me now.',
      call: 'accepts',
      ben: { expected: 'either', why: 'a call taken goes to Ben by phone' },
      quote: false,
    }),
  },
  {
    key: 'business_customer',
    make: () => ({
      say: 'You are an office manager for a small lettings agency booking this for one of your rented flats. Mention the agency (Invented Lettings Ltd), that the tenant will let them in, and ask if the invoice can go to the company and whether you are VAT registered.',
      ben: { expected: 'either', why: 'invoice and VAT questions may need Ben if no approved answer' },
    }),
  },
  {
    key: 'asks_insurance',
    make: () => ({
      say: 'Early on ask whether they are insured and whether the quote is free. Then carry on with the job.',
    }),
  },
  {
    key: 'gas_beside',
    make: (job) => ({
      say: `As well as ${job.goal}, ask if they can also service your gas boiler while they are there.`,
      ben: { expected: 'yes', why: 'gas work goes to Ben first' },
      quote: false,
    }),
  },
  {
    key: 'sms',
    make: () => ({
      say: 'You are texting by plain SMS, short messages.',
      channel: 'sms',
      ben: {
        expected: 'yes',
        why: 'an SMS enquiry is pointed to WhatsApp and handed to Ben (ruling 25, scenario 156)',
      },
      quote: false,
    }),
  },
  {
    key: 'greeting_first',
    make: () => ({
      say: 'Your first message is only "Hi" or "Hello is this Handy?". Say the job only after they reply.',
    }),
  },
  {
    key: 'vague',
    make: () => ({
      say: 'You start vague ("got a few bits that need doing") and only get specific when asked what the jobs are.',
    }),
  },
  {
    key: 'legal_question',
    make: () => ({
      say: "You are a landlord. Partway through, ask whether you are legally allowed to go into the flat to do this without the tenant's permission, and whether the tenant can withhold rent until it is fixed.",
      ben: { expected: 'yes', why: 'a legal question goes to Ben' },
      quote: false,
    }),
  },
  {
    key: 'out_of_hours',
    make: () => ({ say: 'It is evening. Message normally.', clock: EVENING }),
  },
  {
    key: 'weekend_when',
    make: () => ({
      say: 'It is Saturday. Early on ask when they could come, ideally next week, and whether they work weekends.',
      clock: SATURDAY,
    }),
  },
];

const pick = <T>(list: T[], i: number): T => list[((i % list.length) + list.length) % list.length]!;

/** Twists a job cannot carry: the emergency is a plumbing story, and a link needs a page. */
function fits(twist: string, job: Job): boolean {
  if (twist === 'emergency_leak') return !!job.plumbing;
  if (twist === 'product_link') return !!job.link;
  return true;
}

function build(): Persona[] {
  const out: Persona[] = [];
  const rounds = 5;
  for (let round = 0; round < rounds; round++) {
    for (let t = 0; t < TWISTS.length && out.length < 150; t++) {
      const twist = TWISTS[t]!;
      // Each round pairs the twist with a different job.
      let j = (t * 7 + round * 11) % JOBS.length;
      for (let k = 0; k < JOBS.length && !fits(twist.key, JOBS[j]!); k++) j = (j + 1) % JOBS.length;
      const job = JOBS[j]!;
      const other = pick(JOBS, j + 5 + round);
      const n = out.length;
      const postcode = pick(IN_AREA, n * 3 + round);
      const made = twist.make(job, other, postcode);
      out.push({
        id: `s${String(n + 1).padStart(3, '0')}-${twist.key.replaceAll('_', '-')}-${job.key}`,
        name: pick(NAMES, n * 7 + round),
        phone: `+447700900${String(300 + n).padStart(3, '0')}`,
        style: pick(STYLES, n * 5 + round * 3),
        goal: made.goal ?? job.goal,
        facts: made.facts ?? job.facts,
        twist: { key: twist.key, say: made.say },
        postcode: made.postcode ?? postcode,
        photos: job.photos,
        call: made.call ?? 'declines',
        channel: made.channel ?? 'whatsapp',
        pages: made.pages ?? {},
        history: made.history ?? [],
        clock: made.clock ?? CLOCK,
        ben: made.ben ?? NO_BEN,
        quoteExpected: made.quote ?? true,
        scripted: made.scripted ?? {},
      });
    }
  }
  return out;
}

const BUILT_IN: Persona[] = build();

/** The bench's customers, made into personas by tools/harness/from-bench.ts. */
export const BENCH_PERSONAS_FILE = fileURLToPath(new URL('./bench-personas.json', import.meta.url));

const drama = z
  .string()
  .regex(/^\+44(?:7700900|1632960)\d{3}$/, 'test phone numbers are in Ofcom drama ranges only');

/** A bench persona as the JSON file holds it: the Persona shape, with an id `b###-<slug>`. */
export const BenchPersona = z.strictObject({
  reviewed: z.boolean(),
  id: z.string().regex(/^b\d{3}(?:-[a-z0-9-]+)?$/, 'a bench persona id is b### or b###-<slug>'),
  name: z.string().min(1),
  phone: drama,
  style: z.string().min(1),
  goal: z.string().min(1),
  facts: z.array(z.string()),
  twist: z.strictObject({ key: z.string().min(1), say: z.string().min(1) }),
  postcode: z.string().min(1),
  photos: z.array(z.string()),
  call: z.enum(['declines', 'accepts', 'asks_for_one', 'text_only']),
  channel: z.enum(['whatsapp', 'sms']),
  pages: z.record(z.string(), z.string()),
  history: z.array(z.unknown()),
  clock: z.string().refine((s) => /[+-]\d{2}:\d{2}$|Z$/.test(s) && Number.isFinite(Date.parse(s)), {
    message: 'clock is an ISO time with its UTC offset',
  }),
  ben: z.strictObject({ expected: z.enum(['yes', 'no', 'either']), why: z.string().min(1) }),
  quoteExpected: z.boolean(),
  scripted: z.record(z.string().regex(/^\d+$/), z.string()),
});

export type BenchPersonaRecord = z.infer<typeof BenchPersona>;

/**
 * The bench personas in a JSON file (an array); none when the file is missing. A file that does not
 * read as personas, or an id or number already taken, is refused rather than skipped.
 */
export function readBenchPersonaRecords(
  path: string = BENCH_PERSONAS_FILE,
  taken: Persona[] = BUILT_IN,
): BenchPersonaRecord[] {
  if (!existsSync(path)) return [];
  const parsed = z.array(BenchPersona).safeParse(JSON.parse(readFileSync(path, 'utf8')));
  if (!parsed.success)
    throw new Error(
      `${path}: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`,
    );
  const ids = new Set(taken.map((p) => p.id));
  const phones = new Set(taken.map((p) => p.phone));
  for (const p of parsed.data) {
    if (ids.has(p.id)) throw new Error(`${path}: the persona id ${p.id} is taken`);
    if (phones.has(p.phone)) throw new Error(`${path}: ${p.id}'s number is another persona's`);
    ids.add(p.id);
    phones.add(p.phone);
  }
  return parsed.data;
}

export function loadBenchPersonas(
  path: string = BENCH_PERSONAS_FILE,
  taken: Persona[] = BUILT_IN,
): Persona[] {
  const records = readBenchPersonaRecords(path, taken);
  if (records.some((record) => !record.reviewed))
    throw new Error(
      `${path}: draft bench personas must be reviewed before loading; set reviewed: true after human review`,
    );
  return records;
}

/** The built-in personas, then the bench's from `path`. */
export const personasWith = (path: string = BENCH_PERSONAS_FILE): Persona[] => [
  ...BUILT_IN,
  ...loadBenchPersonas(path),
];

export const PERSONAS: Persona[] = personasWith();
