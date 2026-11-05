import { describe, expect, it } from 'vitest';
import { QuotePageView } from './api';
import {
  PRESENTATION_PROOF,
  PresentationDirectives,
  QuotePagePresentation,
  quotePagePresentationOf,
  standardQuotePresentation,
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
  it("is the directives' six layout choices and nothing else of them", () => {
    const shown = quotePagePresentationOf(directives);
    expect(shown).toEqual({
      leadWith: 'timing',
      detail: 'detailed',
      tone: 'reassuring',
      showProof: ['vetting', 'proof_of_work'],
      concernAnswers: ['vetting', 'proof_of_work', 'disruption'],
      payerNote: 'confirm_both',
    });
    expect(QuotePagePresentation.parse(shown)).toEqual(shown);
    // A copy, so the page's lists are never the receipt's own.
    expect(shown.showProof).not.toBe(directives.showProof);
  });

  it('refuses anything of the picture: evidence, its version, the channel, a fact or a label', () => {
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
      expect(QuotePagePresentation.safeParse({ ...shown, ...extra }).success, JSON.stringify(extra)).toBe(
        false,
      );
      expect(
        QuotePageView.safeParse(page({ presentation: { ...shown, ...extra } })).success,
        JSON.stringify(extra),
      ).toBe(false);
    }
    // The directives themselves are not a presentation: the page cannot be handed a whole receipt.
    expect(QuotePagePresentation.safeParse(directives).success).toBe(false);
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
