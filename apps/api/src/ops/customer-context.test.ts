/**
 * Ben reads the customer context the desk made of a job's case (the segmentation design, slice 1,
 * the shadow version) and marks it right, or wrong with what it should have read: the evidence comes
 * with the customer's own words, a wrong mark reads the case again with his values, a mark on a
 * reading that has moved on is refused, and a handyman can do neither.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { API_ROUTES, BUSINESS_HEADER, CustomerContextView, systemActor } from '@handy-os/contracts';
import { ensureConversation } from '@handy-os/comms';
import { withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { createParty, createStubAuthProvider, linkLogin, type AuthIdentity } from '@handy-os/identity';
import {
  createCaseFile,
  loadCaseFile,
  openEnquiryJob,
  readCaseContext,
  recordPresentation,
  recordSaidContext,
  saveCaseFile,
} from '@handy-os/desk';
import { openConversation } from '@handy-os/desk/testing';
import { randomUUID } from 'node:crypto';
import { createApp } from '../app';
import type { Auth } from '../auth';

const NOW = new Date('2026-10-06T10:00:00Z');
const ORIGIN = 'https://api.handy-os.example.invalid';
const by = systemActor('test');
let t: TestDatabase;
let seeded: SeededBusinesses;
let auth: Auth;

const identity = (subject: string): AuthIdentity => ({
  provider: 'clerk',
  subject,
  expiresAt: new Date(NOW.getTime() + 3_600_000),
});

beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  await withBusiness(t.db, seeded.first, async (scope) => {
    await linkLogin(scope, {
      partyId: seeded.first.parties.operator,
      provider: 'clerk',
      subject: 'user_ben',
      by,
    });
    await linkLogin(scope, {
      partyId: seeded.first.parties.contractor,
      provider: 'clerk',
      subject: 'user_handy',
      by,
    });
  });
  auth = {
    db: t.db,
    provider: createStubAuthProvider({ operator: identity('user_ben'), handyman: identity('user_handy') }),
    clerkWebhookSigningSecret: null,
    now: () => NOW,
  };
}, 180_000);
afterAll(() => t.close());

const route = (
  key: 'deskJobContext' | 'deskMarkContext' | 'deskSetPicture',
  jobId: string,
  as = 'operator',
  body?: unknown,
) =>
  createApp({ auth }).request(`${ORIGIN}${API_ROUTES[key].path.replace(':jobId', jobId)}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      authorization: `Bearer ${as}`,
      [BUSINESS_HEADER]: seeded.first.businessId,
      'content-type': 'application/json',
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

/** A customer's enquiry and its case, read as a landlord's from their own words. */
async function readCase(legacyStaff = false): Promise<{ jobId: string; caseFileId: string }> {
  return withBusiness(t.db, seeded.first, async (scope) => {
    const partyId = await createParty(scope, { displayName: 'Robin Example', createdFrom: 'staff', by });
    const { conversationId } = await ensureConversation(scope, partyId, by);
    const { jobId } = await openEnquiryJob(scope, { customerPartyId: partyId, by });
    const deps = {
      now: () => NOW,
      newId: (prefix: string) => (prefix === 'case' ? randomUUID() : `${prefix}_${randomUUID()}`),
    };
    const { file, turn } = openConversation(
      { personId: partyId, text: 'My tenant says the bathroom fan stopped' },
      deps,
    );
    recordSaidContext(
      file,
      [{ kind: 'says_lets_property', quote: 'My tenant says', confidence: 0.95, turnId: turn.id }],
      deps,
    );
    readCaseContext(file, deps);
    if (legacyStaff) {
      file.context!.signals.push({
        id: 'legacy_property',
        kind: 'staff_set',
        value: 'landlord',
        quote: null,
        source: { kind: 'staff', markId: 'legacy_mark' },
        confidence: 1,
        by,
        at: NOW.toISOString(),
      });
      file.context!.marks.push({
        id: 'legacy_mark',
        reading: 1,
        verdict: 'wrong',
        property: 'landlord',
        by,
        at: NOW.toISOString(),
      });
    }
    await createCaseFile(scope, { file, conversationId, partyId, jobId, by });
    return { jobId, caseFileId: file.id };
  });
}

describe("Ben's mark on the customer context", () => {
  it('shows the reading with the evidence, and records a right mark', async () => {
    const { jobId } = await readCase();
    const read = await route('deskJobContext', jobId);
    expect(read.status).toBe(200);
    expect(API_ROUTES.deskJobContext.response.parse(await read.json())).toMatchObject({
      reading: { n: 1, property: 'landlord', propertyBand: 'high' },
      evidence: [{ kind: 'says_lets_property', quote: 'My tenant says' }],
      mark: null,
    });
    const marked = await route('deskMarkContext', jobId, 'operator', { reading: 1, verdict: 'right' });
    expect(marked.status).toBe(200);
    expect(API_ROUTES.deskMarkContext.response.parse(await marked.json()).mark).toMatchObject({
      verdict: 'right',
    });
    const [event] = await t.admin<{ payload: unknown; actor: string }>(
      `select payload, actor from events where type = 'case.context_marked' and job_id = $1`,
      [jobId],
    );
    expect(event).toEqual({
      payload: { reading: 1, verdict: 'right' },
      actor: `party:${seeded.first.parties.operator}`,
    });
  });

  it('reads the case again with his values on a wrong mark, and refuses a mark on a reading that moved on', async () => {
    const { jobId, caseFileId } = await readCase();
    const wrong = await route('deskMarkContext', jobId, 'operator', {
      reading: 1,
      verdict: 'wrong',
      property: 'own_home',
    });
    expect(API_ROUTES.deskMarkContext.response.parse(await wrong.json()).reading).toMatchObject({
      n: 2,
      property: 'own_home',
    });
    const stale = await route('deskMarkContext', jobId, 'operator', { reading: 1, verdict: 'right' });
    expect([stale.status, await stale.json()]).toEqual([409, { error: 'reading_moved_on' }]);
    const stored = await withBusiness(t.db, seeded.first, (scope) => loadCaseFile(scope, caseFileId));
    expect(stored!.file.context!.signals).toContainEqual(
      expect.objectContaining({ kind: 'staff_set', value: 'own_home', quote: null }),
    );
  });

  it('refuses a body outside the vocabulary, a handyman, and a job with no case', async () => {
    const { jobId } = await readCase();
    expect(
      (
        await route('deskMarkContext', jobId, 'operator', {
          reading: 1,
          verdict: 'right',
          property: 'older_woman',
        })
      ).status,
    ).toBe(400);
    expect((await route('deskJobContext', jobId, 'handyman')).status).toBe(403);
    expect((await route('deskMarkContext', jobId, 'handyman', { reading: 1, verdict: 'right' })).status).toBe(
      403,
    );
    expect(
      (await route('deskMarkContext', randomUUID(), 'operator', { reading: 1, verdict: 'right' })).status,
    ).toBe(404);
  });
});

it('records optional staff facts with revision checks, keeps suggestions inactive and refuses handyman writes', async () => {
  const { jobId } = await readCase();
  const post = (body: unknown, as = 'operator') =>
    createApp({ auth }).request(`${ORIGIN}${API_ROUTES.deskSetPicture.path.replace(':jobId', jobId)}`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${as}`,
        [BUSINESS_HEADER]: seeded.first.businessId,
        'content-type': 'application/json',
      },
      body: JSON.stringify(body),
    });
  const body = { pictureVersion: 0, dimension: 'detail', value: 'concise', basis: 'staff_suggested' };
  expect((await post(body, 'handyman')).status).toBe(403);
  const suggested = await post(body);
  expect(suggested.status).toBe(200);
  const view = CustomerContextView.parse(await suggested.json());
  expect(view.presentation!.detail).toBe('standard');
  expect(view.callChecklist!.map((g: { dimension: string }) => g.dimension)).toContain('detail');
  expect((await post({ ...body, basis: 'staff_set' })).status).toBe(409);
  const confirmed = await post({ ...body, pictureVersion: view.picture!.version, basis: 'staff_set' });
  expect(confirmed.status).toBe(200);
  const saved = CustomerContextView.parse(await confirmed.json());
  expect(saved.presentation!.detail).toBe('concise');
  expect(saved.callChecklist!.map((g: { dimension: string }) => g.dimension)).not.toContain('detail');
  expect((await post({ ...body, pictureVersion: saved.picture!.version, value: 'older_woman' })).status).toBe(
    400,
  );
});

it.each([false, true])(
  'saves the displayed lazy-upgrade revision (legacy staff: %s)',
  async (legacyStaff) => {
    const { jobId, caseFileId } = await readCase(legacyStaff);
    const read = await route('deskJobContext', jobId);
    expect(read.status).toBe(200);
    const view = CustomerContextView.parse(await read.json());
    const stored = await withBusiness(t.db, seeded.first, (scope) => loadCaseFile(scope, caseFileId));
    expect(stored!.file.context?.picture).toBeUndefined();
    const body = {
      pictureVersion: view.picture!.version,
      dimension: 'detail',
      value: 'concise',
      basis: 'staff_set',
    };
    const saved = await route('deskSetPicture', jobId, 'operator', body);
    expect(saved.status).toBe(200);
    const updated = CustomerContextView.parse(await saved.json());
    expect(updated.presentation!.detail).toBe('concise');
    if (legacyStaff) {
      expect(updated.picture!.facts).toContainEqual(
        expect.objectContaining({
          dimension: 'property',
          value: 'landlord',
          basis: 'staff_set',
          status: 'confirmed',
          evidenceIds: ['legacy_property'],
          observedAt: NOW.toISOString(),
        }),
      );
    }
    expect((await route('deskSetPicture', jobId, 'operator', body)).status).toBe(409);
  },
);

// 5 Dec 2026: after a rollback, a receipt a newer release kept with a presentation field this one
// does not know must not stop Ben reading the case. His desk tab reads the answer with the same
// contract the API checks it against before sending it.
it('shows Ben a case whose receipt a newer release kept with fields this one does not know', async () => {
  const { jobId, caseFileId } = await readCase();
  const directives = await withBusiness(t.db, seeded.first, async (scope) => {
    const held = (await loadCaseFile(scope, caseFileId))!;
    const kept = structuredClone(
      recordPresentation(held.file, { purpose: 'quote', sourceTurnId: null, key: 'newer' }),
    );
    // The guarantee's promise order and worried questions, as the release that adds them keeps them
    // for a landlord's quote.
    Object.assign(held.file.context!.presentations!.at(-1)!.directives, {
      guaranteeOrder: [
        'put_right',
        'pay_after',
        'invoice_record',
        'fixed_price',
        'vetted',
        'tidy_up',
        'refund_if_we_cancel',
      ],
      fears: 'letting',
    });
    await saveCaseFile(scope, held, { by, now: NOW });
    return kept;
  });
  const read = await route('deskJobContext', jobId);
  expect(read.status).toBe(200);
  const view = CustomerContextView.parse(await read.json());
  expect(view.presentationHistory!.at(-1)!.directives).toEqual(directives);
});
