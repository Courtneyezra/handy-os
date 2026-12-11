import {
  TENANT_PICK_API_PATH,
  TenantPickView,
  VISIT_REPORT_API_PATH,
  VisitReportView,
  tenantPickPath,
  visitReportPath,
} from '@handy-os/contracts';

/** The part of the fixture host's `/__e2e/fixture` answer the addresses are built from. */
export interface Fixture {
  businessId: string;
  quote: { token: string };
  choice: { token: string };
  dashboard: { jobs: { worktop: string } };
  customerPage: { instant: { token: string }; guide: { token: string } };
  landlord: { elm: string };
  landlordApproval: { saved: { token: string; jobId: string; propertyId: string } };
  handymen: { diary: string };
}

export interface Shot {
  name: string;
  path: (fixture: Fixture) => string;
  /** The fixture login the app is opened as; a customer's link needs none. */
  person?: 'owner' | 'operator' | 'handyman' | 'landlord' | 'planLandlord';
  /** A staff screen in the light colours, chosen in the desk's Settings; left out, it is dark. */
  light?: true;
  /** Reads the command answers itself, for a link no fixture makes: the API path asked, the JSON given. */
  answers?: Record<string, unknown>;
  /** Pictures the command serves itself: the address asked, the repository file given. */
  pictures?: Record<string, string>;
}

const as = (person: Shot['person'], paths: Record<string, string>): Shot[] =>
  Object.entries(paths).map(([name, path]) => ({ name, person, path: () => path }));
const light = (shots: Shot[]): Shot[] =>
  shots.map((shot) => ({ ...shot, name: `${shot.name}-light`, light: true }));

/** The founder's own pages, which wear the staff look in both its colours. */
const FOUNDER_OWN = {
  week: '/founder',
  'who-books': '/founder/bookings',
  settings: '/founder/settings',
  scoreboard: '/founder/scoreboard',
};

/** One handyman's facts, in the place of his record. */
const teamDetails: Shot = {
  name: 'team-details',
  person: 'operator',
  path: (f) => `/desk/team/${f.handymen.diary}/details`,
};

// No fixture makes a tenant's pick-a-day link or a visit report's link, so each page's one read is
// answered here: an invented view, checked against the contract the API answers by.
const PICK_TOKEN = 'photo-tenant-pick-a-day'.padEnd(38, '0');
const REPORT_TOKEN = 'photo-home-visit-report'.padEnd(44, '0');
const MOULD = '/__photo/mould-on-grout.jpg';
const TENANT_PICK = TenantPickView.parse({
  state: 'open',
  jobTitle: 'Kitchen tap drips',
  business: 'Handy Services',
  booked: { day: '2026-10-15', slot: 'am', handymanFirstName: null },
  pickBy: '2026-10-14T16:00:00.000Z',
  dates: [
    { day: '2026-10-16', slots: ['am', 'pm'] },
    { day: '2026-10-19', slots: ['am', 'pm'] },
    { day: '2026-10-20', slots: ['am'] },
    { day: '2026-10-21', slots: ['am', 'pm'] },
  ],
});
const VISIT_REPORT = VisitReportView.parse({
  business: 'Handy Services',
  address: '14 Elm Road, Nottingham, NG5 1AA',
  visitedOn: '2026-10-06',
  nextVisitDue: '2027-04-06',
  checks: [
    { kind: 'smoke_alarm', name: 'Smoke alarm in the hall', state: 'good', note: '', photos: [] },
    {
      kind: 'co_alarm',
      name: 'Carbon monoxide alarm',
      state: 'fixed',
      note: 'New batteries fitted.',
      photos: [],
    },
    {
      kind: 'damp',
      name: 'Damp and mould',
      state: 'needs_work',
      note: 'Mould on the grout by the bath.',
      photos: [{ of: 'photo', url: MOULD }],
    },
    { kind: 'room', name: 'Kitchen', state: 'good', note: '', photos: [] },
    { kind: 'room', name: 'Loft', state: 'not_here', note: '', photos: [] },
  ],
});

/** One entry per design surface, in the order the rebuild takes them, then the component sheet. */
export const SURFACES: Record<string, Shot[]> = {
  desk: [
    ...as('operator', {
      today: '/desk',
      pipeline: '/desk/pipeline',
      team: '/desk/team',
      'add-handyman': '/desk/team/new',
      landlords: '/desk/landlords',
      'new-quote': '/desk/new-quote',
      brief: '/desk/brief',
      activity: '/desk/activity',
      email: '/desk/email',
      quality: '/desk/quality',
      payouts: '/desk/payouts',
      settings: '/desk/settings',
      offers: '/desk/offers',
      knowledge: '/desk/knowledge',
      erasure: '/desk/erasure',
    }),
    teamDetails,
    // His working days, in the place of his record.
    { name: 'team-days', person: 'operator', path: (f) => `/desk/team/${f.handymen.diary}/days` },
    // The pages that folded into the desk, in its light colours too.
    ...light([
      ...as('operator', {
        today: '/desk',
        'add-handyman': '/desk/team/new',
        payouts: '/desk/payouts',
        offers: '/desk/offers',
        knowledge: '/desk/knowledge',
      }),
      teamDetails,
    ]),
  ],
  'landlord-pages': [
    ...as('landlord', {
      'your-homes': '/my-homes',
      homes: '/my-homes/homes',
      visits: '/my-homes/visits',
      plan: '/my-homes/plan',
      repairs: '/my-homes/repairs',
    }),
    { name: 'home', person: 'landlord', path: (f) => `/my-homes/homes/${f.landlord.elm}` },
    // The landlord with a plan, a saved card and three prices waiting for a yes.
    ...as('planLandlord', {
      'plan-landlord-your-homes': '/my-homes',
      'plan-landlord-repairs': '/my-homes/repairs',
      'plan-landlord-homes': '/my-homes/homes',
      'plan-landlord-plan': '/my-homes/plan',
    }),
    {
      name: 'plan-landlord-repair',
      person: 'planLandlord',
      path: (f) => `/my-homes/repairs/${f.landlordApproval.saved.jobId}`,
    },
    {
      name: 'plan-landlord-home',
      person: 'planLandlord',
      path: (f) => `/my-homes/homes/${f.landlordApproval.saved.propertyId}`,
    },
    { name: 'price-link', path: (f) => `/quote/${f.landlordApproval.saved.token}` },
    {
      name: 'tenant-pick-a-day',
      path: () => tenantPickPath(PICK_TOKEN),
      answers: { [`${TENANT_PICK_API_PATH}/${PICK_TOKEN}`]: TENANT_PICK },
    },
    {
      name: 'visit-report',
      path: () => visitReportPath(REPORT_TOKEN),
      answers: { [`${VISIT_REPORT_API_PATH}/${REPORT_TOKEN}`]: VISIT_REPORT },
      pictures: { [MOULD]: 'packages/evals/journeys/media/mould-on-grout.jpg' },
    },
  ],
  'quote-page': [
    { name: 'quote', path: (f) => `/quote/${f.quote.token}` },
    { name: 'quote-three-lines', path: (f) => `/quote/${f.choice.token}` },
    { name: 'quote-pick-a-day', path: (f) => `/quote/${f.customerPage.instant.token}` },
    { name: 'quote-guide', path: (f) => `/quote/${f.customerPage.guide.token}` },
    { name: 'enquire', path: (f) => `/enquire/${f.businessId}` },
    { name: 'privacy', path: () => '/privacy' },
  ],
  'handyman-app': [
    ...as('handyman', {
      feed: '/feed',
      work: '/work',
      today: '/day',
      days: '/days',
      messages: '/messages',
      me: '/me',
      statements: '/statements',
    }),
    // The handyman login's booked job.
    { name: 'job', person: 'handyman', path: (f) => `/jobs/${f.dashboard.jobs.worktop}` },
  ],
  'founder-pages': [
    ...as('owner', FOUNDER_OWN),
    // The pages that left the desk, which only the founder opens.
    ...as('owner', {
      'cis-return': '/desk/cis-return',
      'quote-page': '/desk/quote-page',
      feed: '/desk/feed',
      config: '/desk/config',
      evals: '/desk/evals',
      ladder: '/desk/ladder',
      review: '/desk/review',
      metrics: '/desk/metrics',
      queue: '/desk/queue',
    }),
    ...light(as('owner', FOUNDER_OWN)),
  ],
  gallery: as('operator', { components: '/gallery' }),
};
