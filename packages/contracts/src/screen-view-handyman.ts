/**
 * The handyman's side of the fixture adapter (HAO-1755, part wire-handyman): invented values for
 * Today, HandyCam and the payer's page, shaped as `ScreenView`s so the screens read them through the
 * contract. A handyman's view holds no price fact; the payer's lines and totals are `quote` facts that
 * only a role that may see a price receives. People, addresses and amounts are made up.
 */
import type { Role } from './roles';
import type { ScreenObligation, ScreenSubject, ScreenView } from './screen-view';

type Facts = ScreenSubject['facts'];
type Body = Pick<ScreenView, 'subjects' | 'obligations'>;
type Scope = NonNullable<NonNullable<Facts['handycam']>['scope_items']>;
type Action = { id: string; label: string; quiet?: boolean };

export const HANDYCAM_MOMENTS = [
  'record',
  'read',
  'waiting',
  'approved',
  'declined',
  'offline',
  'checked',
] as const;
export type HandycamMoment = (typeof HANDYCAM_MOMENTS)[number];

export const TODAY_MOMENTS = ['busy', 'on-site', 'done', 'quiet'] as const;
export type TodayMoment = (typeof TODAY_MOMENTS)[number];

/** The words of each screen's headline band, which a layout carries as its `headline` block. */
export const HANDYMAN_HEADLINES: Record<
  HandycamMoment | TodayMoment,
  { lead: string; accent: string; sub: string }
> = {
  record: {
    lead: 'Say what you found.',
    accent: 'Keep talking.',
    sub: 'Agreed work carries on while you record.',
  },
  read: {
    lead: 'Is this right?',
    accent: 'Two changes.',
    sub: 'Confirm Handy’s read before it goes to the customer.',
  },
  waiting: { lead: 'Sent to the customer.', accent: 'Carry on.', sub: 'Only the two changed lines wait.' },
  approved: {
    lead: 'Approved.',
    accent: 'Do the extra work.',
    sub: 'The customer said yes to both changes.',
  },
  declined: {
    lead: 'Declined.',
    accent: 'Agreed work stands.',
    sub: 'The customer left out the two changes.',
  },
  offline: { lead: 'No signal.', accent: 'Draft kept.', sub: 'It stays on this phone until it can go.' },
  checked: {
    lead: 'Signal is back.',
    accent: 'Draft rechecked.',
    sub: 'The scope moved while you were offline.',
  },
  busy: { lead: 'Two visits today.', accent: 'Next at 10:30.', sub: 'Tap I’m here when you arrive.' },
  'on-site': {
    lead: 'You are on site.',
    accent: 'One change waits.',
    sub: 'Agreed work carries on while the customer answers.',
  },
  done: {
    lead: 'Day finished.',
    accent: 'Two visits done.',
    sub: 'Handy checks the work before it is closed.',
  },
  quiet: { lead: 'Nothing booked.', accent: 'Check the Feed.', sub: 'New jobs appear there first.' },
};

/**
 * Every display string the handyman's two screens may carry, written out here and never read back from
 * the views they are checked against. It holds no price.
 */
export const HANDYMAN_SCREEN_COPY: readonly string[] = [
  // names and places
  'Test Customer',
  'Test Tenant',
  '27 Example Road',
  '27 Example Road, Testville',
  '4 Sample Close, Testville',
  'Bathroom refit, day 2',
  // scope lines
  'Fit the new basin tap',
  'Isolate, remove the old tap, fit and test',
  'About 1 hr',
  'Re-seal around the bath',
  'Strip and renew the silicone',
  'About 45 min',
  'Replace the rotten floor panel',
  'Soft board found under the basin',
  'About 1 hr 30 min',
  'Fit an isolating valve',
  'The old pipe has none',
  'About 30 min',
  'read',
  'checked',
  'agreed',
  'proposed',
  'pending-send',
  // handy's read and the draft
  '0:18',
  '0:42',
  'The board under the basin is soft, I think it’s rotted. The pipe’s got no isolating valve either.',
  'Handy read two changes: replace the rotten floor panel, and fit an isolating valve.',
  '10:47',
  'The isolating valve was already approved by Ben, so only the floor panel is left to send.',
  'Do not start the changed lines until they are approved.',
  'Ben has been told and may call the customer.',
  // obligations
  'You, on site',
  'Customer answers, Ben follows up',
  'Confirm before you leave site',
  'Answer by 17:00, or Ben phones',
  'Arrive between 10:30 and 12:30',
  'Stop when you have said it all',
  'Confirm the two changes, or record again',
  'Carry on with the agreed work',
  'Do the changed lines with the agreed ones',
  'Finish the agreed work as booked',
  'Carry on. It sends itself when signal returns',
  'Confirm the floor panel, or record again',
  'Tap I’m here when you arrive',
  'Carry on with the agreed work. Open HandyCam for anything new',
  'You confirm Handy’s read',
  'The customer’s approval',
  'The customer’s yes or no',
  'Your after photos of each line',
  'Your after photos of the agreed lines',
  'Your after photos, and the customer’s yes',
  // buttons
  'Stop',
  'Cancel',
  'Confirm and send',
  'Record again',
  'Back to Today',
  'Back to the job',
  'Try sending now',
  'On my way',
  'Job sheet',
  'Open HandyCam',
  'Finish the visit',
  // visits
  'Basin tap and bath seal',
  'Hang two shelves',
  'Replace a door handle',
  '10:30 to 12:30',
  '14:00 to 16:00',
  '08:00 to 10:00',
  'next',
  'on-site',
  'later',
  'done',
  'ok',
  'warn',
  'Materials in the van',
  'Customer told you are coming',
  'Arrived 10:34',
  'One change waits for the customer',
  'Rotten floor panel and isolating valve',
  'Sent 10:52. Waiting for the customer.',
  // layout headings
  'Today',
  ...Object.values(HANDYMAN_HEADLINES).flatMap((h) => [h.lead, h.accent, h.sub]),
];

const priya = { kind: 'party', id: 'party-demo-priya' } as const;
const osei = { kind: 'party', id: 'party-demo-osei' } as const;
const payerHolder = { kind: 'party', id: 'party-demo-payer' } as const;

const refOf = (business: string) => (id: string) => ({ business, id });

const agreed = (): Scope => [
  {
    id: 'a1',
    title: 'Fit the new basin tap',
    detail: 'Isolate, remove the old tap, fit and test',
    time: 'About 1 hr',
    status: 'agreed',
    changed: false,
  },
  {
    id: 'a2',
    title: 'Re-seal around the bath',
    detail: 'Strip and renew the silicone',
    time: 'About 45 min',
    status: 'agreed',
    changed: false,
  },
];

const changed = (status: Scope[number]['status']): Scope => [
  {
    id: 'c1',
    title: 'Replace the rotten floor panel',
    detail: 'Soft board found under the basin',
    time: 'About 1 hr 30 min',
    status,
    changed: true,
  },
  {
    id: 'c2',
    title: 'Fit an isolating valve',
    detail: 'The old pipe has none',
    time: 'About 30 min',
    status,
    changed: true,
  },
];

const READ = {
  heard: 'The board under the basin is soft, I think it’s rotted. The pipe’s got no isolating valve either.',
  made: 'Handy read two changes: replace the rotten floor panel, and fit an isolating valve.',
};

const confirmActions: Action[] = [
  { id: 'confirm', label: 'Confirm and send' },
  { id: 'again', label: 'Record again', quiet: true },
];
const backToJob: Action[] = [{ id: 'go', label: 'Back to the job' }];

interface CamMoment {
  status: NonNullable<NonNullable<Facts['handycam']>['status']>;
  state: ScreenObligation['state'];
  revision: number;
  facts: NonNullable<Facts['handycam']>;
  due?: string;
  accountable?: string;
  next: string;
  closing: string;
}

const CAM: Record<HandycamMoment, CamMoment> = {
  record: {
    status: 'recording',
    state: 'open',
    revision: 1,
    facts: {
      recording_elapsed: '0:18',
      scope_items: agreed(),
      actions: [
        { id: 'stop', label: 'Stop' },
        { id: 'cancel', label: 'Cancel', quiet: true },
      ],
    },
    next: 'Stop when you have said it all',
    closing: 'You confirm Handy’s read',
  },
  read: {
    status: 'read',
    state: 'open',
    revision: 2,
    facts: {
      recording_elapsed: '0:42',
      ...READ,
      scope_items: [...agreed(), ...changed('proposed')],
      actions: confirmActions,
    },
    due: 'Confirm before you leave site',
    next: 'Confirm the two changes, or record again',
    closing: 'The customer’s approval',
  },
  waiting: {
    status: 'waiting',
    state: 'waiting',
    revision: 2,
    facts: {
      scope_items: [...agreed(), ...changed('waiting')],
      note: 'Do not start the changed lines until they are approved.',
      actions: [{ id: 'back', label: 'Back to Today', quiet: true }],
    },
    accountable: 'Customer answers, Ben follows up',
    due: 'Answer by 17:00, or Ben phones',
    next: 'Carry on with the agreed work',
    closing: 'The customer’s yes or no',
  },
  approved: {
    status: 'approved',
    state: 'approved',
    revision: 3,
    facts: { scope_items: [...agreed(), ...changed('approved')], actions: backToJob },
    next: 'Do the changed lines with the agreed ones',
    closing: 'Your after photos of each line',
  },
  declined: {
    status: 'declined',
    state: 'declined',
    revision: 2,
    facts: {
      scope_items: [...agreed(), ...changed('declined')],
      note: 'Ben has been told and may call the customer.',
      actions: backToJob,
    },
    next: 'Finish the agreed work as booked',
    closing: 'Your after photos of the agreed lines',
  },
  offline: {
    status: 'offline',
    state: 'offline',
    revision: 1,
    facts: {
      recording_elapsed: '0:42',
      scope_items: [...agreed(), ...changed('pending-send')],
      drafts_pending: 1,
      draft_saved_at: '10:47',
      actions: [{ id: 'retry', label: 'Try sending now', quiet: true }],
    },
    next: 'Carry on. It sends itself when signal returns',
    closing: 'The customer’s yes or no',
  },
  checked: {
    status: 'checked',
    state: 'open',
    revision: 3,
    facts: {
      ...READ,
      scope_items: [...agreed(), ...changed('proposed').slice(0, 1)],
      draft_saved_at: '10:47',
      draft_checked_against: 3,
      draft_changed_since:
        'The isolating valve was already approved by Ben, so only the floor panel is left to send.',
      actions: confirmActions,
    },
    next: 'Confirm the floor panel, or record again',
    closing: 'The customer’s approval',
  },
};

const subjectOf =
  (business: string) =>
  (id: string, kind: ScreenSubject['kind'], label: string, facts: Facts = {}): ScreenSubject => ({
    business,
    id,
    kind,
    label,
    facts,
  });

/** Bathroom refit, day 2, for a customer at 27 Example Road: a handyman's view, with no price anywhere. */
export function handycamBody(moment: HandycamMoment, business: string): Body {
  const m = CAM[moment];
  const make = subjectOf(business);
  const ref = refOf(business);
  const customer = make('chat-demo-customer', 'chat', 'Test Customer');
  const address = make('home-demo-example-road', 'home', '27 Example Road');
  const scope = make('scope-demo-1248', 'scope', 'Bathroom refit, day 2', {
    handycam: {
      status: m.status,
      scope_revision: m.revision,
      answers: { mirror: 'skip', shelves: 2 },
      evidence: moment === 'record' ? ['voice-note-demo'] : ['voice-note-demo', 'scope-demo-v2'],
      ...m.facts,
    },
  });
  return {
    subjects: [scope, customer, address],
    obligations: [
      {
        subjects: [customer, address, scope].map((s) => ref(s.id)),
        accountableRole: 'contractor',
        accountableLabel: m.accountable ?? 'You, on site',
        holder: moment === 'waiting' ? payerHolder : priya,
        acknowledgement:
          moment === 'approved'
            ? { state: 'acknowledged', by: priya, at: '2027-04-14T12:49:00+01:00' }
            : { state: 'none' },
        ...(m.due ? { dueLabel: m.due } : {}),
        nextAction: { id: 'next', label: m.next },
        closingEvidence: m.closing,
        state: m.state,
      },
    ],
  };
}

interface VisitSpec {
  id: string;
  slot: string;
  title: string;
  area: string;
  status: 'next' | 'on-site' | 'later' | 'done';
  who: 'customer' | 'tenant';
  open?: {
    due: string;
    next: string;
    closing: string;
    chips: { text: string; tone: 'ok' | 'warn' }[];
    actions: Action[];
  };
}

const NEXT_OPEN = {
  due: 'Arrive between 10:30 and 12:30',
  next: 'Tap I’m here when you arrive',
  closing: 'Your after photos, and the customer’s yes',
};

const V_NEXT: VisitSpec = {
  id: 'visit-demo-1',
  slot: '10:30 to 12:30',
  title: 'Basin tap and bath seal',
  area: '27 Example Road, Testville',
  status: 'next',
  who: 'customer',
  open: {
    ...NEXT_OPEN,
    chips: [
      { text: 'Materials in the van', tone: 'ok' },
      { text: 'Customer told you are coming', tone: 'ok' },
    ],
    actions: [
      { id: 'omw', label: 'On my way' },
      { id: 'sheet', label: 'Job sheet', quiet: true },
    ],
  },
};
const V_ON_SITE: VisitSpec = {
  ...V_NEXT,
  status: 'on-site',
  open: {
    ...NEXT_OPEN,
    next: 'Carry on with the agreed work. Open HandyCam for anything new',
    chips: [
      { text: 'Arrived 10:34', tone: 'ok' },
      { text: 'One change waits for the customer', tone: 'warn' },
    ],
    actions: [
      { id: 'cam', label: 'Open HandyCam' },
      { id: 'done', label: 'Finish the visit', quiet: true },
    ],
  },
};
const V_LATER: VisitSpec = {
  id: 'visit-demo-2',
  slot: '14:00 to 16:00',
  title: 'Hang two shelves',
  area: '4 Sample Close, Testville',
  status: 'later',
  who: 'tenant',
};
const V_DONE_1: VisitSpec = {
  ...V_LATER,
  id: 'visit-demo-0',
  slot: '08:00 to 10:00',
  title: 'Replace a door handle',
  status: 'done',
};
const V_DONE_2: VisitSpec = { ...V_LATER, status: 'done' };

const TODAY: Record<TodayMoment, VisitSpec[]> = {
  busy: [V_NEXT, V_LATER],
  'on-site': [V_ON_SITE, V_LATER],
  done: [V_DONE_1, V_DONE_2],
  quiet: [],
};

const VISIT_STATE: Record<VisitSpec['status'], ScreenObligation['state']> = {
  next: 'open',
  'on-site': 'arrived',
  later: 'open',
  done: 'closed',
};

/** The handyman's day: each visit a subject with the people and place it concerns, and what waits on the customer. */
export function todayBody(moment: TodayMoment, business: string): Body {
  const make = subjectOf(business);
  const ref = refOf(business);
  const people = {
    customer: [
      make('chat-demo-customer', 'chat', 'Test Customer'),
      make('home-demo-example-road', 'home', '27 Example Road'),
    ],
    tenant: [make('chat-demo-tenant', 'chat', 'Test Tenant')],
  };
  const subjects: ScreenSubject[] = [];
  const add = (s: ScreenSubject) => {
    if (!subjects.some((x) => x.id === s.id)) subjects.push(s);
  };
  const obligations: ScreenObligation[] = [];
  for (const v of TODAY[moment]) {
    const visit = make(v.id, 'visit', v.title, {
      visit: {
        status: v.status,
        slot: v.slot,
        area: v.area,
        chips: v.open?.chips ?? [],
        actions: v.open?.actions ?? [],
      },
    });
    add(visit);
    people[v.who].forEach(add);
    obligations.push({
      subjects: [visit, ...people[v.who]].map((s) => ref(s.id)),
      accountableRole: 'contractor',
      accountableLabel: 'You, on site',
      holder: priya,
      acknowledgement: { state: 'none' },
      ...(v.open ? { dueLabel: v.open.due, nextAction: { id: 'next', label: v.open.next } } : {}),
      ...(v.open ? { closingEvidence: v.open.closing } : {}),
      state: VISIT_STATE[v.status],
    });
  }
  if (moment === 'on-site')
    add(
      make('scope-demo-waiting', 'scope', 'Rotten floor panel and isolating valve', {
        handycam: { status: 'waiting', note: 'Sent 10:52. Waiting for the customer.' },
      }),
    );
  return { subjects, obligations };
}

/**
 * The payer's side of HandyCam: the same scope the handyman sees, with the lines and totals only the
 * payer reads. Until a change is sent the payer has nothing to check.
 */
export function payerBody(moment: 'waiting' | 'approved' | 'declined', business: string, role: Role): Body {
  const make = subjectOf(business);
  const cam = CAM[moment];
  const line = (id: string, title: string, detail: string, price_pence: number, kind: 'agreed' | 'new') => ({
    id,
    title,
    detail,
    price_pence,
    kind,
  });
  const agreedLines = [
    line('a1', 'Fit the new basin tap', 'Booked for Tuesday', 8400, 'agreed'),
    line('a2', 'Re-seal around the bath', 'Booked for Tuesday', 5600, 'agreed'),
  ];
  const newLines = [
    line('c1', 'Replace the rotten floor panel', 'Soft board found under the basin', 9600, 'new'),
    line('c2', 'Fit an isolating valve', 'The old pipe has none', 3800, 'new'),
  ];
  const declined = moment === 'declined';
  const scope = make('scope-demo-1248', 'scope', 'Bathroom refit, day 2', {
    handycam: {
      status: cam.status,
      scope_revision: cam.revision,
      answers: { mirror: 'skip', shelves: 2 },
      evidence: ['scope-demo-v2'],
    },
    quote: {
      old_pence: 14000,
      old_version: 1,
      ...(declined ? {} : { preview_pence: 27400 }),
      lines: declined ? agreedLines : [...agreedLines, ...newLines],
    },
    payer: {
      heading: 'Two extra jobs found at your property',
      intro:
        'Hello Test Customer. While fitting your tap, your handyman found two things that need doing. Nothing changes unless you say yes.',
      contact: 'Ben',
    },
  });
  return {
    subjects: [scope],
    obligations: [
      {
        subjects: [{ business, id: scope.id }],
        accountableRole: role,
        holder: osei,
        acknowledgement:
          moment === 'approved'
            ? { state: 'acknowledged', by: osei, at: '2027-04-14T12:49:00+01:00' }
            : { state: 'none' },
        ...(moment === 'waiting'
          ? { nextAction: { id: 'approve-change', label: 'Approve £274 total' } }
          : {}),
        closingEvidence: 'You approve the change or keep the original job',
        state: cam.state,
      },
    ],
  };
}
