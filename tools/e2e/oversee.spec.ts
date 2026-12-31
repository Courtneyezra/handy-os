import { expect, test } from '@playwright/test';

// Intent: HAO-1774 part oversee-live. Ben opens Oversee on his phone beside today's desk: the live
// commitments, one column, each under the filter it belongs to.
test('Ben reads every live commitment on Oversee, one column on a phone, and filters them', async ({
  page,
}) => {
  await page.addInitScript(() => localStorage.setItem('iphone-person', 'operator'));
  await page.goto('/desk/oversee');
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Everything Handy has promised');
  // Oversee opens on Work by skill; the commitments are its second view.
  await page.getByRole('group', { name: 'Oversee view' }).getByRole('button', { name: 'Commitments' }).tap();

  const list = page.getByRole('list', { name: 'Commitments' });
  const cards = list.getByRole('listitem');
  await expect(cards.first()).toBeVisible();
  const all = await cards.count();
  expect(all).toBeGreaterThan(1);

  // One column: every card starts at the same left edge and none sits beside another.
  const boxes: { x: number; right: number }[] = [];
  for (const card of await cards.all()) {
    const r = (await card.boundingBox())!;
    boxes.push({ x: Math.round(r.x), right: Math.round(r.x + r.width) });
  }
  expect(new Set(boxes.map((b) => b.x)).size).toBe(1);
  const width = page.viewportSize()!.width;
  for (const b of boxes) expect(b.right).toBeLessThanOrEqual(width);

  // Every filter's count is the cards it shows, and the three parts make the whole.
  const bar = page.getByRole('group', { name: 'Filter commitments' });
  const counts: Record<string, number> = {};
  for (const name of ['Needs a person', 'Waiting on others', 'Closed']) {
    const button = bar.getByRole('button', { name: new RegExp(`^${name} \\d+$`) });
    await button.tap();
    await expect(button).toHaveAttribute('aria-pressed', 'true');
    counts[name] = Number((await button.textContent())!.match(/(\d+)$/)![1]);
    await expect(cards).toHaveCount(counts[name]!);
  }
  expect(Object.values(counts).reduce((a, b) => a + b, 0)).toBe(all);
  expect(counts['Closed']).toBeGreaterThan(0);

  // Today's desk is still where it was.
  await page.goto('/desk');
  await expect(page.getByRole('region', { name: 'Needs you', exact: true })).toBeVisible();
});
