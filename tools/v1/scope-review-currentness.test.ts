import { randomUUID } from 'node:crypto';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { createQuotePageRoutes, PAYMENT_SIGNATURE_HEADER } from '@handy-os/api';
import { seedFixtureHandyman, seedQuoteFixture } from '@handy-os/api/testing';
import { proposeExtraWork, reportProgress } from '@handy-os/orchestration';
import { workDeskQueue } from '@handy-os/worker';
import { FakeModelClient, routerReading } from '@handy-os/agents/testing';
import { COMMUNICATION_SYSTEM } from '@handy-os/agents';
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
const questionContrasts = [
  {
    words: 'Are there not two blinds, but three?',
    evidence: 'Two and three are competing quantities for the same blinds.',
  },
  {
    words: 'Are there not 2 blinds but there are 3?',
    evidence: 'Digit quantities contradict the current count rather than asking what is included.',
  },
  {
    words: 'Are the blinds not three, but two?',
    evidence: 'Three versus two is an unresolved count correction even in a question.',
  },
  {
    words: 'Is the wall not plaster, but tiled?',
    evidence: 'Plaster and tiled identify competing substrates for the same wall.',
  },
  {
    words: 'Is the wall not plaster but the surface tiled?',
    evidence: 'The repeated surface subject preserves the competing substrate evidence.',
  },
  {
    words: 'Are there two blinds, not one?',
    evidence: 'The reversed contrast still contradicts the count of the scoped blinds.',
  },
  {
    words: 'Are there 3 blinds, not 2?',
    evidence: 'The reversed digit contrast still contradicts the count of the scoped blinds.',
  },
  {
    words: 'Is the wall tiled, not plaster?',
    evidence: 'Reversing the contrast does not remove the competing wall substrates.',
  },
  {
    words: 'Is the wall not smooth, but rough?',
    evidence: 'The named wall carries contradictory surface values, without requiring material names.',
  },
  {
    words: "Not a problem, are the blinds not three, but two? Don't cancel this job.",
    evidence: 'Courtesy and a negated cancellation leave the independent count contrast unresolved.',
  },
];
const unchangedQuestions = [
  {
    words: 'Does the quote include two blinds?',
    evidence: 'An inclusion query names one quantity without contradicting it.',
  },
  { words: 'Is the wall tiled?', evidence: 'A single substrate query supplies no contrary old/new values.' },
  {
    words: 'Does the quote include materials, not a problem?',
    evidence: 'The courtesy fragment supplies neither a contrary quantity nor a substrate.',
  },
  {
    words: 'Does the quote include materials, not a problem but thanks?',
    evidence:
      'Courtesy after an inclusion query cannot borrow that query’s quote reference as correction evidence.',
  },
];
const retainedCorrections = [
  {
    words: 'Actually a pair of blinds needs fitting.',
    evidence: 'A correction marker introduces a substantive fitting assertion about a pair of scoped blinds.',
  },
  {
    words: 'I may have given the wrong measurements.',
    evidence: 'Uncertain measurements can invalidate the quoted work and require owner review.',
  },
  {
    words: 'Actually, a pair of blinds needs fitting.',
    evidence: 'The marker comma does not detach the correction cue from the scoped work assertion.',
  },
  {
    words: 'Instead a pair of blinds needs fitting.',
    evidence: 'A replacement cue introduces a substantive scoped work assertion.',
  },
  {
    words: "Don't cancel this job, actually a pair of blinds needs fitting.",
    evidence: 'Negated cancellation does not erase the separate sourced work correction.',
  },
  {
    words: 'Actually the measurements are wrong.',
    evidence: 'A declarative measurement correction remains material regardless of discourse wording.',
  },
];
const negativeConfirmations = [
  'Actually, the quote needs no changes.',
  'Actually, the measurements are not wrong.',
];
const polarityCases = [
  ...[
    ...negativeConfirmations,
    "Actually, the quote doesn't need changes.",
    "Actually, the measurements aren't wrong.",
    'Actually, the quote needs no further correction.',
    'Actually, the measurements are not incorrect.',
    'Actually, the quote does not require any changes.',
    'No correction is needed to the quote.',
  ].map((words) => ({ mode: 'question', words })),
  ...permutations(negativeConfirmations).flatMap((parts) =>
    separators.map((separator) => ({ mode: 'question', words: parts.join(separator) })),
  ),
  ...negativeConfirmations.flatMap((confirmation) =>
    permutations([confirmation, 'The wall is tiled, not plaster']).flatMap((parts) =>
      separators.map((separator) => ({ mode: 'blocked', words: parts.join(separator) })),
    ),
  ),
  ...['Actually, the quote needs changes.', 'Actually, the measurements are wrong.'].flatMap((words) =>
    ['blocked', 'released'].map((mode) => ({ mode, words })),
  ),
  ...negativeConfirmations.flatMap((followupWords) =>
    ['blocked', 'released'].map((mode) => ({ mode, words: 'The wall is tiled, not plaster', followupWords })),
  ),
];
const cases = [
  {
    mode: 'blocked',
    words: 'Actually, two blinds. One is into tiles.',
    variant: 'human model amendment',
    communicationScope: true,
    advancesScope: false,
  },
  {
    mode: 'question',
    words: 'Please update my phone number for this job.',
    variant: 'contact update',
    automated: true,
    scopeHint: null,
    advancesScope: false,
  },
  {
    mode: 'blocked',
    words: 'Please withdraw all the work',
    variant: 'missing amendment hint',
    automated: true,
    scopeHint: null,
    advancesScope: true,
  },
  {
    mode: 'blocked',
    words: 'Please remove all the work and replace it with tap repair.',
    variant: 'missing amendment hint',
    automated: true,
    scopeHint: undefined,
    advancesScope: true,
  },
  {
    mode: 'blocked',
    words: 'Actually four shelves, not three.',
    variant: 'missing amendment hint',
    automated: true,
    scopeHint: null,
    advancesScope: false,
  },
  ...['blocked', 'released'].map((mode) => ({
    mode,
    words: 'I may have given the wrong measurements.',
    variant: 'lossy amendment excerpt',
    automated: true,
    scopeHint: 'wrong measurements',
    advancesScope: false,
  })),
  ...[
    'Does my quote include materials?',
    'Actually, the quote needs no changes.',
    'Does the quote include four shelves?',
    'Actually four chairs, not three.',
    'Actually three shelves, not three.',
    'Actually four shelves, not two.',
  ].map((words) => ({
    mode: 'question',
    words,
    variant: 'missing amendment hint control',
    automated: true,
    scopeHint: null,
    advancesScope: false,
  })),
  {
    mode: 'released',
    words: 'I may have given the wrong measurements.',
    variant: 'routed mixed',
    automated: true,
    mixed: true,
  },
  {
    mode: 'released',
    words: 'I might have given the wrong measurements.',
    variant: 'human mixed',
    mixed: true,
  },

  ...polarityCases,
  {
    mode: 'blocked',
    words: 'Actually, the wall is tiled.',
    evidence: 'A correction cue introduces a concrete scoped substrate assertion.',
  },
  {
    mode: 'blocked',
    words: 'Actually, there are two blinds.',
    evidence: 'A correction cue introduces a concrete scoped quantity assertion.',
  },

  ...retainedCorrections.map((entry) => ({ ...entry, mode: 'blocked' })),
  ...retainedCorrections.slice(0, 2).map((entry) => ({ ...entry, mode: 'released' })),
  ...[
    'Actually, the measurements are correct.',
    'Actually, the quote is fine.',
    'Actually, thanks for your help.',
    'Actually the quote.',
    'Actually, does the quote include materials?',
    'Actually, are the measurements included in the quote?',
    "Actually don't cancel this job, not a problem.",
    'Instead, what surface did you allow for?',
    'Actually, not a problem, does the quote include materials?',
  ].map((words) => ({
    words,
    mode: 'question',
    evidence: 'Discourse, inclusion or negated cancellation alone provides no substantive work correction.',
  })),
  ...questionContrasts.map((entry) => ({ ...entry, mode: 'blocked' })),
  ...questionContrasts
    .filter(
      (entry) =>
        entry.words === 'Are the blinds not three, but two?' ||
        entry.words === 'Is the wall not plaster, but tiled?',
    )
    .map((entry) => ({
      ...entry,
      mode: 'released',
      evidence: `${entry.evidence} The owner can explicitly confirm unchanged work and release review.`,
    })),
  ...unchangedQuestions.map((entry) => ({ ...entry, mode: 'question' })),
  ...quantityContrasts.flatMap((words) =>
    [words, `${courtesy}, ${words}`, `${words} ${question}`, `${negatedCancellation}, ${words}`].map(
      (words) => ({ mode: 'blocked', words }),
    ),
  ),
  ...[
    'Not a problem, but are there two blinds?',
    "Not a problem, but are there 2 blinds? Don't cancel this job.",
  ].map((words) => ({ mode: 'question', words })),
  ...linkedContrasts.flatMap((words) =>
    [words, `${courtesy}, ${words}`, `${words} ${question}`, `${negatedCancellation}, ${words}`].map(
      (words) => ({ mode: 'blocked', words }),
    ),
  ),
  ...[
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
const explainedCases = cases.map((entry) => ({
  ...entry,
  followupWords: 'followupWords' in entry ? String(entry.followupWords) : undefined,
  evidence:
    'evidence' in entry
      ? entry.evidence
      : entry.mode === 'question'
        ? 'Informational, courtesy or negated cancellation input supplies no contrary work values or withdrawal.'
        : entry.mode === 'released'
          ? 'Material uncertainty requires owner review, followed by an explicit unchanged-work resolution.'
          : 'A work correction, withdrawal or ambiguous job reference requires review before existing work can proceed.',
}));
it.each(explainedCases)('restricted processed scope review: $mode $words $variant', async (entry) => {
  const { mode, words, followupWords } = entry;
  const automated = 'automated' in entry && entry.automated;
  const mixed = 'mixed' in entry && entry.mixed;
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
    if (!automated)
      await setConversationControl(scope, {
        conversationId: business.conversationId,
        control: 'human',
        by: partyActor(business.parties.operator),
      });
  });
  const history = await withBusiness(t.db, business, (scope) => loadQuoteVersion(scope, quoted.versionId));
  const beforeScope = await t.admin('select scope_version from jobs where business_id=$1 and id=$2', [
    business.businessId,
    quoted.jobId,
  ]);
  const checkoutBefore = await t.admin('select * from checkouts where business_id=$1 and job_id=$2', [
    business.businessId,
    quoted.jobId,
  ]);
  let sibling: Awaited<ReturnType<typeof loadQuoteVersion>> | null = null;
  if (mixed) {
    const held = await approveOrEditQuote(t.db, business, {
      versionId: quoted.versionId,
      byPartyId: handyman,
      edit: { lines: [{ lineKey: history!.lines[0]!.lineKey, minutes: history!.lines[0]!.minutes + 120 }] },
    });
    expect(held.status).toBe('held');
    sibling = await withBusiness(t.db, business, (scope) => loadQuoteVersion(scope, held.versionId));
    expect(sibling!.scopeVersion).toBe(history!.scopeVersion);
  }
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
    if (automated) {
      const hint = 'scopeHint' in entry ? entry.scopeHint : words;
      return routerReading({
        intent: 'after_quote',
        proposedStage: 'quoted',
        ...(hint === undefined ? {} : { scopeAmendment: hint === null ? null : { words: hint } }),
      });
    }
    throw new Error('human control must not call models');
  });
  await workDeskQueue(t.db, business, {
    providers,
    now,
    quietMs: 0,
    desk: {
      client: new FakeModelClient({
        router: ({ system }) =>
          system === COMMUNICATION_SYSTEM
            ? routerReading({
                communication: { kind: 'none', confidence: 1 },
                scopeAmendment: 'communicationScope' in entry && entry.communicationScope === true,
              })
            : models(),
      }),
    },
  });
  const stored = (await withBusiness(t.db, business, (scope) =>
    openCaseFileOf(scope, business.parties.customer),
  ))!;
  expect(stored.file.turns.find((turn) => turn.id === correction.turnId)?.handledBy).toBeTruthy();
  expect(stored.file.turns.find((turn) => turn.id === correction.turnId)?.body).toBe(words.trim());
  if (automated) expect(models).toHaveBeenCalledTimes(1);
  else expect(models).not.toHaveBeenCalled();
  expect(providers.messaging.sent).toHaveLength(0);
  if (mixed)
    expect(
      await t.admin('select scope_version from jobs where business_id=$1 and id=$2', [
        business.businessId,
        quoted.jobId,
      ]),
    ).toEqual(beforeScope);
  if ('variant' in entry && entry.variant === 'contact update') {
    expect(checkoutBefore).toHaveLength(1);
    expect(checkoutBefore[0]!.status).toBe('open');
    expect(
      await t.admin('select * from checkouts where business_id=$1 and job_id=$2', [
        business.businessId,
        quoted.jobId,
      ]),
    ).toEqual(checkoutBefore);
  }
  const item = stored.file.held.find((item) => item.reason.startsWith('scope_changed:'));
  if ('advancesScope' in entry) {
    expect(
      await t.admin('select scope_version from jobs where business_id=$1 and id=$2', [
        business.businessId,
        quoted.jobId,
      ]),
    ).toEqual([{ scope_version: Number(beforeScope[0]!.scope_version) + (entry.advancesScope ? 1 : 0) }]);
    if (mode !== 'question') expect(item?.asked).toBe(words);
  }
  if (followupWords) {
    const followup = await receiveMessage(
      t.db,
      business,
      {
        channel: 'whatsapp',
        from: business.customerPhone,
        to: business.businessPhone,
        body: followupWords,
        providerMessageId: randomUUID(),
      },
      { now },
    );
    if (followup.outcome !== 'recorded') throw new Error(followup.outcome);
    await workDeskQueue(t.db, business, {
      providers,
      now,
      quietMs: 0,
      desk: {
        client: new FakeModelClient({
          router: ({ system }) =>
            system === COMMUNICATION_SYSTEM
              ? routerReading({ communication: { kind: 'none', confidence: 1 } })
              : models(),
        }),
      },
    });
    const current = (await withBusiness(t.db, business, (scope) => loadCaseFile(scope, stored.file.id)))!;
    expect(current.file.turns.find((turn) => turn.id === followup.turnId)?.handledBy).toBeTruthy();
    expect(current.file.held.filter((held) => held.reason.startsWith('scope_changed:'))).toEqual([item]);
    expect(models).not.toHaveBeenCalled();
    expect(providers.messaging.sent).toHaveLength(0);
  }
  if (mode !== 'question') {
    expect(item?.approver).toEqual({
      kind: 'human',
      id: automated ? 'ben' : partyActor(business.parties.operator),
    });
    if (/both|other/.test(words)) expect(item?.reason).toContain('clarify which job');
    expect(item?.scopeReview).toEqual({
      jobId: quoted.jobId,
      sourceTurnId: correction.turnId,
      versionIds: sibling ? [quoted.versionId, sibling.id] : [quoted.versionId],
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
  if (sibling)
    expect(await withBusiness(t.db, business, (scope) => loadQuoteVersion(scope, sibling!.id))).toEqual(
      sibling,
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

it.each([
  { words: 'Thanks', fresh: false },
  { words: 'The wall is tiled, not plaster', fresh: false },
  { words: 'Thanks', fresh: true },
  { words: 'The wall is tiled, not plaster', fresh: true },
  { words: 'Please change the date of my visit. The wall is tiled, not plaster', fresh: true, hint: null },
  {
    words: 'Please change the date of my visit. The wall is tiled, not plaster',
    fresh: true,
    hint: undefined,
  },
])(
  'booked direct handoff records coverage and preserves material fences: $words fresh=$fresh',
  async (entry) => {
    const { words, fresh } = entry;
    const combined = words.startsWith('Please change');
    const business = seeded.first;
    const now = () => NOW;
    const providers = createFakeProviders();
    const payments = createFakePaymentProvider({ now });
    const handyman = await seedFixtureHandyman(t.db, business, 'Sam Sample', NOW);
    const quoted = await seedQuoteFixture(t.db, business, { handyman });
    const routes = createQuotePageRoutes({
      db: t.db,
      payments,
      documents: createFakeDocumentStore(),
      paymentWebhookSecretFor: () => 'synthetic-secret',
      publicBaseUrl: 'https://api.example.invalid',
      webBaseUrl: 'https://web.example.invalid',
      now,
    });
    const checkout = await routes(
      new Request(
        `https://api.example.invalid${QUOTE_PAGE_ROUTES.checkout.replace(':token', quoted.token)}`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ day: '2026-10-07', slot: 'am', paymentOption: 'deposit_then_balance' }),
        },
      ),
    );
    expect(checkout.status).toBe(200);
    const reference = ((await checkout.json()) as { payUrl: string }).payUrl.split('/').at(-1)!;
    payments.settlePayment(reference, NOW);
    const signed = payments.webhookFor(reference, 'synthetic-secret', NOW);
    const paid = await routes(
      new Request(`https://api.example.invalid/webhooks/payments/${business.businessId}`, {
        method: 'POST',
        body: signed.rawBody,
        headers: { [PAYMENT_SIGNATURE_HEADER]: signed.signature },
      }),
    );
    expect(await paid.json()).toEqual({ ok: true, outcome: 'booked' });
    const stored = await withBusiness(t.db, business, async (scope) => {
      const base = (await loadCaseFile(scope, business.caseFileId))!;
      const file = structuredClone(base.file);
      file.id = randomUUID();
      // Booked cases remain routable; a completed desk file exercises fresh-case intake.
      file.stage = fresh ? 'done' : 'booked';
      file.job.quoteRef = quoted.quoteId;
      for (const turn of file.turns) turn.handledBy = 'synthetic-history';
      await linkConversationJob(scope, {
        conversationId: business.conversationId,
        jobId: quoted.jobId,
        by: partyActor(business.parties.operator),
      });
      return createCaseFile(scope, {
        file,
        conversationId: business.conversationId,
        jobId: quoted.jobId,
        partyId: business.parties.customer,
        by: partyActor(business.parties.operator),
      });
    });
    let target = stored;
    if (fresh) {
      const dateRequest = await receiveMessage(
        t.db,
        business,
        {
          channel: 'whatsapp',
          from: business.customerPhone,
          to: business.businessPhone,
          body: 'Please change the date of my visit.',
          providerMessageId: randomUUID(),
        },
        { now },
      );
      if (dateRequest.outcome !== 'recorded') throw new Error(dateRequest.outcome);
      await workDeskQueue(t.db, business, {
        providers,
        now,
        quietMs: 0,
        desk: { client: new FakeModelClient({ router: () => routerReading() }) },
      });
      target = (await withBusiness(t.db, business, (scope) =>
        openCaseFileOf(scope, business.parties.customer),
      ))!;
      expect(target.file.id).not.toBe(stored.file.id);
      expect(target.jobId).toBe(quoted.jobId);
      expect(target.file.job.quoteRef).toBeNull();
      expect(target.file.turns.find((turn) => turn.id === dateRequest.turnId)?.handledBy).toBeTruthy();
    }
    const history = await withBusiness(t.db, business, (scope) => loadQuoteVersion(scope, quoted.versionId));
    const arrive = async () => {
      for (const step of ['on_my_way', 'arrived'] as const)
        await reportProgress(
          t.db,
          business,
          { jobId: quoted.jobId, byPartyId: handyman, step },
          { providers, now },
        );
    };
    if (!combined) await arrive();
    const inbound = await receiveMessage(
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
    if (inbound.outcome !== 'recorded') throw new Error(inbound.outcome);
    const models = vi.fn(() => {
      if (!combined) throw new Error('handoff must not call a model');
      return routerReading({
        intent: 'changing_booked_date',
        exception: 'date_change',
        asks: [{ intent: 'changing_booked_date', words: 'Please change the date of my visit.' }],
        ...('hint' in entry && entry.hint === null ? { scopeAmendment: null } : {}),
      });
    });
    const result = await workDeskQueue(t.db, business, {
      providers,
      now,
      quietMs: 0,
      publicBaseUrl: 'https://web.example.invalid',
      desk: {
        client: new FakeModelClient({
          router: ({ system }) =>
            system === COMMUNICATION_SYSTEM
              ? routerReading({ communication: { kind: 'none', confidence: 1 } })
              : models(),
        }),
      },
    });
    expect(
      result.turns.find(
        (entry) => 'turnIds' in entry.outcome && entry.outcome.turnIds.includes(inbound.turnId),
      )?.outcome,
    ).toMatchObject(
      combined
        ? { outcome: 'handled', result: { decision: 'send' } }
        : {
            outcome: 'routed',
            caseFileId: target.file.id,
            contractorPartyId: handyman,
          },
    );
    const after = (await withBusiness(t.db, business, (scope) => loadCaseFile(scope, target.file.id)))!;
    expect(after.jobId).toBe(quoted.jobId);
    expect(after.file.turns.find((turn) => turn.id === inbound.turnId)).toMatchObject({
      body: words,
      handledBy: combined ? expect.any(String) : `routed:${handyman}`,
    });
    if (combined) {
      expect(after.file.job.quoteRef).toBeNull();
      expect(after.file.scopeReviewTurnId).toBe(inbound.turnId);
      const review = (await withBusiness(t.db, business, (scope) => listOpenExceptions(scope))).find(
        (row) =>
          row.kind === 'held' &&
          row.context.recovery?.itemId ===
            after.file.held.find((item) => item.scopeReview?.sourceTurnId === inbound.turnId)?.id,
      );
      expect(review).toMatchObject({ jobId: quoted.jobId });
      expect(
        after.file.held.find((item) => item.scopeReview?.sourceTurnId === inbound.turnId)?.approver,
      ).toEqual({ kind: 'human', id: 'ben' });
      await arrive();
    }
    const view = await routes(
      new Request(`https://api.example.invalid${QUOTE_PAGE_ROUTES.view.replace(':token', quoted.token)}`),
    );
    expect(view.status).toBe(200);
    const page = (await view.json()) as { quote: unknown };
    const current = await withBusiness(t.db, business, (scope) => loadQuoteForJob(scope, quoted.jobId));
    const extra = () =>
      proposeExtraWork(
        t.db,
        business,
        {
          jobId: quoted.jobId,
          byPartyId: handyman,
          line: { title: 'Fit another shelf', category: 'general_fixing', minutes: 20 },
        },
        { providers, now, quoteLinkUrl: (token) => `https://web.example.invalid/quote/${token}` },
      );
    if (words === 'Thanks') {
      expect(page.quote).not.toBeNull();
      expect(current?.current).toEqual(history);
      expect(after.file.held.filter((item) => item.reason.startsWith('scope_changed:'))).toEqual([]);
      expect((await extra()).status).toBe('proposed');
    } else {
      expect(page.quote).not.toBeNull();
      expect(current?.current).toBeNull();
      expect(after.file.held.find((item) => item.scopeReview?.sourceTurnId === inbound.turnId)).toMatchObject(
        { asked: words, scopeReview: { jobId: quoted.jobId, versionIds: [quoted.versionId] } },
      );
      await expect(extra()).rejects.toThrow('quote_not_approved');
    }
    expect(await withBusiness(t.db, business, (scope) => loadQuoteVersion(scope, quoted.versionId))).toEqual(
      history,
    );
    if (combined) expect(models).toHaveBeenCalledTimes(1);
    else expect(models).not.toHaveBeenCalled();
  },
);
