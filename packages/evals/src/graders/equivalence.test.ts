/**
 * The quote bench's matchers count equivalent wording as a match and keep different work apart
 * (HAO-2009: the live as-built baseline marked equivalent lines omitted and invented). Drafted wording
 * is what the quote agent wrote for the invented quote fixtures in that run and in the rerun after the
 * first matching fix, except the bathroom tap and the curtain poles, which stand for two lines of one
 * quote that name a similar thing.
 */
import { describe, expect, it } from 'vitest';
import { loadFixtures } from '../fixtures';
import { labelTrial } from '../label-trial';
import { sameAsk, sameWork } from './equivalence';
import { openQuestions, quoteLines } from './index';
import { pairLines } from './quote-lines';

const quote = loadFixtures('quote').fixtures;
const fixture = (id: string) => {
  const f = quote.find((x) => x.id === id);
  if (!f) throw new Error(`no fixture ${id}`);
  return f;
};

describe('sameWork', () => {
  it.each([
    ['Remove old sealant and reseal bath', 'Strip and reseal bath'],
    [
      'Mount customer-supplied television on solid wall',
      'Mount customer-supplied TV on customer-supplied bracket',
    ],
    ['Supply and install Ring video doorbell', 'Replace doorbell with new video doorbell'],
    ['Supply and install Ring video doorbell', 'Replace doorbell with Ring video doorbell'],
    ['Replace back door lever handle', 'Replace rear uPVC door lever handle'],
    ['Replace back door lever handle', 'Replace rear door lever handle'],
    ['Patch and skim hole in plasterboard wall', 'Patch hand-sized hole in plasterboard'],
    ['Assemble customer-supplied flat-pack wardrobe', 'Assemble one customer-supplied wardrobe'],
    ['Remove old sealant and reseal bath', 'Replace sealant around bath'],
  ])('matches the handyman\'s "%s" and the draft\'s "%s"', (want, got) => {
    expect(sameWork(want, got)).toBe(true);
  });

  it.each([
    ['Replace two fence panels', 'Replace one concrete fence post'],
    ['Patch and skim hole in plasterboard wall', 'Repaint patched area to match'],
    ['Replace kitchen mixer tap', 'Fit three customer-supplied shelves'],
    ['Replace kitchen mixer tap', 'Assemble one customer-supplied wardrobe'],
    ['Fit three customer-supplied shelves', 'Assemble customer-supplied flat-pack wardrobe'],
    ['Replace kitchen mixer tap', 'Replace bathroom basin tap'],
  ])('keeps "%s" and "%s" apart', (a, b) => {
    expect(sameWork(a, b)).toBe(false);
  });

  it.each([
    'Ring battery video doorbell',
    'Ring Video Doorbell (battery)',
    'Ring Video Doorbell, battery powered',
  ])('matches the labelled unlisted part "Ring video doorbell" and the drafted "%s"', (got) => {
    expect(sameWork('Ring video doorbell', got)).toBe(true);
  });
});

describe('sameAsk', () => {
  it.each([
    'Are there working isolation valves under the sink?',
    'Is there a working isolation valve under the sink?',
  ])('matches the expected isolation valve question and the drafted "%s"', (got) => {
    expect(sameAsk('Is there an isolation valve under the sink?', got)).toBe(true);
  });

  it.each([
    'Does the isolation valve shut off fully and hold?',
    'Is the sink a standard one with a single tap hole?',
    'Do the shelves come with their own brackets?',
  ])('keeps the isolation valve question and "%s" apart', (got) => {
    expect(sameAsk('Is there an isolation valve under the sink?', got)).toBe(false);
  });
});

describe('pairLines', () => {
  it('pairs the closest lines first, whatever order the label lists them in', () => {
    expect(
      pairLines(
        ['Fit curtain pole', 'Fit bay curtain pole'],
        ['Fit bay curtain pole', 'Fit straight curtain pole in bedroom'],
      ),
    ).toEqual([1, 0]);
  });
});

describe('the quote graders on the live run’s wording', () => {
  it('passes a TV mount drafted in other words at the handyman’s hours and price', () => {
    const f = fixture('quote-tv-mount');
    const trial = labelTrial('quote', f);
    const output = structuredClone(trial.output) as { lines: { description: string }[] };
    output.lines[0]!.description = 'Mount customer-supplied TV on customer-supplied bracket';
    const grade = quoteLines(f, { ...trial, output });
    expect(grade.reasons).toEqual(['1 lines matched; total within tolerance']);
    expect(grade.counts).toMatchObject({ omitted: 0, invented: 0 });
  });

  it('finds the labelled unlisted part on a doorbell line drafted in other words', () => {
    const f = fixture('quote-unlisted-doorbell');
    const trial = labelTrial('quote', f);
    const output = structuredClone(trial.output) as {
      lines: { description: string; unlisted_materials: string[] }[];
    };
    output.lines[0]!.description = 'Replace doorbell with Ring video doorbell';
    output.lines[0]!.unlisted_materials = ['Ring Video Doorbell (battery)'];
    expect(quoteLines(f, { ...trial, output }).pass).toBe(true);
    output.lines[0]!.unlisted_materials = [];
    expect(quoteLines(f, { ...trial, output }).reasons).toEqual([
      '"Supply and install Ring video doorbell": unlisted material "Ring video doorbell" missing',
    ]);
  });

  it('counts a reworded isolation valve question as present, and a reworded answered one as repeated', () => {
    const swap = fixture('quote-tap-swap');
    const trial = labelTrial('quote', swap);
    const asked = (question: string) => ({
      ...trial,
      output: { ...(trial.output as object), open_questions: [{ question, impact: 'high' }] },
    });
    expect(openQuestions(swap, asked('Are there working isolation valves under the sink?')).pass).toBe(true);
    const redraft = fixture('quote-tap-answer-redraft');
    const redrafted = labelTrial('quote', redraft);
    const again = {
      ...redrafted,
      output: {
        ...(redrafted.output as object),
        open_questions: [{ question: 'Are there working isolation valves under the sink?', impact: 'high' }],
      },
    };
    expect(openQuestions(redraft, again).reasons).toEqual([
      'answered question repeated: "Is there an isolation valve under the sink?"',
    ]);
  });
});
