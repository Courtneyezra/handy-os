import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { systemActor } from '@handy-os/contracts';
import { keepInboundForRetry, keepStaffEmail } from '@handy-os/comms';
import { createFakeProviders } from '@handy-os/comms/testing';
import { memoryObjectStore } from '@handy-os/money';
import { appendEvent, readSettingHistory, schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { sweepRetention } from './retention';
import {
  DEFAULT_RETENTION_DAYS,
  loadRetentionPolicy,
  retentionPolicyFrom,
  RETENTION_ENABLED_SETTING,
  RetentionSettingError,
  retentionSetting,
  setRetentionDays,
  setRetentionEnabled,
  type RetentionPolicy,
  RETENTION_KINDS,
} from './retention-policy';
import { seedCustomerHistory } from './testing';

const DAY = 24 * 60 * 60 * 1000;

class Files {
  readonly kept = new Map<string, Uint8Array>();
  async put(key: string, bytes: Uint8Array) {
    this.kept.set(key, bytes);
  }
  async delete(key: string) {
    this.kept.delete(key);
  }
}

describe('the retention policy', () => {
  it('has conservative defaults, takes a valid override and ignores a bad one', () => {
    const policy = retentionPolicyFrom(
      new Map<string, unknown>([
        [retentionSetting('call_recording'), 30],
        [retentionSetting('conversation'), -5],
        [retentionSetting('transcript'), '90'],
        [retentionSetting('customer_media'), 1.5],
      ]),
    );
    expect(policy.enabled).toBe(false);
    expect(policy.days).toEqual({ ...DEFAULT_RETENTION_DAYS, call_recording: 30 });
    expect(DEFAULT_RETENTION_DAYS.call_recording).toBeLessThan(DEFAULT_RETENTION_DAYS.transcript);
    expect(retentionPolicyFrom(new Map([[RETENTION_ENABLED_SETTING, 'yes']])).enabled).toBe(false);
    expect(retentionPolicyFrom(new Map([[RETENTION_ENABLED_SETTING, true]])).enabled).toBe(true);
  });
});

describe('a retention pass', () => {
  let t: TestDatabase;
  let seeded: SeededBusinesses;
  const files = new Files();
  const recorded = new Date('2026-01-05T10:00:00Z');
  const on = { enabled: true, days: { ...DEFAULT_RETENTION_DAYS } } satisfies RetentionPolicy;

  beforeAll(async () => {
    t = await createTestDatabase();
    seeded = await seedTestBusinesses(t.db);
  }, 120_000);
  afterAll(() => t.close());

  it('does nothing while it is switched off, which is the default', async () => {
    const history = await seedCustomerHistory(t.db, seeded.first.businessId, {
      name: 'Perpetua Gallowglass',
      phone: '+447700900871',
      email: 'perpetua@example.invalid',
      street: '3 Tansley Rise',
      postcode: 'DE72 3ZY',
      at: recorded,
      files,
    });
    const policy = await withBusiness(t.db, seeded.first, loadRetentionPolicy);
    expect(policy.enabled).toBe(false);
    const report = await sweepRetention(t.db, seeded.first, {
      files,
      now: new Date(recorded.getTime() + 5000 * DAY),
    });
    expect(report).toEqual({ ran: false, documents: 0, turns: 0, caseFiles: 0 });
    expect(files.kept.has(history.documents.recording.storageKey)).toBe(true);
  });

  it('removes each kind of record when its own period runs out, and nothing sooner', async () => {
    const history = await seedCustomerHistory(t.db, seeded.first.businessId, {
      name: 'Ignatius Throssell',
      phone: '+447700900872',
      email: 'ignatius@example.invalid',
      street: '9 Burrow Grove',
      postcode: 'DE72 3ZX',
      at: recorded,
      files,
    });
    const sweep = (days: number) =>
      sweepRetention(t.db, seeded.first, {
        files,
        now: new Date(recorded.getTime() + days * DAY),
        policy: on,
      });
    const turn = async (id: string) =>
      (await t.admin<{ body: string }>('select body from turns where id = $1', [id]))[0]?.body;

    // Day 89: nothing has aged out.
    await sweep(89);
    expect(files.kept.has(history.documents.recording.storageKey)).toBe(true);

    // Day 91: the call's audio goes; its transcript and the messages stay.
    await sweep(91);
    expect(files.kept.has(history.documents.recording.storageKey)).toBe(false);
    expect(files.kept.has(history.documents.transcript.storageKey)).toBe(true);
    expect(await turn(history.callTurnId)).toContain('drips all night');

    // Day 366: the transcript goes, file and words.
    await sweep(366);
    expect(files.kept.has(history.documents.transcript.storageKey)).toBe(false);
    expect(await turn(history.callTurnId)).toBe('');
    const [transcriptFile] = await t.admin<{ record: { turns: Array<{ body?: string }> } }>(
      'select record from case_files where id = $1',
      [history.caseFileId],
    );
    expect(transcriptFile?.record.turns[1]?.body).toBe('');
    expect(await turn(history.turnIds[0]!)).toContain('Leaking tap');
    expect(files.kept.has(history.documents.photo.storageKey)).toBe(true);

    // Day 731: the photo, the messages and the desk's record of the closed conversation go.
    const report = await sweep(731);
    expect(report.ran).toBe(true);
    expect(files.kept.has(history.documents.photo.storageKey)).toBe(false);
    expect(await turn(history.turnIds[0]!)).toBe('');
    expect(await turn(history.turnIds[1]!)).toBe('');
    const [file] = await t.admin<{ record: { turns: Array<{ text: string; id: string }> } }>(
      'select record from case_files where id = $1',
      [history.caseFileId],
    );
    expect(file?.record.turns[0]).toEqual({
      id: 'turn_1',
      direction: 'inbound',
      text: '[erased]',
      at: recorded.toISOString(),
    });

    // Job and financial records are not swept: the invoice PDF, the name and the address stay.
    expect(files.kept.has(history.documents.invoicePdf.storageKey)).toBe(true);
    const [party] = await t.admin<{ display_name: string }>(
      'select display_name from parties where id = $1',
      [history.partyId],
    );
    expect(party?.display_name).toBe('Ignatius Throssell');

    // A second pass finds nothing left to do.
    expect(await sweep(731)).toEqual({ ran: true, documents: 0, turns: 0, caseFiles: 0 });
    const reasons = await t.admin<{ payload: { reason: string } }>(
      `select payload from events where business_id = $1 and type in ('turn.redacted', 'document.erased', 'casefile.redacted')`,
      [seeded.first.businessId],
    );
    expect(new Set(reasons.map((r) => r.payload.reason))).toEqual(new Set(['retention']));
  });

  // Piece 5 of the approved landlord offer plan (video visit): "clips get a retention class". A clip
  // of a room is kept for its own period, a year, and is not swept as a customer's media or a job record.
  it('removes a clip of a room once its own year runs out, and a visit photo not at all', async () => {
    const clip = { id: randomUUID(), storageKey: `${seeded.first.businessId}/home-visit/v/clip` };
    const still = { id: randomUUID(), storageKey: `${seeded.first.businessId}/home-visit/v/still` };
    await withBusiness(t.db, seeded.first, async (scope) => {
      for (const [file, kind] of [
        [clip, 'visit_video'],
        [still, 'visit_photo'],
      ] as const) {
        await scope.tx.insert(schema.documents).values({
          id: file.id,
          businessId: scope.businessId,
          kind,
          storageKey: file.storageKey,
          durability: 'stored',
          retentionClass: 'job_record',
          createdAt: recorded,
        });
        await appendEvent(scope, {
          type: 'document.recorded',
          actor: systemActor('retention-test'),
          subjectId: file.id,
          payload: { kind },
          idempotencyKey: `document.recorded:${file.id}`,
        });
        files.kept.set(file.storageKey, new Uint8Array([1]));
      }
    });
    const sweep = (days: number) =>
      sweepRetention(t.db, seeded.first, {
        files,
        now: new Date(recorded.getTime() + days * DAY),
        policy: on,
      });
    await sweep(364);
    expect(files.kept.has(clip.storageKey)).toBe(true);
    await sweep(366);
    expect(files.kept.has(clip.storageKey)).toBe(false);
    await sweep(3000);
    expect(files.kept.has(still.storageKey)).toBe(true);
  });

  // A message intake failed on is now kept with its words, so they must age out as a conversation's
  // words do.
  it('removes a kept message that never became a turn once the conversation period runs out', async () => {
    const providerMessageId = `SM${randomUUID().replaceAll('-', '')}`;
    await keepInboundForRetry(
      t.db,
      seeded.second,
      {
        channel: 'sms',
        from: '+447700900879',
        to: seeded.second.businessPhone,
        body: 'The shed roof felt has torn off',
        providerMessageId,
      },
      new Error('could not extend file'),
      { now: () => recorded },
    );
    const sweep = (days: number) =>
      sweepRetention(t.db, seeded.second, {
        files,
        now: new Date(recorded.getTime() + days * DAY),
        policy: on,
      });
    const kept = () =>
      t.admin('select sender, body from inbound_receipts where provider_message_id = $1', [
        providerMessageId,
      ]);

    await sweep(DEFAULT_RETENTION_DAYS.conversation - 1);
    expect(await kept()).toEqual([{ sender: '+447700900879', body: 'The shed roof felt has torn off' }]);
    await sweep(DEFAULT_RETENTION_DAYS.conversation + 1);
    expect(await kept()).toEqual([{ sender: null, body: '' }]);
  });

  // The HAO-849 plan: the email log is in the retention register, so a kept staff email and its
  // attachment age out with the conversation period.
  it('removes a kept staff email and its attachment once the conversation period runs out', async () => {
    const store = memoryObjectStore({ durability: 'stored' });
    const provider = createFakeProviders().email;
    const emailId = `retention-email-${randomUUID()}`;
    provider.attachments.set(`${emailId}/a`, {
      bytes: new Uint8Array([1, 2, 3]),
      contentType: 'application/pdf',
    });
    await keepStaffEmail(
      t.db,
      seeded.second,
      {
        id: emailId,
        from: 'Sam <sam@supplier.example.invalid>',
        to: ['maintenance@handyservices.app'],
        subject: 'Scaffold hire invoice',
        text: 'Invoice attached',
        html: null,
        headers: {},
        messageId: null,
        receivedAt: recorded.toISOString(),
        attachments: [
          { id: 'a', filename: 'inv.pdf', contentType: 'application/pdf', size: 3, inline: false },
        ],
      },
      'webhook',
      { email: provider, store },
    );
    const sweep = (days: number) =>
      sweepRetention(t.db, seeded.second, {
        files: store,
        now: new Date(recorded.getTime() + days * DAY),
        policy: on,
      });
    const row = () =>
      t.admin<{
        from_address: string | null;
        subject: string | null;
        body_text: string | null;
        attachments: unknown[];
      }>('select from_address, subject, body_text, attachments from email_log where provider_email_id = $1', [
        emailId,
      ]);
    const erasedFile = () =>
      t.admin<{ erased_at: Date | null }>('select d.erased_at from documents d where d.storage_key = $1', [
        `${seeded.second.businessId}/email-log/${emailId}/a`,
      ]);

    await sweep(DEFAULT_RETENTION_DAYS.conversation - 1);
    expect(await row()).toMatchObject([{ subject: 'Scaffold hire invoice', body_text: 'Invoice attached' }]);
    expect((await erasedFile())[0]!.erased_at).toBeNull();
    await sweep(DEFAULT_RETENTION_DAYS.conversation + 1);
    expect(await row()).toEqual([{ from_address: null, subject: null, body_text: null, attachments: [] }]);
    // A file's age runs from when it was stored, which is the real clock, not the email's date.
    await sweep(DEFAULT_RETENTION_DAYS.conversation + 400);
    expect((await erasedFile())[0]!.erased_at).not.toBeNull();
    const events = await t.admin<{ payload: unknown }>(
      "select e.payload from events e join email_log l on l.business_id = e.business_id and l.id = e.subject_id where e.type = 'email_log.redacted' and l.provider_email_id = $1",
      [emailId],
    );
    expect(events).toEqual([{ payload: { reason: 'retention' } }]);
  });

  it('expires open-case transcripts and amendments in bounded batches without revisiting cleared files', async () => {
    const at = new Date('2040-01-01T00:00:00Z');
    const now = new Date(at.getTime() + 400 * DAY);
    await sweepRetention(t.db, seeded.first, { files, now, policy: on });
    const histories = [];
    for (let index = 0; index < 3; index += 1) {
      const history = await seedCustomerHistory(t.db, seeded.first.businessId, {
        name: 'Aster Fenwick',
        phone: `+44770090088${index}`,
        email: `aster${index}@example.invalid`,
        street: `${8 + index} Invented Lane`,
        postcode: 'DE72 3ZZ',
        at,
        files,
      });
      histories.push(history);
      await withBusiness(t.db, seeded.first, async (scope) => {
        await scope.tx
          .update(schema.caseFiles)
          .set({
            isOpen: true,
            revision: 2,
            record: {
              turns: [
                {
                  id: history.callTurnId,
                  channel: 'call',
                  at: (index === 2 ? now : at).toISOString(),
                  body: index === 1 ? '' : 'call words',
                },
                { id: 'message', channel: 'sms', at: at.toISOString(), body: 'message words' },
              ],
              amendments: [
                { turnId: history.callTurnId, kind: 'transcript', body: index === 1 ? '' : 'amended words' },
              ],
              context: {
                picture: {
                  facts: [{ evidenceIds: ['current'] }],
                  history: [{ evidenceIds: ['historical'] }],
                  evidence: [
                    {
                      id: 'current',
                      turnId: history.callTurnId,
                      quote: 'call words',
                      sourceFingerprint: 'digest',
                    },
                    { id: 'historical', turnId: history.callTurnId, quote: 'old call words' },
                    { id: 'message', turnId: 'message', quote: 'message words' },
                  ],
                },
              },
            },
          })
          .where(eq(schema.caseFiles.id, history.caseFileId));
        await appendEvent(scope, {
          type: 'casefile.recorded',
          actor: systemActor('test'),
          subjectId: history.caseFileId,
          payload: { revision: 2, stage: 'booked', open: true },
          idempotencyKey: `open:${history.caseFileId}`,
        });
      });
    }
    const sweep = () => sweepRetention(t.db, seeded.first, { files, now, policy: on, limit: 1 });
    expect((await sweep()).caseFiles).toBe(1);
    expect((await sweep()).caseFiles).toBe(1);
    expect((await sweep()).caseFiles).toBe(0);
    for (const [index, history] of histories.entries()) {
      const [file] = await t.admin<{
        is_open: boolean;
        record: {
          turns: Array<{ body: string }>;
          amendments: Array<{ body: string }>;
          context: { picture: { evidence: Array<{ quote: string | null; sourceFingerprint?: string }> } };
        };
      }>('select is_open, record from case_files where id = $1', [history.caseFileId]);
      expect(file?.is_open).toBe(true);
      expect(file?.record.turns[0]?.body).toBe(index === 2 ? 'call words' : '');
      expect(file?.record.amendments[0]?.body).toBe(index === 2 ? 'amended words' : '');
      expect(file?.record.turns[1]?.body).toBe('message words');
      expect(file?.record.context.picture.evidence.map((e) => e.quote)).toEqual(
        index === 2 ? ['call words', 'old call words', 'message words'] : [null, null, 'message words'],
      );
      if (index !== 2) expect(file?.record.context.picture.evidence[0]?.sourceFingerprint).toBeUndefined();
    }
  });

  it('reads a shorter period from the business settings when switched on', async () => {
    const business = seeded.second;
    const history = await seedCustomerHistory(t.db, business.businessId, {
      name: 'Wilhelmina Scarrow',
      phone: '+447700900873',
      email: 'wilhelmina@example.invalid',
      street: '5 Copse Walk',
      postcode: 'DE72 3ZW',
      at: recorded,
      files,
    });
    const by = systemActor('test');
    await withBusiness(t.db, business, async (scope) => {
      expect(await setRetentionEnabled(scope, true, by)).toEqual({ changed: true });
      expect(await setRetentionDays(scope, 'call_recording', 7, by)).toEqual({ changed: true });
      expect(await setRetentionDays(scope, 'call_recording', 7, by)).toEqual({ changed: false });
      expect(await readSettingHistory(scope, retentionSetting('call_recording'))).toEqual([
        expect.objectContaining({ version: 1, value: 7, changedBy: by }),
      ]);
    });
    const report = await sweepRetention(t.db, business, {
      files,
      now: new Date(recorded.getTime() + 8 * DAY),
    });
    expect(report).toEqual({ ran: true, documents: 1, turns: 0, caseFiles: 0 });
    expect(files.kept.has(history.documents.recording.storageKey)).toBe(false);
  });

  it('takes a period for every kind the policy names, the clip of a room included', async () => {
    const by = systemActor('test');
    await withBusiness(t.db, seeded.second, async (scope) => {
      for (const kind of RETENTION_KINDS)
        expect(await setRetentionDays(scope, kind, 30, by), kind).toEqual({ changed: true });
    });
  });

  it('refuses a retention value the policy reader would ignore', async () => {
    const by = systemActor('test');
    await withBusiness(t.db, seeded.first, async (scope) => {
      for (const days of [0, 3651, 1.5, '30' as unknown as number])
        await expect(setRetentionDays(scope, 'transcript', days, by)).rejects.toThrow(RetentionSettingError);
      await expect(setRetentionDays(scope, 'everything' as 'transcript', 30, by)).rejects.toThrow(
        /the kinds are/,
      );
      await expect(setRetentionEnabled(scope, 'yes' as unknown as boolean, by)).rejects.toThrow(
        RetentionSettingError,
      );
      // Nothing was stored: the first business still has the sweep off and its default periods.
      expect(await loadRetentionPolicy(scope)).toEqual({ enabled: false, days: DEFAULT_RETENTION_DAYS });
    });
  });
});

/**
 * What makes switching the sweep on safe: however old everything is, it changes turns, documents and
 * case files and nothing else, and among those never a financial or job record.
 */
describe('a retention pass over kept Google reviews', () => {
  let t: TestDatabase;
  let seeded: SeededBusinesses;
  const closed = new Date('2027-02-10T07:00:00Z');
  const on = { enabled: true, days: { ...DEFAULT_RETENTION_DAYS } } satisfies RetentionPolicy;
  const reviewId = randomUUID();
  const draftId = randomUUID();

  beforeAll(async () => {
    t = await createTestDatabase();
    seeded = await seedTestBusinesses(t.db);
    // HAO-2130 (review-drafts): a 5 star review closed as declined, whose draft the founder had edited.
    await withBusiness(t.db, seeded.first, async (scope) => {
      const actor = systemActor('test');
      await scope.tx.insert(schema.growthDrafts).values({
        id: draftId,
        businessId: scope.businessId,
        kind: 'review_reply',
        fields: { reviewId, reply: 'Hi Priya, thank you for the kind words.' },
        originalFields: { reviewId, reply: 'Hi Priya, thank you for the kind review.' },
        reason: { figures: [] },
        state: 'changed',
        decidedBy: 'party:00000000-0000-4000-8000-000000000001',
        decidedAt: closed,
        createdAt: closed,
        lapsesAt: new Date(closed.getTime() + 14 * DAY),
      });
      await scope.tx.insert(schema.googleReviews).values({
        id: reviewId,
        businessId: scope.businessId,
        reviewKey: 'retention-review-1',
        stars: 5,
        reviewedOn: '2027-02-01',
        reviewerName: 'Priya Example',
        words: 'Lovely work on the shelves.',
        state: 'declined',
        growthDraftId: draftId,
        closedAt: closed,
        createdAt: closed,
      });
      await appendEvent(scope, {
        type: 'growth_draft.saved',
        actor,
        subjectId: draftId,
        payload: { kind: 'review_reply' },
        idempotencyKey: `test:draft:${draftId}`,
      });
      await appendEvent(scope, {
        type: 'google_review.kept',
        actor,
        subjectId: reviewId,
        payload: { state: 'drafted', stars: 5 },
        idempotencyKey: `test:review:${reviewId}`,
      });
    });
  }, 120_000);
  afterAll(() => t.close());

  const review = async () =>
    (
      await t.admin<{
        reviewer_name: string | null;
        words: string | null;
        reply: string | null;
        redacted_at: Date | null;
      }>('select reviewer_name, words, reply, redacted_at from google_reviews where id = $1', [reviewId])
    )[0]!;
  const sweep = (days: number) =>
    sweepRetention(t.db, seeded.first, {
      files: new Files(),
      now: new Date(closed.getTime() + days * DAY),
      policy: on,
    });

  it('keeps the reviewer’s name and words until 90 days after the reply was declined', async () => {
    await sweep(89);
    expect(await review()).toMatchObject({
      reviewer_name: 'Priya Example',
      words: 'Lovely work on the shelves.',
    });
  });

  it('deletes the name, words and reply after 90 days, on the draft too, and its events carry no words', async () => {
    await sweep(91);
    expect(await review()).toMatchObject({ reviewer_name: null, words: null, reply: null });
    expect((await review()).redacted_at).not.toBeNull();
    const [draft] = await t.admin<{ fields: unknown; original_fields: unknown }>(
      'select fields, original_fields from growth_drafts where id = $1',
      [draftId],
    );
    expect(JSON.stringify(draft)).not.toMatch(/Priya/);
    const events = await t.admin<{ type: string; payload: unknown }>(
      "select type, payload from events where subject_id in ($1, $2) and type in ('google_review.redacted', 'growth_draft.redacted')",
      [reviewId, draftId],
    );
    expect(events.map((e) => e.type).sort()).toEqual(['google_review.redacted', 'growth_draft.redacted']);
    expect(JSON.stringify(events)).not.toMatch(/Priya|shelves/);
  });

  describe('a complaint the seat declined, with no later Google read', () => {
    const lowId = randomUUID();
    const cardId = randomUUID();
    const declined = new Date('2027-04-01T09:00:00Z');
    beforeAll(async () => {
      await withBusiness(t.db, seeded.first, async (scope) => {
        const actor = systemActor('test');
        await scope.tx.insert(schema.googleReviews).values({
          id: lowId,
          businessId: scope.businessId,
          reviewKey: 'retention-review-2',
          stars: 2,
          reviewedOn: '2027-03-30',
          reviewerName: 'Nia Example',
          words: 'Late, and nobody rang.',
          state: 'with_seat',
          reply: 'Hi Nia, thank you for telling us.',
          createdAt: declined,
        });
        await scope.tx.insert(schema.exceptions).values({
          id: cardId,
          businessId: scope.businessId,
          googleReviewId: lowId,
          kind: 'held',
          reason: 'google_review_reply',
          urgency: 50,
          context: { googleReviewId: lowId },
          publicKey: `google_review:${lowId}`,
          raisedAt: declined,
          raisedBy: 'system:test',
          resolvedAt: declined,
          resolvedBy: 'system:test',
          resolution: 'declined',
        });
        await appendEvent(scope, {
          type: 'google_review.kept',
          actor,
          subjectId: lowId,
          payload: { state: 'with_seat', stars: 2 },
          idempotencyKey: `test:review:${lowId}`,
        });
        await appendEvent(scope, {
          type: 'exception.raised',
          actor,
          subjectId: cardId,
          payload: {
            googleReviewId: lowId,
            kind: 'held',
            reason: 'google_review_reply',
            urgency: 50,
            assignee: 'desk',
          },
          idempotencyKey: `test:card:${cardId}`,
        });
      });
    }, 60_000);
    const row = async () =>
      (
        await t.admin<{ reviewer_name: string | null; reply: string | null; state: string }>(
          'select reviewer_name, reply, state from google_reviews where id = $1',
          [lowId],
        )
      )[0]!;
    const sweepFromDecline = (days: number) =>
      sweepRetention(t.db, seeded.first, {
        files: new Files(),
        now: new Date(declined.getTime() + days * DAY),
        policy: on,
      });

    it('keeps the name and words until 90 days after the seat declined it', async () => {
      await sweepFromDecline(89);
      expect(await row()).toMatchObject({ reviewer_name: 'Nia Example', state: 'with_seat' });
    });

    it('deletes them 90 days after the decline and closes the review from that day', async () => {
      await sweepFromDecline(91);
      expect(await row()).toEqual({ reviewer_name: null, reply: null, state: 'declined' });
    });
  });

  it('deletes a closed review’s words on their own 90 days while the wider policy is switched off, and nothing else', async () => {
    const off = { enabled: false, days: { ...DEFAULT_RETENTION_DAYS } } satisfies RetentionPolicy;
    const seededAt = (key: string) =>
      t.admin<{ reviewer_name: string | null; redacted_at: Date | null }>(
        'select reviewer_name, redacted_at from google_reviews where business_id = $1 and review_key = $2',
        [seeded.second.businessId, key],
      );
    const report = await sweepRetention(t.db, seeded.second, {
      files: new Files(),
      now: new Date('2027-03-01T00:00:00Z'),
      policy: off,
    });
    expect(report).toEqual({ ran: false, documents: 0, turns: 0, caseFiles: 0 });
    expect((await seededAt('seed-review-0001'))[0]).toMatchObject({ reviewer_name: null });
    expect((await seededAt('seed-review-0001'))[0]!.redacted_at).not.toBeNull();
  });

  it('counts the kind among the periods the policy names, at 90 days', () => {
    expect(DEFAULT_RETENTION_DAYS.google_review).toBe(90);
  });
});

describe('a retention pass over a business where everything is old', () => {
  let t: TestDatabase;
  let seeded: SeededBusinesses;
  const files = new Files();
  const recorded = new Date('2026-01-05T10:00:00Z');
  const longAfter = new Date(recorded.getTime() + 3650 * DAY);
  const on = { enabled: true, days: { ...DEFAULT_RETENTION_DAYS } } satisfies RetentionPolicy;
  /** The only tables a pass may change, with the event record it adds to. */
  const SWEPT = ['turns', 'documents', 'case_files', 'email_log', 'google_reviews', 'events', 'event_outbox'];

  beforeAll(async () => {
    t = await createTestDatabase();
    seeded = await seedTestBusinesses(t.db);
  }, 120_000);
  afterAll(() => t.close());

  const person = (n: number) => ({
    name: `Marguerite Ashdown${n}`,
    phone: `+44770090089${n}`,
    email: `marguerite${n}@example.invalid`,
    street: `${n} Quarry Bank`,
    postcode: 'DE72 3ZV',
    at: recorded,
    files,
  });

  /** Every row of every business table outside the swept ones, as JSON, by table. */
  async function everythingElse(businessId: string): Promise<Record<string, string[]>> {
    const tables = await t.admin<{ table_name: string }>(
      `select c.table_name from information_schema.columns c
       join information_schema.tables t on t.table_schema = c.table_schema and t.table_name = c.table_name
       where c.table_schema = 'public' and c.column_name = 'business_id' and t.table_type = 'BASE TABLE'
       order by c.table_name`,
    );
    const out: Record<string, string[]> = {};
    for (const { table_name: table } of tables) {
      if (SWEPT.includes(table)) continue;
      const rows = await t.admin<{ row: string }>(
        `select row_to_json(x)::text as row from "${table}" x where business_id = $1`,
        [businessId],
      );
      out[table] = rows.map((r) => r.row).sort();
    }
    return out;
  }

  it('changes only turns, documents and case files, and never a financial or job record', async () => {
    const business = seeded.first;
    const history = await seedCustomerHistory(t.db, business.businessId, person(1));
    const bystander = await seedCustomerHistory(t.db, seeded.second.businessId, person(2));
    const by = systemActor('test');

    // The record that must outlive every period: the papers of the job and of the money, the
    // handyman's own photos of the work, and messages recorded as part of either record. One paper
    // is even recorded as transient, the shortest-lived class there is.
    const kept = [
      ['quote_pdf', 'financial_record'],
      ['certificate', 'job_record'],
      ['receipt', 'financial_record'],
      ['price_photo', 'financial_record'],
      ['before', 'job_record'],
      ['after', 'job_record'],
      ['signature', 'job_record'],
      ['invoice_pdf', 'transient'],
    ] as const;
    const keptFiles: Array<{ id: string; storageKey: string; kind: string }> = [];
    const keptTurns: string[] = [];
    await withBusiness(t.db, business, async (scope) => {
      for (const [kind, retentionClass] of kept) {
        const id = randomUUID();
        const storageKey = `${business.businessId}/kept/${id}/${kind}`;
        await files.put(storageKey, Uint8Array.from([1, 2, 3]));
        await scope.tx.insert(schema.documents).values({
          id,
          businessId: scope.businessId,
          kind,
          storageKey,
          durability: 'stored',
          retentionClass,
          jobId: history.jobId,
          partyId: history.partyId,
          createdAt: recorded,
        });
        await appendEvent(scope, {
          type: 'document.recorded',
          actor: by,
          subjectId: id,
          payload: { kind },
          idempotencyKey: `kept:${id}`,
          jobId: history.jobId,
        });
        keptFiles.push({ id, storageKey, kind });
      }
      for (const retentionClass of ['job_record', 'financial_record'] as const) {
        const id = randomUUID();
        await scope.tx.insert(schema.turns).values({
          id,
          businessId: scope.businessId,
          conversationId: history.conversationId,
          direction: 'outbound',
          channel: 'whatsapp',
          status: 'sent',
          body: `Kept as the ${retentionClass}: the invoice for the tap is attached.`,
          approver: by,
          retentionClass,
          jobId: history.jobId,
          occurredAt: recorded,
        });
        await appendEvent(scope, {
          type: 'turn.recorded',
          actor: by,
          subjectId: id,
          payload: {
            conversationId: history.conversationId,
            direction: 'outbound',
            channel: 'whatsapp',
            jobId: history.jobId,
          },
          idempotencyKey: `kept:${id}`,
          jobId: history.jobId,
        });
        keptTurns.push(id);
      }
    });

    const before = await everythingElse(business.businessId);
    // The seeded business has jobs, quotes and money in it: the comparison is not of empty tables.
    for (const table of [
      'jobs',
      'quote_versions',
      'quote_lines',
      'parties',
      'party_identifiers',
      'properties',
    ])
      expect(before[table]?.length, table).toBeGreaterThan(0);
    const otherBefore = {
      rest: await everythingElse(seeded.second.businessId),
      turns: await t.admin('select id, body, redacted_at from turns where business_id = $1 order by id', [
        seeded.second.businessId,
      ]),
    };
    const eventsBefore = await t.admin<{ n: number }>(
      'select count(*)::int as n from events where business_id = $1',
      [business.businessId],
    );

    const report = await sweepRetention(t.db, business, { files, now: longAfter, policy: on });
    expect(report).toMatchObject({ ran: true });
    expect(report.documents).toBeGreaterThanOrEqual(3);
    expect(report.turns).toBeGreaterThanOrEqual(3);

    // What has a period is gone: the audio, the transcript, the customer's photo and the words.
    expect(files.kept.has(history.documents.recording.storageKey)).toBe(false);
    expect(files.kept.has(history.documents.photo.storageKey)).toBe(false);
    for (const id of history.turnIds)
      expect(await t.admin('select body from turns where id = $1', [id])).toEqual([{ body: '' }]);

    // Nothing outside turns, documents and case files changed by a single value: not a job, a quote,
    // a line, an invoice, a ledger posting, a completion, a person or an address.
    expect(await everythingElse(business.businessId)).toEqual(before);

    // The papers of the job and the money are still stored and unmarked, the one recorded as
    // transient among them, and so is the invoice PDF the history came with.
    for (const file of [...keptFiles, { ...history.documents.invoicePdf, kind: 'invoice_pdf' }]) {
      expect(files.kept.has(file.storageKey), file.kind).toBe(true);
      expect(await t.admin('select erased_at from documents where id = $1', [file.id]), file.kind).toEqual([
        { erased_at: null },
      ]);
    }
    for (const id of keptTurns) {
      const [turn] = await t.admin<{ body: string; redacted_at: Date | null }>(
        'select body, redacted_at from turns where id = $1',
        [id],
      );
      expect(turn?.body).toContain('the invoice for the tap is attached');
      expect(turn?.redacted_at).toBeNull();
    }

    // The event record only grew, by redactions that say retention and nothing else.
    const added = await t.admin<{ type: string; payload: { reason?: string } }>(
      'select type, payload from events where business_id = $1 order by seq offset $2',
      [business.businessId, eventsBefore[0]!.n],
    );
    expect(new Set(added.map((event) => event.type))).toEqual(
      new Set([
        'turn.redacted',
        'document.erased',
        'casefile.redacted',
        'email_log.redacted',
        'google_review.redacted',
      ]),
    );
    expect(new Set(added.map((event) => event.payload.reason))).toEqual(new Set(['retention']));

    // The other business was not asked, so nothing of it moved: not a file, a word or a row.
    expect(files.kept.has(bystander.documents.recording.storageKey)).toBe(true);
    expect(files.kept.has(bystander.documents.photo.storageKey)).toBe(true);
    expect(await everythingElse(seeded.second.businessId)).toEqual(otherBefore.rest);
    expect(
      await t.admin('select id, body, redacted_at from turns where business_id = $1 order by id', [
        seeded.second.businessId,
      ]),
    ).toEqual(otherBefore.turns);
  });
});
