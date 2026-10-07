/**
 * Where an inbound call goes next. Pure: the assignee, then the business handset, then the one
 * text. A number that is missing, or that is the business number the customer already dialled, is
 * not a leg.
 */

export type InboundLeg = 'assignee' | 'business' | 'text';

export interface InboundNumbers {
  /** The assigned handyman's number, or null when there is nobody to ring. */
  assignee: string | null;
  /** The office handset, or null when none is configured. */
  business: string | null;
}

/** A number that can be dialled as its own leg: present, and not a number already on the call. */
export function diallable(number: string | null, ...avoid: Array<string | null>): string | null {
  if (!number || avoid.includes(number)) return null;
  return number;
}

/**
 * The next leg. `tried` is a leg that was dialled or that had no number, so it is not tried again.
 * A number `allowed` refuses is not a leg.
 */
export function nextInboundLeg(
  numbers: InboundNumbers,
  tried: { assignee: boolean; business: boolean },
  businessCallerId: string,
  allowed: (number: string) => boolean = () => true,
): InboundLeg {
  const assignee = diallable(numbers.assignee, businessCallerId);
  const business = diallable(numbers.business, businessCallerId, assignee);
  if (!tried.assignee && assignee && allowed(assignee)) return 'assignee';
  if (!tried.business && business && allowed(business)) return 'business';
  return 'text';
}
