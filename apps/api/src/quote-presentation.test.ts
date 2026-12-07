/**
 * How the customer's quote page is told to set a quote out (`quote.presentation`) and what the
 * business says for each kind of proof (`proof`). The presentation is the directives kept for the
 * quote version when it was drafted, as the worker keeps them (`recordPresentation`, then
 * `saveQuotePresentation`): never chosen again from what the case has learned since, kept by a
 * version an edit made from it, and standard where none were kept. Nothing of the picture behind
 * them reaches the page. The proof is the business's settings and nothing else. Driven through the
 * real quote routes; an embedded Postgres and fakes, no keys.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createFakeProviders } from '@handy-os/comms/testing';
import {
  PICTURE_VALUES,
  QUOTE_PAGE_ROUTES,
  QuotePageView,
  standardQuotePresentation,
  systemActor,
  type PictureStatement,
} from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import {
  caseFileOfJob,
  createCaseFile,
  recordCustomerPicture,
  recordPresentation,
  saveCaseFile,
  saveQuotePresentation,
  setStaffPicture,
  type CaseFile,
} from '@handy-os/desk';
import { openConversation } from '@handy-os/desk/testing';
import { createFakeDocumentStore, createFakePaymentProvider, setMoneySetting } from '@handy-os/money';
import { approveOrEditQuote } from '@handy-os/quoting';
import { seedFixtureHandyman, seedQuoteFixture, type QuoteFixture } from './quote-fixtures';
import { createQuotePageRoutes } from './quote-page';

const API = 'https://api.handy.example.invalid';
/** Tuesday 6 October 2026, 11:00 in the UK. */
const NOW = new Date('2026-10-06T10:00:00Z');
const TEST = systemActor('test');
const deps = { now: () => NOW };

let t: TestDatabase;
let business: SeededBusiness;
let handyman: string;
let routes: (request: Request) => Promise<Response>;

beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
  handyman = await seedFixtureHandyman(t.db, business, 'Sam Sample', NOW);
  routes = createQuotePageRoutes({
    db: t.db,
    payments: createFakePaymentProvider({ now: () => NOW }),
    documents: createFakeDocumentStore(),
    notices: { providers: createFakeProviders(), now: () => NOW },
    paymentWebhookSecretFor: () => 'quote_presentation_test_only_secret',
    publicBaseUrl: API,
    webBaseUrl: 'https://app.handy.example.invalid',
    now: () => NOW,
  });
}, 120_000);
afterAll(() => t.close());

/** The page as the API sends it, before any default is read in, and as the contract reads it. */
async function served(token: string): Promise<{ body: string; view: QuotePageView }> {
  const response = await routes(new Request(`${API}${QUOTE_PAGE_ROUTES.view.replace(':token', token)}`));
  expect(response.status).toBe(200);
  const body = await response.text();
  return { body, view: QuotePageView.parse(JSON.parse(body)) };
}
const page = async (token: string) => (await served(token)).view;

const quoted = (options: { heldForBen?: boolean } = {}) =>
  seedQuoteFixture(t.db, business, {
    ...options,
    handyman,
    choice: { explanation: 'A tap, three shelves and a sticking door, in one visit.', now: NOW },
  });

/** What the customer wrote, invented: words that must never reach the page. */
const WORDS = 'It is my rental flat. Keep it short please. I will need an invoice. The company will pay.';
const SAID: [PictureStatement['dimension'], string, string][] = [
  ['property', 'landlord', 'my rental flat'],
  ['detail', 'concise', 'Keep it short please'],
  ['concerns', 'invoice_records', 'I will need an invoice'],
  ['payer', 'distinct', 'The company will pay'],
];

/** The job's conversation, with what the customer said read into its picture. */
async function caseWithPicture(fixture: QuoteFixture): Promise<CaseFile> {
  const { file, turn } = openConversation(
    { personId: business.parties.customer, text: WORDS, at: NOW.toISOString() },
    { newId: (prefix) => (prefix === 'case' ? randomUUID() : `${prefix}_${randomUUID()}`) },
  );
  const refused = recordCustomerPicture(
    file,
    SAID.map(([dimension, value, quote]) => ({
      turnId: turn.id,
      dimension,
      value,
      quote,
      basis: 'said' as const,
      polarity: 'asserted' as const,
      speaker: 'customer' as const,
      message: 1,
    })),
    deps,
  );
  expect(refused).toEqual([]);
  await withBusiness(t.db, business, (scope) =>
    createCaseFile(scope, {
      file,
      conversationId: business.conversationId,
      partyId: business.parties.customer,
      jobId: fixture.jobId,
      by: TEST,
    }),
  );
  return file;
}

/** Keep the directives for a quote version, as the quote agent's lane does when it stores a draft. */
async function keepDirectives(fixture: QuoteFixture, versionId: string, key = 'first') {
  return withBusiness(t.db, business, async (scope) => {
    const held = (await caseFileOfJob(scope, fixture.jobId))!;
    const receiptKey = `quote:${fixture.jobId}:${key}`;
    const directives = recordPresentation(
      held.file,
      { purpose: 'quote', sourceTurnId: held.file.turns.at(-1)?.id ?? null, key: receiptKey },
      deps,
    );
    const receipt = held.file.context!.presentations!.find((r) => r.id === `presentation:${receiptKey}`)!;
    receipt.quoteVersionId = versionId;
    await saveQuotePresentation(scope, held, held.file, receipt, systemActor('quote-agent'));
    return directives;
  });
}

const KEPT = {
  leadWith: 'scope_certainty',
  detail: 'concise',
  tone: 'plain',
  showProof: ['invoice_records'],
  concernAnswers: ['invoice_records'],
  payerNote: 'confirm_payer',
  // HAO-391: the guarantee as set out for a landlord.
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
  extrasOrder: ['tenant_liaison', 'alarm_check', 'photo_report', 'key_collection', 'arrival_window'],
  extrasAfterPayment: ['tenant_liaison', 'alarm_check', 'photo_report', 'key_collection'],
};

describe("the quote page's presentation", () => {
  it('is standard for a quote with no conversation, and for one whose version kept no directives', async () => {
    const bare = await quoted();
    const first = await served(bare.token);
    expect(first.view.quote!.presentation).toEqual(standardQuotePresentation());
    // The API says so itself: the standard values are not only the contract's default.
    expect(JSON.parse(first.body).quote.presentation).toEqual(standardQuotePresentation());

    // A quote drafted before directives were kept: its case has a picture, and the page still does
    // not choose from it.
    const older = await quoted();
    await caseWithPicture(older);
    expect((await page(older.token)).quote!.presentation).toEqual(standardQuotePresentation());
  }, 120_000);

  it('serves the directives kept for the version, whatever the case has learned since and on a retry', async () => {
    const fixture = await quoted();
    await caseWithPicture(fixture);
    const directives = await keepDirectives(fixture, fixture.versionId);
    expect(directives.evidenceIds.length).toBeGreaterThan(0);
    const before = await page(fixture.token);
    expect(before.quote!.versionId).toBe(fixture.versionId);
    expect(before.quote!.presentation).toEqual(KEPT);

    // The picture moves on: more detail wanted, a new concern, the payer and approver both someone else.
    await withBusiness(t.db, business, async (scope) => {
      const held = (await caseFileOfJob(scope, fixture.jobId))!;
      setStaffPicture(held.file, { dimension: 'detail', value: 'detailed', basis: 'staff_set' }, deps);
      setStaffPicture(held.file, { dimension: 'concerns', value: 'vetting', basis: 'staff_set' }, deps);
      setStaffPicture(held.file, { dimension: 'decisionMaker', value: 'distinct', basis: 'staff_set' }, deps);
      await saveCaseFile(scope, held, { by: TEST, now: NOW });
    });
    expect((await page(fixture.token)).quote!.presentation).toEqual(KEPT);

    // The draft is retried under the same attempt: the receipt it kept first is the one that stands.
    const retried = await keepDirectives(fixture, fixture.versionId);
    expect(retried).toEqual(directives);
    expect((await page(fixture.token)).quote!.presentation).toEqual(KEPT);

    // Even a retry that brings directives chosen from the newer picture does not replace them.
    await withBusiness(t.db, business, async (scope) => {
      const held = (await caseFileOfJob(scope, fixture.jobId))!;
      const receipt = structuredClone(
        held.file.context!.presentations!.find((r) => r.quoteVersionId === fixture.versionId)!,
      );
      receipt.directives = {
        ...receipt.directives,
        detail: 'detailed',
        tone: 'reassuring',
        showProof: ['vetting'],
      };
      await saveQuotePresentation(scope, held, held.file, receipt, systemActor('quote-agent'));
    });
    const after = await page(fixture.token);
    expect(after.quote!.presentation).toEqual(KEPT);
    // Presentation is not a price input: every figure is what it was.
    expect(after.quote!.totalPence).toBe(before.quote!.totalPence);
    expect(after.quote!.lines).toEqual(before.quote!.lines);
  }, 120_000);

  it("keeps the draft's directives on the version Ben's edit made from it", async () => {
    const fixture = await quoted({ heldForBen: true });
    await caseWithPicture(fixture);
    await keepDirectives(fixture, fixture.versionId);
    const edited = await approveOrEditQuote(
      t.db,
      business,
      {
        versionId: fixture.versionId,
        byPartyId: business.parties.operator,
        edit: { lines: [{ lineKey: 'line_2', minutes: 75 }] },
      },
      NOW,
    );
    expect(edited.status).toBe('approved');
    expect(edited.versionId).not.toBe(fixture.versionId);
    const view = await page(fixture.token);
    expect(view.quote!.versionId).toBe(edited.versionId);
    expect(view.quote!.presentation).toEqual(KEPT);
  }, 120_000);

  it('carries nothing of the picture: no evidence, fact, quoted words, source or label', async () => {
    const fixture = await quoted();
    const file = await caseWithPicture(fixture);
    const directives = await keepDirectives(fixture, fixture.versionId);
    const { body } = await served(fixture.token);
    const sent = JSON.parse(body) as { quote: { presentation: Record<string, unknown> } };
    expect(Object.keys(sent.quote.presentation).sort()).toEqual(Object.keys(KEPT).sort());

    const stored = await withBusiness(t.db, business, (scope) => caseFileOfJob(scope, fixture.jobId));
    const picture = stored!.file.context!.picture!;
    expect(picture.evidence.length).toBeGreaterThan(0);
    const secret = [
      ...directives.evidenceIds,
      ...picture.evidence.map((e) => e.id),
      ...picture.facts.map((f) => f.id),
      ...SAID.map(([, , quote]) => quote),
      ...file.turns.map((turn) => turn.id),
      file.id,
      // The picture's own values that say who the customer is or what they are worth to us.
      ...PICTURE_VALUES.property,
      ...PICTURE_VALUES.priceSensitivity,
      ...PICTURE_VALUES.commercialFacts,
      // The receipt's fields the page is not given.
      'evidenceIds',
      'pictureVersion',
      'sourceTurnId',
    ];
    for (const word of secret) expect(body, word).not.toContain(word);
  }, 120_000);
});

describe("the quote page's proof", () => {
  it('says only what the business has set, for every customer alike', async () => {
    const tailored = await quoted();
    await caseWithPicture(tailored);
    await keepDirectives(tailored, tailored.versionId);
    const plain = await quoted();
    expect((await page(tailored.token)).proof).toBeUndefined();
    expect(JSON.parse((await served(tailored.token)).body)).not.toHaveProperty('proof');

    await withBusiness(t.db, business, (scope) =>
      setMoneySetting(
        scope,
        'proof.invoice_records',
        'You get a VAT invoice by email when the work is finished, and we keep it on record.',
        TEST,
      ),
    );
    // Only the one that is set, though this customer asked for nothing else and that one for nothing.
    for (const fixture of [tailored, plain])
      expect((await page(fixture.token)).proof).toEqual({
        invoice_records:
          'You get a VAT invoice by email when the work is finished, and we keep it on record.',
      });

    await withBusiness(t.db, business, async (scope) => {
      await setMoneySetting(
        scope,
        'proof.proof_of_work',
        'We photograph the finished work on every job.',
        TEST,
      );
      await setMoneySetting(scope, 'invoice.dbs', 'Identity checked', TEST);
    });
    const shown = await page(plain.token);
    expect(shown.proof).toEqual({
      invoice_records: 'You get a VAT invoice by email when the work is finished, and we keep it on record.',
      proof_of_work: 'We photograph the finished work on every job.',
      vetting: 'Identity checked',
    });
    // The vetting words are the trust line's own claim, not a second one.
    expect(shown.trust?.identity).toBe(shown.proof?.vetting);
    // Which of them this customer asked about is the presentation's to say, not the proof's.
    expect((await page(tailored.token)).quote!.presentation.showProof).toEqual(['invoice_records']);
    expect(shown.quote!.presentation.showProof).toEqual([]);
  }, 120_000);
});
