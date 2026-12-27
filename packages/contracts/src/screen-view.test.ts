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
});
const subj = { business: FIXTURE_BUSINESS, id: 'job-1' };
const spec = (role: string, blocks: unknown[], subjects: unknown[] = [subj]) => ({
  surface: 'handyman',
  role,
  subjects,
  version: 1,
  blocks,
});
const timeline = { block: 'step_timeline', subjects: [subj] };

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
  it('has the 18 moments of the approved preview', () => {
    expect(allScreenMoments()).toHaveLength(18);
    expect(SCREEN_MOMENTS.handycam).toEqual(['record', 'waiting', 'approved', 'declined', 'offline']);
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

  it('invents no zero price or zero limit in any moment', () => {
    for (const m of allScreenMoments())
      for (const s of screenViewFixture(m).subjects)
        for (const facts of Object.values(s.facts))
          for (const [field, value] of Object.entries(facts ?? {}))
            if (field.endsWith('_pence'))
              expect(value, `${m.screen} ${m.moment} ${field}`).toBeGreaterThan(0);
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
      const priceBlock = { block: 'price_summary', bind: ['booking.charge_pence'], subjects: [subj] };
      const boundFact = { block: 'facts', bind: ['quote.preview_pence'] };
      const tile = { block: 'count_tiles', tiles: [{ label: 'Open', fact: 'payer.budget_pence' }] };
      for (const block of [priceBlock, boundFact, tile])
        expect(checkViewSpec(spec(role, [block]), ctx(role))).toMatchObject({
          ok: false,
          issues: [{ code: 'price_in_role_view', at: 'blocks[0]' }],
        });
    },
  );

  it('shows a payer a price', () => {
    const block = { block: 'price_summary', bind: ['booking.charge_pence'], subjects: [subj] };
    expect(checkViewSpec(spec('landlord', [block]), ctx('landlord')).ok).toBe(true);
  });

  it('takes the role from the projection, not from the spec', () => {
    const priceBlock = { block: 'price_summary', bind: ['booking.charge_pence'], subjects: [subj] };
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
  const handycam = screenViewFixture({ screen: 'handycam', moment: 'record' });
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
});
