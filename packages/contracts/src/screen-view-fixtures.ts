/**
 * The fixture adapter of the screen contract: one `ScreenView` of invented data for each moment of
 * the approved Revision 15 preview (mock-ups stage 04), and a layout proposal to draw each from. It
 * reads no table and touches no screen; each wiring part maps these values to its surface. People,
 * homes and amounts are made up. A fact the moment does not show is left out, never set to zero.
 * Business ids are fixed so a test can show another business's subject refused.
 */
import type { Role } from './roles';
import type {
  ScreenObligation,
  ScreenSubject,
  ScreenSurface,
  ScreenView,
  TrustedProjection,
  ViewSpec,
} from './screen-view';
import { NO_PRICE_ROLES, isPriceFact, type FactBinding } from './screen-view';

export const FIXTURE_BUSINESS = 'biz-demo-handy';
export const FIXTURE_OTHER_BUSINESS = 'biz-demo-other';

/** Every moment of the preview, by the screen it belongs to. */
export const SCREEN_MOMENTS = {
  'desk-operate': ['open', 'taken', 'held'],
  'desk-case': ['waiting', 'arrived'],
  'desk-oversee': ['all', 'needs-a-person', 'waiting-on-others'],
  handycam: ['record', 'waiting', 'approved', 'declined', 'offline'],
  homes: ['on', 'extra', 'paused'],
  founder: ['shadow', 'goodwill'],
  'founder-week': ['steady', 'drifting'],
} as const;

export type ScreenId = keyof typeof SCREEN_MOMENTS;
export type ScreenMoment = {
  [S in ScreenId]: { screen: S; moment: (typeof SCREEN_MOMENTS)[S][number] };
}[ScreenId];

const SURFACE_OF: Record<ScreenId, { surface: ScreenSurface; role: Role; title: string }> = {
  'desk-operate': { surface: 'desk', role: 'operator', title: 'Operate' },
  'desk-case': { surface: 'desk', role: 'operator', title: 'One chat, two jobs' },
  'desk-oversee': { surface: 'desk', role: 'operator', title: 'Oversee' },
  handycam: { surface: 'handyman', role: 'contractor', title: 'HandyCam' },
  homes: { surface: 'homes', role: 'landlord', title: 'Your homes' },
  founder: { surface: 'founder', role: 'owner', title: 'Controls' },
  'founder-week': { surface: 'founder', role: 'owner', title: 'The week' },
};

/**
 * The copy the owner approves for a handyman's HandyCam screen, written out here and not read back
 * from the views it is checked against: the job's name, the scope states, the answers' words, the two
 * actions, what closes the scope, and the layout's heading. It holds no price.
 */
export const HANDYMAN_APPROVED_COPY: readonly string[] = [
  'Job 1248, 27 Elm Road bathroom',
  'recording',
  'waiting',
  'approved',
  'declined',
  'offline',
  'mirror',
  'skip',
  'shelves',
  'Confirm scope',
  'Continue job',
  'The payer decides on the changed items',
  'HandyCam',
];

// The preview's week: Wednesday 14, Thursday 15 and Friday 16 April 2027, UK summer time.
const at = (day: 14 | 15 | 16, hhmm: string) => `2027-04-${day}T${hhmm}:00+01:00`;
const ref = (id: string) => ({ business: FIXTURE_BUSINESS, id });

const subject = (
  id: string,
  kind: ScreenSubject['kind'],
  label: string,
  facts: ScreenSubject['facts'],
): ScreenSubject => ({ business: FIXTURE_BUSINESS, id, kind, label, facts });

const obligation = (
  subjects: string[],
  role: Role,
  state: ScreenObligation['state'],
  rest: Partial<ScreenObligation> = {},
): ScreenObligation => ({
  subjects: subjects.map(ref),
  accountableRole: role,
  holder: null,
  acknowledgement: { state: 'none' },
  state,
  ...rest,
});

const ben = { kind: 'party', id: 'party-demo-ben' } as const;
const desk = { kind: 'agent', id: 'agent:desk' } as const;
type Body = Pick<ScreenView, 'subjects' | 'obligations'>;

/** Wednesday 22:02, 22:14 and Thursday 12:52: the night report, then Dana's chat. */
function operate(moment: 'open' | 'taken' | 'held'): Body {
  if (moment === 'held') {
    const complaint = subject('complaint-demo-dana', 'complaint', 'Marks by the TV bracket after a visit', {
      duty: {
        current_owner: ben.id,
        human_ack: 'ack-demo-dana',
        original_due_s: 1800,
        durable_count: 1,
        visible: true,
        closing_evidence: null,
      },
      messages: { purpose: 'ask when to call', question_count: 1 },
    });
    return {
      subjects: [complaint],
      obligations: [
        obligation([complaint.id], 'operator', 'held', {
          holder: ben,
          acknowledgement: { state: 'acknowledged', by: ben, at: at(15, '12:50') },
          dueAt: at(15, '13:20'),
          nextAction: { id: 'ask-when-to-call', label: 'Ask Dana when to call' },
          closingEvidence: 'Your recorded decision, then Dana’s reply',
        }),
      ],
    };
  }
  const taken = moment === 'taken';
  const leak = subject('urgent-demo-leak', 'urgent', 'Water through the kitchen ceiling, Flat 3', {
    urgent: {
      status: taken ? 'accepted' : 'unacknowledged',
      current_holder: taken ? ben.id : null,
      human_ack: taken ? 'ack-demo-leak' : null,
      disposition: null,
      original_due_s: 1860,
      elapsed_s: taken ? 840 : 120,
      last_confirmed_progress_s: taken ? 840 : null,
      next_due_s: taken ? 2700 : 1860,
      visible: true,
    },
    visit: { id: null, status: 'none' },
  });
  return {
    subjects: [leak],
    obligations: [
      obligation([leak.id], 'operator', taken ? 'taken' : 'open', {
        holder: taken ? ben : null,
        acknowledgement: taken ? { state: 'acknowledged', by: ben, at: at(14, '22:14') } : { state: 'none' },
        dueAt: at(14, taken ? '22:45' : '22:31'),
        nextAction: taken
          ? { id: 'book-make-safe', label: 'Book a make-safe visit' }
          : { id: 'accept-report', label: 'Accept the report' },
        closingEvidence: 'A qualified person’s outcome; a visit ending does not close it',
      }),
    ],
  };
}

/** Friday 14:01 and 15:15: Jo's chat, filed under a tap quote and a door booking. */
function oneChatTwoJobs(moment: 'waiting' | 'arrived'): Body {
  const arrived = moment === 'arrived';
  const chat = subject('chat-demo-jo', 'chat', 'Jo Lambert', {
    messages: { purpose: 'file each message under its job', question_count: 0 },
  });
  const tap = subject('quote-demo-tap', 'quote', 'Leaking kitchen tap', {
    tv: {
      status: arrived ? 'quote_resumed' : 'awaiting_photo',
      attachment_count: arrived ? 1 : 0,
      photo: arrived ? 'photo-demo-tap' : null,
      reminder_state: arrived ? 'retired' : 'active',
      original_update_due_s: 7200,
    },
  });
  const door = subject('booking-demo-door', 'booking', 'Sticking back door', {
    booking: {
      current_starts_at: at(16, '10:00'),
      current_ends_at: at(16, '12:00'),
      monday_is_preference_only: true,
      terms_id: 'terms-demo-door',
      version: 1,
    },
  });
  return {
    subjects: [chat, tap, door],
    obligations: [
      obligation([tap.id], 'operator', arrived ? 'arrived' : 'waiting', {
        holder: desk,
        dueAt: at(16, '16:00'),
        nextAction: arrived
          ? { id: 'wait-for-jo', label: 'Wait for Jo’s reply; Jo asked not to be chased' }
          : { id: 'remind-photo', label: 'Remind Jo about the photo at 14:30' },
        closingEvidence: 'Quote delivered to Jo',
      }),
      obligation([door.id], 'operator', 'waiting', {
        holder: desk,
        dueAt: at(15, '18:00'),
        nextAction: { id: 'wait-for-pick', label: 'Monday 10:00 is offered; Friday stays until Jo confirms' },
        closingEvidence: 'Jo confirms a day on the picker',
      }),
    ],
  };
}

type Record_ = [
  id: string,
  kind: ScreenSubject['kind'],
  label: string,
  state: ScreenObligation['state'],
  owner: string,
  closes: string,
  facts: ScreenSubject['facts'],
];

/** Every promise with its proof: the oversee table's rows. */
const OVERSEE_ROWS: Record_[] = [
  [
    'finance-demo-balance',
    'finance',
    'Customer balance',
    'closed',
    'agent:money',
    'Provider confirmed the refund against the payment',
    { finance: { owner: 'agent:money', status: 'matched' } },
  ],
  [
    'finance-demo-pay',
    'finance',
    'Handyman pay',
    'closed',
    'agent:money',
    'Transfer reconciled',
    { finance: { owner: 'agent:money', status: 'paid' } },
  ],
  [
    'repair-demo-wall',
    'repair',
    'Wall damage',
    'held',
    'party-demo-ben',
    'Ben’s decision and Dana’s reply',
    { repair: { status: 'open' } },
  ],
  [
    'visit-demo-access',
    'visit',
    'Another handyman',
    'waiting',
    'agent:bookings',
    'Dana confirms a visit',
    { visit: { id: null, status: 'awaiting_access' } },
  ],
  [
    'finance-demo-credit',
    'finance',
    'Supplier credit',
    'waiting',
    'agent:finance',
    'The actual credit is matched',
    { finance: { owner: 'agent:finance', status: 'pending' } },
  ],
  [
    'callback-demo-review',
    'callback',
    'Review invitation',
    'paused',
    'agent:desk',
    'The dispute closes',
    { callback: { current_owner: 'agent:desk', status: 'on_hold', original_due_s: 1800, outcome: null } },
  ],
  [
    'urgent-demo-night',
    'urgent',
    'Night report, Flat 3',
    'held',
    'party-demo-ben',
    'A qualified person’s outcome',
    { urgent: { status: 'accepted', current_holder: 'party-demo-ben', visible: true } },
  ],
  [
    'visit-demo-makesafe',
    'visit',
    'Make-safe visit',
    'waiting',
    'party-demo-priya',
    'Visit outcome recorded',
    { visit: { id: 'visit-demo-makesafe', status: 'booked' } },
  ],
];

function oversee(moment: 'all' | 'needs-a-person' | 'waiting-on-others'): Body {
  const rows = OVERSEE_ROWS.filter(([, , , state]) =>
    moment === 'needs-a-person'
      ? state === 'held'
      : moment === 'waiting-on-others'
        ? state === 'waiting' || state === 'paused'
        : true,
  );
  return {
    subjects: rows.map(([id, kind, label, , , , facts]) => subject(id, kind, label, facts)),
    obligations: rows.map(([id, , , state, owner, closes]) =>
      obligation([id], 'operator', state, {
        holder: { kind: owner.startsWith('party') ? 'party' : 'agent', id: owner },
        closingEvidence: closes,
      }),
    ),
  };
}

const HANDYCAM = {
  record: { status: 'recording', revision: 1, state: 'open' },
  waiting: { status: 'waiting', revision: 2, state: 'waiting' },
  approved: { status: 'approved', revision: 2, state: 'approved' },
  declined: { status: 'declined', revision: 2, state: 'declined' },
  offline: { status: 'offline', revision: 2, state: 'offline' },
} as const;

/** Job 1248, bathroom at 27 Elm Road: a handyman's view, with no price anywhere. */
function handycam(moment: keyof typeof HANDYCAM): Body {
  const m = HANDYCAM[moment];
  const scope = subject('scope-demo-1248', 'scope', 'Job 1248, 27 Elm Road bathroom', {
    handycam: {
      status: m.status,
      scope_revision: m.revision,
      answers: { mirror: 'skip', shelves: 2 },
      evidence: moment === 'record' ? ['voice-note-demo'] : ['voice-note-demo', 'scope-demo-v2'],
      ...(moment === 'offline' ? { drafts_pending: 1 } : {}),
    },
  });
  const handyman = { kind: 'party', id: 'party-demo-priya' } as const;
  const next = {
    record: { id: 'confirm-scope', label: 'Confirm scope' },
    waiting: undefined,
    approved: { id: 'continue-job', label: 'Continue job' },
    declined: { id: 'continue-job', label: 'Continue job' },
    offline: undefined,
  }[moment];
  return {
    subjects: [scope],
    obligations: [
      obligation([scope.id], 'contractor', m.state, {
        holder: moment === 'waiting' ? { kind: 'party', id: 'party-demo-payer' } : handyman,
        acknowledgement:
          moment === 'approved'
            ? { state: 'acknowledged', by: handyman, at: at(14, '12:49') }
            : { state: 'none' },
        ...(next ? { nextAction: next } : {}),
        closingEvidence: 'The payer decides on the changed items',
      }),
    ],
  };
}

/**
 * Mrs Osei's 30 homes in Nottingham, from the payer's side, with the preview's sample year: a £5,000
 * budget, £4,500 spent, £430 reserved while rules are on (£70 free) and £250 reserved when paused
 * (£250 free).
 */
function homes(moment: 'on' | 'extra' | 'paused'): Body {
  const payer = (reserved?: number): ScreenSubject['facts'] => ({
    payer: {
      spending_limit_pence: 20000,
      emergency_limit_pence: 25000,
      budget_pence: 500000,
      budget_spent_pence: 450000,
      ...(reserved ? { budget_reserved_pence: reserved } : {}),
    },
  });
  const owner = { kind: 'party', id: 'party-demo-osei' } as const;
  if (moment === 'on') {
    // Flat 9's £125 door is within the £200 rule but not the £70 of budget that is free.
    const home = subject('home-demo-nottingham', 'home', 'Nottingham, 30 homes', payer(43000));
    const door = subject('quote-demo-flat9', 'quote', 'Flat 9, internal door will not close', {
      quote: { preview_pence: 12500 },
    });
    return {
      subjects: [home, door],
      obligations: [
        obligation([door.id], 'landlord', 'waiting', {
          holder: owner,
          nextAction: { id: 'approve-anyway', label: 'Approve £125 anyway' },
          closingEvidence: 'You approve it anyway or wait for budget',
        }),
      ],
    };
  }
  if (moment === 'extra') {
    const home = subject('home-demo-nottingham', 'home', 'Nottingham, 30 homes', payer(43000));
    const handle = subject('booking-demo-flat4', 'booking', 'Flat 4, add a second door handle', {
      quote: { old_pence: 18500, old_version: 1, preview_pence: 21500 },
    });
    return {
      subjects: [home, handle],
      obligations: [
        obligation([handle.id], 'landlord', 'waiting', {
          holder: owner,
          nextAction: { id: 'approve-extra', label: 'Approve £215' },
          closingEvidence: 'You approve the extra or keep the £185 repair',
        }),
      ],
    };
  }
  // Auto-approval is paused: £250 is already committed to repairs approved earlier, and a separate £250 is left to spend; the two repairs waiting for approval (£305 together) are £55 more than that.
  const home = subject('home-demo-nottingham', 'home', 'Nottingham, 30 homes', payer(25000));
  const tap = subject('quote-demo-flat2', 'quote', 'Flat 2, dripping tap', {
    quote: { preview_pence: 18000 },
  });
  const door = subject('quote-demo-flat9', 'quote', 'Flat 9, internal door', {
    quote: { preview_pence: 12500 },
  });
  return {
    subjects: [home, tap, door],
    obligations: [
      obligation([home.id], 'landlord', 'paused', {
        holder: owner,
        acknowledgement: { state: 'acknowledged', by: owner, at: at(14, '09:12') },
        nextAction: { id: 'resume-auto-approval', label: 'Resume auto-approval' },
      }),
      obligation([tap.id, door.id], 'landlord', 'waiting', {
        holder: owner,
        nextAction: { id: 'choose-approvals', label: 'Choose what to approve' },
        closingEvidence: 'You approve or decline each repair',
      }),
    ],
  };
}

const paidJob = (id: string, title: string, paid: string) =>
  subject(id, 'job', title, { finance: { status: 'paid' }, founder: { paid_label: paid } });

const suggestion = (id: string, title: string, handy: string, ben: string | null) =>
  subject(id, 'complaint', title, { founder: { handy_suggested: handy, ben_decision: ben } });

/**
 * The founder's money powers, the week's untouched share and Handy's suggestions beside Ben's
 * decisions. A power's limit is present only while the power is on; Ben's decision is null until he
 * decides, and the screen then keeps Handy's suggestion hidden.
 */
function founderBody(
  goodwill: boolean,
  week: {
    of: string;
    period: string;
    untouched: number;
    touched: number;
    paid: number;
    takenPence: number;
    complaints: number;
    open: number;
  },
  withFigures: boolean,
): Body {
  const money = subject('founder-demo-money', 'founder_money', 'What Handy may do with money', {
    founder: {
      ...(goodwill
        ? {
            shadow: false,
            goodwill_pence: 2500,
            goodwill_month_pence: 20000,
            goodwill_month_spent_pence: 7500,
            goodwill_offers_month: 3,
          }
        : { shadow: true }),
      week_of: week.of,
      untouched_percent: week.untouched,
      untouched_period: week.period,
      touched_count: week.touched,
      // Only the week page shows the week's figures, so Controls carries no money total.
      ...(withFigures
        ? {
            paid_jobs: week.paid,
            taken_pence: week.takenPence,
            complaints: week.complaints,
            complaints_open: week.open,
          }
        : {}),
    },
  });
  const jobs = [
    paidJob('JOB-101', 'Dripping tap, 4 Example Row', 'Paid Mon'),
    paidJob('JOB-104', 'Door handle, Flat 2 Test House', 'Paid Tue'),
    paidJob('JOB-109', 'Shelf fitting, 9 Sample Close', 'Paid Wed'),
  ];
  const suggestions = [
    suggestion('s1', 'Late arrival, 3 Test Lane', 'Goodwill £20', 'Goodwill £25'),
    suggestion('s2', 'Marked wall, Flat 6', 'Refund £40', 'No refund'),
    suggestion('s3', 'Second visit, 7 Sample Way', 'Goodwill £15', goodwill ? 'Goodwill £15' : null),
  ];
  return {
    subjects: [money, ...jobs, ...suggestions],
    obligations: [
      obligation([money.id], 'owner', 'open', {
        holder: { kind: 'party', id: 'party-demo-founder' },
        dueAt: goodwill ? '2027-03-31T09:00:00+01:00' : undefined,
        nextAction: goodwill
          ? {
              id: 'read-goodwill-offers',
              label: 'Read the month’s offers, each with its reason and evidence',
            }
          : { id: 'preview-goodwill', label: 'Preview a goodwill limit' },
        closingEvidence: goodwill ? 'You renew the limit or turn it off at the review' : undefined,
      }),
    ],
  };
}

const STEADY_WEEK = {
  of: '21 December',
  period: 'last week · sample',
  untouched: 71,
  touched: 6,
  paid: 21,
  takenPence: 418000,
  complaints: 2,
  open: 0,
};
const DRIFTING_WEEK = {
  of: '28 December',
  period: 'this week · sample',
  untouched: 48,
  touched: 9,
  paid: 17,
  takenPence: 326000,
  complaints: 5,
  open: 2,
};

function founder(moment: 'shadow' | 'goodwill'): Body {
  return founderBody(moment === 'goodwill', STEADY_WEEK, false);
}

function founderWeek(moment: 'steady' | 'drifting'): Body {
  return moment === 'steady' ? founderBody(false, STEADY_WEEK, true) : founderBody(true, DRIFTING_WEEK, true);
}

/** The contract value for one moment of the approved preview. */
export function screenViewFixture(m: ScreenMoment): ScreenView {
  const { surface, role } = SURFACE_OF[m.screen];
  const body = ((): Body => {
    switch (m.screen) {
      case 'desk-operate':
        return operate(m.moment);
      case 'desk-case':
        return oneChatTwoJobs(m.moment);
      case 'desk-oversee':
        return oversee(m.moment);
      case 'handycam':
        return handycam(m.moment);
      case 'homes':
        return homes(m.moment);
      case 'founder':
        return founder(m.moment);
      case 'founder-week':
        return founderWeek(m.moment);
    }
  })();
  return { surface, role, business: FIXTURE_BUSINESS, ...body };
}

export function allScreenMoments(): ScreenMoment[] {
  return (Object.keys(SCREEN_MOMENTS) as ScreenId[]).flatMap((screen) =>
    SCREEN_MOMENTS[screen].map((moment) => ({ screen, moment }) as ScreenMoment),
  );
}

/**
 * The payer's side of HandyCam for job 1248: the same scope the handyman sees, with the agreed total
 * and the change in pounds that only the payer reads (`role` landlord).
 */
export function handycamPayerFixture(moment: keyof typeof HANDYCAM): ScreenView {
  const m = HANDYCAM[moment];
  const waiting = moment === 'waiting';
  const decided = moment === 'approved' || moment === 'declined';
  const payer = { kind: 'party', id: 'party-demo-osei' } as const;
  // Until a scope is sent the payer has nothing to check: no scope subject, no obligation, no draft.
  if (!waiting && !decided)
    return {
      surface: 'handyman',
      role: 'landlord',
      business: FIXTURE_BUSINESS,
      subjects: [],
      obligations: [],
    };
  const scope = subject('scope-demo-1248', 'scope', 'Job 1248, 27 Elm Road bathroom', {
    handycam: {
      status: m.status,
      scope_revision: m.revision,
      answers: { mirror: 'skip', shelves: 2 },
      evidence: ['scope-demo-v2'],
    },
    quote: {
      old_pence: 26500,
      old_version: 1,
      ...(moment === 'declined' ? {} : { preview_pence: 30700 }),
    },
  });
  return {
    surface: 'handyman',
    role: 'landlord',
    business: FIXTURE_BUSINESS,
    subjects: [scope],
    obligations: [
      obligation([scope.id], 'landlord', waiting ? 'waiting' : m.state, {
        holder: payer,
        acknowledgement:
          moment === 'approved'
            ? { state: 'acknowledged', by: payer, at: at(14, '12:49') }
            : { state: 'none' },
        ...(waiting ? { nextAction: { id: 'approve-change', label: 'Approve £307 total' } } : {}),
        closingEvidence: 'You approve the change or keep the original job',
      }),
    ],
  };
}

/** What the owner's projection would say for the fixture's viewer: role, readable subjects and the copy approved for that role. */
export function fixtureProjection(m: ScreenMoment): TrustedProjection {
  const view = screenViewFixture(m);
  return projectionOf(view);
}

/** The same for the payer's side of a HandyCam moment. */
export function payerProjection(moment: keyof typeof HANDYCAM): TrustedProjection {
  return projectionOf(handycamPayerFixture(moment));
}

function projectionOf(view: ScreenView): TrustedProjection {
  return {
    business: view.business,
    role: view.role,
    readable: view.subjects.map((s) => ({ business: s.business, id: s.id })),
    approvedCopy: view.role === 'contractor' ? HANDYMAN_APPROVED_COPY : [],
  };
}

/** The price facts a view carries, each bound to the subject that owns it. */
function priceBindingsOf(view: ScreenView): FactBinding[] {
  return view.subjects.flatMap((s) =>
    Object.entries(s.facts).flatMap(([family, facts]) =>
      Object.keys(facts ?? {})
        .filter((field) => isPriceFact(`${family}.${field}`))
        .map((field) => ({
          subject: { business: s.business, id: s.id },
          fact: `${family}.${field}`,
        })),
    ),
  );
}

/** A layout proposal for a moment: the approved headline, then the blocks that read the view's subjects. It holds no value, and a price block only where an owner price exists and the role may see it. */
export function viewSpecFixture(m: ScreenMoment): ViewSpec {
  const view = screenViewFixture(m);
  const subjects = view.subjects.map((s) => ({ business: s.business, id: s.id }));
  const priced = priceBindingsOf(view);
  const blocks: ViewSpec['blocks'] = [
    { block: 'headline', label: SURFACE_OF[m.screen].title },
    { block: 'step_timeline', subjects },
    { block: 'options', subjects },
  ];
  if (priced.length && !NO_PRICE_ROLES.includes(view.role))
    blocks.push({ block: 'price_summary', bind: priced as [FactBinding, ...FactBinding[]], subjects });
  return { surface: view.surface, role: view.role, subjects, version: 1, blocks };
}
