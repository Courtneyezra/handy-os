/**
 * The price search for a branded part the quote agent allows for (HAO-713 piece 2). The captain's
 * rule: today's lowest in-stock UK shop price, costed as shown with VAT included; Handy's own
 * estimate stands when none is found; the source is Ben's to read, never the customer's.
 */
import { describe, expect, it } from 'vitest';
import { FakeModelClient } from '../models/clients';
import { searchBody } from '../models/gateway';
import { SEARCH_PRICE_SYSTEM, SEARCH_SYSTEM, type SearchCall, type SearchResult } from '../models/shape';
import { readPriceAnswer } from './product-price';
import { runQuoteAgent, type QuoteAgentOutput, type QuoteAgentTools } from './quote-agent';

const SHOP_PAGE = 'https://www.brightwire-lighting.example/govee-permanent-outdoor-lights-30m';
const SHOP_ANSWER = `PRICE: £259.00 | SHOP: Brightwire Lighting | URL: ${SHOP_PAGE}`;

const tools: QuoteAgentTools = {
  rate_card: async () => ({
    ref: 'ratecard:invented-v1',
    hourlyPence: 4500,
    minimumChargePence: 6000,
    materialsMarkupBps: 2700,
  }),
  materials_catalogue: async () => [],
  materials_search: async () => [],
  similar_past_quotes: async () => [],
  prior_attempt: async () => null,
  suggest_slots: async (_handyman, _address, tier) => ({ tier, days: [] }),
};

const answerFor = (...parts: Array<{ material: string; cost: number }>): QuoteAgentOutput => ({
  lines: [
    {
      line_key: null,
      description: 'Fit permanent outdoor lights under the soffit',
      hours: 3,
      materials: [],
      confidence: 0.8,
      category: 'electrical_minor',
      not_included: [],
      assumptions: ['Lights are fitted along the front soffit'],
    },
  ],
  open_questions: [],
  no_catalogue_match: parts.map((p) => ({
    line: 'Fit permanent outdoor lights under the soffit',
    material: p.material,
    quantity: 1,
    estimated_unit_cost_pence: p.cost,
  })),
  explanation: 'We will fit your outdoor lights under the soffit.',
});

/** A model client that drafts `output` and answers each price search with `reply`. */
function clientAnswering(
  output: QuoteAgentOutput,
  reply: (call: SearchCall) => Partial<SearchResult> | Promise<Partial<SearchResult>>,
) {
  const searches: SearchCall[] = [];
  const client = new FakeModelClient({ specialist: () => output });
  Object.assign(client, {
    search: async (call: SearchCall): Promise<SearchResult> => {
      searches.push(call);
      return {
        answer: null,
        sources: [],
        searches: 1,
        record: undefined as never,
        error: null,
        ...(await reply(call)),
      };
    },
  });
  return { client, searches };
}

const draftOf = async (client: FakeModelClient) => {
  const run = await runQuoteAgent({ brief: {}, handyman: 'party:h', address: null }, tools, client);
  expect(run.error).toBeUndefined();
  return run.draft!;
};

const LIGHTS = 'Govee permanent outdoor lights 30m';

describe('a named product is costed at the price a search found', () => {
  it('replaces the model’s estimate with the found price and tells Ben where it came from', async () => {
    const { client, searches } = clientAnswering(answerFor({ material: LIGHTS, cost: 12000 }), () => ({
      answer: SHOP_ANSWER,
      sources: [{ title: 'Brightwire', url: `${SHOP_PAGE}?ref=search` }],
    }));
    const draft = await draftOf(client as unknown as FakeModelClient);
    expect(draft.lines[0]!.allowances).toEqual([{ name: LIGHTS, quantity: 1, unitCostPence: 25900 }]);
    expect(searches).toHaveLength(1);
    expect(searches[0]).toMatchObject({ purpose: 'price', maxSearches: 1 });
    expect(searches[0]!.query).toBe('Govee permanent outdoor lights 30m price uk in stock lowest');
    const note = draft.openQuestions.find((q) => q.question.includes('Brightwire Lighting'))!;
    expect(note.question).toContain(SHOP_PAGE);
    expect(note.question).toContain('£259.00, VAT included');
    expect(note.impact).toBe('low');
  });

  it('shows the customer nothing of the shop, the link or the search', async () => {
    const { client } = clientAnswering(answerFor({ material: LIGHTS, cost: 12000 }), () => ({
      answer: SHOP_ANSWER,
      sources: [{ title: 'Brightwire', url: SHOP_PAGE }],
    }));
    const draft = await draftOf(client as unknown as FakeModelClient);
    const customerWords = JSON.stringify([
      draft.headline,
      draft.jobTopLine,
      draft.explanation,
      draft.lines.map((l) => [l.description, l.assumptions, l.notIncluded]),
    ]);
    expect(customerWords).not.toMatch(/brightwire|search|259|https?:/i);
  });

  it.each([
    ['no shop has it in stock', { answer: 'PRICE: none', sources: [{ title: 's', url: SHOP_PAGE }] }],
    [
      'an answer in prose',
      { answer: 'It is about £259 at most shops.', sources: [{ title: 's', url: SHOP_PAGE }] },
    ],
    [
      'a shop page the search never cited',
      { answer: SHOP_ANSWER, sources: [{ title: 'other', url: 'https://www.other-shop.example/lights' }] },
    ],
    [
      'a price above the most an allowance may carry',
      {
        answer: `PRICE: £2,500.00 | SHOP: Brightwire Lighting | URL: ${SHOP_PAGE}`,
        sources: [{ title: 's', url: SHOP_PAGE }],
      },
    ],
    ['a failed search', { answer: SHOP_ANSWER, sources: [{ title: 's', url: SHOP_PAGE }], error: 'timeout' }],
  ])('keeps Handy’s estimate and adds no source when there is %s', async (_why, reply) => {
    const { client } = clientAnswering(answerFor({ material: LIGHTS, cost: 12000 }), () => reply);
    const draft = await draftOf(client as unknown as FakeModelClient);
    expect(draft.lines[0]!.allowances).toEqual([{ name: LIGHTS, quantity: 1, unitCostPence: 12000 }]);
    expect(draft.openQuestions.some((q) => /VAT included/.test(q.question))).toBe(false);
  });

  it('keeps the estimate when the search itself throws', async () => {
    const { client } = clientAnswering(answerFor({ material: LIGHTS, cost: 12000 }), () => {
      throw new Error('network down');
    });
    const draft = await draftOf(client as unknown as FakeModelClient);
    expect(draft.lines[0]!.allowances[0]!.unitCostPence).toBe(12000);
  });

  it('searches only a branded part, never a customer-supplied one, and at most twice a draft', async () => {
    const { client, searches } = clientAnswering(
      {
        ...answerFor(
          { material: 'tap washer', cost: 100 },
          { material: 'Govee permanent outdoor lights 15m', cost: 9000 },
          { material: 'Ring video doorbell', cost: 6000 },
          { material: 'Nest thermostat', cost: 5000 },
        ),
      },
      () => ({ answer: 'PRICE: none', sources: [] }),
    );
    await draftOf(client as unknown as FakeModelClient);
    expect(searches.map((s) => s.query)).toEqual([
      'Govee permanent outdoor lights 15m price uk in stock lowest',
      'Ring video doorbell price uk in stock lowest',
    ]);
  });

  it('never searches a part whose name carries a postcode', async () => {
    const { client, searches } = clientAnswering(
      answerFor({ material: 'Govee lights for NG9 1AA', cost: 9000 }),
      () => ({ answer: SHOP_ANSWER, sources: [{ title: 's', url: SHOP_PAGE }] }),
    );
    const draft = await draftOf(client as unknown as FakeModelClient);
    expect(searches).toHaveLength(0);
    expect(draft.lines[0]!.allowances[0]!.unitCostPence).toBe(9000);
  });
});

describe('reading a price answer', () => {
  const sources = [{ url: SHOP_PAGE }];
  it('reads pounds with thousands and pence into whole pence', () => {
    expect(
      readPriceAnswer(`PRICE: £1,299.50 | SHOP: Brightwire | URL: ${SHOP_PAGE}`, sources, 200_000),
    ).toEqual({
      pence: 129950,
      shop: 'Brightwire',
      url: SHOP_PAGE,
    });
    expect(
      readPriceAnswer(`PRICE: £259 | SHOP: Brightwire | URL: ${SHOP_PAGE}`, sources, 200_000)?.pence,
    ).toBe(25900);
  });
  it('refuses a zero price and a page that is not https', () => {
    expect(readPriceAnswer(`PRICE: £0.00 | SHOP: B | URL: ${SHOP_PAGE}`, sources, 200_000)).toBeNull();
    expect(
      readPriceAnswer(
        'PRICE: £10 | SHOP: B | URL: http://www.brightwire-lighting.example/x',
        sources,
        200_000,
      ),
    ).toBeNull();
  });
});

describe('the search model is told what a price search is', () => {
  const base: SearchCall = { role: 'lead', model: 'm', query: 'q', maxSearches: 1 };
  const systemOf = (call: SearchCall) =>
    (searchBody(call, 'slug').messages as Array<{ role: string; content: string }>)[0]!.content;
  it('uses the price instructions for a price search and the fitting ones otherwise', () => {
    expect(systemOf({ ...base, purpose: 'price' })).toBe(SEARCH_PRICE_SYSTEM);
    expect(systemOf(base)).toBe(SEARCH_SYSTEM);
  });
});
