import { randomUUID } from 'node:crypto';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { createQuotePageRoutes, PAYMENT_SIGNATURE_HEADER } from '@handy-os/api';
import { seedFixtureHandyman, seedQuoteFixture } from '@handy-os/api/testing';
import { workDeskQueue } from '@handy-os/worker';
import { FakeModelClient } from '@handy-os/agents/testing';
import { receiveMessage, setConversationControl, linkConversationJob } from '@handy-os/comms';
import { createFakeProviders } from '@handy-os/comms/testing';
import { createFakePaymentProvider, createFakeDocumentStore, accountBalance } from '@handy-os/money';
import { QUOTE_PAGE_ROUTES, partyActor } from '@handy-os/contracts';
import { schema, withBusiness } from '@handy-os/db';
import {
  MIGRATIONS_FOLDER,
  seedTestBusinesses,
  type TestDatabase,
  type SeededBusinesses,
} from '@handy-os/db/testing';
import {
  createCaseFile,
  saveCaseFile,
  holdItem,
  loadCaseFile,
  openCaseFileOf,
  listOpenExceptions,
  resolveCommunicationRecovery,
} from '@handy-os/desk';
import {
  loadQuoteForJob,
  loadQuoteVersion,
  approveOrEditQuote,
  reissueQuote,
  decideHeldQuote,
  deliverApprovedQuote,
} from '@handy-os/quoting';

let t: TestDatabase;
let seeded: SeededBusinesses;
const NOW = new Date('2026-10-06T10:00:00Z');
let baseline: Blob;
beforeAll(async () => {
  const client = new PGlite();
  const db = drizzle(client, { schema });
  await migrate(db, { migrationsFolder: MIGRATIONS_FOLDER });
  seeded = await seedTestBusinesses(db);
  baseline = await client.dumpDataDir();
  await client.close();
});
beforeEach(async () => {
  const client = new PGlite({ loadDataDir: baseline });
  const db = drizzle(client, { schema });
  t = {
    db,
    admin: async <T extends Record<string, unknown>>(query: string, params: unknown[] = []) =>
      (await client.query<T>(query, params)).rows,
    migrate: () => migrate(db, { migrationsFolder: MIGRATIONS_FOLDER }),
    close: () => client.close(),
  };
});
afterEach(async () => {
  vi.restoreAllMocks();
  await t.close();
});
const courtesy = 'Not a problem';
const question = 'does the quote include materials?';
const negatedCancellation = "Don't cancel this job";
const separators = [', ', '. ', '; ', '\n', ' and ', ' but '];
function permutations(parts: string[]): string[][] {
  if (!parts.length) return [[]];
  return parts.flatMap((part, index) =>
    permutations(parts.filter((_, other) => other !== index)).map((rest) => [part, ...rest]),
  );
}
const negativeCompositions = [
  [courtesy],
  [question],
  [negatedCancellation],
  ...permutations([courtesy, question]),
  ...permutations([courtesy, negatedCancellation]),
  ...permutations([question, negatedCancellation]),
  ...permutations([courtesy, question, negatedCancellation]),
];
const compositionCases = [
  ...negativeCompositions.flatMap((parts) =>
    [parts, parts.map((part) => part.replace(/\?$/, ''))].flatMap((form) =>
      separators.map((separator) => ({ mode: 'question', words: form.join(separator) })),
    ),
  ),
  ...['Cancel everything', 'The wall is tiled, not plaster'].flatMap((positive) =>
    [
      [positive, courtesy],
      [positive, negatedCancellation],
      [positive, courtesy, negatedCancellation],
    ]
      .flatMap(permutations)
      .flatMap((parts) => separators.map((separator) => ({ mode: 'blocked', words: parts.join(separator) }))),
  ),
].filter((entry, index, all) => all.findIndex((other) => other.words === entry.words) === index);
const linkedContrasts = [
  'The wall is not plaster, but tiled.',
  'The wall is not plaster but the surface is tiled',
  'The wall is not tiled, but plaster.',
  'The wall is not tiled but the surface is plaster.',
  'The wall is not tiles, but plaster.',
  'The wall is not plaster,but tiled.',
  'The wall is not plaster , but the surface is tiled.',
];
const quantityContrasts = [
  'There are not two blinds, but three.',
  'There are not two blinds but there are three.',
  'There are not three blinds, but two.',
  'There are not three blinds but there are two.',
  'There are not 2 blinds, but 3.',
  'There are not 2 blinds but there are 3.',
  'There are not 3 blinds, but 2.',
  'There are not 3 blinds but there are 2.',
  'There are not two blinds, but 3.',
  'There are not 2 blinds but there are three.',
  'There are not three blinds, but 2.',
  'There are not 3 blinds but there are two.',
  'The blinds are not two, but three.',
  'The blinds are not 3 but the blinds are 2.',
  'There are not two blinds but three blinds.',
  'There are not 3 blinds,but there are 2 blinds.',
];
const cases = [
  ...quantityContrasts.flatMap((words) =>
    [words, `${courtesy}, ${words}`, `${words} ${question}`, `${negatedCancellation}, ${words}`].map(
      (words) => ({ mode: 'blocked', words }),
    ),
  ),
  ...[
    'Are there not two blinds, but three?',
    'Are there not 2 blinds but there are 3?',
    'Are the blinds not three, but two?',
    'Not a problem, but are there two blinds?',
    "Not a problem, but are there 2 blinds? Don't cancel this job.",
  ].map((words) => ({ mode: 'question', words })),
  ...linkedContrasts.flatMap((words) =>
    [words, `${courtesy}, ${words}`, `${words} ${question}`, `${negatedCancellation}, ${words}`].map(
      (words) => ({ mode: 'blocked', words }),
    ),
  ),
  ...[
    'Is the wall not plaster, but tiled?',
    'Is the wall not plaster but the surface tiled?',
    'Not a problem, but does the quote include materials?',
    "Not a problem, but does the quote include materials? Don't cancel this job.",
  ].map((words) => ({ mode: 'question', words })),
  ...compositionCases,
  { mode: 'blocked', words: 'The wall is tiled, not plaster' },
  { mode: 'released', words: 'The wall is tiled, not plaster' },
  { mode: 'question', words: 'Does the quote include fitting into tiles?' },
  ...[
    "Don't cancel this job, the wall is tiled, not plaster.",
    "Don't cancel this job; there are two blinds, not one.",
    "The wall is tiled, not plaster. Don't cancel this job.",
    "Don't cancel this job and the wall is tiled, not plaster.",
    "There are two blinds, not one, don't cancel this job.",
    'Cancel everything!',
    'Please cancel this job.',
    'Withdraw all the work.',
    'I no longer want any of it.',
    "I don't want this job anymore.",
    'Actually there are two blinds, not one?',
    'I may have given the wrong number of blinds.',
    'Plaster was wrong.',
    'The wall is not plaster but tiled.',
    "Don't cancel this job, not plaster but tiled.",
    'Cancel both jobs.',
    'Cancel the other job.',
    'Stop messaging me. Cancel everything!',
  ].map((words) => ({ mode: 'blocked', words })),
  ...[
    "Don't cancel this job, not a problem, thanks.",
    "Don't cancel this job; does the quote include materials?",
    "Not a problem, thanks. Don't cancel this job.",
    "Not a problem, thanks, don't cancel this job.",
    "Don't cancel this job and does the quote include materials?",
    "Does the quote include materials? Don't cancel this job.",
    'Not a problem, thanks.',
    'Do not cancel this job.',
    "Don't cancel everything!",
    'I still want this job.',
    'I no longer want phone calls.',
    'Actually, does the quote include materials?',
    'Actually, what time is the visit?',
    'Is this the wrong phone number?',
    'Do not cancel either job.',
    "Actually don't cancel this job, not a problem.",
    "  Don't cancel this job, not a problem.",
  ].map((words) => ({ mode: 'question', words })),
];
it.each(cases)('restricted processed scope review: $mode $words', async ({ mode, words }) => {
  const business = seeded.first;
  const now = () => NOW;
  const providers = createFakeProviders();
  const payments = createFakePaymentProvider({ now });
  const refunds = vi.spyOn(payments, 'refundPayment');
  const handyman = await seedFixtureHandyman(t.db, business, 'Sam Sample', NOW);
  const quoted = await seedQuoteFixture(t.db, business, { handyman });
  const unrelatedQuote = await seedQuoteFixture(t.db, business, { handyman });
  const unrelatedBefore = await t.admin('select * from jobs where id=$1', [unrelatedQuote.jobId]);
  const unrelatedHistory = await withBusiness(t.db, business, (scope) =>
    loadQuoteVersion(scope, unrelatedQuote.versionId),
  );
  const routes = createQuotePageRoutes({
    db: t.db,
    payments,
    documents: createFakeDocumentStore(),
    paymentWebhookSecretFor: () => 'synthetic-secret',
    publicBaseUrl: 'https://api.example.invalid',
    webBaseUrl: 'https://web.example.invalid',
    now,
  });
  const response = await routes(
    new Request(`https://api.example.invalid${QUOTE_PAGE_ROUTES.checkout.replace(':token', quoted.token)}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ day: '2026-10-07', slot: 'am', paymentOption: 'deposit_then_balance' }),
    }),
  );
  expect(response.status).toBe(200);
  const checkout = (await response.json()) as { payUrl: string };
  const reference = checkout.payUrl.split('/').at(-1)!;
  await withBusiness(t.db, business, async (scope) => {
    const base = (await loadCaseFile(scope, business.caseFileId))!;
    const file = structuredClone(base.file);
    file.id = randomUUID();
    file.stage = 'quoted';
    file.job.quoteRef = quoted.quoteId;
    for (const turn of file.turns) turn.handledBy = 'synthetic-history';
    await linkConversationJob(scope, {
      conversationId: business.conversationId,
      jobId: quoted.jobId,
      by: partyActor(business.parties.operator),
    });
    await createCaseFile(scope, {
      file,
      conversationId: business.conversationId,
      jobId: quoted.jobId,
      partyId: business.parties.customer,
      by: partyActor(business.parties.operator),
    });
    await setConversationControl(scope, {
      conversationId: business.conversationId,
      control: 'human',
      by: partyActor(business.parties.operator),
    });
  });
  const history = await withBusiness(t.db, business, (scope) => loadQuoteVersion(scope, quoted.versionId));
  const correction = await receiveMessage(
    t.db,
    business,
    {
      channel: 'whatsapp',
      from: business.customerPhone,
      to: business.businessPhone,
      body: words,
      providerMessageId: randomUUID(),
    },
    { now },
  );
  if (correction.outcome !== 'recorded') throw new Error(correction.outcome);
  const models = vi.fn(() => {
    throw new Error('human control must not call models');
  });
  await workDeskQueue(t.db, business, {
    providers,
    now,
    quietMs: 0,
    desk: { client: new FakeModelClient({ router: models }) },
  });
  const stored = (await withBusiness(t.db, business, (scope) =>
    openCaseFileOf(scope, business.parties.customer),
  ))!;
  expect(stored.file.turns.find((turn) => turn.id === correction.turnId)?.handledBy).toBeTruthy();
  expect(stored.file.turns.find((turn) => turn.id === correction.turnId)?.body).toBe(words.trim());
  expect(models).not.toHaveBeenCalled();
  expect(providers.messaging.sent).toHaveLength(0);
  const item = stored.file.held.find((item) => item.reason.startsWith('scope_changed:'));
  if (mode !== 'question') {
    expect(item?.approver).toEqual({ kind: 'human', id: partyActor(business.parties.operator) });
    if (/both|other/.test(words)) expect(item?.reason).toContain('clarify which job');
    expect(item?.scopeReview).toEqual({
      jobId: quoted.jobId,
      sourceTurnId: correction.turnId,
      versionIds: [quoted.versionId],
    });
    expect(
      (await withBusiness(t.db, business, (scope) => loadQuoteForJob(scope, quoted.jobId)))!.current,
    ).toBeNull();
    await expect(
      approveOrEditQuote(t.db, business, {
        versionId: quoted.versionId,
        byPartyId: business.parties.operator,
      }),
    ).rejects.toThrow(/current scope/);
    await expect(
      reissueQuote(t.db, business, {
        versionId: quoted.versionId,
        by: partyActor(business.parties.operator),
      }),
    ).rejects.toThrow(/current scope/);
    await expect(
      decideHeldQuote(t.db, business, {
        versionId: quoted.versionId,
        byPartyId: business.parties.operator,
        decision: 'approve',
      }),
    ).rejects.toThrow(/current scope/);
    expect(
      await deliverApprovedQuote(t.db, business, {
        providers,
        now: NOW,
        jobId: quoted.jobId,
        quoteId: quoted.quoteId,
        versionId: quoted.versionId,
        publicSiteOrigin: 'https://web.example.invalid',
      }),
    ).toBe(false);
    await withBusiness(t.db, business, async (scope) => {
      const live = (await loadCaseFile(scope, stored.file.id))!;
      const unrelated = holdItem(
        live.file,
        {
          asked: 'What colour is the cupboard?',
          reason: 'unrelated_information',
          missing: { kind: 'row', name: 'colour' },
          approver: item!.approver,
          turnId: correction.turnId,
        },
        { now },
      );
      if (!unrelated.ok) throw new Error(unrelated.reason);
      await saveCaseFile(scope, live, { by: partyActor(business.parties.operator), now: NOW });
      const row = (await listOpenExceptions(scope)).find(
        (row) => row.kind === 'held' && row.context.recovery?.itemId === unrelated.value.id,
      )!;
      if (row.kind !== 'held') throw new Error('missing unrelated review');
      await resolveCommunicationRecovery(scope, {
        row,
        by: partyActor(business.parties.operator),
        note: 'Unrelated colour question answered.',
        at: NOW,
      });
    });
    expect(
      (await withBusiness(t.db, business, (scope) => loadQuoteForJob(scope, quoted.jobId)))!.current,
    ).toBeNull();
    if (mode === 'released')
      await withBusiness(t.db, business, async (scope) => {
        const row = (await listOpenExceptions(scope)).find(
          (row) => row.kind === 'held' && row.context.recovery?.itemId === item!.id,
        )!;
        if (row.kind !== 'held') throw new Error('missing scope review');
        expect(
          await resolveCommunicationRecovery(scope, {
            row,
            by: partyActor(business.parties.operator),
            note: 'Reviewed source with the customer: the existing work remains correct; no change is required.',
            at: NOW,
          }),
        ).toBe(true);
      });
  } else expect(item).toBeUndefined();
  expect(await withBusiness(t.db, business, (scope) => loadQuoteVersion(scope, quoted.versionId))).toEqual(
    history,
  );
  if (mode !== 'blocked')
    expect(
      (await withBusiness(t.db, business, (scope) => loadQuoteForJob(scope, quoted.jobId)))!.current,
    ).toEqual(history);
  payments.settlePayment(reference, NOW);
  const signed = payments.webhookFor(reference, 'synthetic-secret', NOW);
  const pay = () =>
    routes(
      new Request(`https://api.example.invalid/webhooks/payments/${business.businessId}`, {
        method: 'POST',
        body: signed.rawBody,
        headers: { [PAYMENT_SIGNATURE_HEADER]: signed.signature },
      }),
    );
  expect(await (await pay()).json()).toEqual({
    ok: true,
    outcome: mode === 'blocked' ? 'unallocated' : 'booked',
  });
  expect(await (await pay()).json()).toEqual({ ok: true, outcome: 'already_settled' });
  expect(
    await withBusiness(t.db, business, (scope) =>
      accountBalance(scope, 'unallocated_receipts', { jobId: quoted.jobId }),
    ),
  ).toBe(mode === 'blocked' ? 6900 : 0);
  expect((await t.admin('select status from bookings where job_id=$1', [quoted.jobId]))[0]).toEqual({
    status: mode === 'blocked' ? 'held' : 'confirmed',
  });
  expect(refunds).not.toHaveBeenCalled();
  expect(await t.admin('select * from jobs where id=$1', [unrelatedQuote.jobId])).toEqual(unrelatedBefore);
  expect(
    await withBusiness(t.db, business, (scope) => loadQuoteVersion(scope, unrelatedQuote.versionId)),
  ).toEqual(unrelatedHistory);
  expect(
    (await withBusiness(t.db, business, (scope) => loadCaseFile(scope, stored.file.id)))!.file.held.filter(
      (held) => held.reason.startsWith('scope_changed:'),
    ),
  ).toHaveLength(mode === 'blocked' ? 1 : 0);
});
