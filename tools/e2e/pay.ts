/**
 * Paying a booking in place, as she does on the quote page: Stripe's published test cards typed into
 * the fake provider's card fields (`apps/web/e2e/fakePayments.ts`). Never a real card number.
 */
import type { Locator, Page } from '@playwright/test';

/** Stripe's published test cards (stripe.com/docs/testing). */
export const TEST_CARDS = {
  visa: '4242 4242 4242 4242',
  declined: '4000 0000 0000 0002',
  threeDSecure: '4000 0027 6000 3184',
} as const;

/** Type a test card into the open sheet's card fields. */
export async function typeTestCard(where: Page | Locator, card: string = TEST_CARDS.visa): Promise<void> {
  const number = where.getByLabel('Card number');
  await number.fill(card);
  await where.getByLabel('Expiry').fill('12 / 34');
  await where.getByLabel('Security code').fill('123');
}
