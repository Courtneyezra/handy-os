/** Ben's Today screen as the journeys use it on a phone: one column at a time (rulings 98 and 288). */
import { expect, type Locator, type Page } from '@playwright/test';

/** The card in front of Ben. */
export const deskCard = (page: Page) => page.getByRole('region', { name: 'Needs you', exact: true });

/**
 * Ben's Today screen at /desk, with one card found among the rows waiting on him. A row is one
 * customer's stack (the founder, 23 Nov 2026): it brings up one card holding all of that customer's
 * cards, the first open and the older ones folded. The rows are tried in turn; every fold is opened,
 * the outer one first, and the card is found by what it says. What only the whole card says (its
 * heading, the job under it) is about the stack's first card. Returns that card alone, so what is done
 * next is done to it.
 */
export async function openDeskCard(
  page: Page,
  matches: (within: Page | Locator) => Locator,
): Promise<Locator> {
  await page.goto('/desk');
  const activity = page.getByRole('button', { name: /^Activity/ });
  const waiting = page.getByRole('region', { name: 'Waiting on you', exact: true });
  // The invoices and the settings stand in the same list and bring up no customer's cards.
  const rows = waiting
    .getByRole('list')
    .getByRole('button')
    .filter({ hasNotText: /Opening invoices|Settings to co-sign|Payments due|Knowledge base/ });
  const openActivity = async () => {
    await activity.tap();
    await expect(rows.first()).toBeVisible();
    const rest = waiting.getByRole('button', { name: /^Show all/ });
    if ((await rest.count()) > 0) await rest.tap();
  };
  await openActivity();
  const total = await rows.count();
  const card = deskCard(page);
  for (let index = 0; index < total; index += 1) {
    if (index > 0) await openActivity();
    await rows.nth(index).tap();
    await expect(card).toBeVisible();
    for (const fold of ['details.dv-older', 'details.dv-more']) {
      const shut = card.locator(`${fold}:not([open]) > summary`);
      while ((await shut.count()) > 0) await shut.first().tap();
    }
    const cards = card.locator('.dk-decide > .dv-slim, .dk-decide > .dv-older > ol > li');
    const said = cards.filter({ has: matches(page) });
    if ((await said.count()) > 0) return said.first();
    if ((await matches(card).count()) > 0) return cards.first();
  }
  throw new Error('No card waiting on Ben matches');
}
