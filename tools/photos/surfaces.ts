import {
  API_ROUTES,
  ExceptionsView,
  FounderBookings,
  HandycamFindView,
  GrowthDraftsView,
  JobSheet,
  OpsMetricsView,
  PagePreviewLink,
  QUOTE_PAGE_ROUTES,
  QuotePageView,
  PageRecordsView,
  screenViewFixture,
  viewSpecFixture,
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
}

export interface Shot {
  name: string;
  path: (fixture: Fixture) => string;
  /** The fixture login the app is opened as; a customer's link needs none. */
  person?: 'owner' | 'operator' | 'handyman' | 'landlord' | 'planLandlord';
  /** A staff screen in the light colours, chosen in the desk's Settings; left out, it is dark. */
  light?: true;
  /** Reads the command answers itself, for a link no fixture makes: the API path asked, the JSON given. */
  answers?: Record<string, unknown | (() => unknown)>;
  /** Reads the fixture host answers and the command adds to: the API path asked, what becomes of its answer. */
  changes?: Record<string, (answer: unknown, fixture: Fixture) => unknown>;
  /** Pictures the command serves itself: the address asked, the repository file given. */
  pictures?: Record<string, string>;
  /** Buttons pressed, by name and in order, before the picture is taken. */
  press?: string[];
  /** Text typed into the field with this label just before the press at index `afterPress`. */
  fill?: { afterPress: number; label: string; text: string };
  /** Words that must be on the screen before the picture, so it is not taken of the wrong state. */
  expect?: string;
  /** Folds opened, by the words on them and in order, before the picture is taken. */
  open?: string[];
  /**
   * The screen is made as tall as the page before the picture: a bar held at the screen's foot is then
   * drawn at the page's foot, not across the words where the first screen ends.
   */
  tall?: boolean;
}

const ON_SITE_LINES = [
  { key: 'fix_the_dripping_kitchen_tap', description: 'Fix the dripping kitchen tap', pricePence: 9_300 },
  { key: 'put_up_three_shelves', description: 'Put up three shelves', pricePence: 11_100 },
];
const asLine = (line: { key: string; description: string; pricePence: number }) => ({
  ...line,
  answer: null,
  includesMaterials: false,
  notIncluded: [],
});

/**
 * A HandyCam find as the API answers it for one state, from the screen contract's own fixture views
 * (which the API's builder matches in shape): the answer is parsed by the contract, so a shape the API
 * would never send cannot be photographed.
 */
function handycamFind(state: 'pricing' | 'asking' | 'read' | 'waiting' | 'approved' | 'declined') {
  const moment = {
    screen: 'handycam',
    moment: state === 'pricing' || state === 'asking' ? 'read' : state,
  } as never;
  const view = screenViewFixture(moment);
  const cam = view.subjects.find((subject) => subject.kind === 'scope')!.facts.handycam!;
  const questions = state === 'asking' ? ['Which wall is the shelf to go on?'] : [];
  if (state === 'pricing' || state === 'asking') {
    Object.assign(cam, {
      status: state,
      actions: [],
      note: state === 'pricing' ? 'Nothing changes until the customer says yes.' : undefined,
    });
    delete cam.heard;
    delete cam.made;
    cam.scope_items = cam.scope_items!.filter((item) => !item.changed).map((item) => ({ ...item }));
    if (questions.length) cam.questions = questions;
  }
  return HandycamFindView.parse({
    enabled: true,
    find: {
      extraWorkId: '00000000-0000-4000-8000-000000000b01',
      canCorrect: false,
      questions,
      view,
      spec: viewSpecFixture(moment),
    },
  });
}

/**
 * An invented quote link with the handyman on site and one change waiting, as the API answers while
 * `handyman.handycam` is on: the tap is replaced by a bigger job, the shelves are taken off and a
 * hole is boarded over. `answered` is the page after the customer's answer. It is checked against the
 * contract, and needs no fixture quote, so the three shots draw the same job.
 */
function onSiteChange(answered?: 'accepted' | 'declined', payerPage = true) {
  const quoteTotal = 20_400;
  const lines = [
    { key: 'replace_the_kitchen_tap', description: 'Replace the kitchen tap', pricePence: 17_900 },
    { key: 'board_over_the_hole', description: 'Board over the hole', pricePence: 12_000 },
  ];
  const totalPence = 29_900;
  const changes = [
    {
      change: 'changed' as const,
      title: 'Replace the kitchen tap',
      was: 'Fix the dripping kitchen tap',
      pricePence: 8_600,
      lineKey: 'replace_the_kitchen_tap',
    },
    {
      change: 'added' as const,
      title: 'Board over the hole',
      pricePence: 12_000,
      lineKey: 'board_over_the_hole',
    },
    {
      change: 'removed' as const,
      title: 'Put up three shelves',
      pricePence: -11_100,
      lineKey: 'put_up_three_shelves',
    },
  ];
  const standing = answered === 'accepted' ? lines : ON_SITE_LINES;
  const standingTotal = answered === 'accepted' ? totalPence : quoteTotal;
  const extraWorkId = '7f0c1f7e-6c1f-4f5e-9a55-1c2d3e4f5a6b';
  return QuotePageView.parse({
    state: 'accepted',
    business: { name: 'Handy Services', vatNumber: 'GB000000009', whatsapp: '+447700900123' },
    customerFirstName: 'Test',
    handymanName: 'Sam',
    jobTitle: 'Fix the tap and put up shelves',
    quote: {
      headline: 'Taps Fixed, Shelves Up',
      message: 'We will sort the tap and put the shelves up.',
      bullets: ['Fixed price — no surprises'],
      lines: standing.map(asLine),
      totalPence: standingTotal,
      vatPence: Math.round(standingTotal / 6),
      deposit: { duePence: 6_900, balancePence: standingTotal - 6_900 },
      payInFull: { duePence: standingTotal, discountPence: 0 },
      estimatedMinutes: 180,
      explanation: null,
      answerable: false,
      dateTiers: [],
    },
    priceLockedUntil: '2099-01-08T10:00:00.000Z',
    canRefresh: false,
    dates: [],
    checkout: null,
    booking: {
      days: ['2099-01-07'],
      slot: 'am',
      paidPence: 6_900,
      balancePence: standingTotal - 6_900,
      invoiceUrl: null,
    },
    extraWork: answered
      ? null
      : {
          extraWorkId,
          title: 'Replace the kitchen tap, board over the hole, taking off Put up three shelves',
          pricePence: totalPence - quoteTotal,
          videoUrl: null,
          changes,
          otherWorkChanged: false,
          lines: lines.map(asLine),
          totalPence,
          later: null,
          noDay: false,
          ...(payerPage ? { payerPage } : {}),
        },
    ...(answered
      ? {
          extraWorkRecord: [
            {
              extraWorkId,
              outcome: answered,
              at: '2099-01-07T09:30:00.000Z',
              title: 'Replace the kitchen tap, board over the hole, taking off Put up three shelves',
              pricePence: totalPence - quoteTotal,
              changes,
              videoUrl: null,
            },
          ],
        }
      : {}),
  });
}

/** Any quote link's address: the segment after `quotes/` is the token, so the extra-work routes are not caught. */
const anyQuote = QUOTE_PAGE_ROUTES.view.replace(':token', '*');
/** The page opens with a POST before it reads, so both answer with the same invented job. */
const anyOpen = QUOTE_PAGE_ROUTES.open.replace(':token', '*');
const anyAnswer = (route: 'acceptExtraWork' | 'declineExtraWork') =>
  QUOTE_PAGE_ROUTES[route].replace(':token', '*');

const EXTRA_WORK_SHOTS: Shot[] = [
  // The same change with the setting off: today's section, the Before for the three below.
  {
    name: 'quote-extra-today',
    path: (f) => `/quote/${f.quote.token}`,
    answers: {
      [anyQuote]: () => onSiteChange(undefined, false),
      [anyOpen]: () => onSiteChange(undefined, false),
    },
    expect: 'New job total',
    tall: true,
  },
  {
    name: 'quote-extra-ask',
    path: (f) => `/quote/${f.quote.token}`,
    answers: { [anyQuote]: () => onSiteChange(), [anyOpen]: () => onSiteChange() },
    expect: 'New total',
    tall: true,
  },
  {
    name: 'quote-extra-ask-scope',
    path: (f) => `/quote/${f.quote.token}`,
    answers: { [anyQuote]: () => onSiteChange(), [anyOpen]: () => onSiteChange() },
    open: ['What is included'],
    expect: 'New total',
    tall: true,
  },
  {
    name: 'quote-extra-approved',
    path: (f) => `/quote/${f.quote.token}`,
    answers: {
      [anyQuote]: () => onSiteChange(),
      [anyOpen]: () => onSiteChange(),
      [anyAnswer('acceptExtraWork')]: () => onSiteChange('accepted'),
    },
    press: ['Yes, make the change · £299 in all'],
    expect: 'You said yes',
    tall: true,
  },
  {
    name: 'quote-extra-declined',
    path: (f) => `/quote/${f.quote.token}`,
    answers: {
      [anyQuote]: () => onSiteChange(),
      [anyOpen]: () => onSiteChange(),
      [anyAnswer('declineExtraWork')]: () => onSiteChange('declined'),
    },
    press: ['No, keep the work as agreed'],
    expect: 'You said no',
    tall: true,
  },
];

/** Amend job's list as the API would answer it: invented jobs and a street that does not exist. */
/** A quote made on site as Ben's desk shows it: the handyman's note is all he has to price or read it by. */
const siteQuoteCard = (reason: string, note: string) =>
  ExceptionsView.parse({
    items: [
      {
        id: `site_quote:${reason}`,
        kind: 'held',
        reason,
        job: {
          jobId: '00000000-0000-4000-8000-000000000b01',
          title: 'Quote made on site',
          stage: 'enquiry',
          area: 'Nottingham NG1',
          estimatedMinutes: null,
          photoCount: 0,
          materialCount: 0,
          createdAt: '2026-10-07T08:30:00.000Z',
        },
        customerName: 'Ada Example',
        since: '2026-10-07T08:30:00.000Z',
        urgency: 30,
        assignee: 'desk',
        siteNote: note,
      },
    ],
  });

const HANDYCAM_LIST = {
  enabled: true,
  jobs: [
    {
      jobId: '00000000-0000-4000-8000-000000000a01',
      title: 'Re-grout the bathroom tiles',
      customerName: 'Ada Example',
      address: '2 Example Street, Nottingham, NG1 2BB',
      day: '2026-10-07',
      today: true,
      slot: 'am',
      step: null,
    },
    {
      jobId: '00000000-0000-4000-8000-000000000a02',
      title: 'Fit a shelf',
      customerName: 'Bob Example',
      address: '9 Example Road, Nottingham, NG1 1AA',
      day: '2026-10-09',
      today: false,
      slot: 'pm',
      step: null,
    },
  ],
  customers: [
    {
      fromJobId: '00000000-0000-4000-8000-000000000a01',
      customerName: 'Ada Example',
      address: '2 Example Street, Nottingham, NG1 2BB',
      day: '2026-10-07',
      today: true,
    },
    {
      fromJobId: '00000000-0000-4000-8000-000000000a02',
      customerName: 'Bob Example',
      address: '9 Example Road, Nottingham, NG1 1AA',
      day: '2026-10-09',
      today: false,
    },
  ],
};

const as = (person: Shot['person'], paths: Record<string, string>, rest: Partial<Shot> = {}): Shot[] =>
  Object.entries(paths).map(([name, path]) => ({ name, person, path: () => path, ...rest }));
const light = (shots: Shot[]): Shot[] =>
  shots.map((shot) => ({ ...shot, name: `${shot.name}-light`, light: true }));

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
  upkeep: null,
  checks: [
    {
      kind: 'smoke_alarm',
      name: 'Smoke alarm in the hall',
      state: 'good',
      note: '',
      photos: [],
      video: null,
    },
    {
      kind: 'co_alarm',
      name: 'Carbon monoxide alarm',
      state: 'fixed',
      note: 'New batteries fitted.',
      photos: [],
      video: null,
    },
    {
      kind: 'damp',
      name: 'Damp and mould',
      state: 'needs_work',
      note: 'Mould on the grout by the bath.',
      photos: [{ of: 'photo', url: MOULD }],
      video: null,
    },
    { kind: 'room', name: 'Kitchen', state: 'good', note: '', photos: [], video: null },
    { kind: 'room', name: 'Loft', state: 'not_here', note: '', photos: [], video: null },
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
  signOff: 'none',
  owedPence: 0,
  payUrl: null,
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
// The fixture's booked job inside its free hour to hand back, since no fixture records a claim.
const HAND_BACK_JOB = {
  '/v1/jobs/*': (answer: unknown) =>
    JobSheet.parse({ ...(answer as object), handBackUntil: '2099-01-01T10:00:00.000Z' }),
};

// The weekly figures of who got the jobs, with a week of invented counts under the strategy it ended with.
const ALLOCATION_WEEK = {
  strategy: 'full_days',
  recruiting: [
    { subCategory: 'plumbing_minor', area: 'NG5', jobs: 1, jobIds: ['11111111-1111-4111-8111-111111111111'] },
  ],
  measures: [
    {
      key: 'full_days',
      label: 'Handyman days paid at the aim or more',
      value: 4,
      unit: 'days',
      jobIds: ['22222222-2222-4222-8222-222222222222'],
    },
    { key: 'handed_back', label: 'Jobs handed back', value: 1, unit: 'jobs', jobIds: [] },
    { key: 'drive_minutes', label: 'Driving minutes per job', value: null, unit: 'minutes', jobIds: [] },
  ],
};
const ALLOCATION_FIGURES = {
  [API_ROUTES.opsMetrics.path]: (answer: unknown) =>
    OpsMetricsView.parse({
      ...(answer as object),
      allocation: ALLOCATION_WEEK,
      allocationTrend: [{ from: '2026-12-14', to: '2026-12-20', ...ALLOCATION_WEEK }],
    }),
};

// The founder's Waiting for your yes and live pages, with an invented page draft and one live page, since no
// fixture drafts anything. The answers are parsed by the contracts the screen reads them with.
const GROWTH_DRAFT_ID = '5b1c0f4e-7d1e-4a55-9a52-1f6f3f1c2a10';
const GROWTH_PAGE_DRAFTS = GrowthDraftsView.parse({
  max: 3,
  jobs: [{ jobId: '8f0d5c3a-2b7e-4c61-9d34-6a1e7b9c0f21', title: 'Mend a dripping tap' }],
  waiting: [
    {
      id: GROWTH_DRAFT_ID,
      kind: 'page',
      state: 'waiting',
      edited: false,
      createdAt: '2026-12-10T07:00:00.000Z',
      lapsesAt: '2026-12-24T07:00:00.000Z',
      fields: {
        pageKind: 'trade_suburb',
        trade: 'plumbing',
        city: 'Nottingham',
        suburb: 'Beeston',
        title: 'Plumbing repairs in Beeston',
        metaDescription: 'Taps and pipes mended in Beeston, with {insuredAmount} cover.',
        intro: 'We repair taps and pipes in Beeston homes.',
        benefits: ['Fixings chosen for your wall', 'A tidy finish', 'Covered by {guarantee}'],
        sections: [
          { heading: 'How a visit goes', body: 'We find the leak first.' },
          { heading: 'After the repair', body: 'We test and clear up.' },
        ],
        faq: [
          { q: 'Do you bring parts?', a: 'Yes, for common taps.' },
          { q: 'Can you do two taps?', a: 'Yes, in one visit.' },
          { q: 'Who does the work?', a: 'A vetted handyman.' },
        ],
      },
      reason: {
        figures: [
          {
            source: 'paid_jobs_by_offer',
            label: 'Paid jobs from Beeston enquiries',
            value: 1,
            jobIds: ['8f0d5c3a-2b7e-4c61-9d34-6a1e7b9c0f21'],
          },
        ],
      },
    },
  ],
});
// The week's indexing news, told above the draft: Google has some of the website's listed pages, and two are named.
const GROWTH_INDEXING_DRAFTS = GrowthDraftsView.parse({
  ...GROWTH_PAGE_DRAFTS,
  pageIndexing: {
    listed: 47,
    inGoogle: 31,
    pages: [
      { path: '/nottingham/fencing', change: 'new_reason', reason: 'not_fetched' },
      { path: '/landlords', change: 'left_index', reason: 'site_noindex' },
    ],
  },
});
/** An invented stop of treg's calls (no treg call is made anywhere in this command): a cap stop, and a lost answer part-way through a week. */
const GROWTH_TREG_STOPS_DRAFTS = GrowthDraftsView.parse({
  ...GROWTH_PAGE_DRAFTS,
  tregStops: [
    {
      at: '2026-11-02T06:00:00.000Z',
      reason: 'cap',
      refusal: null,
      partial: false,
      ids: ['5d1f5c52-3a55-4c6f-9a0e-2a9f5b7c0c10'],
    },
    {
      at: '2026-12-21T06:00:00.000Z',
      reason: 'uncertain',
      refusal: null,
      partial: true,
      ids: ['5d1f5c52-3a55-4c6f-9a0e-2a9f5b7c0c11'],
    },
  ],
});
/** An invented monthly campaign brief, waiting beside the note that Meta's library returned no UK ads. */
const GROWTH_CAMPAIGN_DRAFTS = GrowthDraftsView.parse({
  ...GROWTH_PAGE_DRAFTS,
  adScanMetaEmpty: { at: '2027-02-01T08:00:00.000Z' },
  waiting: [
    {
      id: GROWTH_DRAFT_ID,
      kind: 'campaign',
      state: 'waiting',
      edited: false,
      gift: {
        minQuotePence: 10_000,
        firstTimeOnly: false,
        excludeQuotedCategories: true,
        maxMinutes: 45,
        handymanPayBps: 10_000,
      },
      createdAt: '2027-02-01T09:00:00.000Z',
      lapsesAt: '2027-02-15T09:00:00.000Z',
      fields: {
        month: '2027-02',
        angles: [
          {
            source: 'paid_jobs_by_trade',
            trade: 'plumbing',
            headline: 'Taps fixed this week',
            lines: ['A vetted plumber comes to you.', 'Tell us what drips.'],
            photo: 'job-shelf.webp',
          },
          {
            source: 'diary_room',
            trade: 'painting',
            headline: 'Walls freshened up',
            lines: ['Rooms painted tidily.', 'Tell us which rooms.'],
            photo: 'job-kitchen.webp',
          },
          {
            source: 'live_offer',
            trade: null,
            headline: 'One small job on us',
            lines: ['Book a job over {minimum}.', 'Ends soon.'],
            photo: 'job-shelf.webp',
          },
        ],
      },
      reason: {
        figures: [
          {
            source: 'paid_jobs_by_trade',
            label: 'Paid jobs for plumbing, last 12 weeks',
            value: 1,
            jobIds: ['8f0d5c3a-2b7e-4c61-9d34-6a1e7b9c0f21'],
          },
          { source: 'diary_room', label: 'Free painting days over the next 28 days', value: 6, jobIds: [] },
          { source: 'live_offer', label: 'Days left of the live offer', value: 14, jobIds: [] },
        ],
      },
    },
  ],
});
const GROWTH_DRAFT_SHOT: Partial<Shot> = {
  person: 'owner',
  path: () => '/founder',
  answers: {
    [API_ROUTES.growthDrafts.path]: GROWTH_PAGE_DRAFTS,
    [API_ROUTES.pageRecords.path]: PageRecordsView.parse({
      live: [
        {
          id: '2a9c4e61-0b3d-4f58-8e17-3c5d6a7b8e90',
          path: '/nottingham/plumbing',
          title: 'Plumbing in Nottingham',
          state: 'published',
          publishedAt: '2026-12-08T09:00:00.000Z',
        },
      ],
    }),
    [API_ROUTES.growthDraftPreview.path.replace(':id', GROWTH_DRAFT_ID)]: PagePreviewLink.parse({
      url: 'https://www.example.invalid/_preview/5b1c0f4e.1',
      expiresAt: '2026-12-12T09:00:00.000Z',
    }),
  },
  changes: {
    [API_ROUTES.founderView.path]: (answer: unknown) => ({ ...(answer as object), growthDraftsWaiting: 1 }),
  },
  tall: true,
};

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
    // A quote made on site: Ben reads the handyman's note to price the job, or to read why it is not priced.
    {
      name: 'site-quote-price-it',
      person: 'operator',
      path: () => '/desk',
      answers: {
        '/v1/desk/exceptions': siteQuoteCard(
          'site_quote_unpriced',
          'Replace the leaking bathroom tap cartridge and re-seal the basin.',
        ),
      },
    },
    {
      name: 'site-quote-no-price-review',
      person: 'operator',
      path: () => '/desk',
      answers: {
        '/v1/desk/exceptions': siteQuoteCard(
          'site_quote_gas',
          'Fit a new gas hob in the kitchen and move the gas pipe.',
        ),
      },
    },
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
      oversee: '/desk/oversee',
      operate: '/desk/operate',
    }),
    teamDetails,
    // Oversee's third view: the growth loop in its eight stages.
    { name: 'oversee-loop', person: 'operator', path: () => '/desk/oversee', press: ['Loop'] },
    // The team skill's record: each handyman's paperwork status and quality score.
    {
      name: 'oversee-team',
      person: 'operator',
      path: () => '/desk/oversee',
      press: [
        'Team record Running · Team · Next: Handy checks every handyman’s paperwork and score each hour',
      ],
    },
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
    // The payer's approval page on the extra-work section, behind handyman.handycam: the ask, then each answer.
    ...EXTRA_WORK_SHOTS,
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
    // HandyCam's button and its menu, then Amend job's list: today's job first, a later one beside it.
    { name: 'handycam-menu', person: 'handyman', path: () => '/work', press: ['HandyCam'] },
    {
      name: 'handycam-amend-list',
      person: 'handyman',
      path: () => '/work',
      press: ['HandyCam', 'Amend job'],
      answers: {
        '/v1/handyman/handycam': HANDYCAM_LIST,
      },
    },
    // New quote's list: the customers of his jobs this week, at their own homes.
    {
      name: 'handycam-new-quote-list',
      person: 'handyman',
      path: () => '/work',
      press: ['HandyCam', 'New quote'],
      answers: {
        '/v1/handyman/handycam': HANDYCAM_LIST,
      },
    },
    // HandyCam's find screens after a recording, one picture for each state.
    ...(['pricing', 'asking', 'read', 'waiting', 'approved', 'declined'] as const).map((state): Shot => ({
      name: `handycam-find-${state}`,
      person: 'handyman',
      path: (f) => `/jobs/${f.dashboard.jobs.worktop}/handycam`,
      answers: { '/v1/handyman/handycam': HANDYCAM_LIST, '/v1/jobs/*/handycam': handycamFind(state) },
    })),
    // The handyman login's booked job.
    { name: 'job', person: 'handyman', path: (f) => `/jobs/${f.dashboard.jobs.worktop}` },
    // The same job inside its free hour to hand back, then asked to confirm.
    {
      name: 'job-hand-back',
      person: 'handyman',
      path: (f) => `/jobs/${f.dashboard.jobs.worktop}`,
      changes: HAND_BACK_JOB,
      tall: true,
    },
    {
      name: 'job-hand-back-confirm',
      person: 'handyman',
      path: (f) => `/jobs/${f.dashboard.jobs.worktop}`,
      changes: HAND_BACK_JOB,
      press: ['Hand the job back'],
      tall: true,
    },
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
    {
      name: 'settings-review-link',
      person: 'owner',
      path: () => '/founder/settings',
      press: ['Show review link', 'Change review link'],
      tall: true,
    },
    {
      name: 'settings-treg-cap',
      person: 'owner',
      path: () => '/founder/settings',
      press: [
        'Show monthly cap on calls through the treg caller',
        'Change monthly cap on calls through the treg caller',
        'Preview the change',
      ],
      // A different amount, so the preview shows a before and an after; nothing is saved.
      fill: { afterPress: 2, label: 'Most a month of calls through the treg caller', text: '12.50' },
      expect: 'past $12.5',
      tall: true,
    },
    ...as('owner', FOUNDER_OTHER),
    {
      name: 'metrics-allocation',
      person: 'owner',
      path: () => '/desk/metrics',
      changes: ALLOCATION_FIGURES,
      open: ['full days'],
      tall: true,
    },
    ...light(as('owner', { ...FOUNDER_OWN, ...FOUNDER_OTHER })),
  ],
  // The growth drafts panel alone, so its pictures can be retaken without the rest of the founder's screens.
  'founder-growth': [
    { ...GROWTH_DRAFT_SHOT, name: 'growth-drafts-open' } as Shot,
    {
      ...GROWTH_DRAFT_SHOT,
      name: 'growth-drafts-indexing',
      answers: { ...GROWTH_DRAFT_SHOT.answers, [API_ROUTES.growthDrafts.path]: GROWTH_INDEXING_DRAFTS },
      open: ['2 pages to look at'],
    } as Shot,
    {
      ...GROWTH_DRAFT_SHOT,
      name: 'growth-drafts-treg-stops',
      answers: {
        ...GROWTH_DRAFT_SHOT.answers,
        [API_ROUTES.growthDrafts.path]: GROWTH_TREG_STOPS_DRAFTS,
        [API_ROUTES.growthTregStopsShown.path]: { shown: 2 },
      },
      expect: 'got no answer',
    } as Shot,
    {
      ...GROWTH_DRAFT_SHOT,
      name: 'growth-drafts-previewed',
      press: ['Preview on the website'],
    } as Shot,
    {
      ...GROWTH_DRAFT_SHOT,
      name: 'growth-drafts-editing',
      press: ['Change', 'Preview these words'],
    } as Shot,
    {
      ...GROWTH_DRAFT_SHOT,
      name: 'growth-drafts-campaign',
      answers: { ...GROWTH_DRAFT_SHOT.answers, [API_ROUTES.growthDrafts.path]: GROWTH_CAMPAIGN_DRAFTS },
    } as Shot,
  ],
  gallery: [
    ...as(
      'operator',
      { components: '/gallery' },
      { pictures: { [DRIP]: 'packages/evals/journeys/media/dripping-tap.jpg' } },
    ),
    // The Headline band kit, one locked frame per screen, at a phone's and a computer's width.
    ...['Phone', 'Computer'].flatMap((width) =>
      [
        'Facts',
        'Obligation',
        'Evidence',
        'Options',
        'Job table',
        'Counts',
        'Timeline',
        'Checklist and proof',
        'Parts',
      ].flatMap((screen) =>
        as(
          'operator',
          { [`band-${width}-${screen}`.toLowerCase().replace(/ /g, '-')]: '/gallery' },
          {
            press: [width, screen],
            pictures: { [DRIP]: 'packages/evals/journeys/media/dripping-tap.jpg' },
          },
        ),
      ),
    ),
  ],
};
