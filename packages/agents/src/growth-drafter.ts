/**
 * The growth skill's words (HAO-1300): a model chooses what the page leads with, from reviewed work, or
 * names the offer, for what code has already chosen. Code picked the trade and place, or the dates; the model is never asked what to draft, and
 * the gift's terms never reach it. It is given figures as labelled numbers, never a job id or a
 * customer's words. What it returns is a proposal: the content checks in `checkGrowthDraft`
 * (@handy-os/contracts) run when the draft is saved, and the founder says yes before anything reaches
 * a customer. A failed call or an unusable answer is no draft this week, never a fallback page.
 */
import { z } from 'zod';
import {
  OFFER_NAME_WORDS,
  type GrowthDrafter,
  type GrowthFigure,
  type GrowthOfferBrief,
  type GrowthPageBrief,
} from '@handy-os/contracts';
import { SPECIALIST_MODEL, type ModelClient } from './models/clients';

const PageLead = z.strictObject({ lead: z.array(z.string().min(1).max(80)).min(1).max(3) });
const OfferWords = z.strictObject({ name: z.string().min(1).max(60) });

export const GROWTH_PAGE_SYSTEM = `You choose what one page of the Handy Services website for a single trade in a single city should lead with. The page's words are written by the business from reviewed descriptions of the work; you only choose and order. Return only the schema.
lead is one to three entries copied exactly from jobs, the work most worth leading with for this city, most important first. Use no other words. The earlier reasons the founder turned drafts down are listed in turnedDown: do not repeat what they objected to.`;

export const GROWTH_OFFER_SYSTEM = `You name one seasonal offer from Handy Services, which gives a small job on us when the customer books a larger one. The dates are fixed by the business and are not yours to choose; the offer's words are written by the business, not by you. Return only the schema.
name is the offer's short name: one to five words, chosen only from nameWords, that suit the season the dates fall in. Use no other word. The earlier reasons the founder turned drafts down are listed in turnedDown: do not repeat what they objected to.`;

/** The figures as a model reads them: a label and a number each, never the jobs behind them. */
const figuresFor = (figures: readonly GrowthFigure[]) =>
  figures.map(({ label, value }) => ({ label, value }));

/**
 * A provider failure comes back as a result, not a throw. It must reach the queue as an error so the
 * week is retried; a refusal or an unusable answer is no draft this week.
 */
function unusable(failure: 'provider' | 'output' | undefined): null {
  if (failure === 'provider') throw new Error('the model provider failed, so the week is retried');
  return null;
}

/** A drafter whose words come from `client`. An unusable answer is no draft; a failed call throws, so the queue retries the week. */
export function modelGrowthDrafter(client: ModelClient): GrowthDrafter {
  return {
    async draftPage(brief: GrowthPageBrief) {
      const result = await client.structured({
        role: 'specialist',
        model: SPECIALIST_MODEL,
        effort: 'medium',
        system: GROWTH_PAGE_SYSTEM,
        user: JSON.stringify({
          trade: brief.trade.replace(/_/g, ' '),
          jobs: brief.jobs,
          city: brief.city,
          placesInTheCity: brief.places,
          figures: figuresFor(brief.figures),
          turnedDown: brief.turnedDown,
        }),
        schema: PageLead,
        maxTokens: 400,
      });
      if (!result.output) return unusable(result.failure);
      return result.output;
    },
    async draftOffer(brief: GrowthOfferBrief) {
      const result = await client.structured({
        role: 'specialist',
        model: SPECIALIST_MODEL,
        effort: 'low',
        system: GROWTH_OFFER_SYSTEM,
        user: JSON.stringify({
          startDay: brief.startDay,
          endDay: brief.endDay,
          nameWords: OFFER_NAME_WORDS,
          figures: figuresFor(brief.figures),
          turnedDown: brief.turnedDown,
        }),
        schema: OfferWords,
        maxTokens: 600,
      });
      if (!result.output) return unusable(result.failure);
      return result.output;
    },
  };
}
