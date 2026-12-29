/** Invented answers for the screens' tests, in the contract's shapes. Nobody here is real. */
import {
  FOUNDER_FUNNEL_STEPS,
  ROLE_CAPABILITIES,
  type AssignedJobCard,
  type DeskHandyman,
  type DeskHomeView,
  type ExceptionItem,
  type FeedPicksView,
  type FeedPostView,
  type HandymanQuoteView,
  type FounderMonth,
  type FounderView,
  type FounderWeek,
  type JobCard,
  type JobSheet,
  type MeView,
  type OfferCard,
  type OfferTrail,
  type QuoteShowcaseView,
  type Role,
  type UnassignedReason,
} from '@handy-os/contracts';

/** The moment the tests' clock stands at: 11:00 in Nottingham. */
export const NOW = new Date('2026-10-06T10:00:00Z');
export const BUSINESS_ID = '11111111-1111-4111-8111-111111111111';

export const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
export const minutesAgo = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000).toISOString();

/** A handyman as Ben's list holds him: active, signed in, a Nottingham base, nothing on file. */
export const deskHandyman = (over: Partial<DeskHandyman> & Pick<DeskHandyman, 'partyId'>): DeskHandyman => ({
  name: 'Test Handyman',
  stage: 'onboarded',
  active: true,
  mobile: '+447700900111',
  email: null,
  skills: ['general_fixing', 'plumbing'],
  basePostcode: 'NG5 1AA',
  basePoint: null,
  radiusMiles: 15,
  rates: null,
  login: { state: 'signed_in', expiresAt: null },
  identityOnFile: false,
  insuranceOnFile: false,
  insuranceExpiresOn: null,
  approvedAt: null,
  insuredUntil: null,
  taxProfileOnFile: false,
  cis: null,
  payoutRecipients: [],
  maskedNumber: null,
  photoUrl: null,
  intro: null,
  profileGaps: [],
  abilityYes: [],
  ...over,
});

export const meAs = (role: Role, displayName = 'Test Person'): MeView => ({
  businessId: BUSINESS_ID,
  businessName: 'Handy Services',
  partyId: uuid(900),
  displayName,
  roles: [role],
  capabilities: [...ROLE_CAPABILITIES[role]],
});

export const job = (n: number, over: Partial<JobCard> = {}): JobCard => ({
  jobId: uuid(n),
  title: `Test job ${n}`,
  stage: 'scoping',
  area: 'Nottingham NG2',
  estimatedMinutes: 240,
  photoCount: 2,
  materialCount: 2,
  createdAt: minutesAgo(300),
  ...over,
});

export const offerCard = (n: number, over: Partial<OfferCard> = {}): OfferCard => ({
  offerId: uuid(100 + n),
  job: job(n),
  offeredAt: minutesAgo(10),
  expiresAt: minutesAgo(-20),
  paused: false,
  workingSecondsLeft: 1200,
  workingSecondsTotal: 1800,
  clockAt: minutesAgo(0),
  skills: ['general'],
  distanceMiles: 2,
  distanceFromDistrict: false,
  outsideRadiusMiles: null,
  payPence: 5000,
  payMinutes: 240,
  materialsBackPence: null,
  ...over,
});

/** A draft quote as the handyman sees it: his pay, the step, and no customer price. */
export const handymanQuote = (jobId: string, over: Partial<HandymanQuoteView> = {}): HandymanQuoteView => ({
  jobId,
  quoteId: uuid(50),
  versionId: uuid(51),
  versionNo: 1,
  status: 'draft',
  editable: true,
  pendingDecision: false,
  payPence: 7500,
  maxSteps: 1,
  lines: [
    {
      lineKey: 'line_1',
      description: 'Replace the tap cartridge',
      assumptions: ['The isolation valve works'],
      notIncluded: ['A new tap'],
      minutes: 45,
      aiMinutes: 45,
      stepMinutes: 15,
      allowedLowMinutes: 30,
      allowedHighMinutes: 60,
      materials: [{ skuCode: 'MAT-TAP-CART-35', name: 'Tap cartridge', quantity: 1, receipt: false }],
    },
  ],
  catalogue: [
    { skuCode: 'MAT-PTFE', name: 'PTFE tape' },
    { skuCode: 'MAT-TAP-CART-35', name: 'Tap cartridge' },
  ],
  rates: {
    source: 'business',
    materialsMarkupPercent: 15,
    lines: [{ lineKey: 'line_1', payPencePerHour: 2500 }],
  },
  ...over,
});

export const assigned = (n: number, over: Partial<AssignedJobCard> = {}): AssignedJobCard => ({
  ...job(n),
  customerName: 'Test Customer',
  assignedAt: minutesAgo(200),
  ...over,
});

export const trail = (rank: number, over: Partial<OfferTrail> = {}): OfferTrail => ({
  offerId: uuid(200 + rank),
  contractorName: rank === 1 ? 'Test Handyman' : 'Test Handyman Two',
  rank,
  offeredAt: minutesAgo(150 - rank * 30),
  expiresAt: minutesAgo(120 - rank * 30),
  awaitingDays: false,
  response: 'declined',
  respondedAt: minutesAgo(140 - rank * 30),
  ...over,
});

export const sheet = (over: Partial<JobSheet> = {}): JobSheet => ({
  job: job(1, {
    title: 'Re-grout the bathroom tiles',
    stage: 'quoted',
    area: 'Nottingham NG3',
    estimatedMinutes: 210,
  }),
  viewer: 'assigned',
  scope: { summary: 'Rake out and re-grout the tiles round the bath.', version: 1 },
  tasks: [
    {
      taskId: uuid(301),
      title: 'Rake out the old grout',
      trade: null,
      estimatedMinutes: 90,
      status: 'pending',
    },
    { taskId: uuid(302), title: 'Re-grout and seal', trade: null, estimatedMinutes: 120, status: 'pending' },
  ],
  materials: [
    { name: 'Grout, white', quantity: 2, unit: 'kg', unitCostPence: 650 },
    { name: 'Sanitary silicone', quantity: 1, unit: 'tube' },
  ],
  photos: [
    { documentId: uuid(401), kind: 'customer_photo', url: null },
    { documentId: uuid(402), kind: 'customer_photo', url: null },
  ],
  visit: {
    customerName: 'Test Customer',
    address: { line1: '3 Example Road', line2: null, town: 'Nottingham', postcode: 'NG3 1AA' },
    accessNotes: 'Side gate is unlocked.',
    parkingNotes: 'On the street, outside.',
  },
  lead: { partyId: uuid(900), name: 'Test Handyman', assignedAt: minutesAgo(200) },
  offers: [],
  timeline: [],
  ...over,
});

export const unassigned = (
  n: number,
  waitedMinutes: number,
  offers: OfferTrail[],
  reason?: UnassignedReason,
): ExceptionItem => ({
  id: `unassigned:${uuid(n)}`,
  kind: 'unassigned',
  job: job(n, { title: offers.length ? 'Repair the garden fence' : 'Replace a cracked window pane' }),
  customerName: 'Test Customer',
  since: minutesAgo(waitedMinutes),
  urgency: 60,
  assignee: 'desk',
  reason: reason ?? (offers.length ? 'offers_ran_out' : 'nobody_to_offer'),
  offers,
  handymen: [{ partyId: uuid(901), name: 'Test Handyman' }],
});

const emptyRate = { rate: null, numerator: 0, denominator: 0, jobs: [] };

function emptyWeek(from: string, to: string): FounderWeek {
  return {
    from,
    to,
    untouched: emptyRate,
    touched: [],
    enquiries: { count: 0, jobs: [] },
    quoteToBooking: emptyRate,
    firstReply: { seconds: null, jobs: [] },
    enquiryToQuote: { seconds: null, jobs: [] },
    funnel: FOUNDER_FUNNEL_STEPS.map((label) => ({ label, count: 0, jobs: [] })),
    largestDrop: null,
    channels: [],
    flexible: { booked: { count: 0, jobs: [] }, picked: { count: 0, jobs: [] } },
    ring: {
      linePence: 100_000,
      rung: { quotes: 0, paid: 0 },
      notRung: { quotes: 0, paid: 0 },
      rest: { quotes: 0, paid: 0 },
    },
    handymen: {
      firstTook: emptyRate,
      typicalAnswer: { seconds: null, jobs: [] },
      draftedAsIs: emptyRate,
      sentWithoutMedia: emptyRate,
      neededBen: { count: 0, jobs: [] },
    },
  };
}

function emptyMonth(from: string, to: string): FounderMonth {
  const unavailable = { available: false, count: null, jobs: [], people: [] };
  const zero = { available: true, count: 0, jobs: [], people: [] };
  return {
    from,
    to,
    reviews: unavailable,
    rework: unavailable,
    repeatCustomers: zero,
    roster: zero,
    rosterNew: zero,
  };
}

/** The last closed week and month, with nothing in them. */
export function emptyFounderView(): FounderView {
  return {
    growthDraftsWaiting: 0,
    week: emptyWeek('2026-09-28', '2026-10-04'),
    previousWeek: emptyWeek('2026-09-21', '2026-09-27'),
    month: emptyMonth('2026-09-01', '2026-09-30'),
    previousMonth: emptyMonth('2026-08-01', '2026-08-31'),
    waitingForHandyman: [],
    honouredBelowFloor: [],
    founderRefunds: [],
  };
}

/** Ben's home with nothing on it: the week of the tests' clock, no team, no work. */
export function emptyDeskHome(over: Partial<DeskHomeView> = {}): DeskHomeView {
  return {
    at: NOW.toISOString(),
    day: '2026-10-06',
    week: ['2026-10-05', '2026-10-06', '2026-10-07', '2026-10-08', '2026-10-09'],
    flow: (['new', 'chatting', 'quote', 'sent', 'booked'] as const).map((stage) => ({
      stage,
      count: 0,
      stuck: 0,
      jobs: [],
    })),
    pipeline: [],
    numbers: { needsYou: 0, enquiriesToday: 0, weekBookedPercent: null, bookedThisWeekPence: 0 },
    proposals: [],
    judgement: [],
    quietQuotes: [],
    rings: [],
    callbacks: [],
    done: [],
    team: [],
    unheld: [],
    ...over,
  };
}

/** The quote page's showcase as the desk keeps it: nothing on file unless a test says so. */
export const quoteShowcase = (over: Partial<QuoteShowcaseView> = {}): QuoteShowcaseView => ({
  reviews: null,
  gallery: [],
  hero: null,
  team: [],
  videos: [],
  ...over,
});

/** A job on the Feed, untimed, as a handyman with no part in it sees it: one part, no pictures, no picks. */
export const feedPost = (n: number, over: Partial<FeedPostView> = {}): FeedPostView => ({
  id: uuid(n),
  kind: 'job',
  status: 'live',
  title: 'Taps fixed, shelves up',
  body: null,
  district: 'NG5',
  postedAt: minutesAgo(30),
  media: [],
  parts: [{ part: 0, title: 'Fix a dripping tap', yourMinutes: null, guesses: [], estimateMinutes: null }],
  timedBy: 3,
  yours: false,
  guessed: false,
  revealed: false,
  actualMinutes: null,
  yourTotalMinutes: null,
  totals: [],
  reactions: null,
  commentCount: 0,
  latestComment: null,
  ...over,
});

/** One line: two washers at £1.50, a £4 sealant allowance, and a shelf the customer supplies. */
export const feedMaterials = (): FeedPicksView['materials'] => ({
  lines: [
    {
      lineKey: 'tap',
      description: 'Fix a dripping tap',
      costPence: 700,
      items: [
        {
          ref: 'washer',
          name: 'Tap washer',
          quantity: 2,
          unitCostPence: 150,
          estimate: false,
          customerSupplies: false,
        },
        {
          ref: null,
          name: 'Sealant',
          quantity: 1,
          unitCostPence: 400,
          estimate: true,
          customerSupplies: false,
        },
        {
          ref: 'shelf',
          name: 'Oak shelf',
          quantity: 1,
          unitCostPence: 2000,
          estimate: false,
          customerSupplies: true,
        },
      ],
    },
  ],
  costPence: 700,
});

/** The picks block on a job's post: nothing he can do unless a test says so. His pay is £143.50. */
export const feedPicks = (over: Partial<FeedPicksView> = {}): FeedPicksView => ({
  jobId: uuid(50),
  state: 'unavailable',
  action: 'none',
  why: null,
  urgent: false,
  priority: false,
  handyPayPence: 14350,
  day: null,
  slot: null,
  flexible: null,
  yourClaim: null,
  barredUntil: null,
  materials: feedMaterials(),
  ...over,
});

/** A job nobody has booked yet: nothing for him to do. */
export const feedPicksOpen = (over: Partial<FeedPicksView> = {}): FeedPicksView =>
  feedPicks({ state: 'open', ...over });

/** A job a payment has just booked to him, his to hand back until the time given. */
export const feedPicksBooked = (handBackUntil: string, over: Partial<FeedPicksView> = {}): FeedPicksView =>
  feedPicks({
    state: 'claimed',
    action: 'hand_back',
    why: 'held_by_you',
    day: '2026-12-03',
    slot: 'am',
    yourClaim: { day: '2026-12-03', slot: 'am', dropBars: true, handBackUntil },
    ...over,
  });

/** A paid job waiting to be claimed: his pay and the customer's day, never her price. */
export const feedPicksClaimable = (over: Partial<FeedPicksView> = {}): FeedPicksView =>
  feedPicks({
    state: 'claimable',
    action: 'claim',
    day: '2026-12-03',
    slot: 'am',
    ...over,
  });
