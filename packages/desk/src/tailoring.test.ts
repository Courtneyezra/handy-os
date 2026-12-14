/**
 * HAO-1096 Part 1: today's tailoring is measured against a standard version. A customer is placed
 * once when their first conversation opens, by a fixed split, and the standard version carries none
 * of the tailoring. Run over the embedded test Postgres and its seeded businesses.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  EVENT_REGISTRY,
  STANDARD_EXTRAS_ORDER,
  STANDARD_GUARANTEE_ORDER,
  systemActor,
} from '@handy-os/contracts';
import { appendEvent, schema, withBusiness, type BusinessScope } from '@handy-os/db';
import { and, eq } from 'drizzle-orm';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import {
  caseFileOfJob,
  createCaseFile,
  openEnquiryJob,
  saveCaseFile,
  saveQuotePresentation,
} from './database-store';
import { recordCustomerPicture, recordPresentation, presentationOf, saidCueOf } from './customer-picture';
import { inStandardVersion, shownVersion } from './case-file';
import { placementFor, readTailoring, setTailoring, versionOf } from './tailoring';
import { openConversation } from './testing';

const TEST = systemActor('test');
const SWITCHED_ON = new Date('2026-12-01T09:00:00Z');
const AFTER = new Date('2026-12-02T09:00:00Z');
const newId = (prefix: string) => (prefix === 'case' ? randomUUID() : `${prefix}_${randomUUID()}`);

let t: TestDatabase;
let seeded: SeededBusinesses;
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
});
afterAll(() => t.close());

const inBusiness = <T>(work: (scope: BusinessScope) => Promise<T>) => withBusiness(t.db, seeded.first, work);

/** A conversation for this person, opened at `at`, kept with a job. */
async function kept(partyId: string, at: Date, text = 'My kitchen tap is leaking') {
  const { file, turn } = openConversation(
    { personId: partyId, text, at: at.toISOString() },
    { newId, now: () => at },
  );
  const stored = await inBusiness(async (scope) => {
    const { jobId } = await openEnquiryJob(scope, { customerPartyId: partyId, by: TEST });
    return createCaseFile(scope, {
      file,
      conversationId: seeded.first.conversationId,
      partyId,
      jobId,
      by: TEST,
    });
  });
  return { stored, turn };
}

/** The job names a tenant, as the desk's own paths do: the row change and its event in one transaction. */
const nameTenant = (jobId: string, tenantPartyId: string) =>
  inBusiness(async (scope) => {
    await scope.tx
      .update(schema.jobs)
      .set({ tenantPartyId })
      .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)));
    await appendEvent(scope, {
      type: 'job.stage_changed',
      actor: TEST,
      subjectId: jobId,
      payload: { from: 'scoping', to: 'scoping' },
      idempotencyKey: `tailoring:tenant:${jobId}`,
      jobId,
    });
  });

const record = (caseId: string) =>
  t.admin<{ tailoring: { version: string; at: string } | null }>(
    `select record -> 'tailoring' as tailoring from case_files where id = $1`,
    [caseId],
  );

describe('the split', () => {
  it('puts about half of invented customers in the standard version, the same way every time', () => {
    const ids = Array.from({ length: 600 }, () => randomUUID());
    const standard = ids.filter((id) => versionOf(id, 50) === 'standard');
    expect(standard.length).toBeGreaterThan(240);
    expect(standard.length).toBeLessThan(360);
    expect(standard.every((id) => versionOf(id, 50) === 'standard')).toBe(true);
    expect(ids.filter((id) => versionOf(id, 0) === 'standard')).toEqual([]);
    expect(ids.filter((id) => versionOf(id, 100) === 'tailored')).toEqual([]);
  });

  it('moves only the customers at the boundary when the share grows', () => {
    const ids = Array.from({ length: 600 }, () => randomUUID());
    const at20 = ids.filter((id) => versionOf(id, 20) === 'standard');
    expect(at20.length).toBeGreaterThan(80);
    expect(at20.every((id) => versionOf(id, 50) === 'standard')).toBe(true);
  });
});

const statement = (
  turnId: string,
  dimension: 'priceSensitivity' | 'concerns' | 'property',
  value: string,
  quote: string,
) => ({
  turnId,
  dimension,
  value,
  quote,
  basis: 'said' as const,
  polarity: 'asserted' as const,
  speaker: 'customer' as const,
  message: 1,
});

describe('placing a customer once', () => {
  // Intent: the captain's choice on the review (HAO-1102): with nothing saved, the test runs at one in
  // two from a fixed date, with no click needed; the seeded business holds an explicit off row.
  it('runs at one in two from the fixed date when the founder has saved nothing', async () => {
    await t.admin(`set session_replication_role = replica`);
    await t.admin(
      `delete from setting_versions where business_id = $1 and setting_id in (select id from settings where business_id = $1 and key = 'desk.tailoring')`,
      [seeded.second.businessId],
    );
    await t.admin(`delete from settings where business_id = $1 and key = 'desk.tailoring'`, [
      seeded.second.businessId,
    ]);
    await t.admin(`set session_replication_role = origin`);
    const read = await withBusiness(t.db, seeded.second, readTailoring);
    expect(read).toEqual({ enabled: true, standardPercent: 50, since: '2026-12-15T00:00:00.000Z' });
    const party = seeded.second.parties.customer;
    expect(
      await withBusiness(t.db, seeded.second, (scope) =>
        placementFor(scope, { partyId: party, openedAt: new Date('2026-12-14T09:00:00Z') }),
      ),
    ).toBeUndefined();
    // After the date, a party whose hash at one in two is known is placed, with nothing saved.
    const placedAfter = async (partyId: string) =>
      (
        await withBusiness(t.db, seeded.second, (scope) =>
          placementFor(scope, { partyId, openedAt: new Date('2026-12-16T09:00:00Z') }),
        )
      )?.version;
    const ids = Array.from(
      { length: 20 },
      (_, n) => `00000000-0000-4000-8000-0000000001${String(n).padStart(2, '0')}`,
    );
    const versions = ids.map((id) => versionOf(id, 50));
    for (const [i, id] of ids.entries()) expect(await placedAfter(id)).toBe(versions[i]);
    expect(new Set(versions).size).toBe(2);
  });

  it('places nobody while the test has never been switched on', async () => {
    expect(await inBusiness(readTailoring)).toEqual({ enabled: false, standardPercent: 50, since: null });
    const { stored } = await kept(seeded.first.parties.contractor, AFTER);
    expect(stored.file.tailoring).toBeUndefined();
    expect((await record(stored.file.id))[0]!.tailoring).toBeNull();
  });

  it('places a new customer by the share, keeps it on the record, and leaves earlier customers out', async () => {
    const parties = seeded.first.parties;
    await inBusiness((scope) =>
      setTailoring(scope, { enabled: true, percent: 100, by: TEST, at: SWITCHED_ON }),
    );
    expect(await inBusiness(readTailoring)).toEqual({
      enabled: true,
      standardPercent: 100,
      since: SWITCHED_ON.toISOString(),
    });

    const fresh = await kept(parties.tenant, AFTER);
    expect(fresh.stored.file.tailoring).toEqual({ version: 'standard', at: AFTER.toISOString() });
    expect((await record(fresh.stored.file.id))[0]!.tailoring).toEqual({
      version: 'standard',
      at: AFTER.toISOString(),
    });

    // The seeded customer wrote before the test was on: tailored and uncounted, however the share moves.
    expect(
      await inBusiness((scope) => placementFor(scope, { partyId: parties.customer, openedAt: AFTER })),
    ).toBe(undefined);
    // A conversation that opened before the switch-on moment is not placed either.
    expect(
      await inBusiness((scope) =>
        placementFor(scope, { partyId: parties.vatContractor, openedAt: new Date('2026-11-30T09:00:00Z') }),
      ),
    ).toBeUndefined();
  });

  it('keeps a customer where they were placed when the share changes, and places the next one by the new share', async () => {
    const parties = seeded.first.parties;
    // The tenant was placed standard at 100. The share drops to nothing.
    await inBusiness((scope) =>
      setTailoring(scope, { enabled: true, percent: 0, by: TEST, at: new Date('2026-12-03T09:00:00Z') }),
    );
    const again = await inBusiness((scope) =>
      placementFor(scope, { partyId: parties.tenant, openedAt: new Date('2026-12-04T09:00:00Z') }),
    );
    expect(again?.version).toBe('standard');
    const next = await kept(parties.landlordAgent, new Date('2026-12-04T10:00:00Z'));
    expect(next.stored.file.tailoring?.version).toBe('tailored');
    // The first switch-on moment stays where it was.
    expect((await inBusiness(readTailoring)).since).toBe(SWITCHED_ON.toISOString());
  });

  it('stops placing when switched off, and a placed customer stays placed', async () => {
    const parties = seeded.first.parties;
    await inBusiness((scope) =>
      setTailoring(scope, { enabled: false, percent: 100, by: TEST, at: new Date('2026-12-05T09:00:00Z') }),
    );
    const later = new Date('2026-12-06T09:00:00Z');
    expect(
      await inBusiness((scope) => placementFor(scope, { partyId: parties.vatContractor, openedAt: later })),
    ).toBeUndefined();
    expect(
      (await inBusiness((scope) => placementFor(scope, { partyId: parties.tenant, openedAt: later })))
        ?.version,
    ).toBe('standard');
  });

  // Intent: the approved plan: "Tenant repairs a landlord pays are always tailored and marked
  // excluded", even when the tenant's own hash fell in the standard version.
  it('keeps a tenant’s repair tailored and marks it, whatever version the tenant was placed in', async () => {
    const tenant = seeded.first.parties.tenant;
    const { stored, turn } = await kept(
      tenant,
      new Date('2026-12-06T10:00:00Z'),
      'Are your people vetted? My landlord’s boiler is off',
    );
    expect(stored.file.tailoring?.version).toBe('standard');
    await nameTenant(stored.jobId!, tenant);
    const held = (await inBusiness((scope) => caseFileOfJob(scope, stored.jobId!)))!;
    await inBusiness((scope) => saveCaseFile(scope, held, { by: TEST }));
    const marked = (await inBusiness((scope) => caseFileOfJob(scope, stored.jobId!)))!;
    expect(marked.file.tailoring).toEqual({
      version: 'standard',
      at: held.file.tailoring!.at,
      excluded: true,
    });
    expect(shownVersion(marked.file)).toBe('tailored');
    recordCustomerPicture(
      marked.file,
      [statement(turn.id, 'concerns', 'vetting', 'Are your people vetted')],
      { now: () => AFTER },
    );
    expect(presentationOf(marked.file)).toMatchObject({ concernAnswers: ['vetting'] });
    // The party's own later job keeps the version their hash gave: the mark was the repair's, not theirs.
    const later = await kept(tenant, new Date('2026-12-06T12:00:00Z'));
    expect(later.stored.file.tailoring).toEqual({ version: 'standard', at: '2026-12-06T12:00:00.000Z' });
    expect(inStandardVersion(later.stored.file)).toBe(true);
  });

  it('keeps a landlord’s own job at a let home in the test: its tenant is not the customer', async () => {
    const { stored } = await kept(seeded.first.parties.tenant, new Date('2026-12-06T11:00:00Z'));
    await nameTenant(stored.jobId!, seeded.first.parties.contractor);
    const held = (await inBusiness((scope) => caseFileOfJob(scope, stored.jobId!)))!;
    await inBusiness((scope) => saveCaseFile(scope, held, { by: TEST }));
    const after = (await inBusiness((scope) => caseFileOfJob(scope, stored.jobId!)))!;
    expect(after.file.tailoring?.version).toBe('standard');
    expect(after.file.tailoring?.excluded).toBeUndefined();
  });

  it('refuses a share that is not a whole number from 0 to 100', async () => {
    for (const percent of [-1, 101, 12.5])
      await expect(
        inBusiness((scope) => setTailoring(scope, { enabled: true, percent, by: TEST })),
      ).rejects.toThrow();
  });
});

describe('what the standard version leaves out', () => {
  const said = () => {
    const { file, turn } = openConversation(
      { text: 'Comparing a few quotes. My rental. Are your people vetted? Text only please.' },
      { now: () => AFTER },
    );
    recordCustomerPicture(
      file,
      [
        statement(turn.id, 'priceSensitivity', 'explicitly_comparing', 'Comparing a few quotes'),
        statement(turn.id, 'property', 'landlord', 'My rental'),
        statement(turn.id, 'concerns', 'vetting', 'Are your people vetted'),
      ],
      { now: () => AFTER },
    );
    return file;
  };

  it('answers what a tailored customer said, and nothing of it for a standard one', () => {
    const file = said();
    expect(presentationOf(file)).toMatchObject({
      leadWith: 'scope_certainty',
      tone: 'reassuring',
      concernAnswers: ['vetting'],
      fears: 'letting',
    });
    expect(saidCueOf(file)).toBe(true);

    file.tailoring = { version: 'standard', at: AFTER.toISOString() };
    const standard = presentationOf(file);
    const nothingSaid = presentationOf(openConversation({ text: 'Tap leaking' }, { now: () => AFTER }).file);
    expect(standard).toEqual({ ...nothingSaid, pictureVersion: standard.pictureVersion });
    expect(standard).toMatchObject({
      leadWith: 'standard',
      tone: 'plain',
      concernAnswers: [],
      showProof: [],
      fears: 'neutral',
      guaranteeOrder: [...STANDARD_GUARANTEE_ORDER],
      extrasOrder: [...STANDARD_EXTRAS_ORDER],
      evidenceIds: [],
    });
  });

  it('still answers where and how a customer asked to be reached', () => {
    const { file } = openConversation({ text: 'Text only please' }, { now: () => AFTER });
    file.tailoring = { version: 'standard', at: AFTER.toISOString() };
    expect(presentationOf(file).payerNote).toBe('none');
    expect(presentationOf(file).channel).toBe('current');
  });
});

describe('the receipt and the event carry the version', () => {
  const eventsOf = (caseId: string) =>
    t.admin<{ payload: Record<string, unknown> }>(
      `select payload from events where type = 'case.presentation_selected' and subject_id = $1 order by seq`,
      [caseId],
    );

  it('records the version and whether a cue was said on a reply and on a quote, ids and flags only', async () => {
    const parties = seeded.first.parties;
    const { stored, turn } = await kept(
      parties.operator,
      new Date('2026-12-07T09:00:00Z'),
      'Comparing a few quotes for my kitchen tap',
    );
    stored.file.tailoring = { version: 'standard', at: AFTER.toISOString() };
    recordCustomerPicture(
      stored.file,
      [statement(turn.id, 'priceSensitivity', 'explicitly_comparing', 'Comparing a few quotes')],
      { now: () => AFTER },
    );
    recordPresentation(stored.file, { purpose: 'reply', sourceTurnId: turn.id, key: 'run-1' });
    await inBusiness((scope) => saveCaseFile(scope, stored, { by: TEST }));
    expect((await eventsOf(stored.file.id)).map((row) => row.payload)).toEqual([
      {
        pictureVersion: expect.any(Number),
        receiptId: 'presentation:run-1',
        purpose: 'reply',
        tailoring: 'standard',
        saidCue: true,
      },
    ]);

    const held = (await inBusiness((scope) => caseFileOfJob(scope, stored.jobId!)))!;
    const versionId = randomUUID();
    recordPresentation(held.file, { purpose: 'quote', sourceTurnId: null, key: 'quote-1' });
    const receipt = held.file.context!.presentations!.find((r) => r.id === 'presentation:quote-1')!;
    receipt.quoteVersionId = versionId;
    expect(receipt).toMatchObject({ tailoring: 'standard', saidCue: true });
    await inBusiness((scope) => saveQuotePresentation(scope, held, held.file, receipt, TEST));
    expect((await eventsOf(stored.file.id)).at(-1)!.payload).toMatchObject({
      purpose: 'quote',
      tailoring: 'standard',
      saidCue: true,
    });
  });

  it('leaves a customer outside the test with neither field, and still reads an old event', () => {
    const { file } = openConversation({ text: 'Tap leaking' }, { now: () => AFTER });
    recordPresentation(file, { purpose: 'reply', sourceTurnId: null, key: 'run-2' });
    const receipt = file.context!.presentations![0]!;
    expect('tailoring' in receipt || 'saidCue' in receipt).toBe(false);
    const payload = EVENT_REGISTRY['case.presentation_selected'].payload;
    expect(
      payload.safeParse({ pictureVersion: 1, receiptId: 'presentation:x', purpose: 'reply' }).success,
    ).toBe(true);
    expect(
      payload.safeParse({
        pictureVersion: 1,
        receiptId: 'presentation:x',
        purpose: 'reply',
        tailoring: 'standard',
        saidCue: false,
      }).success,
    ).toBe(true);
    expect(
      payload.safeParse({
        pictureVersion: 1,
        receiptId: 'presentation:x',
        purpose: 'reply',
        words: 'I want a quote',
      }).success,
    ).toBe(false);
  });
});
