/** Invented answers for the screens' tests, in the contract's shapes. Nobody here is real. */
import {
  ROLE_CAPABILITIES,
  type AssignedJobCard,
  type ExceptionItem,
  type HandymanQuoteView,
  type JobCard,
  type JobSheet,
  type MeView,
  type OfferCard,
  type OfferTrail,
  type Role,
} from '@handy-os/contracts';

/** The moment the tests' clock stands at: 11:00 in Nottingham. */
export const NOW = new Date('2026-10-06T10:00:00Z');
export const BUSINESS_ID = '11111111-1111-4111-8111-111111111111';

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
export const minutesAgo = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000).toISOString();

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
  payPence: null,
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
    { name: 'Grout, white', quantity: 2, unit: 'kg' },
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

export const unassigned = (n: number, waitedMinutes: number, offers: OfferTrail[]): ExceptionItem => ({
  id: `unassigned:${uuid(n)}`,
  kind: 'unassigned',
  job: job(n, { title: offers.length ? 'Repair the garden fence' : 'Replace a cracked window pane' }),
  customerName: 'Test Customer',
  since: minutesAgo(waitedMinutes),
  urgency: 60,
  assignee: 'desk',
  reason: offers.length ? 'offers_ran_out' : 'nobody_to_offer',
  offers,
  handymen: [{ partyId: uuid(901), name: 'Test Handyman' }],
});
