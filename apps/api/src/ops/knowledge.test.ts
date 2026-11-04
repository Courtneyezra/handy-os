/**
 * The knowledge base routes (rulings 11, 182, 267): anyone at the desk reads the entries; staff write
 * drafts; a seeded draft is approved only once its facts are checked; an admin signs an ordinary
 * topic and only Ben (or the founder) a reserved one; an edit to an approved entry waits as a draft;
 * a handyman reads and writes none of it.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  API_ROUTES,
  BUSINESS_HEADER,
  KNOWLEDGE_BASE_SEED,
  systemActor,
  type ApiRouteKey,
  type KnowledgeEntryView,
} from '@handy-os/contracts';
import { approvedKnowledge, createKnowledgeEntry } from '@handy-os/desk';
import { withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { createStubAuthProvider, linkLogin, type AuthIdentity } from '@handy-os/identity';
import { createApp } from '../app';
import type { Auth } from '../auth';

const NOW = new Date('2026-11-05T10:00:00Z');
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
    for (const [partyId, subject] of [
      [seeded.first.parties.owner, 'user_owner'],
      [seeded.first.parties.operator, 'user_ben'],
      [seeded.first.parties.admin, 'user_admin'],
      [seeded.first.parties.contractor, 'user_handy'],
    ] as const)
      await linkLogin(scope, { partyId, provider: 'clerk', subject, by });
  });
  auth = {
    db: t.db,
    provider: createStubAuthProvider({
      owner: identity('user_owner'),
      operator: identity('user_ben'),
      admin: identity('user_admin'),
      handyman: identity('user_handy'),
    }),
    clerkWebhookSigningSecret: null,
    now: () => NOW,
  };
}, 180_000);
afterAll(() => t.close());

const ask = (key: ApiRouteKey, as: string, params: Record<string, string> = {}, body?: unknown) => {
  const route = API_ROUTES[key];
  const path = route.path.replace(/:([a-zA-Z]+)/g, (_, name: string) => params[name]!);
  const post = 'method' in route && route.method === 'POST';
  return createApp({ auth }).request(`${ORIGIN}${path}`, {
    method: post ? 'POST' : 'GET',
    headers: {
      authorization: `Bearer ${as}`,
      [BUSINESS_HEADER]: seeded.first.businessId,
      ...(post ? { 'content-type': 'application/json' } : {}),
    },
    ...(post ? { body: JSON.stringify(body ?? {}) } : {}),
  });
};

const entry = async (res: Response): Promise<KnowledgeEntryView> => {
  expect(res.status).toBe(200);
  return API_ROUTES.deskKnowledge.response.shape.entries.element.parse(await res.json());
};

const seededEntry = async (key: string) => {
  const res = await ask('deskKnowledge', 'operator');
  const { entries } = API_ROUTES.deskKnowledge.response.parse(await res.json());
  return entries.find((e) => e.key === key)!;
};

describe('the knowledge base routes', () => {
  it('corrects an existing payment draft, fact-checks it and publishes only the reviewed words', async () => {
    const legacy = await withBusiness(t.db, seeded.first, (scope) =>
      createKnowledgeEntry(
        scope,
        {
          key: 'legacy_payment',
          topic: 'payment',
          question: 'How and when do I pay?',
          words: 'You pay 30% of the quote upfront.',
          factCheck: 'needed',
        },
        by,
      ),
    );
    const words = KNOWLEDGE_BASE_SEED.entries.find((e) => e.key === 'payment')!.words;
    const revised = await entry(
      await ask('deskKnowledgeEdit', 'operator', { entryId: legacy.id }, { words }),
    );
    const reviewed = { versionId: revised.draft!.versionId, question: revised.draft!.question, words };
    expect((await ask('deskKnowledgeApprove', 'operator', { entryId: legacy.id }, reviewed)).status).toBe(
      409,
    );
    const checked = await entry(await ask('deskKnowledgeFactCheck', 'operator', { entryId: legacy.id }));
    expect(checked.factCheck).toBe('checked');
    expect((await ask('deskKnowledgeApprove', 'admin', { entryId: legacy.id }, reviewed)).status).toBe(403);
    const approved = await entry(
      await ask('deskKnowledgeApprove', 'operator', { entryId: legacy.id }, reviewed),
    );
    expect(approved).toMatchObject({ status: 'approved', factCheck: 'checked', draft: null });
    expect(await withBusiness(t.db, seeded.first, approvedKnowledge)).toContainEqual(
      expect.objectContaining({
        key: 'legacy_payment',
        words,
        versionId: approved.approved!.versionId,
      }),
    );
  });

  it('shows the desk the seeded drafts, each needing a fact check, and a handyman nothing', async () => {
    const res = await ask('deskKnowledge', 'admin');
    expect(res.status).toBe(200);
    const { entries } = API_ROUTES.deskKnowledge.response.parse(await res.json());
    expect(entries.find((e) => e.key === 'insurance')).toMatchObject({
      status: 'draft',
      signs: 'ben',
      factCheck: 'needed',
      approved: null,
    });
    expect(entries.find((e) => e.key === 'materials')).toMatchObject({ status: 'approved' });
    expect(entries.find((e) => e.key === 'materials')!.approved!.approvedBy).toBe('Repository seed');
    expect((await ask('deskKnowledge', 'handyman')).status).toBe(403);
    expect(
      (await ask('deskKnowledgeCreate', 'handyman', {}, { topic: 'other', question: 'Q?', words: 'A.' }))
        .status,
    ).toBe(403);
  });

  it('requires the founder to sign the bot line before it is published or shown as signed', async () => {
    const bot = await seededEntry('are_you_a_bot');
    await entry(await ask('deskKnowledgeFactCheck', 'operator', { entryId: bot.id }));
    const approve = (as: string) =>
      ask(
        'deskKnowledgeApprove',
        as,
        { entryId: bot.id },
        { versionId: bot.draft!.versionId, question: bot.draft!.question, words: bot.draft!.words },
      );
    expect((await approve('operator')).status).toBe(403);
    expect((await approve('admin')).status).toBe(403);
    expect((await withBusiness(t.db, seeded.first, approvedKnowledge)).some((e) => e.key === bot.key)).toBe(
      false,
    );
    const before = await (await ask('founderSettings', 'owner')).json();
    expect(JSON.stringify(before)).toContain('the bot line waits for your signature');
    expect((await approve('owner')).status).toBe(200);
    expect((await withBusiness(t.db, seeded.first, approvedKnowledge)).some((e) => e.key === bot.key)).toBe(
      true,
    );
    const after = await (await ask('founderSettings', 'owner')).json();
    expect(JSON.stringify(after)).toContain('the bot line you signed among them');
  });

  it('approves a seeded draft only once its facts are checked, and only by its topic’s signer', async () => {
    const insurance = await seededEntry('insurance');
    const approve = (as: string) =>
      ask(
        'deskKnowledgeApprove',
        as,
        { entryId: insurance.id },
        {
          versionId: insurance.draft!.versionId,
          question: insurance.draft!.question,
          words: insurance.draft!.words,
        },
      );
    expect((await approve('operator')).status).toBe(409);
    const checked = await entry(await ask('deskKnowledgeFactCheck', 'admin', { entryId: insurance.id }));
    expect(checked.factCheck).toBe('checked');
    // Insurance is a reserved topic: an admin may not sign it; Ben may.
    expect(await (await approve('admin')).json()).toEqual({ error: 'not_signer' });
    const approved = await entry(await approve('operator'));
    expect(approved).toMatchObject({ status: 'approved', draft: null });
    expect(approved.approved?.approvedBy).toBeTruthy();
    // Its cover comes from the insurance policy setting, which is not set: the agents do not say it yet.
    expect(approved.tokens).toEqual({ insurance_cover: null });
    expect((await withBusiness(t.db, seeded.first, approvedKnowledge)).map((e) => e.key)).not.toContain(
      'insurance',
    );
  });

  it('lets an admin write and sign an ordinary entry, and keeps an edit as a draft until approved', async () => {
    const made = await entry(
      await ask(
        'deskKnowledgeCreate',
        'admin',
        {},
        { topic: 'coverage', question: 'Do you cover Ruddington?', words: 'Yes, we cover Ruddington.' },
      ),
    );
    expect(made).toMatchObject({ key: 'do_you_cover_ruddington', status: 'draft', factCheck: 'not_needed' });
    await entry(
      await ask(
        'deskKnowledgeApprove',
        'admin',
        { entryId: made.id },
        { versionId: made.draft!.versionId, question: made.draft!.question, words: made.draft!.words },
      ),
    );
    const edited = await entry(
      await ask('deskKnowledgeEdit', 'admin', { entryId: made.id }, { words: 'Yes, Ruddington is fine.' }),
    );
    expect(edited.approved?.words).toBe('Yes, we cover Ruddington.');
    expect(edited.draft?.words).toBe('Yes, Ruddington is fine.');
    const said = (await withBusiness(t.db, seeded.first, approvedKnowledge)).find((e) => e.key === made.key);
    expect(said?.words).toBe('Yes, we cover Ruddington.');
    // Approving words the page no longer shows is refused.
    expect(
      (
        await ask(
          'deskKnowledgeApprove',
          'admin',
          { entryId: made.id },
          { versionId: made.draft!.versionId, question: made.draft!.question, words: made.draft!.words },
        )
      ).status,
    ).toBe(409);
    const retired = await entry(await ask('deskKnowledgeRetire', 'admin', { entryId: made.id }));
    expect(retired.status).toBe('retired');
    expect((await withBusiness(t.db, seeded.first, approvedKnowledge)).map((e) => e.key)).not.toContain(
      made.key,
    );
  });

  it('refuses a body the contract does not recognise and an unknown entry', async () => {
    expect((await ask('deskKnowledgeEdit', 'admin', { entryId: crypto.randomUUID() }, {})).status).toBe(400);
    expect(
      (await ask('deskKnowledgeEdit', 'admin', { entryId: crypto.randomUUID() }, { words: 'x' })).status,
    ).toBe(404);
  });
});
