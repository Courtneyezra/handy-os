/**
 * A handyman's alert to a job on the Feed (customer picks): its line, the title, the area and the
 * Feed's link, through the gate. Never a price. Outside his window it waits on the approved template.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  APPROVED_TEMPLATE_SETTING,
  PICKS_JOB_ALERT_TEMPLATE,
  PROPOSED_TEMPLATES,
  systemActor,
} from '@handy-os/contracts';
import { appendEvent, schema, withBusiness, writeSetting } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { createFakeProviders, type FakeProviders } from './providers/fakes';
import { receiveMessage } from './inbound';
import { picksAlertLine, sendPicksAlert } from './picks-alert';

const NOW = new Date('2026-10-08T12:00:00Z');
const LATER = new Date(NOW.getTime() + 25 * 3_600_000);
const TEST = systemActor('test');
const SID = `HX${'9'.repeat(32)}`;
const NOTICE_SID = `HX${'8'.repeat(32)}`;

let t: TestDatabase;
let business: SeededBusiness;
let providers: FakeProviders;
beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
  providers = createFakeProviders();
  // He wrote to us on WhatsApp at noon: his window is open for a day.
  await receiveMessage(
    t.db,
    business,
    {
      channel: 'whatsapp',
      from: `whatsapp:${business.contractorPhone}`,
      to: `whatsapp:${business.businessPhone}`,
      body: 'Ready for jobs.',
      providerMessageId: `SM${randomUUID().replaceAll('-', '')}`,
    },
    { now: () => NOW },
  );
  await withBusiness(t.db, business, (scope) =>
    writeSetting(scope, { key: 'app.public_origin', value: 'https://app.example.invalid', by: TEST }),
  );
}, 300_000);
afterAll(() => t?.close());

/** A chosen alert for the seeded handyman on the seeded job, as orchestration records one. */
async function chosen(): Promise<string> {
  const id = randomUUID();
  const kind = 'offers';
  const subjectId = randomUUID();
  await withBusiness(t.db, business, async (scope) => {
    await scope.tx.insert(schema.picksAlerts).values({
      id,
      businessId: scope.businessId,
      jobId: business.jobId,
      contractorPartyId: business.parties.contractor,
      kind,
      subjectId,
      day: '2026-10-08',
    });
    await appendEvent(scope, {
      type: 'picks_alert.chosen',
      actor: TEST,
      subjectId: id,
      payload: { jobId: business.jobId, contractorPartyId: business.parties.contractor, kind, subjectId },
      idempotencyKey: `test:picks_alert:${id}`,
    });
  });
  return id;
}

describe('picksAlertLine', () => {
  it('says what kind of job it is, with the paid day, and never a price', () => {
    expect(picksAlertLine({ kind: 'offers' })).toBe(
      'A new job is open for offers. Put yourself forward on the Feed.',
    );
    expect(picksAlertLine({ kind: 'claimable', day: '2026-11-25', slot: 'am', urgent: false })).toBe(
      'A paid job is up to claim for Wednesday 25 November, morning. The first to claim it gets it.',
    );
    expect(picksAlertLine({ kind: 'claimable', day: '2026-11-25', slot: 'am', urgent: true })).toBe(
      'Urgent: a paid job needs a handyman for Wednesday 25 November, morning. The first to claim it gets it.',
    );
  });

  it("gives Handy's instant price its last day, not a day: claiming books his next free one", () => {
    expect(picksAlertLine({ kind: 'claimable', by: '2026-12-02', urgent: false })).toBe(
      'A paid job is up to claim, to be done by Wednesday 2 December. The first to claim it gets it, on your next free day.',
    );
    expect(picksAlertLine({ kind: 'claimable', by: '2026-12-02', urgent: true })).toBe(
      'Urgent: a paid job is up to claim, to be done by Wednesday 2 December. The first to claim it gets it, on your next free day.',
    );
  });
});

describe('sendPicksAlert', () => {
  it('sends the line, the title, the area and the Feed link inside his window, once', async () => {
    const alertId = await chosen();
    const before = providers.messaging.sent.length;
    const deps = { providers, now: () => NOW };
    expect(await sendPicksAlert(t.db, business, alertId, deps)).toMatchObject({ outcome: 'sent' });
    expect(await sendPicksAlert(t.db, business, alertId, deps)).toMatchObject({ duplicate: true });
    expect(providers.messaging.sent).toHaveLength(before + 1);
    const wire = providers.messaging.sent.at(-1)!;
    expect(wire.channel).toBe('whatsapp');
    expect(wire.to).toContain(business.contractorPhone);
    expect(wire.body).toContain('A new job is open for offers.');
    expect(wire.body).toContain('https://app.example.invalid/feed');
    expect(wire.body).not.toMatch(/£|\bprice\b/i);
  });

  it('is refused outside his window while the template waits on approval, and sends nothing', async () => {
    const alertId = await chosen();
    const before = providers.messaging.sent.length;
    expect(await sendPicksAlert(t.db, business, alertId, { providers, now: () => LATER })).toMatchObject({
      outcome: 'refused',
      reason: 'window_shut',
    });
    expect(providers.messaging.sent).toHaveLength(before);
  });

  it("goes as the handyman notice's approved template while its own is pending", async () => {
    await withBusiness(t.db, business, (scope) =>
      writeSetting(scope, {
        key: APPROVED_TEMPLATE_SETTING,
        value: { handy_handyman_notice: { approved: true, id: NOTICE_SID } },
        by: TEST,
      }),
    );
    const alertId = await chosen();
    expect(await sendPicksAlert(t.db, business, alertId, { providers, now: () => LATER })).toMatchObject({
      outcome: 'sent',
    });
    const wire = providers.messaging.sent.at(-1)! as { body: string; template?: { id: string } };
    expect(wire.template?.id).toBe(NOTICE_SID);
    expect(wire.body).toContain('Handy Services job update: A new job is open for offers.');
    expect(wire.body).toContain('https://app.example.invalid/feed');
  });

  it('goes as the approved template outside his window once its ContentSid is configured', async () => {
    await withBusiness(t.db, business, (scope) =>
      writeSetting(scope, {
        key: APPROVED_TEMPLATE_SETTING,
        value: {
          handy_handyman_notice: { approved: true, id: NOTICE_SID },
          [PICKS_JOB_ALERT_TEMPLATE]: { approved: true, id: SID },
        },
        by: TEST,
      }),
    );
    const alertId = await chosen();
    expect(await sendPicksAlert(t.db, business, alertId, { providers, now: () => LATER })).toMatchObject({
      outcome: 'sent',
    });
    const wire = providers.messaging.sent.at(-1)! as { body: string; template?: { id: string } };
    expect(wire.template?.id).toBe(SID);
    expect(PROPOSED_TEMPLATES[PICKS_JOB_ALERT_TEMPLATE]!.category).toBe('utility');
    expect(wire.body).toContain('Open the Feed in your Handy Services app');
  });

  it('says nothing about a paid job that has already been claimed', async () => {
    // The seed's paid job, claimed by its handyman, with the alert he had when it went up.
    const [alert] = await t.admin<{ id: string }>(
      `select a.id from picks_alerts a join job_claims c on c.business_id = a.business_id and c.id = a.subject_id
        where a.business_id = $1 and a.kind = 'claimable' and c.status = 'claimed' limit 1`,
      [business.businessId],
    );
    expect(await sendPicksAlert(t.db, business, alert!.id, { providers, now: () => NOW })).toEqual({
      outcome: 'skipped',
      reason: 'not_current',
    });
  });
});
