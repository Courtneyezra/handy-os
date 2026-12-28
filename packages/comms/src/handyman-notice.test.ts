/**
 * A handyman notice: title, area and a link, through the gate. Never a price or a full address.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness, writeSetting } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { createFakeProviders, type FakeProviders } from './providers/fakes';
import {
  answerWords,
  holdHandymanNotice,
  isSafeHandymanNotice,
  notifyHandyman,
  payChangeWords,
  recordedPayChange,
} from './handyman-notice';
import { receiveMessage } from './inbound';
import { resolveException } from '@handy-os/desk';

const now = () => new Date('2026-10-08T12:00:00Z');

const TEST = systemActor('test');
let t: TestDatabase;
let seeded: SeededBusinesses;
let providers: FakeProviders;
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  providers = createFakeProviders();
  await receiveMessage(
    t.db,
    seeded.first,
    {
      channel: 'whatsapp',
      from: `whatsapp:${seeded.first.contractorPhone}`,
      to: `whatsapp:${seeded.first.businessPhone}`,
      body: 'Ready for job updates.',
      providerMessageId: `SM${randomUUID().replaceAll('-', '')}`,
    },
    { now },
  );
});
afterAll(() => t.close());

// Intent: HAO-1283, the captain's choice on review: the approval notice tells the handyman the recorded pay change.
describe('payChangeWords', () => {
  it('says whether his pay goes up or down and by how much, and nothing when it does not move', () => {
    expect(payChangeWords(1_250)).toBe('Your pay for it goes up by £12.50.');
    expect(payChangeWords(-300)).toBe('Your pay for it goes down by £3.00.');
    expect(payChangeWords(0)).toBeNull();
  });
});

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
  it.each(['offer', 'job_change', 'date_change', 'booked'] as const)(
    'keeps %s unsent when WhatsApp is closed',
    async (kind) => {
      const [booking] = await t.admin<{ job_id: string }>(
        `select job_id from bookings where business_id = $1 and status = 'confirmed' limit 1`,
        [seeded.first.businessId],
      );
      const notice = {
        jobId: kind === 'date_change' || kind === 'booked' ? booking!.job_id : seeded.first.jobId,
        contractorPartyId: seeded.first.parties.contractor,
        kind,
        idempotencyKey: `test:closed:${kind}`,
      };
      const before = providers.messaging.sent.length;
      const result = await notifyHandyman(t.db, seeded.first, notice, {
        providers,
        now: () => new Date(now().getTime() + 25 * 60 * 60 * 1000),
      });
      expect(result).toMatchObject({ outcome: 'refused', reason: 'window_shut' });
      expect(providers.messaging.sent).toHaveLength(before);
      expect(await notifyHandyman(t.db, seeded.first, notice, { providers, now })).toMatchObject({
        outcome: 'refused',
        reason: 'window_shut',
      });
      expect(providers.messaging.sent).toHaveLength(before);
    },
  );

  it('sends the title and the area, with a path when no public origin is set', async () => {
    const { jobId, parties } = seeded.first;
    const before = providers.messaging.sent.length;
    const result = await notifyHandyman(
      t.db,
      seeded.first,
      {
        jobId,
        contractorPartyId: parties.contractor,
        kind: 'offer',
        idempotencyKey: `test:handyman.offer:${jobId}`,
      },
      { providers, now },
    );
    expect(result.outcome).toBe('sent');
    const sent = providers.messaging.sent.at(-1);
    expect(sent).toMatchObject({
      channel: 'whatsapp',
    });
    expect(sent?.body).toContain('A job has been offered to you. Please answer within 30 minutes.');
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
      { providers, now },
    );
    expect(again).toMatchObject({ outcome: 'sent', duplicate: true });
    expect(providers.messaging.sent).toHaveLength(before + 1);
  });

  it('closes only the card of its own held pay once the notice is sent', async () => {
    const { jobId, parties } = seeded.first;
    const open = (key: string) =>
      t.admin<{ context: { refusal: string } }>(
        `select context from exceptions where business_id = $1 and public_key = $2 and resolved_at is null`,
        [seeded.first.businessId, `message_unsent:${key}`],
      );
    const noticeOf = (key: string) => ({
      jobId,
      contractorPartyId: parties.contractor,
      kind: 'offer' as const,
      idempotencyKey: key,
    });
    const heldPay = `test:held-pay:${jobId}`;
    await holdHandymanNotice(t.db, seeded.first, noticeOf(heldPay), 'pay_unresolved', now);
    expect(await open(heldPay)).toHaveLength(1);
    expect(await notifyHandyman(t.db, seeded.first, noticeOf(heldPay), { providers, now })).toMatchObject({
      outcome: 'sent',
    });
    expect(await open(heldPay)).toEqual([]);
    // An idempotent retry of the known send leaves nothing open either.
    expect(await notifyHandyman(t.db, seeded.first, noticeOf(heldPay), { providers, now })).toMatchObject({
      duplicate: true,
    });
    // A card for another refusal is not Ben's pay hold: it stays.
    const other = `test:held-other:${jobId}`;
    await holdHandymanNotice(t.db, seeded.first, noticeOf(other), 'pending', now);
    await notifyHandyman(t.db, seeded.first, noticeOf(other), { providers, now });
    expect(await open(other)).toHaveLength(1);
  });

  it('neither sends nor holds again a pay-held notice Ben has closed', async () => {
    const { jobId, parties } = seeded.first;
    const notice = {
      jobId,
      contractorPartyId: parties.contractor,
      kind: 'work_changed' as const,
      subjectId: randomUUID(),
      idempotencyKey: '',
    };
    notice.idempotencyKey = `handyman.work_changed:${notice.subjectId}`;
    await holdHandymanNotice(t.db, seeded.first, notice, 'pay_unresolved', now);
    await withBusiness(t.db, seeded.first, (scope) =>
      resolveException(scope, {
        key: `message_unsent:${notice.idempotencyKey}`,
        resolution: 'cleared',
        by: TEST,
      }),
    );
    const before = providers.messaging.sent.length;
    expect(await notifyHandyman(t.db, seeded.first, notice, { providers, now })).toEqual({
      outcome: 'skipped',
      reason: 'pay_handled',
    });
    expect(providers.messaging.sent).toHaveLength(before);
    expect(
      await t.admin(
        `select 1 from exceptions where business_id = $1 and public_key = $2 and resolved_at is null`,
        [seeded.first.businessId, `message_unsent:${notice.idempotencyKey}`],
      ),
    ).toEqual([]);
  });

  it('stops a closed pay hold even when its acceptance has a recorded result by the next attempt', async () => {
    const { jobId, parties } = seeded.first;
    const subjectId = randomUUID();
    const notice = {
      jobId,
      contractorPartyId: parties.contractor,
      kind: 'work_changed' as const,
      subjectId,
      idempotencyKey: `handyman.work_changed:${subjectId}`,
    };
    await holdHandymanNotice(t.db, seeded.first, notice, 'pay_unresolved', now);
    await withBusiness(t.db, seeded.first, async (scope) => {
      await resolveException(scope, {
        key: `message_unsent:${notice.idempotencyKey}`,
        resolution: 'cleared',
        by: TEST,
      });
      const assignmentId = randomUUID();
      await appendEvent(scope, {
        type: 'pay.acceptance_settled',
        actor: TEST,
        subjectId: assignmentId,
        payload: {
          jobId,
          assignmentId,
          contractorPartyId: parties.contractor,
          causeId: subjectId,
          outcome: 'recovered',
          changePence: 1_500,
        },
        idempotencyKey: `pay.acceptance_settled:${assignmentId}:${subjectId}`,
        jobId,
      });
    });
    expect(await withBusiness(t.db, seeded.first, (scope) => recordedPayChange(scope, notice))).toBe(1_500);
    const before = providers.messaging.sent.length;
    expect(await notifyHandyman(t.db, seeded.first, notice, { providers, now })).toEqual({
      outcome: 'skipped',
      reason: 'pay_handled',
    });
    expect(providers.messaging.sent).toHaveLength(before);
    expect(
      await t.admin(
        `select 1 from exceptions where business_id = $1 and public_key = $2 and resolved_at is null`,
        [seeded.first.businessId, `message_unsent:${notice.idempotencyKey}`],
      ),
    ).toEqual([]);
  });

  it('says how long he has from the business’s own offer clock, not a fixed thirty minutes', async () => {
    const { jobId, parties } = seeded.first;
    for (const [minutes, words] of [
      [45, 'Please answer within 45 minutes.'],
      [60, 'Please answer within 1 hour.'],
      [90, 'Please answer within 1 hour 30 minutes.'],
    ] as const) {
      await notifyHandyman(
        t.db,
        seeded.first,
        {
          jobId,
          contractorPartyId: parties.contractor,
          kind: 'offer',
          answerWithinMinutes: minutes,
          idempotencyKey: `test:handyman.offer-clock:${jobId}:${minutes}`,
        },
        { providers, now },
      );
      expect(providers.messaging.sent.at(-1)?.body).toContain(`A job has been offered to you. ${words}`);
    }
    expect(answerWords(1)).toBe('1 minute');
    expect(answerWords(120)).toBe('2 hours');
  });

  it('uses the public origin when the business has set one', async () => {
    await withBusiness(t.db, seeded.first, async (scope) => {
      await writeSetting(scope, { key: 'app.public_origin', value: 'https://app.example.invalid', by: TEST });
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
      { providers, now },
    );
    expect(providers.messaging.sent.at(-1)?.body).toContain(`https://app.example.invalid/jobs/${jobId}`);
  });

  it("tells him the office took his customer's call, with a link to the chat and never what was said", async () => {
    const { jobId, parties } = seeded.first;
    const result = await notifyHandyman(
      t.db,
      seeded.first,
      {
        jobId,
        contractorPartyId: parties.contractor,
        kind: 'office_took_call',
        idempotencyKey: `test:handyman.office_took_call:${jobId}`,
      },
      { providers, now },
    );
    expect(result).toMatchObject({ outcome: 'sent' });
    const ping = providers.messaging.sent.at(-1)!;
    expect(ping.body).toContain('The office took a call from your customer. Read what was said in the app.');
    expect(ping.body).toContain(`https://app.example.invalid/jobs/${jobId}/messages`);
    expect(ping.body).not.toContain(seeded.first.customerPhone);
  });

  it('tells him his customer rang and could not reach him, with a link to the job and never her number', async () => {
    const { jobId, parties } = seeded.first;
    const result = await notifyHandyman(
      t.db,
      seeded.first,
      {
        jobId,
        contractorPartyId: parties.contractor,
        kind: 'customer_rang',
        idempotencyKey: `test:handyman.customer_rang:${jobId}`,
      },
      { providers, now },
    );
    expect(result).toMatchObject({ outcome: 'sent' });
    const ping = providers.messaging.sent.at(-1)!;
    expect(ping.body).toContain('Your customer rang and could not reach you. Ring them back from the app.');
    expect(ping.body).toContain(`https://app.example.invalid/jobs/${jobId}`);
    expect(ping.body).not.toContain(`/jobs/${jobId}/messages`);
    expect(ping.body).not.toContain(seeded.first.customerPhone);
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
    const result = await notifyHandyman(t.db, seeded.first, notice, { providers, now });
    expect(result.outcome).toBe('sent');
    const body = providers.messaging.sent.at(-1)?.body;
    expect(body).toContain('Your job is now booked for Wednesday 7 October, morning.');
    expect(body).not.toContain('2026-10-07');
    const sent = providers.messaging.sent.length;
    await notifyHandyman(t.db, seeded.first, notice, { providers, now });
    expect(providers.messaging.sent).toHaveLength(sent);
  });

  // Plan (HAO-454): the handyman's notice says "evening" for an evening visit.
  it('names an evening booking as the evening', async () => {
    const [booking] = await t.admin<{ id: string; job_id: string; contractor_party_id: string }>(
      `select id, job_id, contractor_party_id from bookings where business_id = $1 and status = 'confirmed' limit 1`,
      [seeded.first.businessId],
    );
    await t.admin(`set session_replication_role = replica`);
    await t.admin(`update bookings set slot = 'evening' where id = $1`, [booking!.id]);
    await t.admin(`set session_replication_role = origin`);
    try {
      const notice = {
        jobId: booking!.job_id,
        contractorPartyId: booking!.contractor_party_id,
        kind: 'date_change' as const,
        idempotencyKey: 'test:evening-notice',
      };
      expect((await notifyHandyman(t.db, seeded.first, notice, { providers, now })).outcome).toBe('sent');
      expect(providers.messaging.sent.at(-1)?.body).toContain(
        'Your job is now booked for Wednesday 7 October, evening.',
      );
    } finally {
      await t.admin(`set session_replication_role = replica`);
      await t.admin(`update bookings set slot = 'am' where id = $1`, [booking!.id]);
      await t.admin(`set session_replication_role = origin`);
    }
  });

  it('tells the assigned handyman once when a customer books and pays', async () => {
    const [booking] = await t.admin<{ job_id: string; contractor_party_id: string }>(
      `select job_id, contractor_party_id from bookings where business_id = $1 and status = 'confirmed' limit 1`,
      [seeded.first.businessId],
    );
    const notice = {
      jobId: booking!.job_id,
      contractorPartyId: booking!.contractor_party_id,
      kind: 'booked' as const,
      idempotencyKey: 'test:booked-notice',
    };
    expect((await notifyHandyman(t.db, seeded.first, notice, { providers, now })).outcome).toBe('sent');
    expect(providers.messaging.sent.at(-1)?.body).toContain(
      'A customer has booked and paid: your job is booked for Wednesday 7 October, morning.',
    );
    const sent = providers.messaging.sent.length;
    await notifyHandyman(t.db, seeded.first, notice, { providers, now });
    expect(providers.messaging.sent).toHaveLength(sent);
  });

  // The approved plan for quotes to send themselves (December 2026): a job paid on an unsure scope is
  // its handyman's to check against the photos.
  it('asks him to check the photos of an unsure job that has them', async () => {
    const [booking] = await t.admin<{ job_id: string; contractor_party_id: string }>(
      `select b.job_id, b.contractor_party_id from bookings b where b.business_id = $1 and b.status = 'confirmed'
       and exists (select 1 from documents d where d.business_id = b.business_id and d.job_id = b.job_id
       and d.kind = 'customer_photo') limit 1`,
      [seeded.first.businessId],
    );
    const notice = {
      jobId: booking!.job_id,
      contractorPartyId: booking!.contractor_party_id,
      kind: 'booked' as const,
      about: 'check_photos' as const,
      idempotencyKey: 'test:check-photos',
    };
    expect((await notifyHandyman(t.db, seeded.first, notice, { providers, now })).outcome).toBe('sent');
    expect(providers.messaging.sent.at(-1)!.body).toContain(
      'Check the photos before you go. If the job is bigger, record the extra work on video.',
    );
  });

  // The captain, 3 Dec 2026: only Handy's AI or Ben prices.
  it.each(['quote_to_approve', 'quote_waiting'] as const)(
    'sends nothing for a %s notice still on the queue',
    async (kind) => {
      const before = providers.messaging.sent.length;
      const notice = {
        jobId: seeded.first.jobId,
        contractorPartyId: seeded.first.parties.contractor,
        kind,
        idempotencyKey: `test:retired:${kind}`,
      };
      expect(await notifyHandyman(t.db, seeded.first, notice, { providers, now })).toEqual({
        outcome: 'skipped',
        reason: 'retired',
      });
      expect(providers.messaging.sent).toHaveLength(before);
    },
  );

  it('skips a job the business does not hold', async () => {
    const result = await notifyHandyman(
      t.db,
      seeded.first,
      {
        jobId: randomUUID(),
        contractorPartyId: seeded.first.parties.contractor,
        kind: 'job_change',
        idempotencyKey: `test:handyman.missing:${randomUUID()}`,
      },
      { providers, now },
    );
    expect(result).toEqual({ outcome: 'skipped', reason: 'no_job' });
  });

  it('asks him once to open his working days for a job held for them, and says nothing once it is not', async () => {
    const { jobId, parties } = seeded.first;
    const notice = {
      jobId,
      contractorPartyId: parties.contractor,
      kind: 'open_days' as const,
      idempotencyKey: `test:handyman.open_days:${jobId}`,
    };
    // No job is held for his days: there is nothing to tell him.
    expect(await notifyHandyman(t.db, seeded.first, notice, { providers, now })).toEqual({
      outcome: 'skipped',
      reason: 'no_job',
    });

    const offerId = randomUUID();
    await withBusiness(t.db, seeded.first, async (scope) => {
      await scope.tx.insert(schema.offers).values({
        id: offerId,
        businessId: scope.businessId,
        jobId,
        contractorPartyId: parties.contractor,
        rank: 2,
        offeredAt: now(),
        expiresAt: new Date(now().getTime() + 4 * 60 * 60 * 1000),
        awaitingDays: true,
      });
      await appendEvent(scope, {
        type: 'offer.held',
        actor: TEST,
        subjectId: offerId,
        payload: { jobId, contractorPartyId: parties.contractor, rank: 2 },
        idempotencyKey: `test:offer.held:${offerId}`,
        jobId,
      });
    });
    const before = providers.messaging.sent.length;
    expect((await notifyHandyman(t.db, seeded.first, notice, { providers, now })).outcome).toBe('sent');
    const sent = providers.messaging.sent.at(-1);
    expect(sent?.body).toContain('A job is waiting for you. Open your working days to see it.');
    expect(sent?.body).toContain('Nottingham NG1');
    // It links to his working days, not to a job he has not been offered.
    expect(sent?.body.endsWith('/days')).toBe(true);
    expect(sent?.body).not.toContain(`/jobs/${jobId}`);
    expect(sent?.body).not.toContain('1 Test Street');
    expect(sent?.body).not.toContain('NG1 1AA');
    expect(isSafeHandymanNotice(sent!.body)).toBe(true);

    // The same notice again goes nowhere: one request for one held job.
    await notifyHandyman(t.db, seeded.first, notice, { providers, now });
    expect(providers.messaging.sent).toHaveLength(before + 1);
  });
});
