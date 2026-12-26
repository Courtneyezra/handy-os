/**
 * The tree surgeon pages' words: the landing page at /tree-surgeon and a page for each town under it.
 * No page types a price, a "from" figure or a rate: a tree job is priced from the customer's photos.
 */
import type { TreeContent } from '../landing/config';

/**
 * What the pages may say about the team and its insurance. Each is empty until the publish step has
 * the team's papers and the insurer's answer in hand; an empty claim is left off every page.
 */
export const TREE_CLAIMS = {
  /** The team's qualification, such as its chainsaw certificates, as one short phrase. */
  team: '',
  /** What the insurance covers for tree work, as one short phrase. */
  insurance: '',
};

/** Starts the message of every tree enquiry, from the form and from WhatsApp, so the desk can tell it is tree work. */
export const TREE_ENQUIRY_PREFIX = 'Tree work: ';

export const TREE_PATH = 'tree-surgeon';
export const TREE_TITLE = 'Tree Surgeon and Tree Removal in Nottingham';
export const TREE_DESCRIPTION =
  'Tree removal, stump grinding, pruning, crown reduction and hedge cutting across Nottingham and nearby towns. Send a photo on WhatsApp: we check the tree is not protected, then send one fixed price.';

export type TreeRecords = 'map' | 'request';

export interface TreeTown {
  slug: string;
  name: string;
  /** The postcode district. */
  postcode: string;
  council: string;
  /** `map`: the council publishes an online map of its protected trees. `request`: we ask it. */
  records: TreeRecords;
  nearby: string[];
  /** What is true of the town and its trees' rules, in two or three sentences. */
  local: string;
  question: { q: string; a: string };
}

export const TREE_TOWNS: readonly TreeTown[] = [
  {
    slug: 'west-bridgford',
    name: 'West Bridgford',
    postcode: 'NG2',
    council: 'Rushcliffe Borough Council',
    records: 'request',
    nearby: ['ruddington', 'radcliffe-on-trent', 'clifton'],
    local:
      'West Bridgford sits just across the River Trent from the city and is Rushcliffe’s largest town. Many of its older streets have mature trees in long back gardens, often with no side access, so a tree usually comes down in sections.',
    question: {
      q: 'Can you get a tree out of a West Bridgford back garden with no side access?',
      a: 'Usually, yes. It comes down in sections and goes out through the house or over the fence by agreement. Tell us how we get in when you send your photos.',
    },
  },
  {
    slug: 'beeston',
    name: 'Beeston',
    postcode: 'NG9',
    council: 'Broxtowe Borough Council',
    records: 'request',
    nearby: ['wollaton', 'stapleford', 'clifton'],
    local:
      'Beeston is Broxtowe’s main town, between Nottingham and the River Trent. Its terraced and semi-detached streets mean a tree often stands close to a neighbour’s fence or a shared drive, which we plan for before we price.',
    question: {
      q: 'Does a tree next to my Beeston neighbour’s fence need their agreement?',
      a: 'The branches over your side are yours to deal with, but a tree standing on the boundary may belong to both of you. Tell us where it stands and we will say what to agree first.',
    },
  },
  {
    slug: 'arnold',
    name: 'Arnold',
    postcode: 'NG5',
    council: 'Gedling Borough Council',
    records: 'map',
    nearby: ['mapperley', 'carlton', 'hucknall'],
    local:
      'Arnold is Gedling’s biggest town, on the northern edge of Nottingham. Gedling publishes a map of its protected trees, so we can check your address against it before anything is priced.',
    question: {
      q: 'How do you check whether my Arnold tree is protected?',
      a: 'We look your address up on Gedling’s online map of tree protection orders and ask the council about your street’s conservation status. We tell you what we find before we price the job.',
    },
  },
  {
    slug: 'carlton',
    name: 'Carlton',
    postcode: 'NG4',
    council: 'Gedling Borough Council',
    records: 'map',
    nearby: ['arnold', 'mapperley', 'radcliffe-on-trent'],
    local:
      'Carlton lies east of Nottingham in Gedling’s area. Its older streets include many large garden trees, and the council’s online map lets us see whether one of them has a protection order.',
    question: {
      q: 'Can I take down a conifer in my Carlton garden?',
      a: 'Often yes, but check first: a conifer can have a protection order or stand in a conservation area. We check both for your address and tell you what consent is needed, if any.',
    },
  },
  {
    slug: 'hucknall',
    name: 'Hucknall',
    postcode: 'NG15',
    council: 'Ashfield District Council',
    records: 'map',
    nearby: ['arnold', 'mansfield', 'wollaton'],
    local:
      'Hucknall is a town in Ashfield, north of Nottingham. Ashfield publishes its protected trees on an online map, which we search for your address before we price the work.',
    question: {
      q: 'Is a Hucknall garden tree covered by Ashfield’s protection orders?',
      a: 'Only if the council has made an order on it, or the garden is in a conservation area. We search Ashfield’s map for your address and tell you the answer.',
    },
  },
  {
    slug: 'mapperley',
    name: 'Mapperley',
    postcode: 'NG3',
    council: 'Gedling Borough Council',
    records: 'map',
    nearby: ['arnold', 'carlton', 'wollaton'],
    local:
      'Mapperley is a hilltop suburb north-east of the city centre. Its Victorian and later villas often have tall trees at the front, and Gedling’s online map shows which carry a protection order.',
    question: {
      q: 'Does a front garden tree in Mapperley need the council’s consent to come down?',
      a: 'Only when it has a protection order or the house is in a conservation area. We check Gedling’s map and tell you before we book any work.',
    },
  },
  {
    slug: 'wollaton',
    name: 'Wollaton',
    postcode: 'NG8',
    council: 'Nottingham City Council',
    records: 'map',
    nearby: ['beeston', 'clifton', 'mapperley'],
    local:
      'Wollaton is in the city, west of the centre, and Nottingham City Council keeps its protected-tree records. The city publishes a map of them, so we can check your tree against it from your address.',
    question: {
      q: 'Are there many protected trees in Wollaton?',
      a: 'Protection orders are made tree by tree, so it is worth checking every time. We search Nottingham City Council’s map for your address before we price.',
    },
  },
  {
    slug: 'clifton',
    name: 'Clifton',
    postcode: 'NG11',
    council: 'Nottingham City Council',
    records: 'map',
    nearby: ['west-bridgford', 'ruddington', 'wollaton'],
    local:
      'Clifton is a suburb on the south side of the city, and Nottingham City Council keeps its protected-tree records. Most of its gardens are open to the road, so access is usually easy.',
    question: {
      q: 'Do I need to tell the council before felling a tree in Clifton?',
      a: 'Only if the tree has a protection order or your street is in a conservation area. We check the city’s map for you, and tell you what notice is needed.',
    },
  },
  {
    slug: 'stapleford',
    name: 'Stapleford',
    postcode: 'NG9',
    council: 'Broxtowe Borough Council',
    records: 'request',
    nearby: ['beeston', 'ilkeston', 'long-eaton'],
    local:
      'Stapleford is a Broxtowe town west of Beeston. Broxtowe answers questions about protected trees by email, so we ask the council about your address and pass on its reply.',
    question: {
      q: 'How long does it take to find out whether my Stapleford tree is protected?',
      a: 'We email Broxtowe with your address when you send your photos. Replies are not instant, so we tell you when we have asked and when the council has answered.',
    },
  },
  {
    slug: 'bingham',
    name: 'Bingham',
    postcode: 'NG13',
    council: 'Rushcliffe Borough Council',
    records: 'request',
    nearby: ['radcliffe-on-trent', 'west-bridgford', 'ruddington'],
    local:
      'Bingham is a market town in the Vale of Belvoir, in Rushcliffe. Rushcliffe answers questions about protected trees on request, so we ask it about your address.',
    question: {
      q: 'Do you cover the villages around Bingham?',
      a: 'Yes, when they are within reach. Send a photo and your postcode and we will say whether we can get to you.',
    },
  },
  {
    slug: 'radcliffe-on-trent',
    name: 'Radcliffe-on-Trent',
    postcode: 'NG12',
    council: 'Rushcliffe Borough Council',
    records: 'request',
    nearby: ['bingham', 'west-bridgford', 'carlton'],
    local:
      'Radcliffe-on-Trent is a large village in Rushcliffe, east of West Bridgford. Older parts of the village sit in conservation areas, and Rushcliffe tells us on request whether an order covers your tree.',
    question: {
      q: 'Is my Radcliffe-on-Trent home in a conservation area?',
      a: 'Some streets are. We ask Rushcliffe about your address, and if it is, we tell you the six weeks’ notice the council needs before most tree work.',
    },
  },
  {
    slug: 'ruddington',
    name: 'Ruddington',
    postcode: 'NG11',
    council: 'Rushcliffe Borough Council',
    records: 'request',
    nearby: ['west-bridgford', 'clifton', 'bingham'],
    local:
      'Ruddington is a village in Rushcliffe, south of the city. Its old village centre has a conservation area, and Rushcliffe tells us on request whether your tree is covered by an order.',
    question: {
      q: 'Can I prune a tree in the Ruddington village centre myself?',
      a: 'In a conservation area, most pruning also needs six weeks’ notice to the council. We check your address first, and tell you if notice is needed.',
    },
  },
  {
    slug: 'mansfield',
    name: 'Mansfield',
    postcode: 'NG18',
    council: 'Mansfield District Council',
    records: 'map',
    nearby: ['hucknall', 'arnold'],
    local:
      'Mansfield is the main town of its district, north of Nottingham. Mansfield District Council publishes an online map of protected trees, which we search for your address.',
    question: {
      q: 'Does Mansfield District Council publish its protected trees?',
      a: 'Yes, on an online map. We check your address against it, then tell you whether the tree is protected before we price.',
    },
  },
  {
    slug: 'derby',
    name: 'Derby',
    postcode: 'DE1',
    council: 'Derby City Council',
    records: 'request',
    nearby: ['long-eaton', 'ilkeston', 'stapleford'],
    local:
      'Derby is a city of its own, west of Nottingham. Derby City Council answers questions about protected trees by email or phone, so we ask it about your address and pass its answer on.',
    question: {
      q: 'Do you work in Derby as well as Nottingham?',
      a: 'Yes. A Derby tree is checked against Derby City Council’s records, not Nottingham’s. Send a photo and your postcode and we will say when we can come.',
    },
  },
  {
    slug: 'long-eaton',
    name: 'Long Eaton',
    postcode: 'NG10',
    council: 'Erewash Borough Council',
    records: 'request',
    nearby: ['ilkeston', 'stapleford', 'derby'],
    local:
      'Long Eaton is in Erewash, on the Derbyshire side of the border with Nottinghamshire. We ask Erewash Borough Council about your address, because its tree records can differ from the council next door.',
    question: {
      q: 'Which council decides about trees in Long Eaton?',
      a: 'Erewash Borough Council, not a Nottinghamshire one. We ask it about your address and tell you what it says before we price.',
    },
  },
  {
    slug: 'ilkeston',
    name: 'Ilkeston',
    postcode: 'DE7',
    council: 'Erewash Borough Council',
    records: 'request',
    nearby: ['long-eaton', 'stapleford', 'beeston'],
    local:
      'Ilkeston is Erewash’s second town, on the Derbyshire side of the border. We ask Erewash Borough Council whether an order covers your tree, and send you what it says.',
    question: {
      q: 'Can you take a tree down on an Ilkeston estate with narrow access?',
      a: 'Usually, yes. The tree comes down in sections and the waste is carried out by hand if a vehicle cannot reach. Tell us about the access when you send your photos.',
    },
  },
];

export const treeTown = (slug: string): TreeTown | undefined => TREE_TOWNS.find((t) => t.slug === slug);

export function townRecordsLine(town: TreeTown): string {
  return town.records === 'map'
    ? `${town.council} publishes an online map of its protected trees. Before we price your job we search it for your address, and check whether your street is in a conservation area.`
    : `${town.council} does not publish a map of its protected trees, so we ask the council about your address before we price your job, and check whether your street is in a conservation area.`;
}

/** The enquiry's WhatsApp opening for a place, marking it as tree work. */
export const treeWhatsAppText = (place?: string): string =>
  `${TREE_ENQUIRY_PREFIX}here is a photo of ${place ? `a tree in ${place}` : 'the tree'}`;

/** The questions every tree page answers; a town page adds its own. */
export function commonQuestions(place: string, brand: string): { q: string; a: string }[] {
  const who = TREE_CLAIMS.team
    ? ` ${TREE_CLAIMS.team.charAt(0).toUpperCase()}${TREE_CLAIMS.team.slice(1)}${/[.!?]$/.test(TREE_CLAIMS.team) ? '' : '.'}`
    : '';
  return [
    {
      q: `Do I need permission to cut down a tree in ${place}?`,
      a: 'Only if it has a tree protection order or you live in a conservation area. We check both for your address before we price the job.',
    },
    {
      q: 'How much does tree removal cost?',
      a: 'It depends on the tree’s height, what is near it and whether the stump goes too. Send photos and we will give you one fixed price, with taking everything away included.',
    },
    {
      q: 'Can you cut trees in spring and summer?',
      a: 'Yes, after checking for nesting birds. If a nest is active, the work waits until the birds have gone.',
    },
    ...(TREE_CLAIMS.team
      ? [
          {
            q: 'Who does the work?',
            a: `Tree surgeons working for ${brand}. Our name is on your quote.${who}`,
          },
        ]
      : []),
  ];
}

/** The landing page's words. */
export const treeWork: TreeContent = {
  enquiryPrefix: TREE_ENQUIRY_PREFIX,
  hero: {
    eyebrow: 'Tree work across Nottingham',
    town: 'Nottingham',
    kind: 'Tree Surgeons',
    services: 'Tree removal • Stump grinding • Pruning • Hedge cutting',
    lede: 'Send us a photo of the tree on WhatsApp. We check it isn’t protected, then send you a fixed price before anyone starts.',
    call: 'Call Now',
    photo: 'WhatsApp a photo',
    trust: ['Protection orders checked', 'Waste taken away', 'Fixed price before work'],
  },
  form: {
    badge: 'Send us your tree',
    heading: 'Get a fixed price for your tree',
    lead: 'Tell us about the tree. We check your council’s records, then call you back with a price.',
    placeholder: 'What needs doing? (e.g. take down a conifer by the fence, grind a stump)',
    label: 'What needs doing?',
    postcode: 'Postcode',
    phone: 'Phone number',
    photo: 'Add photos of the whole tree on WhatsApp',
    missing: 'Please describe the tree, enter your postcode, and provide a phone number.',
    button: 'Request a price',
    sent: 'Thanks! We will check your tree and contact you at',
  },
  before: {
    heading: 'Before anyone cuts',
    lead: 'We check the rules so you don’t break them. Cutting a protected tree without consent is a criminal offence, so we look your address up before we price the job.',
    items: [
      {
        title: 'Tree protection orders',
        text: 'We check your council’s records for an order on the tree. If there is one, we tell you what consent you need before any work.',
      },
      {
        title: 'Conservation areas',
        text: 'Most tree work in a conservation area needs six weeks’ notice to the council. We tell you if your home is in one.',
      },
      {
        title: 'Nesting birds',
        text: 'Active nests are protected by law. In nesting season we check the tree for nests before work starts.',
      },
    ],
  },
  steps: {
    heading: 'Three steps to a cleared garden',
    lead: 'No site visit unless the photos can’t show us enough.',
    steps: [
      {
        title: 'Send photos',
        text: 'The whole tree, with something beside it for scale, and how we get to it.',
      },
      {
        title: 'Fixed price',
        text: 'We check the council’s records, then send one price that includes taking everything away.',
      },
      {
        title: 'Cut and cleared',
        text: 'On your booked day the tree comes down, safely and in sections where space is tight.',
      },
    ],
  },
  work: {
    heading: 'Tree work, start to finish',
    lead: 'Every price is fixed for your tree, worked out from your photos.',
    items: [
      { title: 'Tree removal', text: 'Felled whole, or taken down in sections near houses and fences.' },
      { title: 'Stump grinding', text: 'Ground out below the surface so you can turf or plant.' },
      { title: 'Waste taken away', text: 'Branches, logs and chippings cleared the same day.' },
      {
        title: 'Pruning and crown reduction',
        text: 'Thinned or cut back to let light in, to good-practice standards.',
      },
      { title: 'Hedge cutting', text: 'Trimmed or reduced in height, waste cleared.' },
    ],
  },
  areas: {
    heading: 'Tree surgeons near you',
    lead: 'Each town has its own page, with the council that checks its protected trees.',
  },
  faq: { heading: 'Questions about tree work' },
  cta: {
    headline: 'Got a tree that needs to come down?',
    sub: 'Send us a photo. We’ll check it and send a fixed price.',
    photo: 'WhatsApp a photo',
    call: 'Call',
  },
};
