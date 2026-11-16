import { describe, expect, it } from 'vitest';
import { handymanEditLimits, validateQuoteEdit } from './quote-edit';

const base = ['line_1', 'line_2'];
const errorsOf = (body: unknown) => {
  const result = validateQuoteEdit(body, base);
  return result.ok ? [] : result.errors;
};

describe('validateQuoteEdit', () => {
  it('accepts a change of time, materials, wording and lines', () => {
    const result = validateQuoteEdit(
      {
        lines: [
          {
            lineKey: 'line_1',
            minutes: 70,
            materials: [{ skuCode: 'MAT-PTFE', quantity: 2 }],
            assumptions: ['valve works'],
            notIncluded: ['making good'],
          },
          { lineKey: 'line_2', remove: true },
          { lineKey: 'new_1', add: { title: 'Ease the back door', category: 'door_fitting', minutes: 45 } },
          {
            lineKey: 'new_2',
            add: { skuCode: 'SEAL-BATH-01' },
            materials: [{ skuCode: 'MAT-SILICONE-WHT', quantity: 1 }],
          },
        ],
      },
      base,
    );
    expect(result.ok).toBe(true);
    expect(validateQuoteEdit(undefined, base)).toEqual({ ok: true, edit: { lines: [] } });
    expect(validateQuoteEdit({ lines: [] }, base).ok).toBe(true);
  });

  it('refuses a typed price before it reads anything else, wherever it is and whatever it is called', () => {
    for (const line of [
      { lineKey: 'line_1', pricePence: 9_000 },
      { lineKey: 'line_1', finalPence: 9_000 },
      { lineKey: 'line_1', labourPence: 9_000 },
      { lineKey: 'line_1', materials: [{ skuCode: 'MAT-PTFE', quantity: 1, unitCostPence: 1 }] },
      { lineKey: 'line_1', price: 90 },
      {
        lineKey: 'new_1',
        add: { title: 'Ease the back door', category: 'door_fitting', minutes: 45, total: 60 },
      },
      { lineKey: 'line_1', assumptions: ['charge her £90 for this'] },
    ]) {
      const errors = errorsOf({ lines: [line] });
      expect(errors, JSON.stringify(line)).toHaveLength(1);
      expect(errors[0]).toMatch(/^A price is never typed: remove lines\[0\]/);
    }
    expect(errorsOf({ lines: [], totalPence: 1 })[0]).toMatch(/remove totalPence/);
  });

  it('refuses a field it does not know, a time or a quantity out of range, and words that run on', () => {
    expect(errorsOf({ lines: [{ lineKey: 'line_1', approved: true }] })[0]).toMatch(/Unrecognized key/);
    expect(errorsOf({ lines: [{ lineKey: 'line_1', minutes: 0 }] })).toHaveLength(1);
    expect(errorsOf({ lines: [{ lineKey: 'line_1', minutes: 6_001 }] })).toHaveLength(1);
    expect(errorsOf({ lines: [{ lineKey: 'line_1', minutes: 62.5 }] })).toHaveLength(1);
    expect(
      errorsOf({ lines: [{ lineKey: 'line_1', materials: [{ skuCode: 'MAT-PTFE', quantity: 501 }] }] }),
    ).toHaveLength(1);
    expect(
      errorsOf({ lines: [{ lineKey: 'line_1', materials: [{ skuCode: '', quantity: 1 }] }] }),
    ).toHaveLength(1);
    expect(errorsOf({ lines: [{ lineKey: 'line_1', notIncluded: ['x'.repeat(121)] }] })).toHaveLength(1);
    expect(
      errorsOf({
        lines: [{ lineKey: 'new_1', add: { title: 'x'.repeat(161), category: 'other', minutes: 30 } }],
      }),
    ).toHaveLength(1);
    expect(
      errorsOf({
        lines: [{ lineKey: 'new_1', add: { title: 'Paint', category: 'not_a_category', minutes: 30 } }],
      }),
    ).toHaveLength(1);
  });

  it('accounts for every line: no duplicates, no unknown line without saying what it is, at least one line left', () => {
    expect(
      errorsOf({
        lines: [
          { lineKey: 'line_1', minutes: 50 },
          { lineKey: 'line_1', minutes: 60 },
        ],
      }),
    ).toEqual(['Line line_1 appears twice.']);
    expect(errorsOf({ lines: [{ lineKey: 'line_9', minutes: 50 }] })).toEqual([
      'Line line_9 is not on this quote. To add a line, say what it is.',
    ]);
    expect(errorsOf({ lines: [{ lineKey: 'line_1', add: { skuCode: 'SEAL-BATH-01' } }] })).toEqual([
      'Line line_1 is already on this quote, so it cannot be added.',
    ]);
    expect(errorsOf({ lines: [{ lineKey: 'line_1', remove: true, minutes: 50 }] })).toEqual([
      'Line line_1 is being removed, so it takes no other change.',
    ]);
    expect(
      errorsOf({
        lines: [
          { lineKey: 'line_1', remove: true },
          { lineKey: 'line_2', remove: true },
        ],
      }),
    ).toEqual(['Every line was removed. A quote needs at least one line.']);
    expect(
      errorsOf({
        lines: [
          {
            lineKey: 'line_1',
            materials: [
              { skuCode: 'MAT-PTFE', quantity: 1 },
              { skuCode: 'MAT-PTFE', quantity: 2 },
            ],
          },
        ],
      }),
    ).toEqual(['Line line_1: MAT-PTFE is listed twice. Give it once with the whole quantity.']);
    // Removing both and adding one leaves a line.
    expect(
      validateQuoteEdit(
        {
          lines: [
            { lineKey: 'line_1', remove: true },
            { lineKey: 'line_2', remove: true },
            { lineKey: 'n', add: { skuCode: 'SEAL-BATH-01' } },
          ],
        },
        base,
      ).ok,
    ).toBe(true);
  });
});

describe('handymanEditLimits (PRD requirement 17)', () => {
  const held = [
    {
      lineKey: 'line_1',
      assumptions: ['Isolation valve works'],
      notIncluded: ['Tiling'],
      scopeSteps: ['Isolate water: turn off the supply under the sink'],
    },
    { lineKey: 'line_2', assumptions: [], notIncluded: [] },
  ];
  it('lets him change a line’s time and its materials, and send the wording back unchanged', () => {
    expect(
      handymanEditLimits(
        {
          lines: [
            {
              lineKey: 'line_1',
              minutes: 75,
              assumptions: ['Isolation valve works'],
              notIncluded: ['Tiling'],
              steps: ['Isolate water: turn off the supply under the sink'],
            },
            { lineKey: 'line_2', materials: [{ skuCode: 'MAT-PTFE', quantity: 2 }] },
          ],
        },
        held,
      ),
    ).toEqual([]);
  });
  it('refuses adding, removing or rewording a line, each with the reason', () => {
    expect(
      handymanEditLimits(
        {
          lines: [
            { lineKey: 'line_1', assumptions: ['No valve'] },
            { lineKey: 'line_2', steps: ['Fit valve: add an isolation valve first'] },
            { lineKey: 'line_2', remove: true },
            { lineKey: 'new_1', add: { skuCode: 'SEAL-BATH-01' } },
          ],
        },
        held,
      ),
    ).toEqual([
      'Line line_1: the wording is the quote’s; you change the time and the materials.',
      'Line line_2: the wording is the quote’s; you change the time and the materials.',
      'Line line_2: you change the time and the materials; to take a line off, ask Ben.',
      'Line new_1: you change the time and the materials; to add work, ask Ben.',
    ]);
  });
});
