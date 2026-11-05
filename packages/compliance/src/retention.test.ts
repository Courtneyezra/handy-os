import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { systemActor } from '@handy-os/contracts';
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
