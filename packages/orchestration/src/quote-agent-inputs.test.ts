/**
 * What the quote agent is handed of the intake's reading: the skills the intake filed a line to go with
 * it, so the first draft does not file that line again from nothing.
 */
import { describe, expect, it } from 'vitest';
import { quoteAgentInput, type QuoteAgentJob } from './quote-agent-inputs';

const job: QuoteAgentJob = {
  scopeVersion: 1,
  title: 'Light fitting',
  scope: {},
  postcode: null,
  latitude: null,
  longitude: null,
  handyman: null,
  category: 'electrical_minor',
  mediaAnalysis: [],
  travelDistanceMiles: null,
  sourceLines: [],
};

describe('quoteAgentInput', () => {
  it('hands the agent the skills the intake filed each line to, and nothing for a line with none', () => {
    const input = quoteAgentInput(job, {
      intakeLines: [
        {
          lineKey: 'a',
          title: 'Replace one ceiling light fitting',
          category: 'electrical_minor',
          subcategories: ['light_fittings'],
        },
        { lineKey: 'b', title: 'Fit a shelf', category: 'shelving' },
      ],
      knowledge: [],
    });
    expect(input.intakeLines![0]!.subcategories).toEqual(['light_fittings']);
    expect(input.intakeLines![1]).not.toHaveProperty('subcategories');
  });
});
