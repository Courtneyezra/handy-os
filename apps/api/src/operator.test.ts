/**
 * The operator program, against an embedded database: each command's preview, its confirmed run and
 * its refusals. Every person, number and address here is invented.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadCallSettings, senderIdentityFor } from '@handy-os/comms';
import { loadPrivacyNotice, loadRetentionPolicy } from '@handy-os/compliance';
import { HANDYMAN_SKILLS, partyActor } from '@handy-os/contracts';
import { FakeModelClient, FaultModelClient, type ModelClient } from '@handy-os/agents';
import { appendEvent, readSettingHistory, schema, withBusiness } from '@handy-os/db';
import { ensureBusiness } from '@handy-os/db/production';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { can, loadPrincipal, resolveLogin } from '@handy-os/identity';
import { loadIssuer, loadVatAccounting, renderDocument } from '@handy-os/money';
import { loadCostAssumptions, recordImportedQuote } from '@handy-os/quoting';
import {
  EXIT_UNRESOLVED,
  OPERATOR_ACTOR,
  OperatorRefusal,
  parseOperatorArgs,
  runOperator,
  type OperatorConfig,
} from './operator-commands';
import { OPERATOR_SETTINGS } from './operator-settings';
import { ensureProductionSenders } from './production-senders';
import { memoryObjectStore } from '@handy-os/money';
import { postJobToFeed, setContractorProfile } from '@handy-os/orchestration';
import { seedFixtureHandyman, seedQuoteFixture } from './quote-fixtures';

const SID = (digit: string) => `HX${digit.repeat(32)}`;

let t: TestDatabase;
let seeded: SeededBusinesses;
const config: OperatorConfig = {
  businessId: '018f6c2e-7b4a-7c3d-8e1f-9a0b1c2d3e50',
  businessTradingName: 'Invented Services',
  staging: false,
  twilioFromNumber: '+441632960000',
  resendFromEmail: 'desk@example.invalid',
};
const business = ['--business', config.businessId];

beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  await ensureBusiness(t.db, {
    id: config.businessId,
    slug: 'invented-services',
    tradingName: config.businessTradingName,
  });
  await ensureProductionSenders(t.db, config);
}, 120_000);
afterAll(() => t?.close());

async function operate(args: string[], as: OperatorConfig = config) {
  const lines: string[] = [];
  const code = await runOperator(t.db, as, parseOperatorArgs(args), (line) => lines.push(line));
  return { code, lines, text: lines.join('\n') };
}

const counted = async (table: string): Promise<number> =>
  (await t.admin<{ n: number }>(`select count(*)::int as n from ${table}`))[0]!.n;

const settingRows = (key: string) =>
  t.admin('select value from settings where business_id = $1 and key = $2', [config.businessId, key]);

describe('the arguments', () => {
  it.each([
    [[], /no command given/],
    [['drop-everything', ...business], /is not a command/],
    [['attribution-preflight'], /needs --business/],
    [['attribution-preflight', '--business', 'handy'], /a uuid/],
    [['attribution-preflight', ...business, '--confirm'], /not an option of attribution-preflight/],
    [['setting-set', ...business, '--key', 'vat.scheme'], /needs --value/],
    [['setting-set', ...business, '--key', '--value', 'x'], /--key needs a value/],
    [['setting-set', ...business, '--key', 'a', '--key', 'b', '--value', 'x'], /given twice/],
    [['setting-set', ...business, '--key', 'vat.scheme', '--value', 'standard', '--force'], /not an option/],
    [['staff-add', ...business, '--name', 'Bede Ashdown', '--role', 'owner'], /needs --clerk-user/],
    [
      ['staff-add', ...business, '--name', 'Bede Ashdown', '--role', 'contractor', '--clerk-user', 'user_a1'],
      /owner or operator/,
    ],
    [
      ['staff-add', ...business, '--name', 'Bede Ashdown', '--role', 'owner', '--clerk-user', 'bede'],
      /Clerk user id/,
    ],
    [['staff-add', ...business, '--name', ' ', '--role', 'owner', '--clerk-user', 'user_a1'], /--name/],
    [['vat-registration', ...business], /exactly one/],
    [['vat-registration', ...business, '--number', 'GB123456789', '--not-registered'], /exactly one/],
    [['vat-registration', ...business, '--number', '12345'], /UK VAT number/],
    [['legal-entity', ...business], /exactly one/],
    [['legal-entity', ...business, '--name', 'Invented Trading Ltd', '--clear'], /exactly one/],
    [['legal-entity', ...business, '--name', '   '], /1 to 200 characters/],
    [['legal-entity', ...business, '--name', 'x'.repeat(201)], /1 to 200 characters/],
    [['legal-entity', ...business, '--company-number', '01234567'], /not an option/],
    [['sender-retire', ...business, '--channels', 'whatsapp,fax'], /comma-separated/],
    [['sender-retire', ...business, '--channels', 'sms,sms'], /each once/],
  ])('refuses %j', (args, message) => {
    expect(() => parseOperatorArgs(args)).toThrow(OperatorRefusal);
    expect(() => parseOperatorArgs(args)).toThrow(message);
  });

  it('refuses a setting that is not on its list, and a value that does not read', () => {
    // The deposit is the founder's, changed on screen with Ben's co-sign: not this program's.
    for (const key of ['pricing.deposit_percent', 'quoting.price_card', 'no.such_setting'])
      expect(() => parseOperatorArgs(['setting-set', ...business, '--key', key, '--value', '1'])).toThrow(
        /not a setting this program writes/,
      );
    const bad: [string, string, RegExp][] = [
      ['call.pool_numbers', '+447700900201', /must be JSON/],
      ['compliance.retention_enabled', 'yes', /true or false/],
      ['vat.flat_rate_bps', '9.5', /whole number/],
      ['call.ben_e164', '  ', /must not be empty/],
      ['call.ringback_minutes', 'ten', /whole number/],
    ];
    for (const [key, value, message] of bad)
      expect(() => parseOperatorArgs(['setting-set', ...business, '--key', key, '--value', value])).toThrow(
        message,
      );
  });

  it('refuses a business other than the one configured, and one that is not there yet', async () => {
    await expect(operate(['attribution-preflight', '--business', seeded.second.businessId])).rejects.toThrow(
      /not the business this environment is configured for/,
    );
    const absent = { ...config, businessId: randomUUID() };
    await expect(operate(['attribution-preflight', '--business', absent.businessId], absent)).rejects.toThrow(
      /run bootstrap first/,
    );
  });
});

describe('staff-add', () => {
  const founder = [
    'staff-add',
    ...business,
    '--name',
    'Bede Ashdown',
    '--role',
    'owner',
    '--clerk-user',
    'user_bede01',
  ];

  it('previews without writing, then creates the party, its role and its login once', async () => {
    const before = await counted('events');
    const preview = await operate(founder);
    expect(preview.code).toBe(0);
    expect(preview.text).toContain('staff-add (preview)');
    expect(preview.text).toContain('creates the party "Bede Ashdown"');
    expect(preview.text).toContain('gives it the owner role');
    expect(preview.text).toContain('Nothing was changed. Run again with --confirm');
    expect(await counted('events')).toBe(before);
    expect(await t.admin('select id from parties where business_id = $1', [config.businessId])).toEqual([]);

    const done = await operate([...founder, '--confirm']);
    expect(done.code).toBe(0);
    expect(done.lines.at(-1)).toBe('Done.');
    const partyId = await withBusiness(t.db, config, (scope) =>
      resolveLogin(scope, { provider: 'clerk', subject: 'user_bede01' }),
    );
    expect(done.text).toContain(`party ${partyId}`);
    const principal = await withBusiness(t.db, config, (scope) => loadPrincipal(scope, partyId!));
    expect(principal?.roles).toEqual(['owner']);
    expect(
      await t.admin(
        `select type, actor from events where business_id = $1 and type in ('party.created', 'role.assigned', 'login.linked') order by type`,
        [config.businessId],
      ),
    ).toEqual([
      { type: 'login.linked', actor: OPERATOR_ACTOR },
      { type: 'party.created', actor: OPERATOR_ACTOR },
      { type: 'role.assigned', actor: OPERATOR_ACTOR },
    ]);

    // The same command again finds everything in place and records nothing.
    const after = await counted('events');
    const again = await operate([...founder, '--confirm']);
    expect(again.lines.at(-1)).toBe('Nothing to change.');
    expect(again.text).toContain('it already holds the owner role');
    expect(await counted('events')).toBe(after);
  });

  it('gives a person who already signs in a second role without a second party', async () => {
    const result = await operate([
      'staff-add',
      ...business,
      '--name',
      'B. Ashdown',
      '--role',
      'operator',
      '--clerk-user',
      'user_bede01',
      '--confirm',
    ]);
    expect(result.text).toContain('is already party');
    expect(result.text).toContain('its name is left as it is');
    expect(result.text).toContain('gives it the operator role');
    expect(
      await t.admin('select display_name from parties where business_id = $1', [config.businessId]),
    ).toEqual([{ display_name: 'Bede Ashdown' }]);
  });

  it('creates the operator the cutover import needs as its approver', async () => {
    const result = await operate([
      'staff-add',
      ...business,
      '--name',
      'Ottoline Marsh',
      '--role',
      'operator',
      '--clerk-user',
      'user_ottoline01',
      '--confirm',
    ]);
    expect(result.text).toContain('1 other party holds that role already');
    await withBusiness(t.db, config, async (scope) => {
      const partyId = await resolveLogin(scope, { provider: 'clerk', subject: 'user_ottoline01' });
      const principal = await loadPrincipal(scope, partyId!);
      expect(principal?.roles).toEqual(['operator']);
      expect(can(principal!, 'approvals.decide')).toBe(true);
    });
    // Nothing reached another business.
    expect(
      await withBusiness(t.db, seeded.first, (scope) =>
        resolveLogin(scope, { provider: 'clerk', subject: 'user_ottoline01' }),
      ),
    ).toBeNull();
  });
});

describe('setting-set', () => {
  const set = (key: string, value: string, ...more: string[]) =>
    operate(['setting-set', ...business, '--key', key, '--value', value, ...more]);

  it('previews without writing, then writes through the settings writer with its history', async () => {
    const preview = await set('call.ben_e164', '07700 900123');
    expect(preview.text).toContain('now:  (not set)');
    expect(preview.text).toContain('then: "+447700900123"');
    expect(preview.lines.at(-1)).toMatch(/^Nothing was changed/);
    expect(await settingRows('call.ben_e164')).toEqual([]);

    const done = await set('call.ben_e164', '07700 900123', '--confirm');
    expect(done.lines.at(-1)).toBe('Done.');
    await withBusiness(t.db, config, async (scope) => {
      expect((await loadCallSettings(scope)).benPhone).toBe('+447700900123');
      expect(await readSettingHistory(scope, 'call.ben_e164')).toEqual([
        expect.objectContaining({ version: 1, value: '+447700900123', changedBy: OPERATOR_ACTOR }),
      ]);
    });

    const changed = await set('call.ben_e164', '+447700900124', '--confirm');
    expect(changed.text).toContain('now:  "+447700900123"');
    expect(changed.text).toContain('then: "+447700900124"');
    const same = await set('call.ben_e164', '+447700900124', '--confirm');
    expect(same.lines.at(-1)).toBe('Nothing to change.');
    expect(
      (await withBusiness(t.db, config, (scope) => readSettingHistory(scope, 'call.ben_e164'))).map(
        (version) => version.version,
      ),
    ).toEqual([2, 1]);
  });

  it('writes every setting on its list', async () => {
    const template = {
      id: SID('d'),
      variables: { '1': 'number', '2': 'balance', '3': 'due_on', '4': 'pay_url' },
    };
    const costs = {
      version: 2,
      providerFeeBps: 160,
      providerFixedPence: 20,
      additionalTravelPence: 0,
      reserveBps: 300,
    };
    const privacyContact = {
      email: 'privacy@handy.example.invalid',
      postalAddress: '1 Invented Yard\nNG1 9ZZ',
    };
    const values: Record<string, [typed: string, stored: unknown]> = {
      'call.ben_e164': ['+447700900125', '+447700900125'],
      'call.business_fallback_e164': ['01632 960010', '+441632960010'],
      'call.office_sip': ['sip:office@handy-test.sip.twilio.com', 'sip:office@handy-test.sip.twilio.com'],
      'call.inbound_hours': ['always', 'always'],
      'call.ringback_minutes': ['15', 15],
      'call.min_talk_seconds': ['30', 30],
      'call.office_ring_seconds': ['45', 45],
      'call.heads_up_seconds': ['90', 90],
      'call.line_wait_minutes': ['12', 12],
      'call.alert_pushover_keys': [
        JSON.stringify(['b'.repeat(30), 'f'.repeat(30)]),
        ['b'.repeat(30), 'f'.repeat(30)],
      ],
      'call.pool_numbers': ['["+447700900201","07700 900202"]', ['+447700900201', '+447700900202']],
      'call.recording_notice': ['This call is recorded for the job.', 'This call is recorded for the job.'],
      'app.public_origin': ['https://app.example.invalid', 'https://app.example.invalid'],
      'comms.approved_templates': [
        JSON.stringify({ handyman_assigned_v1: { id: SID('a'), approved: true } }),
        { handyman_assigned_v1: { id: SID('a'), approved: true } },
      ],
      'comms.senders.system.quote_wait.enabled': ['false', false],
      'invoice.whatsapp_template': [JSON.stringify(template), template],
      'invoice.reminder_whatsapp_template': [JSON.stringify(template), template],
      'vat.scheme': ['standard', 'standard'],
      'vat.flat_rate_bps': ['950', 950],
      'cis.employer_reference': ['123/AB45678', '123/AB45678'],
      // Typed without it, the unprofiled handyman's VAT takes its default and is stored with the rest.
      'quoting.cost_assumptions': [
        JSON.stringify(costs),
        { ...costs, unprofiledHandymanVat: 'not_registered' },
      ],
      'quoting.send_wait': ['{"minMinutes":2,"maxMinutes":5}', { minMinutes: 2, maxMinutes: 5 }],
      'quoting.second_follow_up.enabled': ['true', true],
      'compliance.retention_enabled': ['true', true],
      'compliance.retention.call_recording_days': ['60', 60],
      'visits.upkeep_score_enabled': ['true', true],
      'handyman.handycam': ['true', true],
      'compliance.privacy_contact': [JSON.stringify(privacyContact), privacyContact],
      'desk.waiting_notice.approver_minutes': ['10', 10],
      'desk.waiting_notice.owner_minutes': ['30', 30],
      'desk.waiting_notice.owner_e164': ['07700 900126', '+447700900126'],
      'quote_wait.promise_minutes': ['90', 90],
      'quote_wait.update_minutes': ['30', 30],
      'quote_wait.alert_minutes': ['120', 120],
      'quote_wait.line': [
        "We'll have your price over in an hour and a half.",
        "We'll have your price over in an hour and a half.",
      ],
      'quote_wait.update_line': ['Still pricing it up, nearly there.', 'Still pricing it up, nearly there.'],
      'quote_wait.closed_line': [
        "We'll have your price over once we're open.",
        "We'll have your price over once we're open.",
      ],
      'quote_wait.no_handyman_line': ["We'll be in touch.", "We'll be in touch."],
      'quote_wait.review_line': ['Leave it with us.', 'Leave it with us.'],
      'aftercare.review_url': [
        'https://reviews.example.invalid/handy',
        'https://reviews.example.invalid/handy',
      ],
      'aftercare.google_place_id': ['ChIJQa8rVwLBeUgRpMFt67kxqHE', 'ChIJQa8rVwLBeUgRpMFt67kxqHE'],
      'outreach.enabled': ['true', true],
      'matching.offer_timeout_minutes': ['10', 10],
      'picks.hand_back_minutes': ['90', 90],
      'desk.staff_handback_minutes': ['15', 15],
      'allocation.strategy': ['as_built', 'as_built'],
      'allocation.head_start_minutes': ['5', 5],
      'allocation.late_handback': ['bar', 'bar'],
      'allocation.team_days': ['off', 'off'],
      'allocation.two_visits': ['off', 'off'],
      'availability.vouch_days': ['21', 21],
      'availability.nudge_weekday': ['6', 6],
      'availability.nudge_uk_time': ['17:30', '17:30'],
      'scheduling.between_jobs_minutes': ['60', 60],
      'scheduling.collection_minutes': ['15', 15],
    };
    // The table above is the program's whole list: a key added to one without the other fails here.
    expect(
      Object.keys(values).map((key) =>
        key.replace('system.quote_wait', '<sender>').replace('call_recording_days', '<kind>_days'),
      ),
    ).toEqual(OPERATOR_SETTINGS.map((entry) => entry.key));
    for (const [key, [typed, stored]] of Object.entries(values)) {
      const result = await set(key, typed, '--confirm');
      expect(result.code, key).toBe(0);
      expect(await settingRows(key), key).toEqual([{ value: stored }]);
    }
    expect(
      await t.admin('select distinct changed_by from setting_versions where business_id = $1', [
        config.businessId,
      ]),
    ).toEqual([{ changed_by: OPERATOR_ACTOR }]);
    await withBusiness(t.db, config, async (scope) => {
      expect(await loadCostAssumptions(scope)).toEqual({ ...costs, unprofiledHandymanVat: 'not_registered' });
      expect(await loadRetentionPolicy(scope)).toMatchObject({ enabled: true, days: { call_recording: 60 } });
      expect((await loadCallSettings(scope)).poolNumbers).toEqual(['+447700900201', '+447700900202']);
    });
    // Intent: HAO-913 review: team days cannot be switched on by the operator until a partner is paid and told.
    await expect(set('allocation.team_days', 'only_when_needed', '--confirm')).rejects.toThrow(
      /stays off until a partner is paid/,
    );
    expect(await settingRows('allocation.team_days')).toEqual([{ value: 'off' }]);
    // Intent: HAO-915 (HAO-876 Part 4): two visits stay off in the operator's hands for the same reason.
    await expect(set('allocation.two_visits', 'when_no_team_day', '--confirm')).rejects.toThrow(
      /stays off until a partner is paid/,
    );
    expect(await settingRows('allocation.two_visits')).toEqual([{ value: 'off' }]);
    // The review link is an https address, and an empty value clears it so the ask for a review stands down.
    for (const refused of [
      'http://reviews.example.invalid/handy',
      'https://?',
      'https://reviews',
      'https://user:pass@reviews.example.invalid/handy',
    ])
      await expect(set('aftercare.review_url', refused, '--confirm'), refused).rejects.toThrow(
        /https address/,
      );
    expect(await settingRows('aftercare.review_url')).toEqual([
      { value: 'https://reviews.example.invalid/handy' },
    ]);
    expect((await set('aftercare.review_url', '', '--confirm')).code).toBe(0);
    expect(await settingRows('aftercare.review_url')).toEqual([{ value: '' }]);
    // The recording notice is cleared with an empty value (the founder, 23 Nov 2026): still recorded,
    // nothing said.
    const cleared = await set('call.recording_notice', '', '--confirm');
    expect(cleared.code).toBe(0);
    expect(await settingRows('call.recording_notice')).toEqual([{ value: '' }]);
    await withBusiness(t.db, config, async (scope) => {
      expect(await loadCallSettings(scope)).toMatchObject({ recordingNotice: '', recording: true });
    });
    // The other businesses hold none of it.
    expect(
      await t.admin('select key from settings where business_id = $1 and key = $2', [
        seeded.first.businessId,
        'call.ben_e164',
      ]),
    ).toEqual([]);
  });

  it('says what switching retention on means before it is confirmed', async () => {
    await set('compliance.retention_enabled', 'false', '--confirm');
    const preview = await set('compliance.retention_enabled', 'true');
    expect(preview.text).toContain('cannot be brought back');
    expect(await settingRows('compliance.retention_enabled')).toEqual([{ value: false }]);
  });

  it("refuses a value the owner's setter refuses, and stores nothing", async () => {
    const refused: [key: string, value: string, message: RegExp][] = [
      ['call.business_fallback_e164', 'the office', /E\.164/],
      ['call.office_sip', 'sip:office@example.invalid', /Twilio SIP domain/],
      ['call.inbound_hours', 'weekends', /office, always/],
      ['call.ringback_minutes', '121', /0 to 120/],
      ['call.min_talk_seconds', '601', /0 to 600/],
      ['call.office_ring_seconds', '61', /15 to 60/],
      ['call.heads_up_seconds', '151', /30 to 150/],
      ['call.alert_pushover_keys', '["not-a-key"]', /Pushover user keys/],
      ['call.office_sip', 'sip:office@handy-test.sip.twilio.com;transport=tls', /Twilio SIP domain/],
      ['call.pool_numbers', '["+441632960201"]', /UK mobile/],
      ['app.public_origin', 'https://app.example.invalid/handyman', /https origin/],
      ['comms.approved_templates', JSON.stringify({ handy_handyman_notice: SID('a') }), /approved/],
      ['comms.approved_templates', JSON.stringify({ made_up_purpose: SID('a') }), /not a template purpose/],
      ['comms.senders.no.such_sender.enabled', 'false', /no such sender/],
      ['comms.senders.desk.human_reply.enabled', 'false', /cannot be switched off/],
      ['invoice.whatsapp_template', JSON.stringify({ id: 'HX1', variables: {} }), /not a valid value/],
      ['vat.scheme', 'cash', /not a valid value/],
      ['availability.vouch_days', '3', /from 7 to 92/],
      ['picks.hand_back_minutes', '4', /from 5 to 1440/],
      ['availability.nudge_weekday', '7', /0 \(Sunday\) to 6/],
      ['availability.nudge_uk_time', '6pm', /HH:MM/],
      ['scheduling.between_jobs_minutes', '241', /from 0 to 240/],
      ['scheduling.collection_minutes', '300', /from 0 to 240/],
      ['vat.flat_rate_bps', '10001', /not a valid value/],
      ['quote_wait.promise_minutes', '5', /not given a valid value/],
      ['quote_wait.alert_minutes', '20', /update must fall before the alert/],
      ['quoting.cost_assumptions', JSON.stringify({ version: 2, providerFeeBps: 160 }), /providerFixedPence/],
      [
        'quoting.cost_assumptions',
        JSON.stringify({
          version: 2,
          providerFeeBps: 160,
          providerFixedPence: 20,
          additionalTravelPence: 0,
          reserveBps: 0,
          extra: 1,
        }),
        /quoting\.cost_assumptions/,
      ],
      ['quoting.send_wait', '{"minMinutes":8,"maxMinutes":3}', /minMinutes must not be more than maxMinutes/],
      ['quoting.send_wait', '{"minMinutes":3,"maxMinutes":61}', /quoting\.send_wait/],
      ['compliance.retention.transcript_days', '0', /1 to 3650/],
      ['compliance.retention.everything_days', '30', /the kinds are/],
      [
        'compliance.privacy_contact',
        JSON.stringify({ email: 'not an address', postalAddress: null }),
        /email/,
      ],
      [
        'compliance.privacy_contact',
        JSON.stringify({ email: null, postalAddress: null }),
        /an email address or a postal address is needed/,
      ],
    ];
    const before = await counted('setting_versions');
    for (const [key, value, message] of refused) {
      const attempt = set(key, value, '--confirm');
      await expect(attempt, key).rejects.toThrow(OperatorRefusal);
      await expect(set(key, value, '--confirm'), key).rejects.toThrow(message);
    }
    expect(await counted('setting_versions')).toBe(before);
  });
});

describe('vat-registration', () => {
  const vat = (...args: string[]) => operate(['vat-registration', ...business, ...args]);
  const held = () =>
    t.admin('select vat_registered, vat_number from businesses where id = $1', [config.businessId]);

  it('previews, registers, and records that the business is no longer registered', async () => {
    const preview = await vat('--number', 'gb 123 4567 89');
    expect(preview.text).toContain('now:  not registered');
    expect(preview.text).toContain('then: registered, GB123456789');
    expect(await held()).toEqual([{ vat_registered: false, vat_number: null }]);

    expect((await vat('--number', '123456789', '--confirm')).lines.at(-1)).toBe('Done.');
    expect(await held()).toEqual([{ vat_registered: true, vat_number: 'GB123456789' }]);
    expect((await vat('--number', 'GB123456789', '--confirm')).lines.at(-1)).toBe('Nothing to change.');
    expect(
      await t.admin(
        `select actor from events where business_id = $1 and type = 'business.vat_registration_changed'`,
        [config.businessId],
      ),
    ).toEqual([{ actor: OPERATOR_ACTOR }]);

    expect((await vat('--not-registered', '--confirm')).lines.at(-1)).toBe('Done.');
    expect(await held()).toEqual([{ vat_registered: false, vat_number: null }]);
  });

  it('refuses a change that would leave the Flat Rate Scheme without its percentage', async () => {
    const other: OperatorConfig = { ...config, businessId: randomUUID() };
    await ensureBusiness(t.db, { id: other.businessId, slug: 'invented-flat-rate', tradingName: 'Invented' });
    const on = ['--business', other.businessId];
    // Not registered, the scheme is not read, so naming it alone is accepted.
    await operate(['setting-set', ...on, '--key', 'vat.scheme', '--value', 'flat_rate', '--confirm'], other);
    await expect(
      operate(['vat-registration', ...on, '--number', 'GB987654321', '--confirm'], other),
    ).rejects.toThrow(/vat\.flat_rate_bps.*set it first/);
    expect(await t.admin('select vat_registered from businesses where id = $1', [other.businessId])).toEqual([
      { vat_registered: false },
    ]);

    await operate(['setting-set', ...on, '--key', 'vat.flat_rate_bps', '--value', '950', '--confirm'], other);
    await operate(['vat-registration', ...on, '--number', 'GB987654321', '--confirm'], other);
    expect(await withBusiness(t.db, other, loadVatAccounting)).toEqual({
      scheme: 'flat_rate',
      flatRateBps: 950,
    });
  });
});

describe('legal-entity', () => {
  const entity = (...args: string[]) => operate(['legal-entity', ...business, ...args]);
  const held = () => t.admin('select legal_entity from businesses where id = $1', [config.businessId]);
  const events = () =>
    t.admin(
      `select actor, payload from events where business_id = $1 and type = 'business.legal_entity_changed' order by seq`,
      [config.businessId],
    );

  it('previews, records, and then the documents and the privacy notice name it', async () => {
    const before = await withBusiness(t.db, config, loadPrivacyNotice);
    expect(before?.business).toEqual({ name: 'Invented Services', legalEntity: null });

    const preview = await entity('--name', '  Invented   Trading Ltd ');
    expect(preview.text).toContain('now:  (not set)');
    expect(preview.text).toContain('then: "Invented Trading Ltd"');
    expect(preview.lines.at(-1)).toMatch(/^Nothing was changed/);
    expect(await held()).toEqual([{ legal_entity: null }]);
    expect(await events()).toEqual([]);

    const done = await entity('--name', 'Invented Trading Ltd', '--confirm');
    expect(done.text).toContain('name Invented Trading Ltd behind Invented Services');
    expect(done.lines.at(-1)).toBe('Done.');
    expect(await held()).toEqual([{ legal_entity: 'Invented Trading Ltd' }]);
    expect((await entity('--name', 'Invented Trading Ltd', '--confirm')).lines.at(-1)).toBe(
      'Nothing to change.',
    );
    // The event says a name is on record, not what it is, and it is the program's, not a person's.
    expect(await events()).toEqual([{ actor: OPERATOR_ACTOR, payload: { recorded: true } }]);

    const notice = await withBusiness(t.db, config, loadPrivacyNotice);
    expect(notice?.business).toEqual({ name: 'Invented Services', legalEntity: 'Invented Trading Ltd' });
    const issuer = await withBusiness(t.db, config, loadIssuer);
    expect(issuer).toMatchObject({ tradingName: 'Invented Services', legalEntity: 'Invented Trading Ltd' });
    // A handyman's statement names the issuer in full.
    expect(
      renderDocument({
        document: 'job_statement',
        number: 1,
        date: '2026-11-02',
        jobId: randomUUID(),
        issuer,
        subcontractor: {
          partyId: randomUUID(),
          legalName: 'Bede Ashdown',
          address: { line1: '1 Invented Yard', line2: null, town: 'Nottingham', postcode: 'NG1 9ZZ' },
          utr: null,
          vatNumber: null,
          cisStatus: 'net',
        },
        labourPence: 10_000,
        materialsPence: 0,
        grossPence: 10_000,
        vatRateBps: 0,
        vatPence: 0,
        reverseCharge: false,
        reverseChargeVatPence: 0,
        cisInScope: false,
        cisDeductionBps: 0,
        cisDeductionPence: 0,
        netPence: 10_000,
        wording: [],
      } as unknown as Parameters<typeof renderDocument>[0]),
    ).toContain('From: Invented Trading Ltd trading as Invented Services');
  });

  it('removes it again, and another business is untouched', async () => {
    await entity('--name', 'Invented Trading Ltd', '--confirm');
    expect((await entity('--clear')).text).toContain('then: (not set)');
    expect(await held()).toEqual([{ legal_entity: 'Invented Trading Ltd' }]);
    expect((await entity('--clear', '--confirm')).lines.at(-1)).toBe('Done.');
    expect(await held()).toEqual([{ legal_entity: null }]);
    expect((await events()).at(-1)).toEqual({ actor: OPERATOR_ACTOR, payload: { recorded: false } });
    expect(
      await t.admin('select legal_entity from businesses where id = $1', [seeded.first.businessId]),
    ).toEqual([{ legal_entity: null }]);
  });
});

describe('sender-retire', () => {
  const live = () =>
    withBusiness(t.db, config, async (scope) => ({
      whatsapp: (await senderIdentityFor(scope, 'whatsapp'))?.address ?? null,
      sms: (await senderIdentityFor(scope, 'sms'))?.address ?? null,
      call: (await senderIdentityFor(scope, 'call'))?.address ?? null,
      email: (await senderIdentityFor(scope, 'email'))?.address ?? null,
    }));

  it('retires the number so bootstrap can register its replacement', async () => {
    const moved = { ...config, twilioFromNumber: '+441632960001' };
    // The gap this closes: bootstrap refuses the new number while the old sender is live.
    await expect(ensureProductionSenders(t.db, moved)).rejects.toThrow(/retire/);

    const args = ['sender-retire', ...business, '--channels', 'whatsapp,sms,call'];
    const preview = await operate(args, moved);
    expect(preview.text).toContain('whatsapp: retires +441632960000; bootstrap will register +441632960001');
    expect(preview.lines.at(-1)).toMatch(/^Nothing was changed/);
    expect((await live()).whatsapp).toBe('+441632960000');

    const done = await operate([...args, '--confirm'], moved);
    expect(done.lines.at(-1)).toBe('Done.');
    expect(await live()).toEqual({ whatsapp: null, sms: null, call: null, email: 'desk@example.invalid' });
    expect(
      await t.admin(`select actor from events where business_id = $1 and type = 'sender.retired'`, [
        config.businessId,
      ]),
    ).toEqual([{ actor: OPERATOR_ACTOR }, { actor: OPERATOR_ACTOR }, { actor: OPERATOR_ACTOR }]);

    await ensureProductionSenders(t.db, moved);
    expect(await live()).toEqual({
      whatsapp: '+441632960001',
      sms: '+441632960001',
      call: '+441632960001',
      email: 'desk@example.invalid',
    });
    // The old address stays as history.
    expect(
      await t.admin(
        `select count(*)::int as n from sender_identities where business_id = $1 and retired_at is not null`,
        [config.businessId],
      ),
    ).toEqual([{ n: 3 }]);
  });

  it('has nothing to do for a channel with no live sender', async () => {
    const other: OperatorConfig = { ...config, businessId: randomUUID() };
    await ensureBusiness(t.db, {
      id: other.businessId,
      slug: 'invented-no-senders',
      tradingName: 'Invented',
    });
    const result = await operate(
      ['sender-retire', '--business', other.businessId, '--channels', 'email', '--confirm'],
      other,
    );
    expect(result.text).toContain('email: no live sender, nothing to retire');
    expect(result.lines.at(-1)).toBe('Nothing to change.');
  });
});

describe('attribution-preflight', () => {
  it('answers an empty list and exit 0 when no inbound turn is unresolved', async () => {
    const result = await operate(['attribution-preflight', ...business]);
    expect(result.code).toBe(0);
    expect(JSON.parse(result.text)).toEqual({ businessId: config.businessId, unresolved: 0, entries: [] });
  });

  it('lists an unattributed inbound turn, exits 3, and writes nothing', async () => {
    const seededConfig: OperatorConfig = { ...config, businessId: seeded.first.businessId };
    const args = ['attribution-preflight', '--business', seeded.first.businessId];
    const baseline = JSON.parse((await operate(args, seededConfig)).text) as { unresolved: number };
    const turnId = randomUUID();
    await withBusiness(t.db, seeded.first, async (scope) => {
      await scope.tx.insert(schema.turns).values({
        id: turnId,
        businessId: scope.businessId,
        conversationId: seeded.first.conversationId,
        direction: 'inbound',
        channel: 'sms',
        status: 'received',
        body: 'Not a problem',
        retentionClass: 'conversation',
      });
      await appendEvent(scope, {
        type: 'turn.recorded',
        actor: partyActor(seeded.first.parties.operator),
        subjectId: turnId,
        payload: { conversationId: seeded.first.conversationId, direction: 'inbound', channel: 'sms' },
        idempotencyKey: `synthetic-legacy:${turnId}`,
      });
    });
    const before = [await counted('events'), await counted('turns')];
    const result = await operate(args, seededConfig);
    expect(result.code).toBe(EXIT_UNRESOLVED);
    const report = JSON.parse(result.text) as { unresolved: number; entries: { turnId: string }[] };
    expect(report.unresolved).toBe(baseline.unresolved + 1);
    expect(report.entries).toContainEqual({
      turnId,
      conversationId: seeded.first.conversationId,
      status: 'UNKNOWN',
      requiredEvidence: 'explicit_attribution_or_recorded_candidates_or_hold_and_owner_disposition',
    });
    expect([await counted('events'), await counted('turns')]).toEqual(before);
  });
});

describe('handyman-add', () => {
  const dummy = [
    'handyman-add',
    ...business,
    '--name',
    'Wilf Tester',
    '--mobile',
    '07700 900321',
    '--base',
    'NG1',
    '--skills',
    'carpentry,door_fitting',
    '--radius',
    '5',
  ];

  it('refuses a trade Handy does not match on, a radius that is not a number, and a missing mobile', () => {
    const bad = (args: string[]) => () => parseOperatorArgs(args);
    expect(bad(dummy.map((arg) => (arg === 'carpentry,door_fitting' ? 'juggling' : arg)))).toThrow(
      /--skills/,
    );
    expect(bad(dummy.map((arg) => (arg === '5' ? 'far' : arg)))).toThrow(/--radiusMiles/);
    expect(bad(dummy.filter((arg) => arg !== '--mobile' && arg !== '07700 900321'))).toThrow(
      /needs --mobile/,
    );
  });

  it('previews without writing, then adds him as the desk does and prints his invitation link', async () => {
    const before = await counted('events');
    const preview = await operate(dummy);
    expect(preview.code).toBe(0);
    expect(preview.text).toContain('creates the handyman "Wilf Tester" with the contractor role');
    expect(preview.text).not.toContain('/join/');
    expect(await counted('events')).toBe(before);

    const done = await operate([...dummy, '--confirm']);
    expect(done.code).toBe(0);
    expect(done.lines.at(-1)).toBe('Done.');
    const link = /his invitation link, good until \S+: (\S+)/.exec(done.text)?.[1];
    expect(link).toMatch(/\/join\/[A-Za-z0-9._~-]+$/);
    const [party] = await t.admin<{ id: string }>(
      `select id from parties where business_id = $1 and display_name = 'Wilf Tester'`,
      [config.businessId],
    );
    expect(done.text).toContain(`party ${party!.id}`);
    const principal = await withBusiness(t.db, config, (scope) => loadPrincipal(scope, party!.id));
    expect(principal?.roles).toEqual(['contractor']);
    // An invitation waits for him, unclaimed, and nothing was sent.
    expect(
      await t.admin(
        'select count(*)::int as n from login_identities where business_id = $1 and party_id = $2',
        [config.businessId, party!.id],
      ),
    ).toEqual([{ n: 1 }]);
    // No working days: the matcher has nothing of his to offer against.
    expect(
      await t.admin('select count(*)::int as n from availability_patterns where business_id = $1', [
        config.businessId,
      ]),
    ).toEqual([{ n: 0 }]);

    // The same mobile again is somebody else's.
    await expect(operate([...dummy, '--confirm'])).rejects.toThrow(/mobile_taken/);
  });

  it('places a base whose district has no point from the operator postcode list', async () => {
    // NG23 has no district point, so only the operator's own list can place this base (its point
    // is the public directory's for NG23 5JJ).
    const point = { latitude: 52.980886, longitude: -0.851695 };
    const listed: OperatorConfig = {
      ...config,
      postcodeLocations: (postcode) => (postcode === 'NG23 5JJ' ? point : null),
    };
    const args = [
      'handyman-add',
      ...business,
      '--name',
      'Nia Placed',
      '--mobile',
      '07700 900322',
      '--base',
      'NG23 5JJ',
      '--skills',
      'garden_maintenance',
      '--radius',
      '15',
    ];
    await expect(operate(args)).rejects.toThrow(/base_unplaced/);

    const preview = await operate(args, listed);
    expect(preview.code).toBe(0);
    expect(preview.text).toContain('creates the handyman "Nia Placed" with the contractor role');

    const done = await operate([...args, '--confirm'], listed);
    expect(done.code).toBe(0);
    const [profile] = await t.admin<{ latitude: number; longitude: number }>(
      `select p.base_latitude::float8 as latitude, p.base_longitude::float8 as longitude
         from contractor_profiles p join parties y on y.id = p.party_id and y.business_id = p.business_id
        where p.business_id = $1 and y.display_name = 'Nia Placed'`,
      [config.businessId],
    );
    expect(profile).toEqual(point);
  });
});

describe('feed-backfill', () => {
  it('queues nothing when no quoted job is without a post, and says so', async () => {
    const run = await operate(['feed-backfill', ...business, '--confirm']);
    expect(run.code).toBe(0);
    expect(run.text).toContain('0 quoted jobs have no post in the Feed');
    expect(run.lines.at(-1)).toBe('Nothing to change.');
  });

  it('previews, then queues each quoted job that has no post once', async () => {
    const seededConfig = { ...config, businessId: seeded.first.businessId };
    const args = ['feed-backfill', '--business', seeded.first.businessId];
    await seedQuoteFixture(t.db, seeded.first, {
      handyman: await seedFixtureHandyman(t.db, seeded.first, 'Backfill Example'),
    });
    const queued = () =>
      t.admin<{ n: number }>(
        `select count(*)::int as n from queue.jobs where business_id = $1 and dedupe_key like 'feed.post_job:backfill:%'`,
        [seeded.first.businessId],
      );
    const preview = await operate(args, seededConfig);
    expect(preview.text).toMatch(/\d+ quoted jobs? ha(s|ve) no post in the Feed/);
    expect(preview.text).toContain('Nothing was changed');
    expect((await queued())[0]!.n).toBe(0);

    const done = await operate([...args, '--confirm'], seededConfig);
    expect(done.lines.at(-1)).toBe('Done.');
    const first = (await queued())[0]!.n;
    expect(first).toBeGreaterThan(0);
    // Again: the same jobs, the same keys, nothing queued twice.
    await operate([...args, '--confirm'], seededConfig);
    expect((await queued())[0]!.n).toBe(first);
  });
});

describe('feed-import', () => {
  const PNG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3]);
  const manifest = [
    {
      ref: 'old-quote-1',
      title: 'Rehang a sticking door',
      parts: ['Rehang the door', 'Fit a new latch'],
      district: 'NG5',
      postedAt: '2026-09-01T10:00:00.000Z',
      media: [
        { url: 'https://old.example.invalid/api/media/a.png', kind: 'photo' },
        { url: 'https://old.example.invalid/api/media/gone.png', kind: 'photo' },
      ],
    },
    {
      ref: 'old-quote-2',
      title: 'Seal a bath',
      parts: ['Seal the bath'],
      district: null,
      postedAt: '2026-09-02T10:00:00.000Z',
      media: [{ url: 'https://old.example.invalid/api/media/gone.png', kind: 'photo' }],
    },
  ];
  const seededConfig = () => ({ ...config, businessId: seeded.first.businessId });
  const args = () => ['feed-import', '--business', seeded.first.businessId, '--manifest', 'past.json'];
  const fetched: string[] = [];
  const deps = (store = memoryObjectStore()) => ({
    store,
    readFile: async () => JSON.stringify(manifest),
    fetch: (async (url: string) => {
      fetched.push(url);
      return url.endsWith('a.png')
        ? new Response(PNG, { headers: { 'content-type': 'image/png' } })
        : new Response('gone', { status: 404 });
    }) as unknown as typeof fetch,
  });
  const run = async (extra: string[], with_ = deps()) => {
    const lines: string[] = [];
    const code = await runOperator(
      t.db,
      seededConfig(),
      parseOperatorArgs([...args(), ...extra]),
      (line) => lines.push(line),
      with_,
    );
    return { code, text: lines.join('\n') };
  };
  const pastPosts = () =>
    t.admin<{
      source_ref: string;
      kind: string;
      media: unknown[];
      parts: unknown[];
      actual_minutes: number | null;
    }>(
      `select source_ref, kind, media, parts, actual_minutes from feed_posts where business_id = $1 and kind = 'past' order by source_ref`,
      [seeded.first.businessId],
    );

  it('previews without fetching or writing', async () => {
    const preview = await run([]);
    expect(preview.text).toContain('2 past jobs in the manifest; 0 already in the Feed; 2 to bring in');
    expect(preview.text).toContain('Nothing was changed');
    expect(fetched).toEqual([]);
    expect(await pastPosts()).toEqual([]);
  });

  it('brings in each job once with the media that could be fetched, and leaves out one with none', async () => {
    const store = memoryObjectStore();
    const done = await run(['--confirm'], deps(store));
    expect(done.text).toContain('old-quote-1: 1 of its 2 media brought in');
    expect(done.text).toContain('old-quote-2: none of its media could be fetched; left out');
    expect(done.text).toContain('1 brought in; 1 left out');
    const posts = await pastPosts();
    expect(posts).toHaveLength(1);
    expect(posts[0]).toMatchObject({ source_ref: 'old-quote-1', kind: 'past', actual_minutes: null });
    expect(posts[0]!.media).toHaveLength(1);
    expect(posts[0]!.parts).toEqual([{ title: 'Rehang the door' }, { title: 'Fit a new latch' }]);

    const again = await run(['--confirm'], deps(store));
    expect(again.text).toContain('1 already in the Feed; 1 to bring in');
    expect(await pastPosts()).toHaveLength(1);
  });

  it('refuses a manifest that is not a list of past jobs', async () => {
    const bad = { ...deps(), readFile: async () => JSON.stringify([{ ref: 'x' }]) };
    await expect(run(['--confirm'], bad)).rejects.toThrow(/not a list of past jobs/);
  });
});

describe('feed-tidy', () => {
  it('takes down a job post whose job has nothing to time, and leaves a good one', async () => {
    const seededConfig = { ...config, businessId: seeded.first.businessId };
    const args = ['feed-tidy', '--business', seeded.first.businessId];
    // A job with a quote and lines, posted as the worker posts it; and a post of a job with no quote.
    const quoted = await seedQuoteFixture(t.db, seeded.first, {
      handyman: await seedFixtureHandyman(t.db, seeded.first, 'Tidy Example'),
    });
    await withBusiness(t.db, seeded.first, (scope) => postJobToFeed(scope, quoted.jobId, new Date()));
    const emptyPost = '0f0f0f0f-0000-4000-8000-00000000feed';
    await withBusiness(t.db, seeded.first, async (scope) => {
      await scope.tx.insert(schema.feedPosts).values({
        id: emptyPost,
        businessId: scope.businessId,
        kind: 'job',
        jobId: seeded.first.jobId,
        customerPartyId: seeded.first.parties.customer,
        title: 'New enquiry',
        parts: [{ title: 'New enquiry' }],
        media: [],
        postedBy: OPERATOR_ACTOR,
      });
      await appendEvent(scope, {
        type: 'feed_post.posted',
        actor: OPERATOR_ACTOR,
        subjectId: emptyPost,
        payload: { kind: 'job', jobId: seeded.first.jobId, parts: 1, media: 0 },
        idempotencyKey: `test:feed_post.posted:${emptyPost}`,
      });
    });
    const status = async (id: string) =>
      (await t.admin<{ status: string }>('select status from feed_posts where id = $1', [id]))[0]?.status;
    const [good] = await t.admin<{ id: string; parts: { estimateMinutes?: number }[] }>(
      'select id, parts from feed_posts where job_id = $1',
      [quoted.jobId],
    );
    // Posted under today's rules: each part carries Handy's estimate.
    expect(good!.parts.every((part) => (part.estimateMinutes ?? 0) > 0)).toBe(true);

    const preview = await operate(args, seededConfig);
    expect(preview.text).toMatch(/taken down for having nothing to time/);
    expect(await status(emptyPost)).toBe('live');
    await operate([...args, '--confirm'], seededConfig);
    // The seeded job has no quote in this database unless another test gave it one.
    const quotedSeed = await t.admin('select 1 from quotes where job_id = $1', [seeded.first.jobId]);
    expect(await status(emptyPost)).toBe(quotedSeed.length ? 'live' : 'taken_down');
    expect(await status(good!.id)).toBe('live');
  });
});

// The moved-over lines are filed Other; the command files them by their words and moves no pound.
describe('lines-refile', () => {
  it('files moved-over lines by their words, leaves gas and prices alone, and does nothing the second time', async () => {
    const seededConfig = { ...config, businessId: seeded.first.businessId };
    const args = ['lines-refile', '--business', seeded.first.businessId, '--decisions', 'decisions.json'];
    const handyman = await seedFixtureHandyman(t.db, seeded.first, 'Refile Example');
    const olderTrades = HANDYMAN_SKILLS.filter(
      (skill) =>
        skill !== 'other' && !['windows', 'appliances', 'paving_decking', 'garden_buildings'].includes(skill),
    );
    const files = new Map<string, string>();
    // The old app's quote: one line each, all filed Other, as the move-over wrote them.
    const quoted = await withBusiness(t.db, seeded.first, async (scope) => {
      await setContractorProfile(scope, {
        partyId: handyman,
        skills: olderTrades,
        radiusMiles: 10,
        by: OPERATOR_ACTOR,
      });
      const objectiveId = randomUUID();
      await scope.tx.insert(schema.objectives).values({
        id: objectiveId,
        businessId: scope.businessId,
        title: 'Moved-over quote',
        requestedByPartyId: seeded.first.parties.customer,
      });
      await appendEvent(scope, {
        type: 'objective.created',
        actor: OPERATOR_ACTOR,
        subjectId: objectiveId,
        payload: {},
        idempotencyKey: `test:objective:${objectiveId}`,
      });
      const jobId = randomUUID();
      await scope.tx.insert(schema.jobs).values({
        id: jobId,
        businessId: scope.businessId,
        objectiveId,
        customerPartyId: seeded.first.parties.customer,
        stage: 'scoping',
      });
      await appendEvent(scope, {
        type: 'job.created',
        actor: OPERATOR_ACTOR,
        subjectId: jobId,
        payload: { objectiveId, stage: 'scoping' },
        idempotencyKey: `test:job:${jobId}`,
        jobId,
      });
      const line = (description: string, labourPence: number) => ({
        description,
        category: 'other' as const,
        minutes: 60,
        labourPence,
        materialsPence: 500,
      });
      return recordImportedQuote(scope, {
        jobId,
        sourceKey: `test:refile:${jobId}`,
        standing: 'approved',
        approvedByPartyId: seeded.first.parties.contractor,
        agreedLabourSharePercent: 60,
        lines: [
          line('Replace the kitchen tap', 7000),
          line('Put up three shelves', 9000),
          line('Repair the boiler and issue a Gas Safe certificate', 12000),
        ],
        depositPence: 0,
        by: OPERATOR_ACTOR,
      });
    });
    const lines = await t.admin<{ id: string; description: string }>(
      'select id, description from quote_lines where quote_version_id = $1 order by position',
      [quoted.versionId],
    );
    expect(lines).toHaveLength(3);
    const money = () =>
      t.admin(
        'select id, labour_pence, materials_pence, adjustment_pence, minutes from quote_lines where quote_version_id = $1 order by position',
        [quoted.versionId],
      );
    const moneyBefore = await money();
    let model = (user: string) =>
      /tap/i.test(user)
        ? { gas: false, category: 'plumbing_minor', subcategories: ['taps', 'light_fittings'] }
        : /shelf|shelves/i.test(user)
          ? { gas: false, category: 'shelving', subcategories: ['shelves'] }
          : { gas: true, category: null, subcategories: [] };
    const client = new FakeModelClient({ specialist: ({ user }) => model(user) });
    const run = async (extra: string[] = []) => {
      const out: string[] = [];
      const code = await runOperator(
        t.db,
        seededConfig,
        parseOperatorArgs([...args, ...extra]),
        (line) => out.push(line),
        {
          client,
          readFile: async (path) => {
            const held = files.get(path);
            if (held === undefined) throw new Error('ENOENT');
            return held;
          },
          writeFile: async (path, text) => void files.set(path, text),
        },
      );
      return { code, text: out.join('\n') };
    };
    const filed = () =>
      t.admin<{ category: string; subcategories: string[] }>(
        'select category, subcategories from quote_lines where quote_version_id = $1 order by position',
        [quoted.versionId],
      );

    const preview = await run();
    expect(preview.text).toMatch(/Nothing was changed/);
    expect((await filed()).every((line) => line.category === 'other')).toBe(true);

    // The confirmed run applies what the preview decided, even where the model would now answer otherwise.
    model = () => ({ gas: false, category: 'carpentry', subcategories: ['skirting_trims'] });
    const confirmed = await run(['--confirm']);
    expect(confirmed.code).toBe(0);
    const after = await filed();
    expect(
      after.some(
        (line) => line.category === 'plumbing_minor' && line.subcategories.join() === 'taps,light_fittings',
      ),
    ).toBe(true);
    expect(
      after.some((line) => line.category === 'shelving' && line.subcategories.join() === 'shelves'),
    ).toBe(true);
    expect(await money()).toEqual(moneyBefore);
    const events = await t.admin<{ n: number }>(
      `select count(*)::int as n from events where type = 'quote.line_refiled' and subject_id = any($1)`,
      [lines.map((line) => line.id)],
    );
    expect(events[0]!.n).toBe(2);
    expect(after.filter((line) => line.category === 'other')).toHaveLength(1);
    // The gas line is named by its id alone, and the customer's words are in neither the output nor the file.
    expect(confirmed.text).toMatch(/leaves 1 gas lines as they are:\n\s+[0-9a-f-]{36}\n/);
    expect(confirmed.text).not.toMatch(/boiler/i);
    expect([...files.values()].join()).not.toMatch(/boiler|kitchen tap|three shelves/i);
    // No handyman's trades were rewritten: his old ticks stand until he answers for each new trade.
    const [profile] = await t.admin<{ skills: string[] }>(
      'select skills from contractor_profiles where party_id = $1',
      [handyman],
    );
    expect(profile!.skills.slice().sort()).toEqual(olderTrades.slice().sort());

    // The gas line stays unprocessed, and the two filed lines are never read again.
    model = () => ({ gas: false, category: 'carpentry', subcategories: ['skirting_trims'] });
    files.clear();
    const second = await run();
    expect(second.text).toMatch(/1 moved-over lines are read/);
    // The desk's own gas check holds the boiler line out though the model now says it is not gas.
    expect(second.text).toMatch(/re-files 0 lines/);
    expect(second.text).toMatch(/leaves 1 gas lines/);
    expect(await filed()).toEqual(after);
  });

  it('keeps a gas line out even when the model says it is not gas, and fails when the model cannot answer', async () => {
    const seededConfig = { ...config, businessId: seeded.first.businessId };
    const movedOver = (description: string, title: string) =>
      withBusiness(t.db, seeded.first, async (scope) => {
        const objectiveId = randomUUID();
        await scope.tx.insert(schema.objectives).values({
          id: objectiveId,
          businessId: scope.businessId,
          title: title,
          requestedByPartyId: seeded.first.parties.customer,
        });
        await appendEvent(scope, {
          type: 'objective.created',
          actor: OPERATOR_ACTOR,
          subjectId: objectiveId,
          payload: {},
          idempotencyKey: `test:objective:${objectiveId}`,
        });
        const jobId = randomUUID();
        await scope.tx.insert(schema.jobs).values({
          id: jobId,
          businessId: scope.businessId,
          objectiveId,
          customerPartyId: seeded.first.parties.customer,
          stage: 'scoping',
        });
        await appendEvent(scope, {
          type: 'job.created',
          actor: OPERATOR_ACTOR,
          subjectId: jobId,
          payload: { objectiveId, stage: 'scoping' },
          idempotencyKey: `test:job:${jobId}`,
          jobId,
        });
        return recordImportedQuote(scope, {
          jobId,
          sourceKey: `test:refile-gas:${jobId}`,
          standing: 'approved',
          approvedByPartyId: seeded.first.parties.contractor,
          agreedLabourSharePercent: 60,
          lines: [
            {
              description,
              category: 'other',
              minutes: 60,
              labourPence: 9000,
              materialsPence: 0,
            },
          ],
          depositPence: 0,
          by: OPERATOR_ACTOR,
        });
      });
    const quoted = await movedOver('Service the gas boiler and its radiators', 'Moved-over gas quote');
    const files = new Map<string, string>();
    const run = async (client: ModelClient, extra: string[]) => {
      const out: string[] = [];
      const code = await runOperator(
        t.db,
        seededConfig,
        parseOperatorArgs([
          'lines-refile',
          '--business',
          seeded.first.businessId,
          '--decisions',
          'd.json',
          ...extra,
        ]),
        (line) => out.push(line),
        {
          client,
          readFile: async (path) => {
            const held = files.get(path);
            if (held === undefined) throw new Error('ENOENT');
            return held;
          },
          writeFile: async (path, text) => void files.set(path, text),
        },
      );
      return { code, text: out.join('\n') };
    };
    const wrong = await run(
      new FakeModelClient({
        specialist: () => ({ gas: false, category: 'plumbing_minor', subcategories: ['radiators_valves'] }),
      }),
      ['--limit', '50'],
    );
    expect(wrong.text).toMatch(/leaves \d+ gas lines/);
    expect(wrong.text).not.toMatch(/boiler/i);
    await run(
      new FakeModelClient({
        specialist: () => ({ gas: false, category: 'plumbing_minor', subcategories: [] }),
      }),
      ['--confirm'],
    );
    expect(
      await t.admin('select category from quote_lines where quote_version_id = $1', [quoted.versionId]),
    ).toEqual([{ category: 'other' }]);

    // A reviewed file that calls the gas line not gas still cannot move it: the stored words are checked.
    const [gasRow] = await t.admin<{ id: string }>('select id from quote_lines where quote_version_id = $1', [
      quoted.versionId,
    ]);
    files.set(
      'd.json',
      JSON.stringify({
        lines: [
          {
            lineId: gasRow!.id,
            gas: false,
            category: 'plumbing_minor',
            subcategories: ['radiators_valves'],
            failure: null,
          },
        ],
      }),
    );
    const forged = await run(new FakeModelClient({}), ['--confirm']);
    expect(forged.text).toMatch(new RegExp(`leaves 1 gas lines as they are:\\n\\s+${gasRow!.id}`));
    expect(
      await t.admin('select category from quote_lines where quote_version_id = $1', [quoted.versionId]),
    ).toEqual([{ category: 'other' }]);
    // A file that names a line twice is refused before anything is written.
    const twice = { lineId: gasRow!.id, gas: false, category: 'other', subcategories: [], failure: null };
    files.set('d.json', JSON.stringify({ lines: [twice, twice] }));
    await expect(run(new FakeModelClient({}), ['--confirm'])).rejects.toThrow(/names a line twice/);
    // A preview never writes over a file that is there.
    await expect(run(new FakeModelClient({}), [])).rejects.toThrow(/already exists/);

    // A preview limited to the first line says how many it left unread, and does not claim nothing is left to do.
    // Two lines are waiting, and the first read is a gas line, so the preview has a line it did not examine.
    await movedOver('Hang a mirror in the hall', 'Moved-over mirror quote');
    const allGas = new FakeModelClient({
      specialist: () => ({ gas: true, category: null, subcategories: [] }),
    });
    files.clear();
    const everyLine = await run(allGas, ['--limit', '100000']);
    const waiting = Number(/leaves (\d+) gas lines/.exec(everyLine.text)![1]);
    expect(waiting).toBeGreaterThanOrEqual(2);
    files.clear();
    const limited = await run(allGas, ['--limit', '1']);
    expect(limited.text).toContain(`${waiting - 1} more lines were not read because of --limit`);
    expect(limited.text).not.toMatch(/^Nothing to change\.$/m);

    files.clear();
    const down = await run(new FaultModelClient(new FakeModelClient({}), () => 'provider'), []);
    expect(down.code).toBe(1);
    expect(down.text).toMatch(/could not read \d+ lines/);
    expect(down.text).not.toMatch(/Done|Nothing was changed/);
  });
});

describe('lines-refile arguments', () => {
  const parse = (...more: string[]) =>
    parseOperatorArgs([
      'lines-refile',
      '--business',
      seeded.first.businessId,
      '--decisions',
      'd.json',
      ...more,
    ]);

  it('takes a whole number of lines for the preview, and refuses any other count or one on a confirmed run', () => {
    expect(parse('--limit', '25')).toMatchObject({ limit: 25 });
    for (const bad of ['0', '-3', '2.5', 'Infinity', 'many', '1e9'])
      expect(() => parse('--limit', bad)).toThrow(/whole number/);
    expect(() => parse('--limit', '5', '--confirm')).toThrow(/applies to the preview/);
  });
});

describe('review-ask-report', () => {
  // HAO-725 part review-ask: the builder reads the link, the level and 60 days of asks, and changes none of them.
  const decided = (
    who: typeof seeded.first,
    tool: 'check_in_after_job' | 'ask_for_review',
    daysAgo: number,
    key: string,
  ) =>
    withBusiness(t.db, who, (scope) =>
      appendEvent(scope, {
        type: 'agent.decided',
        actor: 'agent:lead',
        subjectId: randomUUID(),
        payload: {
          decisionId: randomUUID(),
          agent: 'lead',
          action: tool,
          tool,
          arguments: {},
          autonomy: 'approve',
          turnId: null,
          skill: 'aftercare',
        },
        idempotencyKey: `test:review-ask-report:${key}`,
        occurredAt: new Date(Date.now() - daysAgo * 24 * 3_600_000),
      }),
    );

  it('counts only this business and one fixed 60-day interval, recognizes the place address, and writes nothing', async () => {
    const handy = { ...config, businessId: seeded.first.businessId };
    const on = ['--business', seeded.first.businessId];
    const report = async (...more: string[]) =>
      JSON.parse((await operate(['review-ask-report', ...on, ...more], handy)).lines.at(-1)!);
    const set = (key: string, value: string) =>
      operate(['setting-set', ...on, '--key', key, '--value', value, '--confirm'], handy);
    for (const [tool, daysAgo, key] of [
      ['ask_for_review', 1, 'a1'],
      ['ask_for_review', 59, 'a2'],
      ['ask_for_review', 61, 'a3'],
      ['check_in_after_job', 3, 'c1'],
      ['check_in_after_job', 30, 'c2'],
      ['check_in_after_job', 45, 'c3'],
      ['check_in_after_job', 90, 'c4'],
    ] as const)
      await decided(seeded.first, tool, daysAgo, key);
    await decided(seeded.second, 'ask_for_review', 2, 'other');

    await set('aftercare.review_url', 'https://g.page/r/CaTBbeu5MahxEBM/review');
    const settings = () =>
      t.admin('select key, value from settings where business_id = $1 order by key', [
        seeded.first.businessId,
      ]);
    const before = await settings();
    const events = () =>
      t.admin<{ n: string }>('select count(*) as n from events where business_id = $1', [
        seeded.first.businessId,
      ]);
    const eventsBefore = await events();
    const tomorrow = new Date(Date.now() + 24 * 3_600_000).toISOString().slice(0, 10);
    const plain = await report();
    expect(plain).toMatchObject({
      reviewLink: 'https://g.page/r/CaTBbeu5MahxEBM/review',
      askForReviewLevel: 'approve',
      inInterval: { checkIns: 3, reviewAsks: 2, googleNewReviews: null, newReviewsPerAsk: null },
      googleLifetimeTotal: null,
    });
    // No place id is set: nothing is claimed about a Google profile.
    expect(plain).not.toHaveProperty('recognizedAsProfileWriteReviewAddress');
    expect(
      await report('--until', tomorrow, '--google-new-reviews', '8', '--google-total', '133'),
    ).toMatchObject({
      inInterval: { reviewAsks: 2, googleNewReviews: 8, newReviewsPerAsk: 4 },
      googleLifetimeTotal: 133,
    });
    // One fixed interval ending at midnight 30 days ago holds the asks 59 and 61 days back and the check-ins 45 and 90 days back, not the recent ones.
    const day = new Date(Date.now() - 30 * 24 * 3_600_000).toISOString().slice(0, 10);
    const earlier = await report('--until', day);
    expect(earlier.interval.to).toBe(`${day}T00:00:00.000Z`);
    expect(earlier.inInterval).toMatchObject({ checkIns: 2, reviewAsks: 2 });
    expect(await settings()).toEqual(before);
    expect(await events()).toEqual(eventsBefore);
    await set('aftercare.google_place_id', 'ChIJQa8rVwLBeUgRpMFt67kxqHE');
    await set(
      'aftercare.review_url',
      'https://search.google.com/local/writereview?placeid=ChIJQa8rVwLBeUgRpMFt67kxqHE',
    );
    expect(await report()).toMatchObject({
      recognizedAsProfileWriteReviewAddress: true,
      profileWriteReviewAddress:
        'https://search.google.com/local/writereview?placeid=ChIJQa8rVwLBeUgRpMFt67kxqHE',
    });
  });

  it('refuses a place id that is not one, and a bad --until', async () => {
    await expect(
      operate([
        'setting-set',
        ...business,
        '--key',
        'aftercare.google_place_id',
        '--value',
        'Handy',
        '--confirm',
      ]),
    ).rejects.toThrow(/place id/);
    await expect(operate(['review-ask-report', ...business, '--until', '2027-02-30'])).rejects.toThrow(
      /--until is a day/,
    );
    for (const counted of [
      ['--google-new-reviews', '8'],
      ['--google-total', '133'],
    ])
      await expect(operate(['review-ask-report', ...business, ...counted]), counted[0]).rejects.toThrow(
        /need an explicit --until/,
      );
  });
});

describe('feed-list and feed-seed', () => {
  it('lists the live posts, then seeds comments and reactions under invented names once', async () => {
    const seededConfig = { ...config, businessId: seeded.first.businessId };
    const on = ['--business', seeded.first.businessId];
    const quoted = await seedQuoteFixture(t.db, seeded.first, {
      handyman: await seedFixtureHandyman(t.db, seeded.first, 'Seed Example'),
    });
    await withBusiness(t.db, seeded.first, (scope) => postJobToFeed(scope, quoted.jobId, new Date()));
    const listed = await operate(['feed-list', ...on], seededConfig);
    const posts = JSON.parse(listed.text) as {
      id: string;
      title: string;
      parts: string[];
      comments: number;
    }[];
    const postId = (
      await t.admin<{ id: string }>('select id from feed_posts where job_id = $1', [quoted.jobId])
    )[0]!.id;
    expect(posts.find((post) => post.id === postId)).toMatchObject({ comments: 0 });

    const file = JSON.stringify({
      people: ['Gaz Whitcombe', 'Tommo Pryce'],
      posts: [
        {
          post: postId,
          comments: [{ by: 'Gaz Whitcombe', body: 'Check the isolator turns before you start.' }],
          reactions: [
            { by: 'Gaz Whitcombe', kind: 'bullseye' },
            { by: 'Tommo Pryce', kind: 'laugh' },
          ],
        },
      ],
    });
    const run = async (extra: string[]) => {
      const lines: string[] = [];
      const code = await runOperator(
        t.db,
        seededConfig,
        parseOperatorArgs(['feed-seed', ...on, '--file', 'seed.json', ...extra]),
        (line) => lines.push(line),
        { readFile: async () => file },
      );
      return { code, text: lines.join('\n') };
    };
    const count = async (table: string) =>
      (
        await t.admin<{ n: number }>(`select count(*)::int as n from ${table} where post_id = $1`, [postId])
      )[0]!.n;

    const preview = await run([]);
    expect(preview.text).toContain('2 invented tradesmen made');
    expect(preview.text).toContain('Nothing was changed');
    expect(await count('feed_comments')).toBe(0);

    const done = await run(['--confirm']);
    expect(done.text).toContain('1 comments and 2 reactions on 1 posts');
    expect(await count('feed_comments')).toBe(1);
    expect(await count('feed_reactions')).toBe(2);
    // They set no time on anything, hold no role and have no login.
    expect(await count('feed_guesses')).toBe(0);
    const [gaz] = await t.admin<{ id: string }>(
      `select id from parties where display_name = 'Gaz Whitcombe'`,
    );
    const principal = await withBusiness(t.db, seeded.first, (scope) => loadPrincipal(scope, gaz!.id));
    expect(principal?.roles ?? []).toEqual([]);
    expect(
      await t.admin('select count(*)::int as n from login_identities where party_id = $1', [gaz!.id]),
    ).toEqual([{ n: 0 }]);

    // Again: the same people, the same words, nothing twice.
    const again = await run(['--confirm']);
    expect(again.text).toContain('0 invented tradesmen made, 2 already there');
    expect(await count('feed_comments')).toBe(1);
    expect(await count('feed_reactions')).toBe(2);

    await expect(
      runOperator(
        t.db,
        seededConfig,
        parseOperatorArgs(['feed-seed', ...on, '--file', 'seed.json']),
        () => {},
        {
          readFile: async () =>
            JSON.stringify({
              people: ['A B'],
              posts: [{ post: postId, comments: [{ by: 'Nobody', body: 'x' }] }],
            }),
        },
      ),
    ).rejects.toThrow(/not one of the people named/);
  });
});
