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

// Intent: HAO-1940 milestone 4, part loop-view. The founder or Ben opens Oversee's Loop on a phone, sees
// the eight stages of the growth loop in one column, each saying who runs it, and a job named under a
// stage opens its work record.
test('Ben reads the growth loop on Oversee, one column on a phone, and opens a job from a stage', async ({
  page,
}) => {
  await page.addInitScript(() => localStorage.setItem('iphone-person', 'operator'));
  await page.goto('/desk/oversee');
  await page.getByRole('group', { name: 'Oversee view' }).getByRole('button', { name: 'Loop' }).tap();

  const stages = page.getByRole('list', { name: 'Growth loop' }).getByRole('listitem');
  await expect(stages).toHaveCount(8);
  expect(await Promise.all((await stages.all()).map((stage) => stage.getAttribute('aria-label')))).toEqual([
    'Outreach',
    'Enquiry',
    'Quote',
    'Booking',
    'Job',
    'Payment',
    'Review',
    'Repeat',
  ]);
  await expect(page.getByLabel('Loop summary')).toContainText('of 16 card kinds still reach a person');

  const lefts = new Set<number>();
  for (const stage of await stages.all()) lefts.add(Math.round((await stage.boundingBox())!.x));
  expect(lefts.size).toBe(1);
  // The loop is not closed in the fixture: at least one stage is not run by a skill.
  await expect(page.getByText(/^(The rules|Switched off)$/).first()).toBeVisible();

  await page
    .getByRole('button', { name: /this week$/ })
    .first()
    .tap();
  const lastJob = page.locator('[aria-label$="last job"] button').first();
  await lastJob.tap();
  await expect(page.getByRole('region', { name: 'Work record' })).toBeVisible();
});
