import { describe, expect, it } from 'vitest';
import { QuotePageView } from './api';
import {
  ExtrasOrder,
  PRESENTATION_PROOF,
  PresentationDirectives,
  QuotePagePresentation,
  quotePagePresentationOf,
  standardQuotePresentation,
  STANDARD_EXTRAS_ORDER,
} from './customer-picture';
import { MONEY_SETTINGS } from './money';
import { isRegisteredSettingKey } from './settings';

const directives: PresentationDirectives = {
  version: 1,
  pictureVersion: 7,
  leadWith: 'timing',
  detail: 'detailed',
  tone: 'reassuring',
  channel: 'text_only',
  showProof: ['vetting', 'proof_of_work'],
  concernAnswers: ['vetting', 'proof_of_work', 'disruption'],
  payerNote: 'confirm_both',
  guaranteeOrder: ['vetted', 'fixed_price', 'invoice_record'],
  fears: 'agent',
  extrasOrder: ['key_collection', 'photo_report', 'arrival_window', 'tenant_liaison'],
  extrasAfterPayment: ['photo_report', 'key_collection'],
  evidenceIds: ['evidence_1', 'evidence_2'],
};

/** The least a quote page may be: an open quote of one line, as an older API would send it. */
const page = (quote: Record<string, unknown> = {}, rest: Record<string, unknown> = {}) => ({
  state: 'open',
  business: { name: 'Handy Example', vatNumber: null, whatsapp: null },
  customerFirstName: 'Alex',
  handymanName: null,
  jobTitle: 'Fix the tap',
  quote: {
    explanation: null,
    answerable: false,
    dateTiers: [],
    headline: null,
    message: null,
    bullets: [],
    lines: [],
    totalPence: 9000,
    vatPence: 0,
    deposit: { duePence: 2700, balancePence: 6300 },
    payInFull: { duePence: 8730, discountPence: 270 },
    estimatedMinutes: 60,
    ...quote,
  },
  priceLockedUntil: null,
  canRefresh: false,
  dates: [],
  checkout: null,
  booking: null,
  extraWork: null,
  ...rest,
});

describe("the quote page's presentation", () => {
  it("is the directives' set-out choices and nothing else of them", () => {
    const shown = quotePagePresentationOf(directives);
    expect(shown).toEqual({
      leadWith: 'timing',
      detail: 'detailed',
      tone: 'reassuring',
      showProof: ['vetting', 'proof_of_work'],
      concernAnswers: ['vetting', 'proof_of_work', 'disruption'],
      payerNote: 'confirm_both',
      guaranteeOrder: ['vetted', 'fixed_price', 'invoice_record'],
      fears: 'agent',
      extrasOrder: ['key_collection', 'photo_report', 'arrival_window', 'tenant_liaison'],
      extrasAfterPayment: ['photo_report', 'key_collection'],
    });
    expect(QuotePagePresentation.parse(shown)).toEqual(shown);
    // A copy, so the page's lists are never the receipt's own.
    expect(shown.showProof).not.toBe(directives.showProof);
  });

  it('keeps only its own choices, dropping anything of the picture: evidence, its version, the channel, a fact or a label', () => {
    const shown = quotePagePresentationOf(directives);
    for (const extra of [
      { evidenceIds: ['evidence_1'] },
      { pictureVersion: 7 },
      { channel: 'text_only' },
      { version: 1 },
      { facts: [] },
      { property: 'landlord' },
      { quote: 'my rental flat' },
    ]) {
      expect(QuotePagePresentation.parse({ ...shown, ...extra }), JSON.stringify(extra)).toEqual(shown);
      expect(
        QuotePageView.parse(page({ presentation: { ...shown, ...extra } })).quote!.presentation,
        JSON.stringify(extra),
      ).toEqual(shown);
    }
    // Handed a whole receipt, it reads only the page's part of it.
    expect(QuotePagePresentation.parse(directives)).toEqual(shown);
  });

  // 5 Dec 2026: a quote page opened before a release that adds a presentation field must read that
  // release's answers; refusing them would show "We could not load your quote" until reloaded.
  it('reads a page from a newer release whose presentation has fields it does not know', () => {
    const shown = quotePagePresentationOf(directives);
    // Two set-out choices no release makes yet, as a newer one might add them.
    const newer = { priceLayout: 'by_room', proofOrder: ['proof_of_work', 'vetting'] };
    const read = QuotePageView.safeParse(page({ presentation: { ...shown, ...newer } }));
    expect(read.success).toBe(true);
    expect(read.data!.quote!.presentation).toEqual(shown);
  });

  // Kept receipts and pages from before the extras were set out carry no order: they read as standard.
  it('reads directives and pages with no extras order as the standard order', () => {
    const older = Object.fromEntries(Object.entries(directives).filter(([key]) => key !== 'extrasOrder'));
    expect(PresentationDirectives.parse(older).extrasOrder).toEqual(STANDARD_EXTRAS_ORDER);
  });

  it('refuses an extras order that names an option twice or one that does not exist', () => {
    const duplicated = ['photo_report', 'photo_report', 'arrival_window', 'key_collection'];
    expect(ExtrasOrder.safeParse(duplicated).success).toBe(false);
    // A partial order is allowed: a fifth option added later must not unseat kept receipts.
    expect(ExtrasOrder.safeParse(['photo_report']).success).toBe(true);
    expect(ExtrasOrder.safeParse(['gold_plating']).success).toBe(false);
    expect(ExtrasOrder.safeParse(STANDARD_EXTRAS_ORDER).success).toBe(true);
  });

  it('keeps the vocabularies of the directives it is taken from', () => {
    for (const field of ['leadWith', 'detail', 'tone', 'payerNote'] as const)
      expect(QuotePagePresentation.shape[field].options).toEqual(PresentationDirectives.shape[field].options);
    expect(
      QuotePagePresentation.safeParse({ ...standardQuotePresentation(), leadWith: 'price' }).success,
    ).toBe(false);
    expect(
      QuotePagePresentation.safeParse({ ...standardQuotePresentation(), showProof: ['reviews'] }).success,
    ).toBe(false);
  });

  it('is standard on a page that carries none', () => {
    expect(standardQuotePresentation()).toEqual({
      leadWith: 'standard',
      detail: 'standard',
      tone: 'plain',
      showProof: [],
      concernAnswers: [],
      payerNote: 'none',
      extrasOrder: ['photo_report', 'tenant_liaison', 'arrival_window', 'key_collection'],
      extrasAfterPayment: ['photo_report', 'tenant_liaison', 'arrival_window', 'key_collection'],
      // HAO-391: nothing known gets the homeowner order with neutral words, the new promises in.
      guaranteeOrder: [
        'put_right',
        'fixed_price',
        'pay_after',
        'vetted',
        'invoice_record',
        'tidy_up',
        'refund_if_we_cancel',
      ],
      fears: 'neutral',
    });
    const first = QuotePageView.parse(page());
    expect(first.quote!.presentation).toEqual(standardQuotePresentation());
    // Each page reads its own: one page's lists are never another's.
    expect(QuotePageView.parse(page()).quote!.presentation).not.toBe(first.quote!.presentation);
    expect(
      QuotePageView.parse(page({ presentation: quotePagePresentationOf(directives) })).quote!.presentation,
    ).toEqual(quotePagePresentationOf(directives));
  });
});

// Intent: a quote keeps the set-out written when it was drafted, so directives kept before the
// guarantee was set out per customer must still read, with the standard guarantee.
describe('directives kept before the Handy Guarantee was set out', () => {
  it('keep their own choices and take the standard guarantee', () => {
    const before = {
      version: 1,
      pictureVersion: 3,
      leadWith: 'timing',
      detail: 'concise',
      tone: 'plain',
      channel: 'current',
      showProof: [],
      concernAnswers: ['timing'],
      payerNote: 'none',
      evidenceIds: ['evidence_1'],
    };
    expect(quotePagePresentationOf(PresentationDirectives.parse(before))).toEqual({
      ...standardQuotePresentation(),
      leadWith: 'timing',
      detail: 'concise',
      concernAnswers: ['timing'],
    });
  });
});

describe("the quote page's proof", () => {
  it('is absent until the business has written some, and holds only the kinds a quote may show', () => {
    expect(QuotePageView.parse(page()).proof).toBeUndefined();
    const proof = { invoice_records: 'A VAT invoice by email.', vetting: 'Identity checked' };
    expect(QuotePageView.parse(page({}, { proof })).proof).toEqual(proof);
    expect(Object.keys(QuotePageView.shape.proof.unwrap().keyType.enum)).toEqual([...PRESENTATION_PROOF]);
    for (const bad of [{ reviews: 'Five stars' }, { vetting: '' }, { vetting: 'x'.repeat(201) }])
      expect(QuotePageView.safeParse(page({}, { proof: bad })).success, JSON.stringify(bad)).toBe(false);
  });

  it('has a registered setting, in words of a length the page takes, for the kinds it adds', () => {
    for (const key of ['proof.invoice_records', 'proof.proof_of_work'] as const) {
      expect(isRegisteredSettingKey(key)).toBe(true);
      expect(MONEY_SETTINGS[key].safeParse('  We photograph the finished work.  ').data).toBe(
        'We photograph the finished work.',
      );
      expect(MONEY_SETTINGS[key].safeParse('   ').success).toBe(false);
      expect(MONEY_SETTINGS[key].safeParse('x'.repeat(201)).success).toBe(false);
    }
  });
});
