/**
 * The screen contract's rules (HAO-1755 part screen-contract): its fact names and value types are the
 * public view fields fixture version 4 reports, every approved preview moment is a valid contract
 * value, and the checks take the viewer's role and readable subjects from the trusted projection,
 * refuse an unknown block, a price in a handyman or tenant view, and any subject reference the viewer
 * may not read.
 */
import { describe, expect, it } from 'vitest';
import {
  FIXTURE_BUSINESS,
  FIXTURE_OTHER_BUSINESS,
  SCREEN_FACT_NAMES,
  SCREEN_MOMENTS,
  SubjectFactFamilies,
  V4_PUBLIC_VIEW_FIELD_COUNT,
  allScreenMoments,
  checkScreenView,
  checkViewSpec,
  fixtureProjection,
  HANDYMAN_APPROVED_COPY,
  handycamPayerFixture,
  payerProjection,
  screenViewFixture,
  viewSpecFixture,
  type TrustedProjection,
} from './index';

/**
 * The 57 public view fields fixture version 4 checks through read_operator, reopen_service_view,
 * read_due, read_milestone, read_scoped_work, read_current_picker, typed_preview and request_drafts,
 * as `family.field` (a per-run key in a path and the `v4-` prefix are dropped). Typed here so the test
 * needs no fixture file.
 */
const V4_PUBLIC_VIEW_FIELDS = [
  'booking.charge_pence',
  'booking.current_ends_at',
  'booking.current_starts_at',
  'booking.monday_is_preference_only',
  'booking.terms_id',
  'booking.version',
  'callback.current_owner',
  'callback.original_due_s',
  'callback.outcome',
  'callback.status',
  'duty.closing_evidence',
  'duty.current_owner',
  'duty.durable_count',
  'duty.human_ack',
  'duty.original_due_s',
  'duty.visible',
  'finance.owner',
  'finance.status',
  'legacy.open_visit_unassigned',
  'messages.purpose',
  'messages.question_count',
  'other.reminder_state',
  'picker.decision',
  'picker.visible_subject',
  'quote.approved_send_count',
  'quote.draft_failure',
  'quote.last_decision',
  'quote.missing_fields',
  'quote.model_calls_since_preview_requested',
  'quote.new_approved',
  'quote.old_pence',
  'quote.old_version',
  'quote.preview',
  'quote.preview_pence',
  'quote.verified_evidence',
  'repair.status',
  'tools.global_mount',
  'tools.unrelated_subject_access_count',
  'tv.attachment_count',
  'tv.original_update_due_s',
  'tv.photo',
  'tv.reminder_state',
  'tv.status',
  'urgent.current_holder',
  'urgent.disposition',
  'urgent.elapsed_s',
  'urgent.human_ack',
  'urgent.last_confirmed_progress_s',
  'urgent.next_due_s',
  'urgent.original_due_s',
  'urgent.status',
  'urgent.visible',
  'view.allowed',
  'view.evidence',
  'view.subjects',
  'visit.id',
  'visit.status',
];

/** Values v4 reports for fields a design could mistake for another type: nulls and numbers. */
const V4_REPORTED: Record<string, unknown> = {
  'legacy.open_visit_unassigned': 1,
  'quote.new_approved': null,
  'quote.preview': null,
  'callback.outcome': null,
  'picker.visible_subject': null,
  'visit.id': null,
  'urgent.current_holder': null,
  'urgent.disposition': null,
  'urgent.human_ack': null,
  'urgent.elapsed_s': 1799,
  'urgent.last_confirmed_progress_s': 60,
  'duty.closing_evidence': null,
  'duty.human_ack': null,
  'booking.version': 3,
  'quote.old_version': 2,
};

const ctx = (role: TrustedProjection['role'], readable = ['job-1']): TrustedProjection => ({
  business: FIXTURE_BUSINESS,
  role,
  readable: readable.map((id) => ({ business: FIXTURE_BUSINESS, id })),
  approvedCopy: ['Job table', 'Visit'],
});
const subj = { business: FIXTURE_BUSINESS, id: 'job-1' };
const spec = (role: string, blocks: unknown[], subjects: unknown[] = [subj]) => ({
  surface: 'handyman',
  role,
  subjects,
  version: 1,
  blocks,
});
const bindTo = (fact: string, id = 'job-1') => ({ subject: { business: FIXTURE_BUSINESS, id }, fact });
const timeline = { block: 'step_timeline', subjects: [subj] };

/** HandyCam's scope subject alone, so a test can swap its facts and still have a view whose obligation names only subjects it lists. */
function soloScope() {
  const view = screenViewFixture({ screen: 'handycam', moment: 'record' });
  const scope = view.subjects.find((s) => s.kind === 'scope')!;
  return {
    ...view,
    subjects: [scope],
    obligations: view.obligations.map((o) => ({
      ...o,
      subjects: [{ business: scope.business, id: scope.id }],
    })),
  };
}

describe('fact names and values', () => {
  it('cover the 57 public view fields fixture version 4 reports', () => {
    expect(V4_PUBLIC_VIEW_FIELDS).toHaveLength(V4_PUBLIC_VIEW_FIELD_COUNT);
    expect(V4_PUBLIC_VIEW_FIELDS.filter((f) => !SCREEN_FACT_NAMES.includes(f))).toEqual([]);
  });

  it('name the facts the fixtures do not cover as their owners do', () => {
    expect(SCREEN_FACT_NAMES).toEqual(
      expect.arrayContaining([
        'handycam.scope_revision',
        'payer.spending_limit_pence',
        'payer.emergency_limit_pence',
        'payer.budget_pence',
        'founder.refund_limit_pence',
      ]),
    );
  });

  it('accept the nullable and numeric values v4 reports', () => {
    for (const [name, value] of Object.entries(V4_REPORTED)) {
      const [family, field] = name.split('.') as [keyof typeof SubjectFactFamilies, string];
      const schema = SubjectFactFamilies[family].partial();
      expect(schema.safeParse({ [field]: value }).success, name).toBe(true);
    }
  });

  it('refuse a value of the wrong type', () => {
    expect(SubjectFactFamilies.legacy.safeParse({ open_visit_unassigned: true }).success).toBe(false);
  });
});

describe('the fixture adapter', () => {
  it('has the 26 moments of the approved preview', () => {
    expect(allScreenMoments()).toHaveLength(26);
    expect(SCREEN_MOMENTS.handycam).toEqual([
      'record',
      'read',
      'waiting',
      'approved',
      'declined',
      'offline',
      'checked',
    ]);
  });

  it.each(allScreenMoments().map((m) => [`${m.screen} ${m.moment}`, m] as const))(
    '%s is a valid view and a valid layout for its own projection',
    (_name, m) => {
      expect(checkScreenView(screenViewFixture(m), fixtureProjection(m))).toMatchObject({ ok: true });
      expect(checkViewSpec(viewSpecFixture(m), fixtureProjection(m))).toMatchObject({ ok: true });
    },
  );

  it('opens every layout with the approved headline', () => {
    for (const m of allScreenMoments()) expect(viewSpecFixture(m).blocks[0]?.block).toBe('headline');
  });

  it('shows the night report open, then taken by Ben with his acknowledgement', () => {
    const open = screenViewFixture({ screen: 'desk-operate', moment: 'open' });
    const taken = screenViewFixture({ screen: 'desk-operate', moment: 'taken' });
    expect(open.obligations[0]).toMatchObject({
      state: 'open',
      holder: null,
      acknowledgement: { state: 'none' },
    });
    expect(taken.obligations[0]).toMatchObject({
      state: 'taken',
      holder: { id: 'party-demo-ben' },
      acknowledgement: { state: 'acknowledged', at: '2027-04-14T22:14:00+01:00' },
    });
    expect(open.subjects[0]?.facts.urgent?.status).toBe('unacknowledged');
  });

  it("keeps Jo's photo as the change between the two case moments", () => {
    const photo = (moment: 'waiting' | 'arrived') =>
      screenViewFixture({ screen: 'desk-case', moment }).subjects.find((s) => s.id === 'quote-demo-tap')
        ?.facts.tv;
    expect(photo('waiting')).toMatchObject({ attachment_count: 0, photo: null, reminder_state: 'active' });
    expect(photo('arrived')).toMatchObject({
      attachment_count: 1,
      photo: 'photo-demo-tap',
      reminder_state: 'retired',
    });
  });

  it('omits an absent price: no layout holds a price block unless its view carries a price fact', () => {
    for (const m of allScreenMoments()) {
      const view = screenViewFixture(m);
      const hasPrice = view.subjects.some((s) =>
        Object.entries(s.facts).some(([family, facts]) =>
          Object.keys(facts ?? {}).some((f) => f.endsWith('_pence') || `${family}.${f}` === 'quote.preview'),
        ),
      );
      const priceBlocks = viewSpecFixture(m).blocks.filter((b) => b.block === 'price_summary');
      expect(priceBlocks.length > 0, `${m.screen} ${m.moment}`).toBe(
        hasPrice && view.role !== 'contractor' && view.role !== 'tenant',
      );
    }
    // The night report, the founder's controls and HandyCam have no owner price, so no layout prices them.
    expect(
      viewSpecFixture({ screen: 'desk-operate', moment: 'open' }).blocks.map((b) => b.block),
    ).not.toContain('price_summary');
    expect(viewSpecFixture({ screen: 'founder', moment: 'shadow' }).blocks.map((b) => b.block)).not.toContain(
      'price_summary',
    );
  });

  it('shows Your homes with the approved budget and decision for each state', () => {
    const free = (moment: 'on' | 'extra' | 'paused') => {
      const p = screenViewFixture({ screen: 'homes', moment }).subjects.find((s) => s.kind === 'home')!.facts
        .payer!;
      return p.budget_pence! - p.budget_spent_pence! - (p.budget_reserved_pence ?? 0);
    };
    expect(free('on')).toBe(7000);
    expect(free('extra')).toBe(7000);
    expect(free('paused')).toBe(25000);
    const on = screenViewFixture({ screen: 'homes', moment: 'on' });
    expect(on.subjects.find((s) => s.id === 'quote-demo-flat9')?.facts.quote?.preview_pence).toBe(12500);
    expect(on.obligations[0]?.nextAction?.id).toBe('approve-anyway');
    const paused = screenViewFixture({ screen: 'homes', moment: 'paused' });
    expect(paused.obligations.map((o) => o.state)).toEqual(['paused', 'waiting']);
    expect(
      paused.subjects.filter((s) => s.kind === 'quote').map((s) => s.facts.quote?.preview_pence),
    ).toEqual([18000, 12500]);
  });

  it('gives the payer a side of HandyCam of their own, with the price the handyman never sees', () => {
    for (const moment of SCREEN_MOMENTS.handycam) {
      const payer = handycamPayerFixture(moment);
      expect(payer.role).toBe('landlord');
      expect(checkScreenView(payer, payerProjection(moment))).toMatchObject({ ok: true });
      expect(checkScreenView(payer, { ...payerProjection(moment), role: 'contractor' }).ok).toBe(false);
    }
    expect(handycamPayerFixture('waiting').subjects[0]?.facts.quote).toMatchObject({
      old_pence: 14000,
      preview_pence: 27400,
    });
    expect(handycamPayerFixture('waiting').obligations[0]?.nextAction?.label).toBe('Approve £274 total');
    for (const moment of ['record', 'offline'] as const)
      expect(handycamPayerFixture(moment), moment).toMatchObject({ subjects: [], obligations: [] });
  });

  it('shows a handyman no price in any HandyCam moment', () => {
    for (const moment of SCREEN_MOMENTS.handycam) {
      const view = screenViewFixture({ screen: 'handycam', moment });
      expect(view.role).toBe('contractor');
      expect(JSON.stringify(view)).not.toMatch(/pence|£/);
    }
  });
});

describe('the ViewSpec check', () => {
  it('accepts a layout of known blocks over subjects the viewer reads', () => {
    expect(checkViewSpec(spec('contractor', [timeline]), ctx('contractor')).ok).toBe(true);
  });

  it('refuses an unknown block', () => {
    const r = checkViewSpec(spec('operator', [timeline, { block: 'html', markup: 'x' }]), ctx('operator'));
    expect(r).toMatchObject({ ok: false, issues: [{ code: 'unknown_block', at: 'blocks[1]' }] });
  });

  it('refuses a known block with a field the catalogue does not name, such as an owner value', () => {
    const r = checkViewSpec(spec('operator', [{ ...timeline, text: 'It is £85' }]), ctx('operator'));
    expect(r).toMatchObject({ ok: false, issues: [{ code: 'bad_shape' }] });
  });

  it.each(['contractor', 'tenant'] as const)(
    'refuses a price block or bound price fact in a %s view',
    (role) => {
      const priceBlock = { block: 'price_summary', bind: [bindTo('booking.charge_pence')], subjects: [subj] };
      const boundFact = { block: 'facts', bind: [bindTo('quote.preview_pence')] };
      const tile = { block: 'count_tiles', tiles: [{ label: 'Visit', bind: bindTo('payer.budget_pence') }] };
      for (const block of [priceBlock, boundFact, tile])
        expect(checkViewSpec(spec(role, [block]), ctx(role))).toMatchObject({
          ok: false,
          issues: [{ code: 'price_in_role_view', at: 'blocks[0]' }],
        });
    },
  );

  it('shows a payer a price', () => {
    const block = { block: 'price_summary', bind: [bindTo('booking.charge_pence')], subjects: [subj] };
    expect(checkViewSpec(spec('landlord', [block]), ctx('landlord')).ok).toBe(true);
  });

  it('takes the role from the projection, not from the spec', () => {
    const priceBlock = { block: 'price_summary', bind: [bindTo('booking.charge_pence')], subjects: [subj] };
    const r = checkViewSpec(spec('landlord', [priceBlock]), ctx('contractor'));
    expect(!r.ok && r.issues.map((i) => i.code).sort()).toEqual(['price_in_role_view', 'role_mismatch']);
  });

  it('takes readable subjects from the projection: another business, or one the viewer cannot read', () => {
    const foreign = { business: FIXTURE_OTHER_BUSINESS, id: 'job-9' };
    const hidden = { business: FIXTURE_BUSINESS, id: 'job-2' };
    const r = checkViewSpec(
      spec('operator', [{ block: 'options', subjects: [foreign, hidden] }], [subj, foreign, hidden]),
      ctx('operator'),
    );
    expect(!r.ok && r.issues.map((i) => [i.code, i.at])).toEqual(
      expect.arrayContaining([
        ['foreign_subject', 'subjects[1]'],
        ['unreadable_subject', 'subjects[2]'],
        ['foreign_subject', 'blocks[0].subjects[0]'],
        ['unreadable_subject', 'blocks[0].subjects[1]'],
      ]),
    );
  });

  it('refuses a block subject the spec does not list', () => {
    const r = checkViewSpec(spec('operator', [timeline], []), ctx('operator'));
    expect(r).toMatchObject({ ok: false, issues: [{ code: 'unlisted_subject' }] });
  });
});

describe('the view check', () => {
  const handycam = soloScope();
  const projection = fixtureProjection({ screen: 'handycam', moment: 'record' });

  it('refuses a price fact in a handyman view', () => {
    const priced = {
      ...handycam,
      subjects: [{ ...handycam.subjects[0]!, facts: { booking: { charge_pence: 8500 } } }],
    };
    expect(checkScreenView(priced, projection)).toMatchObject({
      ok: false,
      issues: [{ code: 'price_in_role_view' }],
    });
  });

  it('refuses a view of another role, business or an unreadable subject', () => {
    const other = {
      ...handycam,
      role: 'operator',
      subjects: [{ ...handycam.subjects[0]!, id: 'scope-demo-other', business: FIXTURE_OTHER_BUSINESS }],
    };
    const r = checkScreenView(other, projection);
    expect(!r.ok && r.issues.map((i) => i.code)).toEqual(
      expect.arrayContaining(['role_mismatch', 'foreign_subject']),
    );
    const hidden = { ...handycam, subjects: [{ ...handycam.subjects[0]!, id: 'scope-demo-hidden' }] };
    expect(checkScreenView(hidden, projection)).toMatchObject({
      ok: false,
      issues: expect.arrayContaining([expect.objectContaining({ code: 'unreadable_subject' })]),
    });
  });

  it('checks the subject ids inside facts, and an obligation subject outside the view', () => {
    const base = screenViewFixture({ screen: 'desk-operate', moment: 'open' });
    const proj = fixtureProjection({ screen: 'desk-operate', moment: 'open' });
    const leaky = {
      ...base,
      subjects: [
        {
          ...base.subjects[0]!,
          facts: {
            view: { subjects: ['urgent-demo-leak', 'someone-elses'] },
            picker: { visible_subject: 'also-hidden' },
          },
        },
      ],
      obligations: [
        { ...base.obligations[0]!, subjects: [{ business: FIXTURE_BUSINESS, id: 'not-listed' }] },
      ],
    };
    const r = checkScreenView(leaky, proj);
    expect(!r.ok && r.issues.map((i) => [i.code, i.at])).toEqual(
      expect.arrayContaining([
        ['unreadable_subject', 'subjects[0].facts.view.subjects[1]'],
        ['unreadable_subject', 'subjects[0].facts.picker.visible_subject'],
        ['unreadable_subject', 'obligations[0].subjects[0]'],
        ['unlisted_subject', 'obligations[0].subjects[0]'],
      ]),
    );
  });

  it('refuses a visit id the viewer cannot read', () => {
    const base = screenViewFixture({ screen: 'desk-oversee', moment: 'all' });
    const proj = fixtureProjection({ screen: 'desk-oversee', moment: 'all' });
    const row = base.subjects.find((s) => s.id === 'visit-demo-makesafe')!;
    const bad = {
      ...base,
      subjects: base.subjects.map((s) =>
        s === row ? { ...s, facts: { visit: { id: 'visit-of-another-job', status: 'booked' } } } : s,
      ),
    };
    expect(checkScreenView(bad, proj)).toMatchObject({
      ok: false,
      issues: [{ code: 'unreadable_subject', at: expect.stringContaining('facts.visit.id') }],
    });
  });

  it.each(['contractor', 'tenant'] as const)('refuses display copy a %s was not approved to see', (role) => {
    const base = soloScope();
    const proj = { ...fixtureProjection({ screen: 'handycam', moment: 'record' }), role };
    const view = { ...base, role };
    const s0 = view.subjects[0]!;
    const priced = [
      { ...view, subjects: [{ ...s0, label: 'Skip the mirror, save £65' }] },
      { ...view, obligations: [{ ...view.obligations[0]!, closingEvidence: 'Fixed price £307' }] },
      { ...view, obligations: [{ ...view.obligations[0]!, nextAction: { id: 'x', label: 'Approve £307' } }] },
      {
        ...view,
        subjects: [
          { ...s0, facts: { handycam: { ...s0.facts.handycam!, answers: { shelves: 'two for £95' } } } },
        ],
      },
    ];
    for (const v of priced)
      expect(checkScreenView(v, proj)).toMatchObject({
        ok: false,
        issues: [{ code: 'unapproved_copy' }],
      });
    expect(checkScreenView(view, proj)).toMatchObject({ ok: true });
  });
});

describe('the payer lines and the handyman screens', () => {
  it('refuses the payer lines in a handyman view, whatever the amounts', () => {
    const base = soloScope();
    const s0 = base.subjects[0]!;
    const lines = [{ id: 'c1', title: 'Fit an isolating valve', price_pence: 3800, kind: 'new' as const }];
    const r = checkScreenView(
      { ...base, subjects: [{ ...s0, facts: { ...s0.facts, quote: { lines } } }] },
      fixtureProjection({ screen: 'handycam', moment: 'record' }),
    );
    expect(r.ok).toBe(false);
    expect(!r.ok && r.issues).toContainEqual(
      expect.objectContaining({ code: 'price_in_role_view', at: 'subjects[0].facts.quote.lines' }),
    );
  });

  it('gives the payer the lines and both totals of the change, in pence', () => {
    const quote = handycamPayerFixture('waiting').subjects[0]?.facts.quote;
    expect(quote?.lines?.map((l) => l.price_pence)).toEqual([8400, 5600, 9600, 3800]);
    expect(quote?.lines?.reduce((sum, l) => sum + l.price_pence, 0)).toBe(quote?.preview_pence);
    expect(quote?.lines?.filter((l) => l.kind === 'agreed').reduce((sum, l) => sum + l.price_pence, 0)).toBe(
      quote?.old_pence,
    );
  });

  it('keeps the handyman’s Today to visits with no amount', () => {
    for (const moment of SCREEN_MOMENTS['handyman-today']) {
      const view = screenViewFixture({ screen: 'handyman-today', moment });
      expect(view.role).toBe('contractor');
      expect(JSON.stringify(view)).not.toMatch(/pence|£/);
    }
  });
});

describe('free-text facts for a restricted role', () => {
  it.each([
    ['duty.closing_evidence', { duty: { closing_evidence: 'Pay £50 first' } }],
    ['quote.draft_failure', { quote: { draft_failure: 'Total £90 unavailable' } }],
    ['picker.decision', { picker: { decision: 'allowed at £20' } }],
  ])('refuses %s copy nobody approved, without echoing it', (_name, facts) => {
    const base = soloScope();
    const proj = fixtureProjection({ screen: 'handycam', moment: 'record' });
    const view = { ...base, subjects: [{ ...base.subjects[0]!, facts }] };
    const r = checkScreenView(view, proj);
    expect(r).toMatchObject({ ok: false, issues: [{ code: 'unapproved_copy' }] });
    expect(JSON.stringify(r)).not.toMatch(/£/);
  });

  it('refuses an unapproved answer key and names the answers object, not the key', () => {
    const base = soloScope();
    const proj = fixtureProjection({ screen: 'handycam', moment: 'record' });
    const s0 = base.subjects[0]!;
    const view = {
      ...base,
      subjects: [
        { ...s0, facts: { handycam: { ...s0.facts.handycam!, answers: { 'extra shelf £95': 'skip' } } } },
      ],
    };
    const r = checkScreenView(view, proj);
    expect(r).toMatchObject({
      ok: false,
      issues: [{ code: 'unapproved_copy', at: 'subjects[0].facts.handycam.answers' }],
    });
    expect(JSON.stringify(r)).not.toMatch(/shelf|£/);
  });

  it('reports a malformed answer under an unapproved key at the answers object only', () => {
    const base = soloScope();
    const proj = fixtureProjection({ screen: 'handycam', moment: 'record' });
    const s0 = base.subjects[0]!;
    const view = {
      ...base,
      subjects: [
        { ...s0, facts: { handycam: { ...s0.facts.handycam!, answers: { 'extra shelf £95': true } } } },
      ],
    };
    const r = checkScreenView(view, proj);
    expect(r).toMatchObject({
      ok: false,
      issues: [{ code: 'bad_shape', at: 'subjects.0.facts.handycam.answers' }],
    });
    expect(JSON.stringify(r)).not.toMatch(/shelf|£/);
  });

  it('does not name a rejected property in an undeclared-field message', () => {
    const base = soloScope();
    const proj = fixtureProjection({ screen: 'handycam', moment: 'record' });
    const r = checkScreenView({ ...base, 'secret £9 key': 1 }, proj);
    expect(r.ok).toBe(false);
    expect(JSON.stringify(r)).not.toMatch(/secret|£/);
  });

  it('takes approval from the owner, not from the view being checked', () => {
    const view = screenViewFixture({ screen: 'handycam', moment: 'record' });
    const proj = fixtureProjection({ screen: 'handycam', moment: 'record' });
    expect(proj.approvedCopy).toBe(HANDYMAN_APPROVED_COPY);
    expect(HANDYMAN_APPROVED_COPY.join()).not.toMatch(/£|pence/);
    const edited = { ...view, subjects: [{ ...view.subjects[0]!, label: 'Job 1248, save £65' }] };
    expect(checkScreenView(edited, proj).ok).toBe(false);
  });
});

describe('copy and bindings in a layout', () => {
  it.each(['contractor', 'tenant'] as const)(
    'refuses unapproved headings, labels and notes for a %s',
    (role) => {
      const heading = { block: 'headline', label: 'Visit', sub: 'The visit costs £85' };
      const note = { block: 'options', note: 'Pay £20 now', subjects: [subj] };
      const label = { block: 'count_tiles', tiles: [{ label: 'Saved £10', bind: bindTo('tv.status') }] };
      const cases: [unknown, string][] = [
        [heading, 'blocks[0].sub'],
        [note, 'blocks[0].note'],
        [label, 'blocks[0].tiles[0].label'],
      ];
      for (const [block, at] of cases) {
        const r = checkViewSpec(spec(role, [block]), ctx(role));
        expect(r).toMatchObject({ ok: false, issues: [{ code: 'unapproved_copy', at }] });
        expect(JSON.stringify(r)).not.toMatch(/£/);
      }
      expect(checkViewSpec(spec(role, [{ block: 'headline', label: 'Visit' }]), ctx(role)).ok).toBe(true);
    },
  );

  it('binds each fact to one subject that is listed and readable', () => {
    const other = { business: FIXTURE_BUSINESS, id: 'job-2' };
    const block = {
      block: 'key_values',
      items: [{ label: 'Charge', bind: bindTo('booking.charge_pence', 'job-2') }],
    };
    const r = checkViewSpec(spec('landlord', [block]), ctx('landlord'));
    expect(!r.ok && r.issues.map((i) => [i.code, i.at])).toEqual(
      expect.arrayContaining([
        ['unreadable_subject', 'blocks[0].items[0].bind.subject'],
        ['unlisted_subject', 'blocks[0].items[0].bind.subject'],
      ]),
    );
    expect(
      checkViewSpec(spec('landlord', [block], [subj, other]), ctx('landlord', ['job-1', 'job-2'])).ok,
    ).toBe(true);
    expect(
      checkViewSpec(
        spec('landlord', [{ block: 'facts', bind: [{ fact: 'booking.charge_pence' }] }]),
        ctx('landlord'),
      ).ok,
    ).toBe(false);
  });

  it('lets a two-job screen tell which job a price belongs to', () => {
    const view = viewSpecFixture({ screen: 'homes', moment: 'paused' });
    const price = view.blocks.find((b) => b.block === 'price_summary');
    expect(price && 'bind' in price ? price.bind.map((b) => [b.subject.id, b.fact]) : []).toEqual([
      ['home-demo-nottingham', 'payer.spending_limit_pence'],
      ['home-demo-nottingham', 'payer.emergency_limit_pence'],
      ['home-demo-nottingham', 'payer.budget_pence'],
      ['home-demo-nottingham', 'payer.budget_spent_pence'],
      ['home-demo-nottingham', 'payer.budget_reserved_pence'],
      ['quote-demo-flat2', 'quote.preview_pence'],
      ['quote-demo-flat9', 'quote.preview_pence'],
    ]);
  });
});
