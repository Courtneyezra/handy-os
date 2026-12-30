/**
 * Intent: the approved growth plan's publication gate. A page the growth skill composes in code must carry
 * enough of its own reviewed copy to clear the renderer's thin-content guard, for every trade, so the founder is
 * never asked to write the missing words. Links and publication belong to the page renderer's own task, so four
 * links are supplied here and only the words and questions are the draft's.
 */
import { describe, expect, it } from 'vitest';
import {
  composePageFields,
  GROWTH_TRADE_JOBS,
  GROWTH_TRADES,
  SEO_THIN_CONTENT_FLOOR,
} from '@handy-os/contracts';
import { SEO_THIN_CONTENT } from './seo/contract';
import { isThinContent } from './seo/render';

const bodyOf = (fields: NonNullable<ReturnType<typeof composePageFields>>) =>
  [
    `<h1>${fields.title}</h1><p>${fields.intro}</p>`,
    `<ul>${fields.benefits.map((b) => `<li>${b}</li>`).join('')}</ul>`,
    ...fields.sections.map((s) => `<h2>${s.heading}</h2><p>${s.body}</p>`),
    ...fields.faq.map((f) => `<h3>${f.q}</h3><p>${f.a}</p>`),
    ...[1, 2, 3, 4].map((n) => `<a href="/placeholder-${n}">link</a>`),
  ].join('\n');

describe('a composed growth page against the renderer’s thin-content guard', () => {
  it('keeps the contract’s floor equal to the renderer’s', () => {
    expect(SEO_THIN_CONTENT_FLOOR).toEqual({
      minVisibleWords: SEO_THIN_CONTENT.minVisibleWords,
      minFaqItems: SEO_THIN_CONTENT.minFaqItems,
    });
  });

  it('clears the guard for every trade', () => {
    const thin: string[] = [];
    for (const trade of GROWTH_TRADES) {
      const fields = composePageFields(trade, 'Derby', [GROWTH_TRADE_JOBS[trade]![0]!])!;
      const read = isThinContent(bodyOf(fields), fields.faq.length);
      if (read.thin) thin.push(`${trade}: ${read.words} words, ${read.faqs} questions`);
    }
    expect(thin).toEqual([]);
  });
});
