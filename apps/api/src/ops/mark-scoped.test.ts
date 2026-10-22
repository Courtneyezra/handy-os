/**
 * Ben marks a job's case scoped (PRD.md section 6, requirement 12; WP4): the gate's second pass. The
 * mark goes on the record with its event and the lead agent's turn is queued on the case. A case past
 * the gate, or without its type and location, is refused; a handyman cannot mark one; another
 * business's job is not there to mark.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { API_ROUTES, BUSINESS_HEADER, systemActor } from '@handy-os/contracts';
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
  reopenCaseGate,
  saveCaseFile,
  setStage,
  type Stage,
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

const mark = (jobId: string, as = 'operator') =>
  createApp({ auth }).request(`${ORIGIN}${API_ROUTES.deskMarkScoped.path.replace(':jobId', jobId)}`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${as}`,
      [BUSINESS_HEADER]: seeded.first.businessId,
      'content-type': 'application/json',
    },
    body: '{}',
  });

/** A customer's enquiry job and its case at `stage`, with the job type and location the brief gave. */
async function caseAt(stage: Stage, described = true): Promise<{ jobId: string; caseFileId: string }> {
  return withBusiness(t.db, seeded.first, async (scope) => {
    const partyId = await createParty(scope, { displayName: 'Robin Example', createdFrom: 'staff', by });
    const { conversationId } = await ensureConversation(scope, partyId, by);
    const { jobId } = await openEnquiryJob(scope, { customerPartyId: partyId, by });
    const { file } = openConversation(
      { personId: partyId, text: 'My kitchen tap leaks and I cannot tell which kind it is.' },
      { now: () => NOW, newId: (prefix) => (prefix === 'case' ? randomUUID() : `${prefix}_${randomUUID()}`) },
    );
    if (described) {
      file.job.type = 'kitchen tap leak';
      file.job.location = 'NG9 2AB';
    }
    for (const to of ['scoping', 'ready', 'quoted'] as const) {
      if (file.stage === stage) break;
      const moved = setStage(file, to, 'test');
      if (!moved.ok) throw new Error(moved.reason);
    }
    await createCaseFile(scope, { file, conversationId, partyId, jobId, by });
    return { jobId, caseFileId: file.id };
  });
}

describe('Ben marks a case scoped', () => {
  it('puts the mark on the case with its event and queues the lead agent turn, once', async () => {
    const { jobId, caseFileId } = await caseAt('scoping');
    const first = await mark(jobId);
    expect(first.status).toBe(200);
    expect(API_ROUTES.deskMarkScoped.response.parse(await first.json())).toEqual({
      caseFileId,
      jobId,
      changed: true,
      at: NOW.toISOString(),
    });
    const again = API_ROUTES.deskMarkScoped.response.parse(await (await mark(jobId)).json());
    expect(again.changed).toBe(false);

    await withBusiness(t.db, seeded.first, async (scope) => {
      const stored = await loadCaseFile(scope, caseFileId);
      expect(stored!.file.benMarkedScoped).toEqual({
        by: `party:${seeded.first.parties.operator}`,
        at: NOW.toISOString(),
      });
    });
    const events = await t.admin<{ type: string; actor: string; payload: unknown }>(
      `select type, actor, payload from events
       where business_id = $1 and subject_id = $2 and type = 'casefile.marked_scoped'`,
      [seeded.first.businessId, caseFileId],
    );
    expect(events).toEqual([
      {
        type: 'casefile.marked_scoped',
        actor: `party:${seeded.first.parties.operator}`,
        payload: { revision: 2 },
      },
    ]);
    const queued = await t.admin<{ type: string; payload: unknown }>(
      `select type, payload from queue.jobs where business_id = $1 and type = 'case.scoped'
       and payload->>'caseFileId' = $2`,
      [seeded.first.businessId, caseFileId],
    );
    expect(queued).toEqual([{ type: 'case.scoped', payload: { caseFileId } }]);
  });

  it('records a fresh mark and queue job after quote questions reopen the same case', async () => {
    const { jobId, caseFileId } = await caseAt('scoping');
    expect(API_ROUTES.deskMarkScoped.response.parse(await (await mark(jobId)).json()).changed).toBe(true);
    await withBusiness(t.db, seeded.first, async (scope) => {
      const held = (await loadCaseFile(scope, caseFileId))!;
      expect(setStage(held.file, 'ready', 'Ben marked scoped').ok).toBe(true);
      expect(
        reopenCaseGate(held.file, {
          versionId: randomUUID(),
          fields: [{ key: 'tap_type', label: 'Which kind of tap?', evidence: 'photo', minConfidence: 0.7 }],
        }).ok,
      ).toBe(true);
      await saveCaseFile(scope, held, { by });
    });
    const second = API_ROUTES.deskMarkScoped.response.parse(await (await mark(jobId)).json());
    expect(second.changed).toBe(true);
    const events = await t.admin<{ revision: number }>(
      `select (payload->>'revision')::int as revision from events
       where business_id = $1 and subject_id = $2 and type = 'casefile.marked_scoped' order by seq`,
      [seeded.first.businessId, caseFileId],
    );
    expect(events).toEqual([{ revision: 2 }, { revision: 4 }]);
    const queued = await t.admin<{ dedupe_key: string }>(
      `select dedupe_key from queue.jobs where business_id = $1 and type = 'case.scoped'
       and payload->>'caseFileId' = $2`,
      [seeded.first.businessId, caseFileId],
    );
    expect(queued.map((job) => job.dedupe_key).sort()).toEqual([
      `case.scoped:${caseFileId}:2`,
      `case.scoped:${caseFileId}:4`,
    ]);
  });

  it('refuses a case past the gate, and one without its type and location', async () => {
    const quoted = await caseAt('quoted');
    const past = await mark(quoted.jobId);
    expect(past.status).toBe(409);
    expect(await past.json()).toEqual({ error: 'past_the_gate' });

    const vague = await caseAt('scoping', false);
    const unready = await mark(vague.jobId);
    expect(unready.status).toBe(409);
    expect(await unready.json()).toEqual({ error: 'needs_type_and_location' });
    await withBusiness(t.db, seeded.first, async (scope) => {
      expect((await loadCaseFile(scope, vague.caseFileId))!.file.benMarkedScoped).toBeUndefined();
    });
  });

  it('is Ben’s: a handyman is refused, and a job with no case or of another business is not found', async () => {
    const { jobId } = await caseAt('scoping');
    expect((await mark(jobId, 'handyman')).status).toBe(403);
    expect((await mark(randomUUID())).status).toBe(404);
    expect((await mark(seeded.second.jobId)).status).toBe(404);
    expect((await mark('not-a-job')).status).toBe(404);
  });
});
