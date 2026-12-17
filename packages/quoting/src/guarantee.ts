/**
 * The one guarantee a quote states: the Handy Guarantee, put right free within QUOTE_GUARANTEE_MONTHS
 * months of the job (ruling 140), as the quote page itself says. The engine's approved claims once
 * offered a "90-day workmanship guarantee" beside it, and a draft stored then keeps those words.
 */
import { QUOTE_GUARANTEE_MONTHS } from '@handy-os/contracts';

/** The guarantee as an approved claim: the words the quote page's comparison uses for it. */
export const GUARANTEE_CLAIM = `${QUOTE_GUARANTEE_MONTHS}-month workmanship guarantee` as const;

const COUNTS: Record<string, number> = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  thirty: 30,
  sixty: 60,
  ninety: 90,
};
const COUNT = String.raw`(\d+|${Object.keys(COUNTS).join('|')})`;
const PERIOD = String.raw`${COUNT}[- ](day|week|month|year)s?`;
const COVER = String.raw`(?:guarantee[sd]?|warrant(?:y|ies|ied))`;
// A period before the guarantee ("90-day workmanship guarantee", "our 3 month warranty"), or after it
// ("guaranteed for 90 days", "a guarantee of six months"), a few words apart at most.
const STATED = [
  new RegExp(String.raw`\b${PERIOD}\s+(?:[a-z]+\s+){0,2}${COVER}\b`, 'gi'),
  new RegExp(String.raw`\b${COVER}\s+(?:[a-z]+\s+){0,3}${PERIOD}\b`, 'gi'),
];

/** Whether the words name a guarantee or warranty period other than the Handy Guarantee's months. */
export function namesAnotherGuaranteePeriod(text: string): boolean {
  for (const pattern of STATED)
    for (const [, count, unit] of text.matchAll(pattern)) {
      const n = COUNTS[count!.toLowerCase()] ?? Number(count);
      const months = unit!.toLowerCase() === 'month' ? n : unit!.toLowerCase() === 'year' ? n * 12 : null;
      if (months !== QUOTE_GUARANTEE_MONTHS) return true;
    }
  return false;
}
