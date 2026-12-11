/** The part of the fixture host's `/__e2e/fixture` answer the addresses are built from. */
export interface Fixture {
  businessId: string;
  quote: { token: string };
  choice: { token: string };
  dashboard: { jobs: { worktop: string } };
  customerPage: { instant: { token: string }; guide: { token: string } };
  landlordApproval: { saved: { token: string } };
}

export interface Shot {
  name: string;
  path: (fixture: Fixture) => string;
  /** The fixture login the app is opened as; a customer's link needs none. */
  person?: 'owner' | 'operator' | 'handyman' | 'landlord';
}

const as = (person: Shot['person'], paths: Record<string, string>): Shot[] =>
  Object.entries(paths).map(([name, path]) => ({ name, person, path: () => path }));

/** One entry per design surface, in the order the rebuild takes them, then the component sheet. */
export const SURFACES: Record<string, Shot[]> = {
  desk: as('operator', {
    today: '/desk',
    pipeline: '/desk/pipeline',
    team: '/desk/team',
    'new-quote': '/desk/new-quote',
    brief: '/desk/brief',
    activity: '/desk/activity',
    jobs: '/desk/jobs',
    handymen: '/desk/handymen',
    'add-handyman': '/desk/handymen/new',
    landlords: '/desk/landlords',
    offers: '/desk/offers',
    feed: '/desk/feed',
    quality: '/desk/quality',
    knowledge: '/desk/knowledge',
    'quote-page': '/desk/quote-page',
    payouts: '/desk/payouts',
    email: '/desk/email',
    queue: '/desk/queue',
    erasure: '/desk/erasure',
    'cis-return': '/desk/cis-return',
    ladder: '/desk/ladder',
    review: '/desk/review',
    metrics: '/desk/metrics',
    evals: '/desk/evals',
    config: '/desk/config',
  }),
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
  }),
  gallery: as('operator', { components: '/gallery' }),
};
