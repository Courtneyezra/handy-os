import {
  API_ROUTES,
  FounderBookings,
  MyLandlordView,
  MyRepairDetail,
  TENANT_PICK_API_PATH,
  TenantPickView,
  VISIT_REPORT_API_PATH,
  VisitReportView,
  tenantPickPath,
  visitReportPath,
  type MyHome,
  type MyRepair,
  type MyVisit,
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
  picks: { jobs: { booked: { token: string } } };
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
  /** Reads the fixture host answers and the command adds to: the API path asked, what becomes of its answer. */
  changes?: Record<string, (answer: unknown, fixture: Fixture) => unknown>;
  /** Pictures the command serves itself: the address asked, the repository file given. */
  pictures?: Record<string, string>;
  /** Buttons pressed, by name and in order, before the picture is taken. */
  press?: string[];
  /** Folds opened, by the words on them and in order, before the picture is taken. */
  open?: string[];
  /**
   * The screen is made as tall as the page before the picture: a bar held at the screen's foot is then
   * drawn at the page's foot, not across the words where the first screen ends.
   */
  tall?: boolean;
  /** Only the screen the page opens on is photographed: what a person sees before scrolling. */
  firstScreen?: boolean;
}

const as = (person: Shot['person'], paths: Record<string, string>, rest: Partial<Shot> = {}): Shot[] =>
  Object.entries(paths).map(([name, path]) => ({ name, person, path: () => path, ...rest }));
const light = (shots: Shot[]): Shot[] =>
  shots.map((shot) => ({ ...shot, name: `${shot.name}-light`, light: true }));

/**
 * A quote link as the API answers it while the business's standard page is the original (Express)
 * page: the same quote, set out as that page, without the terms and the getting-in ask only the
 * price-first page is sent. No fixture business has chosen it, and choosing it would move every
 * other quote picture.
 */
function asOriginalPage(answer: unknown): unknown {
  const view = { ...(answer as { access?: unknown; express?: { variation: object; terms?: unknown } }) };
  if (!view.express) return answer;
  const express: { variation: object; terms?: unknown } = {
    ...view.express,
    variation: { ...view.express.variation, page: 'express' },
  };
  delete express.terms;
  delete view.access;
  return { ...view, express };
}
const ORIGINAL_PAGE = {
  '/public/v1/quotes/*': asOriginalPage,
  '/public/v1/quotes/*/open': asOriginalPage,
};

/** The founder's own pages, which wear the staff look in both its colours. */
const FOUNDER_OWN = {
  week: '/founder',
  'who-books': '/founder/bookings',
  settings: '/founder/settings',
  scoreboard: '/founder/scoreboard',
};

/** The pages that left the desk, which only the founder opens; they wear the founder's frame. */
const FOUNDER_OTHER = {
  'cis-return': '/desk/cis-return',
  'quote-page': '/desk/quote-page',
  feed: '/desk/feed',
  config: '/desk/config',
  evals: '/desk/evals',
  ladder: '/desk/ladder',
  review: '/desk/review',
  metrics: '/desk/metrics',
  queue: '/desk/queue',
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

// No fixture leaves anything waiting on a landlord's own page, so the plan landlord's read is given an
// invented week: two prices to approve, a first visit to pick a day for, a repair and a visit booked,
// a repair done and a gas safety record about to run out.
const INVENTED = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
const DRIP = '/__photo/dripping-tap.jpg';
const TAP_PRICE = {
  totalPence: 14400,
  days: [
    { day: '2026-10-15', slot: 'am' as const },
    { day: '2026-10-16', slot: null },
  ],
  lapsed: false,
};
const repairAt = (
  home: Pick<MyHome, 'propertyId' | 'address' | 'tenants'>,
  n: number,
  title: string,
  rest: Partial<MyRepair>,
): MyRepair => ({
  jobId: INVENTED(n),
  title,
  propertyId: home.propertyId,
  address: home.address,
  state: 'needs_yes',
  step: 'priced',
  tenant: { ...home.tenants[0]!, movedOut: false },
  reportedAt: '2026-10-05T09:00:00.000Z',
  price: null,
  quotePath: null,
  toConfirm: false,
  booking: null,
  paidPence: 0,
  invoicePence: null,
  finishedAt: null,
  confirmed: false,
  ...rest,
});
const visitAt = (home: MyHome, n: number, open: Partial<NonNullable<MyVisit['open']>>): MyVisit => ({
  propertyId: home.propertyId,
  address: home.address,
  open: {
    visitId: INVENTED(n),
    status: 'planned',
    first: true,
    dueOn: '2026-10-07',
    day: null,
    slot: null,
    started: false,
    options: [],
    ...open,
  },
  last: null,
});
function needingYou(answer: unknown, fixture: Fixture): MyLandlordView {
  const view = MyLandlordView.parse(answer);
  const first = view.homes.find((home) => home.propertyId === fixture.landlordApproval.saved.propertyId);
  const second = view.homes.find((home) => home !== first && home.tenants.length);
  const unlet = view.homes.find((home) => !home.tenants.length);
  if (!first?.tenants.length || !second || !unlet)
    throw new Error("the plan landlord's three fixture homes have changed");
  const quotePath = `/quote/${fixture.landlordApproval.saved.token}`;
  const repairs = [
    repairAt(first, 1, 'Kitchen tap drips', { price: TAP_PRICE, quotePath }),
    repairAt(second, 2, 'Bathroom fan is loud', {
      price: { totalPence: 9600, days: [{ day: '2026-10-19', slot: 'pm' }], lapsed: false },
      quotePath,
    }),
    repairAt(second, 3, 'Hallway light flickers', {
      state: 'booked',
      step: 'booked',
      booking: { day: '2026-10-13', handyman: 'Ali' },
      paidPence: 3600,
    }),
    repairAt(first, 4, 'Gutter cleared', {
      state: 'done',
      step: 'done',
      booking: { day: '2026-09-22', handyman: 'Ali' },
      paidPence: 8400,
      invoicePence: 8400,
      finishedAt: '2026-09-22T15:00:00.000Z',
      confirmed: true,
    }),
  ];
  const open = (home: MyHome) =>
    repairs.filter((repair) => repair.propertyId === home.propertyId && repair.state !== 'done').length;
  const gasRecord: MyHome['papers'][number] = {
    paperId: INVENTED(7),
    kind: 'gas_safety',
    dueOn: '2026-11-20',
    issuedOn: '2025-11-21',
    reference: null,
    givenToTenant: null,
    updatePending: false,
    due: true,
    overdue: false,
    url: null,
  };
  return MyLandlordView.parse({
    ...view,
    repairs,
    visits: [
      visitAt(first, 5, {
        options: [
          { day: '2026-10-20', slot: 'am' },
          { day: '2026-10-21', slot: 'pm' },
          { day: '2026-10-22', slot: 'am' },
        ],
      }),
      visitAt(unlet, 6, { status: 'booked', day: '2026-11-02', slot: 'am' }),
    ],
    homes: view.homes.map((home) => ({
      ...home,
      openRepairs: open(home),
      ...(home === first && {
        papers: [gasRecord],
        // As the record answers once it holds that paper.
        rental:
          home.rental?.map((row) =>
            row.id === 'gas'
              ? { ...row, answer: '21 November 2025', missing: null, source: 'Gas safety record' }
              : row,
          ) ?? null,
      }),
    })),
  });
}
// The fixture holds no placed customers, so Who books is given an invented test in both versions, with
// the share moved once, to picture the counts, ranges, differences and the cue split.
const group = (opened: number, booked: number, signals: [number, number, number]) => {
  const rate = booked / opened;
  const half = 0.9 / Math.sqrt(opened);
  return {
    opened,
    booked,
    rate,
    low: Math.max(0, rate - half),
    high: Math.min(1, rate + half),
    quoteOpened: signals[0],
    bookTapped: signals[1],
    wroteBack: signals[2],
  };
};
const plain = (opened: number, booked: number) => group(opened, booked, [0, 0, 0]);
const WHO_BOOKS_TESTED = {
  [API_ROUTES.founderBookings.path]: (answer: unknown) =>
    FounderBookings.parse({
      ...(answer as object),
      tailoring: {
        enabled: true,
        since: '2026-12-15T00:00:00.000Z',
        standardPercent: 20,
        periods: [
          {
            from: '2026-12-15T00:00:00.000Z',
            standardPercent: 50,
            tailored: group(40, 9, [31, 15, 11]),
            standard: group(38, 11, [29, 16, 9]),
            difference: { points: 6.4, low: -13.1, high: 25.9 },
          },
          {
            from: '2027-01-12T00:00:00.000Z',
            standardPercent: 20,
            tailored: group(64, 16, [50, 27, 19]),
            standard: group(15, 4, [11, 6, 4]),
            difference: { points: 1.7, low: -22.4, high: 25.8 },
          },
        ],
        tailored: group(104, 25, [81, 42, 30]),
        standard: group(53, 15, [40, 22, 13]),
        difference: { points: 4.6, low: -10.6, high: 19.8 },
        byCueFrom: '2027-01-12T00:00:00.000Z',
        byCue: [
          { saidCue: true, tailored: plain(24, 7), standard: plain(6, 2) },
          { saidCue: false, tailored: plain(40, 9), standard: plain(9, 2) },
        ],
        excluded: 3,
      },
    }),
};
const NEEDS_YOU = { [API_ROUTES.myLandlord.path]: needingYou };
// The first invented repair's own page: its read is answered whole, with a free-licence photo.
const REPAIR_DETAIL = MyRepairDetail.parse({
  repair: repairAt(
    {
      propertyId: INVENTED(0),
      address: '21 Plan Road, Leeds, LS1 4AP',
      tenants: [{ name: 'Maya Tenant', mobile: '+447700900821' }],
    },
    1,
    'Kitchen tap drips',
    { price: TAP_PRICE, quotePath: '/quote/sample' },
  ),
  whatsapp: null,
  messages: [
    {
      from: 'tenant',
      at: '2026-10-05T09:00:00.000Z',
      kind: 'message',
      body: 'The kitchen tap drips all night.',
    },
    {
      from: 'handy',
      at: '2026-10-05T09:02:00.000Z',
      kind: 'message',
      body: 'Thanks Maya. Is it the hot side or the cold?',
    },
    {
      from: 'tenant',
      at: '2026-10-05T09:04:00.000Z',
      kind: 'message',
      body: 'The hot side. Here is a photo.',
    },
  ],
  messagesHeld: null,
  photos: [{ url: DRIP, media: 'photo' }],
  invoice: null,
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
    // A home's record on the stage of Today: its people, jobs, photos, notes and file.
    { name: 'home-record', person: 'operator', path: (f) => `/desk/homes/${f.landlord.elm}` },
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
    // A landlord with no plan and nothing waiting: the quiet pages and the plan's offer.
    ...as(
      'landlord',
      {
        'your-homes': '/my-homes',
        homes: '/my-homes/homes',
        visits: '/my-homes/visits',
        plan: '/my-homes/plan',
        repairs: '/my-homes/repairs',
      },
      { tall: true },
    ),
    { name: 'home', person: 'landlord', path: (f) => `/my-homes/homes/${f.landlord.elm}`, tall: true },
    {
      name: 'home-file-open',
      person: 'landlord',
      path: (f) => `/my-homes/homes/${f.landlord.elm}`,
      open: ['Nothing on file yet'],
      tall: true,
    },
    // The landlord with a plan and a saved card, in the invented week.
    ...as(
      'planLandlord',
      {
        'needs-you': '/my-homes',
        'needs-you-repairs': '/my-homes/repairs',
        'needs-you-homes': '/my-homes/homes',
      },
      { changes: NEEDS_YOU, tall: true },
    ),
    {
      name: 'needs-you-repair',
      person: 'planLandlord',
      path: () => `/my-homes/repairs/${INVENTED(1)}`,
      changes: NEEDS_YOU,
      answers: { [`${API_ROUTES.myLandlord.path}/repairs/${INVENTED(1)}`]: REPAIR_DETAIL },
      pictures: { [DRIP]: 'packages/evals/journeys/media/dripping-tap.jpg' },
      tall: true,
    },
    {
      name: 'needs-you-home',
      person: 'planLandlord',
      path: (f) => `/my-homes/homes/${f.landlordApproval.saved.propertyId}`,
      changes: NEEDS_YOU,
      tall: true,
    },
    // The same landlord as the fixture wrote them: the plan, and a repair Handy is still pricing.
    { name: 'plan-landlord-plan', person: 'planLandlord', path: () => '/my-homes/plan', tall: true },
    {
      name: 'plan-landlord-repair',
      person: 'planLandlord',
      path: (f) => `/my-homes/repairs/${f.landlordApproval.saved.jobId}`,
      tall: true,
    },
    { name: 'price-link', path: (f) => `/quote/${f.landlordApproval.saved.token}` },
    {
      name: 'tenant-pick-a-day',
      path: () => tenantPickPath(PICK_TOKEN),
      answers: { [`${TENANT_PICK_API_PATH}/${PICK_TOKEN}`]: TENANT_PICK },
    },
    {
      name: 'tenant-picked',
      path: () => tenantPickPath(PICK_TOKEN),
      answers: { [`${TENANT_PICK_API_PATH}/${PICK_TOKEN}`]: TENANT_PICK },
      press: ['Afternoon'],
      tall: true,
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
    // Where a link opens: three jobs and three ways to book, the tallest first screen in the fixtures.
    { name: 'quote-first-screen', path: (f) => `/quote/${f.choice.token}`, firstScreen: true },
    // A job paid for and booked, where the page asks how to get in and where to park.
    { name: 'quote-booked', path: (f) => `/quote/${f.picks.jobs.booked.token}` },
    // The original page, which the founder can make the standard page again: each state above.
    { name: 'quote-original', path: (f) => `/quote/${f.quote.token}`, changes: ORIGINAL_PAGE },
    {
      name: 'quote-three-lines-original',
      path: (f) => `/quote/${f.choice.token}`,
      changes: ORIGINAL_PAGE,
    },
    {
      name: 'quote-pick-a-day-original',
      path: (f) => `/quote/${f.customerPage.instant.token}`,
      changes: ORIGINAL_PAGE,
    },
    {
      name: 'quote-guide-original',
      path: (f) => `/quote/${f.customerPage.guide.token}`,
      changes: ORIGINAL_PAGE,
    },
    {
      name: 'quote-first-screen-original',
      path: (f) => `/quote/${f.choice.token}`,
      firstScreen: true,
      changes: ORIGINAL_PAGE,
    },
    {
      name: 'quote-booked-original',
      path: (f) => `/quote/${f.picks.jobs.booked.token}`,
      changes: ORIGINAL_PAGE,
    },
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
    {
      name: 'who-books-tested',
      person: 'owner',
      path: () => '/founder/bookings',
      changes: WHO_BOOKS_TESTED,
      tall: true,
    },
    ...as('owner', FOUNDER_OTHER),
    ...light(as('owner', { ...FOUNDER_OWN, ...FOUNDER_OTHER })),
  ],
  gallery: as('operator', { components: '/gallery' }),
};
