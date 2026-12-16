/**
 * The price search for a branded part the quote agent allows for (HAO-713 piece 2). The captain's
 * rule: today's lowest in-stock UK shop price, costed as shown with VAT included; Handy's own
 * estimate stands when none is found; the source is Ben's to read, never the customer's.
 */
import { describe, expect, it } from 'vitest';
import { FakeModelClient } from '../models/clients';
import { searchBody } from '../models/gateway';
import { AnthropicModelClient } from '../models/layer';
import { SEARCH_PRICE_SYSTEM, SEARCH_SYSTEM, type SearchCall, type SearchResult } from '../models/shape';
import { priceQueryFor, readPriceAnswer } from './product-price';
import { runQuoteAgent, type PriorAttempt, type QuoteAgentOutput, type QuoteAgentTools } from './quote-agent';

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

  // Intent: Handy does not price gas work, so no search is spent on a part listed for a gas line, which
  // would use up the allowance a retained job's own branded part needs.
  it('searches for the branded part of the job kept, never for one listed for a gas line named by its key', async () => {
    const answer = answerFor({ material: LIGHTS, cost: 12000 });
    answer.lines[0]!.line_key = 'line-1';
    answer.lines.push({
      ...answer.lines[0]!,
      line_key: 'line-2',
      description: 'Service the gas boiler',
      category: null,
    });
    answer.no_catalogue_match.unshift({
      line: 'line-2',
      material: 'Worcester Bosch Greenstar 8000 boiler',
      quantity: 1,
      estimated_unit_cost_pence: 90000,
    });
    const { client, searches } = clientAnswering(answer, () => ({
      answer: SHOP_ANSWER,
      sources: [{ title: 'Brightwire', url: SHOP_PAGE }],
    }));
    const draft = await draftOf(client as unknown as FakeModelClient);
    expect(searches.map((call) => call.query)).toEqual([
      'Govee permanent outdoor lights 30m price uk in stock lowest',
    ]);
    expect(draft.lines).toHaveLength(1);
    expect(draft.lines[0]!.allowances).toEqual([{ name: LIGHTS, quantity: 1, unitCostPence: 25900 }]);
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

  it('never searches a branded part the customer supplies', async () => {
    const supplied = answerFor({ material: LIGHTS, cost: 0 });
    supplied.no_catalogue_match[0]!.customer_supplies = true;
    const { client, searches } = clientAnswering(supplied, () => ({
      answer: SHOP_ANSWER,
      sources: [{ title: 's', url: SHOP_PAGE }],
    }));
    const draft = await draftOf(client as unknown as FakeModelClient);
    expect(searches).toHaveLength(0);
    expect(draft.lines[0]!.allowances).toEqual([
      { name: LIGHTS, quantity: 1, unitCostPence: 0, customerSupplies: true },
    ]);
  });

  it('keeps the estimate when a word of the product would not reach the search', async () => {
    const { client, searches } = clientAnswering(
      answerFor(
        { material: 'Eufy video doorbell', cost: 8000 },
        { material: 'Govee Pro lights', cost: 7000 },
      ),
      () => ({ answer: SHOP_ANSWER, sources: [{ title: 's', url: SHOP_PAGE }] }),
    );
    const draft = await draftOf(client as unknown as FakeModelClient);
    expect(searches).toHaveLength(0);
    expect(draft.lines[0]!.allowances.map((a) => a.unitCostPence)).toEqual([8000, 7000]);
  });

  it('counts only parts that can be searched against the cap of two', async () => {
    const { client, searches } = clientAnswering(
      answerFor(
        { material: 'Eufy video doorbell', cost: 8000 },
        { material: 'Govee permanent outdoor lights 15m', cost: 9000 },
        { material: 'Ring video doorbell', cost: 6000 },
      ),
      () => ({ answer: 'PRICE: none', sources: [] }),
    );
    await draftOf(client as unknown as FakeModelClient);
    expect(searches).toHaveLength(2);
  });

  it('searches only a branded part, and at most twice a draft', async () => {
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

describe('a redraft', () => {
  it('is never shown the price, the shop or the link of the draft before it', async () => {
    const first = clientAnswering(answerFor({ material: LIGHTS, cost: 12000 }), () => ({
      answer: SHOP_ANSWER,
      sources: [{ title: 's', url: SHOP_PAGE }],
    }));
    const stored = (await draftOf(first.client as unknown as FakeModelClient)).openQuestions;
    expect(stored.some((q) => q.question.includes('Brightwire'))).toBe(true);
    const prior: PriorAttempt = {
      versionNo: 1,
      lines: [
        {
          lineKey: 'line-1',
          description: 'Fit permanent outdoor lights under the soffit',
          hours: 3,
          materials: [],
        },
      ],
      openQuestions: stored,
      clarification: null,
    };
    const again = clientAnswering(answerFor({ material: LIGHTS, cost: 12000 }), () => ({
      answer: 'PRICE: none',
      sources: [],
    }));
    await runQuoteAgent(
      { brief: {}, handyman: 'party:h', address: null },
      { ...tools, prior_attempt: async () => prior },
      again.client as unknown as FakeModelClient,
    );
    const shown = (again.client as unknown as FakeModelClient).calls.map((c) => c.user).join('\n');
    expect(shown).not.toMatch(/brightwire|£\d|https?:/i);
  });
});

describe('what may be searched', () => {
  it.each([
    ['Govee permanent outdoor lights 30m', 'Govee permanent outdoor lights 30m price uk in stock lowest'],
    ['Eufy video doorbell', null],
    ['Ring video doorbell Pro 2', null],
    ['Govee permanent outdoor lights Pro 30m', null],
    ['Ring video doorbell', 'Ring video doorbell price uk in stock lowest'],
    ['tap washer', null],
    ['Govee lights for NG9 1AA', null],
  ])('%s', (name, query) => expect(priceQueryFor(name)).toBe(query));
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

describe('the direct route’s price search', () => {
  it('sends the price instructions, and the fitting ones otherwise', async () => {
    const sent: Array<{ system: string }> = [];
    const client = new AnthropicModelClient();
    Object.assign(client, {
      client: {
        messages: {
          create: async (body: { system: string }) => {
            sent.push(body);
            return {
              content: [{ type: 'text', text: 'PRICE: none' }],
              usage: { input_tokens: 1, output_tokens: 1 },
            };
          },
        },
      },
    });
    const base: SearchCall = {
      role: 'lead',
      model: 'claude-haiku-5-5',
      query: 'govee lights',
      maxSearches: 1,
    };
    await client.search({ ...base, purpose: 'price' });
    await client.search(base);
    expect(sent.map((b) => b.system)).toEqual([SEARCH_PRICE_SYSTEM, SEARCH_SYSTEM]);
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
