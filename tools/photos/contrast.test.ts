// Intent: the design foundation (the screen rebuild's piece 0): the photo command checks every text
// colour against its background at 4.5:1.
import { describe, expect, it } from 'vitest';
import { MINIMUM, textContrast, type Rgba } from './contrast';

const white: Rgba = [255, 255, 255, 1];

describe('the photo contrast check', () => {
  // #767676 is the lightest grey that passes on white (4.54); #777777 is just under (4.48).
  it('draws the line at 4.5 to 1', () => {
    expect(textContrast([0x76, 0x76, 0x76, 1], [white])).toBeGreaterThanOrEqual(MINIMUM);
    expect(textContrast([0x77, 0x77, 0x77, 1], [white])).toBeLessThan(MINIMUM);
  });

  it('measures see-through text and backgrounds as they are painted', () => {
    // Half-black over white paints as mid grey (#808080), which is 3.98 on white.
    expect(textContrast([0, 0, 0, 0.5], [white])).toBeCloseTo(3.98, 1);
    // White text on a half-black wash over white is on mid grey, not on black.
    expect(textContrast(white, [white, [0, 0, 0, 0.5]])).toBeCloseTo(3.98, 1);
    // An opaque layer hides what is under it.
    expect(
      textContrast(white, [
        [0, 0, 0, 1],
        [255, 255, 255, 1],
      ]),
    ).toBeCloseTo(1);
  });
});
