/**
 * A handyman notice: title, area and a link, through the gate. Never a price or a full address.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { createFakeProviders, type FakeProviders } from './providers/fakes';
import { isSafeHandymanNotice, notifyHandyman } from './handyman-notice';

const TEST = systemActor('test');
let t: TestDatabase;
let seeded: SeededBusinesses;
let providers: FakeProviders;
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  providers = createFakeProviders();
});
afterAll(() => t.close());

describe('isSafeHandymanNotice', () => {
  it('allows an area and refuses a price or a full postcode', () => {
    expect(isSafeHandymanNotice('A job has been offered to you. Test job in Nottingham NG1. /jobs/x')).toBe(
      true,
    );
    expect(isSafeHandymanNotice('The price is ready')).toBe(false);
    expect(isSafeHandymanNotice('It is £40')).toBe(false);
    expect(isSafeHandymanNotice('Come to NG1 1AA')).toBe(false);
  });
});

describe('notifyHandyman', () => {
  it('sends the title and the area, with a path when no public origin is set', async () => {
    const { jobId, parties } = seeded.first;
    const result = await notifyHandyman(
      t.db,
      seeded.first,
      {
        jobId,
        contractorPartyId: parties.contractor,
        kind: 'offer',
        idempotencyKey: `test:handyman.offer:${jobId}`,
      },
      { providers },
    );
    expect(result.outcome).toBe('sent');
    const sent = providers.messaging.sent.at(-1);
    expect(sent).toMatchObject({
      channel: 'whatsapp',
      template: { id: 'handy_handyman_notice' },
    });
    expect(sent?.body).toContain('A job has been offered to you.');
    expect(sent?.body).toContain('Fix the dripping kitchen tap');
    expect(sent?.body).toContain('Nottingham NG1');
    expect(sent?.body).toContain(`/jobs/${jobId}`);
    expect(sent?.body).not.toContain('1 Test Street');
    expect(sent?.body).not.toContain('NG1 1AA');
    expect(sent?.body).not.toMatch(/£|\bprice\b/i);

    const again = await notifyHandyman(
      t.db,
      seeded.first,
      {
        jobId,
        contractorPartyId: parties.contractor,
        kind: 'offer',
        idempotencyKey: `test:handyman.offer:${jobId}`,
      },
      { providers },
    );
    expect(again).toMatchObject({ outcome: 'sent', duplicate: true });
    expect(providers.messaging.sent).toHaveLength(1);
  });

  it('uses the public origin when the business has set one', async () => {
    const id = randomUUID();
    await withBusiness(t.db, seeded.first, async (scope) => {
      await scope.tx.insert(schema.settings).values({
        id,
        businessId: scope.businessId,
        key: 'app.public_origin',
        value: 'https://app.example.invalid',
        changedBy: TEST,
      });
      await appendEvent(scope, {
        type: 'setting.changed',
        actor: TEST,
        subjectId: id,
        payload: { key: 'app.public_origin' },
        idempotencyKey: `test:setting.changed:${id}`,
      });
    });
    const { jobId, parties } = seeded.first;
    await notifyHandyman(
      t.db,
      seeded.first,
      {
        jobId,
        contractorPartyId: parties.contractor,
        kind: 'job_change',
        idempotencyKey: `test:handyman.job_change:${jobId}`,
      },
      { providers },
    );
    expect(providers.messaging.sent.at(-1)?.body).toContain(`https://app.example.invalid/jobs/${jobId}`);
  });

  it('tells the assigned handyman the booked date once after a customer move', async () => {
    const [booking] = await t.admin<{
      job_id: string;
      contractor_party_id: string;
      first_day: string;
      slot: string;
    }>(
      `select job_id, contractor_party_id, first_day::text, slot from bookings where business_id = $1 and status = 'confirmed' limit 1`,
      [seeded.first.businessId],
    );
    expect(booking).toMatchObject({ first_day: '2026-10-07', slot: 'am' });
    const notice = {
      jobId: booking!.job_id,
      contractorPartyId: booking!.contractor_party_id,
      kind: 'date_change' as const,
      idempotencyKey: 'test:date-change-notice',
    };
    const result = await notifyHandyman(t.db, seeded.first, notice, { providers });
    expect(result.outcome).toBe('sent');
    const body = providers.messaging.sent.at(-1)?.body;
    expect(body).toContain('Your job is now booked for Wednesday 7 October, morning.');
    expect(body).not.toContain('2026-10-07');
    const sent = providers.messaging.sent.length;
    await notifyHandyman(t.db, seeded.first, notice, { providers });
    expect(providers.messaging.sent).toHaveLength(sent);
  });

  it('skips a job the business does not hold', async () => {
    const result = await notifyHandyman(
      t.db,
      seeded.first,
      {
        jobId: randomUUID(),
        contractorPartyId: seeded.first.parties.contractor,
        kind: 'quote_to_approve',
        idempotencyKey: `test:handyman.missing:${randomUUID()}`,
      },
      { providers },
    );
    expect(result).toEqual({ outcome: 'skipped', reason: 'no_job' });
  });
});
