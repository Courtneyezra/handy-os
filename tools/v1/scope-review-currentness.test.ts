import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createQuotePageRoutes, PAYMENT_SIGNATURE_HEADER } from '@handy-os/api';
import { seedFixtureHandyman, seedQuoteFixture } from '@handy-os/api/testing';
import { workDeskQueue } from '@handy-os/worker';
import { FakeModelClient } from '@handy-os/agents/testing';
import { receiveMessage, setConversationControl, linkConversationJob } from '@handy-os/comms';
import { createFakeProviders } from '@handy-os/comms/testing';
import { createFakePaymentProvider, createFakeDocumentStore, accountBalance } from '@handy-os/money';
import { QUOTE_PAGE_ROUTES, partyActor } from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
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
beforeEach(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await t.close();
});
it.each(['blocked', 'released', 'question'] as const)(
  'processed human scope review remains distinct from resolution: %s',
  async (mode) => {
    const business = seeded.first;
    const now = () => NOW;
    const providers = createFakeProviders();
    const payments = createFakePaymentProvider({ now });
    const refunds = vi.spyOn(payments, 'refundPayment');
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
    const response = await routes(
      new Request(
        `https://api.example.invalid${QUOTE_PAGE_ROUTES.checkout.replace(':token', quoted.token)}`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ day: '2026-10-07', slot: 'am', paymentOption: 'deposit_then_balance' }),
        },
      ),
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
        body:
          mode === 'question'
            ? 'Does the quote include fitting into tiles?'
            : 'The wall is tiled, not plaster',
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
    expect(models).not.toHaveBeenCalled();
    expect(providers.messaging.sent).toHaveLength(0);
    const item = stored.file.held.find((item) => item.reason.startsWith('scope_changed:'));
    if (mode !== 'question') {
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
  },
);
