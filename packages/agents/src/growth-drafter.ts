/**
 * The growth skill's words (HAO-1300): a model words the page or the offer that code has already
 * chosen. Code picked the trade and place, or the dates; the model is never asked what to draft, and
 * the gift's terms never reach it. It is given figures as labelled numbers, never a job id or a
 * customer's words. What it returns is a proposal: the content checks in `checkGrowthDraft`
 * (@handy-os/contracts) run when the draft is saved, and the founder says yes before anything reaches
 * a customer. A failed call or an unusable answer is no draft this week, never a fallback page.
 */
import {
  OfferDraftFields,
  PageDraftFields,
  type GrowthDrafter,
  type GrowthFigure,
  type GrowthOfferBrief,
  type GrowthPageBrief,
} from '@handy-os/contracts';
import { SPECIALIST_MODEL, type ModelClient } from './models/clients';

const PageWords = PageDraftFields.pick({
  title: true,
  metaDescription: true,
  intro: true,
  benefits: true,
  sections: true,
  faq: true,
});
const OfferWords = OfferDraftFields.pick({ name: true, pageWords: true, whatsappWords: true });

const HOUSE_RULES = `The words are read by the public as Handy Services' own, in plain British English.
Never say, hint or imply that a machine, an AI, a bot or a model wrote or chose anything. Never write a digit, a pound sign, a percentage, a price, a rate, an hourly or day rate, a discount, a number of years, days or hours, or a number word with a unit. A figure may only appear as one of these placeholders, which the code fills: {insuredAmount}, {guarantee}, {minimum}. A name may appear as {service}, {place}, {city} or {brand}. Use no other braces.
Write for one trade and one place only. Never mention gas, boilers, or a project across several trades (a refit, an extension, a whole bathroom or kitchen). Never name a place or a trade that you were not given.
Never mention a customer, a job, a figure from the brief or anything about how well the business is doing; the brief is for your understanding only.`;

export const GROWTH_PAGE_SYSTEM = `You write one page of the Handy Services website for a single trade in a single city. Return only the schema.
${HOUSE_RULES}
title is at most 70 characters; metaDescription at most 170; intro a short paragraph; benefits three to six short lines; sections one to four, each a heading and a paragraph; faq three to five questions with answers. Answer what a homeowner asks before booking this trade: what is covered, how a visit works, how a price is given (each job is quoted for its own work, never a tariff), who comes, and what happens if something is not right. The earlier reasons the founder turned drafts down are listed in turnedDown: do not repeat what they objected to.`;

export const GROWTH_OFFER_SYSTEM = `You write the words of one seasonal offer from Handy Services, which gives a small job on us when the customer books a larger one. The dates are fixed by the business and are not yours to choose or to state in the words. Return only the schema.
${HOUSE_RULES}
name is the offer's short name (at most 60 characters, not one of earlierNames). pageWords is the offer in one line for the website (at most 200 characters) and may say the work must come to {minimum} or more. whatsappWords is the fixed first words a customer's WhatsApp message to Handy Services starts with to claim it (between 8 and 200 characters, begins "Hi Handy"). Do not state who is eligible or what the gift is beyond "one small job on us". The earlier reasons the founder turned drafts down are listed in turnedDown: do not repeat what they objected to.`;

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
          city: brief.city,
          placesInTheCity: brief.places,
          figures: figuresFor(brief.figures),
          turnedDown: brief.turnedDown,
        }),
        schema: PageWords,
        maxTokens: 3000,
      });
      if (!result.output) return unusable(result.failure);
      // The trade and place are code's, never the model's.
      return { pageKind: 'trade_city', trade: brief.trade, city: brief.city, suburb: null, ...result.output };
    },
    async draftOffer(brief: GrowthOfferBrief) {
      const result = await client.structured({
        role: 'specialist',
        model: SPECIALIST_MODEL,
        effort: 'low',
        system: GROWTH_OFFER_SYSTEM,
        user: JSON.stringify({
          figures: figuresFor(brief.figures),
          turnedDown: brief.turnedDown,
          earlierNames: brief.earlierNames,
        }),
        schema: OfferWords,
        maxTokens: 600,
      });
      if (!result.output) return unusable(result.failure);
      return { ...result.output, startDay: brief.startDay, endDay: brief.endDay, snow: false };
    },
  };
}
