import { describe, expect, it } from 'vitest';
import { diallable, nextInboundLeg } from './call-routing';

const BUSINESS = '+447700900290';
const ASSIGNEE = '+447700900100';
const OFFICE = '+441632960010';

describe('the inbound ladder', () => {
  const numbers = { assignee: ASSIGNEE, business: OFFICE };

  it('rings the assignee, then the office, then sends the one text', () => {
    expect(nextInboundLeg(numbers, { assignee: false, business: false }, BUSINESS)).toBe('assignee');
    expect(nextInboundLeg(numbers, { assignee: true, business: false }, BUSINESS)).toBe('business');
    expect(nextInboundLeg(numbers, { assignee: true, business: true }, BUSINESS)).toBe('text');
  });

  it('skips a missing leg, and never rings the number the customer already called', () => {
    expect(
      nextInboundLeg({ assignee: null, business: OFFICE }, { assignee: false, business: false }, BUSINESS),
    ).toBe('business');
    expect(
      nextInboundLeg({ assignee: null, business: null }, { assignee: false, business: false }, BUSINESS),
    ).toBe('text');
    expect(
      nextInboundLeg(
        { assignee: BUSINESS, business: BUSINESS },
        { assignee: false, business: false },
        BUSINESS,
      ),
    ).toBe('text');
    expect(diallable(OFFICE, BUSINESS, OFFICE)).toBeNull();
    expect(diallable(OFFICE, BUSINESS)).toBe(OFFICE);
  });
});
