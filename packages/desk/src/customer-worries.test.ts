import { describe, expect, it } from 'vitest';
import type { PictureStatement } from '@handy-os/contracts';
import { guaranteeLedBy, STANDARD_GUARANTEE_ORDER } from '@handy-os/contracts';
import { pictureOf, presentationOf, recordCustomerPicture } from './customer-picture';
import { openConversation } from './testing';

// Plan Part 2 of HAO-1096: two more worries, workmanship and reliability, read from what a customer
// writes; spelling changes no reading. Every message here is invented.
const deps = { now: () => new Date('2026-11-04T10:00:00Z') };

const read = (text: string, value: 'workmanship' | 'reliability', quote: string) => {
  const { file, turn } = openConversation({ text }, deps);
  const statement: PictureStatement & { turnId: string } = {
    turnId: turn.id,
    dimension: 'concerns',
    value,
    quote,
    basis: 'said',
    polarity: 'asserted',
    speaker: 'customer',
    message: 1,
  };
  const left = recordCustomerPicture(file, [statement], deps);
  const held = pictureOf(file).facts.find((f) => f.dimension === 'concerns');
  return { left, held, directives: presentationOf(file) };
};

const PAIRS = [
  {
    value: 'workmanship' as const,
    status: 'confirmed',
    well: ['The last lad did a shoddy bodge, I want it done properly', 'done properly'],
    badly: ['The lasst lad did a shodyd bdoge, I want it dnoe propery', 'dnoe propery'],
  },
  {
    value: 'workmanship' as const,
    status: 'confirmed',
    well: ['Cowboys botched the bathroom before, so a proper job please', 'Cowboys botched'],
    badly: ['Cowbyos bothced the bathroom befor, so a propre job please', 'Cowbyos bothced'],
  },
  {
    value: 'reliability' as const,
    // Its own words are negative (never, no), which are the worry and not a denial of it.
    status: 'confirmed',
    well: ['The last guy never showed, I need someone who turns up', 'never showed'],
    badly: ['The lasst guy nevr showd, I need sum1 who turns up', 'nevr showd'],
  },
  {
    value: 'reliability' as const,
    status: 'confirmed',
    well: ['Last time it was a no show and they let me down', 'let me down'],
    badly: ['Last time it was a no sho and they let me dwon', 'let me dwon'],
  },
];

describe('the two worries', () => {
  it.each(PAIRS)('reads $value the same whichever way it is spelled', ({ value, status, well, badly }) => {
    const a = read(well[0]!, value, well[1]!);
    const b = read(badly[0]!, value, badly[1]!);
    expect(a.left).toEqual([]);
    expect(b.left).toEqual([]);
    expect(a.held).toMatchObject({ value, status });
    expect(b.held).toMatchObject({ value, status });
    expect(b.directives).toEqual({ ...a.directives, evidenceIds: b.directives.evidenceIds });
    expect(b.directives.concernAnswers).toEqual([value]);
  });

  it.each([
    ['workmanship', 'Tap is dripping, how much to fix it?', 'how much to fix it'],
    ['workmanship', 'My budget is tight this month', 'My budget is tight'],
    ['reliability', 'Can you turn up the heating valve in the hall', 'turn up the heating valve'],
    ['reliability', 'Cna you trun up the heating valve in the hal', 'trun up the heating valve'],
  ] as const)('reads no %s from %j', (value, text, quote) => {
    const got = read(text, value, quote);
    expect(got.left).toHaveLength(1);
    expect(got.held?.value ?? null).toBeNull();
    expect(got.directives.concernAnswers).toEqual([]);
  });

  // The plan's own cue words: turn up, no-show, let down. Each is the worry, whichever way it is put.
  it.each([
    ['I have been let down by trades before', 'let down'],
    ['Sick of no-shows from tradesmen', 'no-shows'],
    ['Last one never turned up at all', 'never turned up'],
    ['Last one didnt turn up either', 'turn up'],
    ['Please dont let me down this time', 'dont let me down'],
    ["Please don't let me down this time", "don't let me down"],
    ['Please dnot let me down this time', 'dnot let me down'],
    ['The last man did not turn up', 'did not turn up'],
    ["The last man didn't turn up", "didn't turn up"],
    ['The last man didnt turn up', 'didnt turn up'],
    ['He has not turned up twice', 'has not turned up'],
    ['The painter did not show up', 'did not show up'],
    ['The painter hasnt shown up', 'hasnt shown up'],
    ['The last man did not even turn up', 'did not even turn up'],
    ["The last man didn't even turn up", "didn't even turn up"],
    ['He did not bother to turn up', 'did not bother to turn up'],
    ["He didn't bother to turn up", "didn't bother to turn up"],
    ['He has not been reliable', 'has not been reliable'],
    ["He hasn't been reliable", "hasn't been reliable"],
    ['Last one never even turned up', 'never even turned up'],
    ['Please will not let me down', 'will not let me down'],
    ['He did not even turn up', 'did not even turn up'],
    ['He do not even turn up', 'do not even turn up'],
    ["He don't even turn up", "don't even turn up"],
    ['He dont even turn up', 'dont even turn up'],
    ['They are not reliable', 'are not reliable'],
    ["They aren't reliable", "aren't reliable"],
    ['They arent reliable', 'arent reliable'],
    ["Please won't let me down", "won't let me down"],
  ])('reads turning up from %j, confirmed and not as a denial', (text, quote) => {
    const got = read(text, 'reliability', quote);
    expect(got.left).toEqual([]);
    expect(got.held).toMatchObject({ value: 'reliability', status: 'confirmed' });
    expect(got.directives.concernAnswers).toEqual(['reliability']);
  });

  it.each([
    ['The last job was not done properly', 'not done properly'],
    ["The last job wasn't done properly", "wasn't done properly"],
    ['The last job wasnt done properly', 'wasnt done properly'],
    ['The last job was never done properly', 'never done properly'],
    ['The last man did not do it right', 'did not do it right'],
    ['The last man didnt do it right', 'didnt do it right'],
    ['The job has not been done properly', 'has not been done properly'],
    ["The job hasn't been done properly", "hasn't been done properly"],
    ['The last man did not do a proper job', 'did not do a proper job'],
    ["The last man didn't do a proper job", "didn't do a proper job"],
    ['They are not done properly', 'are not done properly'],
    ["They aren't done properly", "aren't done properly"],
    ['They do not do a proper job', 'do not do a proper job'],
    ["They don't do a proper job", "don't do a proper job"],
    ['That was not a proper job', 'not a proper job'],
    ["That wasn't a proper job", "wasn't a proper job"],
  ])('reads done properly from the failure %j, confirmed and not as a denial', (text, quote) => {
    const got = read(text, 'workmanship', quote);
    expect(got.left).toEqual([]);
    expect(got.held).toMatchObject({ value: 'workmanship', status: 'confirmed' });
    expect(got.directives.concernAnswers).toEqual(['workmanship']);
  });

  it('keeps a denied worry out of what the page acts on, spelled either way', () => {
    for (const [text, quote] of [
      ['I am not worried about it being done properly', 'done properly'],
      ['Im not wrried abuot it beng dnoe propery', 'dnoe propery'],
      ['I am not worried you will do it right', 'do it right'],
    ] as const) {
      const got = read(text, 'workmanship', quote);
      expect(got.held).toMatchObject({ value: 'workmanship', status: 'supported', confidenceBand: 'low' });
      expect(got.directives.concernAnswers).toEqual([]);
    }
  });

  it.each([
    [
      'Cowboys botched my fence and one was a no show, so I want a proper job by someone reliable.',
      'I want a proper job',
      'by someone reliable',
    ],
    [
      'Cowbyos bothced my fnece and one was a no sho, so i want a propre job by sumone reliabel.',
      'i want a propre job',
      'by sumone reliabel',
    ],
  ])('reads both worries said together in %j, neither held back by the other', (text, work, turn) => {
    const a = read(text, 'workmanship', work);
    const b = read(text, 'reliability', turn);
    expect(a.held).toMatchObject({ value: 'workmanship', status: 'confirmed' });
    expect(b.held).toMatchObject({ value: 'reliability', status: 'confirmed' });
    expect(a.directives.concernAnswers).toEqual(['workmanship']);
    expect(b.directives.concernAnswers).toEqual(['reliability']);
  });

  it.each([
    ["The last job wasn't done properly and he never showed", 'never showed'],
    ['The last job wasnt done propery and he never showd', 'never showd'],
  ])('reads turning up beside a negated done-properly failure in %j', (text, quote) => {
    const got = read(text, 'reliability', quote);
    expect(got.held).toMatchObject({ value: 'reliability', status: 'confirmed' });
    expect(got.directives.concernAnswers).toEqual(['reliability']);
  });

  it('keeps a denied turning-up worry out of what the page acts on', () => {
    const got = read('I am not worried you will turn up', 'reliability', 'turn up');
    expect(got.held).toMatchObject({ value: 'reliability', status: 'supported', confidenceBand: 'low' });
    expect(got.directives.concernAnswers).toEqual([]);
  });

  it('leads the guarantee with the promise the worry asks about and moves nothing else', () => {
    expect(guaranteeLedBy(STANDARD_GUARANTEE_ORDER, ['reliability'])).toEqual([
      'refund_if_we_cancel',
      'put_right',
      'fixed_price',
      'pay_after',
      'vetted',
      'invoice_record',
      'tidy_up',
    ]);
    expect(
      guaranteeLedBy(
        ['vetted', 'fixed_price', 'put_right', 'refund_if_we_cancel'],
        ['reliability', 'workmanship'],
      ),
    ).toEqual(['put_right', 'refund_if_we_cancel', 'vetted', 'fixed_price']);
    expect(guaranteeLedBy(['vetted', 'fixed_price'], ['workmanship'])).toEqual(['vetted', 'fixed_price']);
    expect(guaranteeLedBy(STANDARD_GUARANTEE_ORDER, ['timing'])).toEqual([...STANDARD_GUARANTEE_ORDER]);
  });

  it('puts the promise first on a letting agent’s order and never touches the price words', () => {
    const { file, turn } = openConversation(
      { text: 'This is for a flat I manage for a client, and I need someone who turns up' },
      deps,
    );
    const said = (dimension: 'property' | 'concerns', value: string, quote: string) => ({
      turnId: turn.id,
      dimension,
      value,
      quote,
      basis: 'said' as const,
      polarity: 'asserted' as const,
      speaker: 'customer' as const,
      message: 1,
    });
    recordCustomerPicture(
      file,
      [
        said('property', 'managing_agent', 'a flat I manage for a client'),
        said('concerns', 'reliability', 'someone who turns up'),
      ],
      deps,
    );
    const { guaranteeOrder, leadWith, ...rest } = presentationOf(file);
    expect(guaranteeOrder.slice(0, 2)).toEqual(['refund_if_we_cancel', 'vetted']);
    expect(leadWith).toBe('scope_certainty');
    expect(JSON.stringify(rest)).not.toMatch(/price|pence|£/i);
  });
});
