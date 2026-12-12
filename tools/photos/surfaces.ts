/** The part of the fixture host's `/__e2e/fixture` answer the addresses are built from. */
export interface Fixture {
  businessId: string;
  quote: { token: string };
  choice: { token: string };
  dashboard: { jobs: { worktop: string } };
  customerPage: { instant: { token: string }; guide: { token: string } };
  landlordApproval: { saved: { token: string } };
  handymen: { diary: string };
}

export interface Shot {
  name: string;
  path: (fixture: Fixture) => string;
  /** The fixture login the app is opened as; a customer's link needs none. */
  person?: 'owner' | 'operator' | 'handyman' | 'landlord';
  /** A desk screen in the desk's light colours; left out, the desk is dark. */
  light?: true;
}

const as = (person: Shot['person'], paths: Record<string, string>): Shot[] =>
  Object.entries(paths).map(([name, path]) => ({ name, person, path: () => path }));
const light = (shots: Shot[]): Shot[] =>
  shots.map((shot) => ({ ...shot, name: `${shot.name}-light`, light: true }));

/** One handyman's facts, in the place of his record. */
const teamDetails: Shot = {
  name: 'team-details',
  person: 'operator',
  path: (f) => `/desk/team/${f.handymen.diary}/details`,
};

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
    { name: 'price-link', path: (f) => `/quote/${f.landlordApproval.saved.token}` },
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
  'founder-pages': as('owner', {
    week: '/founder',
    'who-books': '/founder/bookings',
    settings: '/founder/settings',
    scoreboard: '/founder/scoreboard',
    // The pages that left the desk, which only the founder opens.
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
  gallery: as('operator', { components: '/gallery' }),
};
