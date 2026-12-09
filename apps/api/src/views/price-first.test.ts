/**
 * The founder's weekly price-first comparison (HAO-846): drafts recorded by the price-first test, read
 * through the real event record on the embedded database. Invented quotes; no keys and no network.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { agentActor, systemActor, type EventPayload, type EventType } from '@handy-os/contracts';
import { appendEvent, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { priceFirstView } from './price-first';

let t: TestDatabase;
let seeded: SeededBusinesses;
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
}, 120_000);
afterAll(() => t.close());

const now = new Date('2026-12-09T12:00:00Z');
const daysAgo = (n: number) => new Date(now.getTime() - n * 86_400_000);

async function record<T extends EventType>(
  business: SeededBusinesses['first'],
  type: T,
  when: Date,
  payload: EventPayload<T>,
  subjectId = randomUUID(),
) {
  await withBusiness(t.db, business, (scope) =>
    appendEvent(scope, {
      type,
      actor: type.startsWith('quote.price') ? systemActor('price-first-test') : agentActor('quote'),
      subjectId,
      payload,
      idempotencyKey: `price-first-view:${randomUUID()}`,
      occurredAt: when,
    }),
  );
  return subjectId;
}

/** A draft at 10000 pence with its recorded questions; a later version at `laterTotal` when given. */
async function draft(
  business: SeededBusinesses['first'],
  when: Date,
  questions: Array<{ swingBp: number | null; twoAnswers: boolean; asked: boolean }>,
  laterTotal?: number,
) {
  const quoteId = randomUUID();
  const versionId = await record(business, 'quote.version_drafted', when, {
    quoteId,
    versionNo: 1,
    totalPence: 10_000,
    depositPence: 2_000,
  });
  await record(
    business,
    'quote.price_first_recorded',
    when,
    { quoteId, questions: questions.map((q) => ({ impact: 'medium' as const, ...q })) },
    versionId,
  );
  if (laterTotal !== undefined)
    await record(business, 'quote.version_drafted', new Date(when.getTime() + 3_600_000), {
      quoteId,
      versionNo: 2,
      totalPence: laterTotal,
      depositPence: 2_000,
    });
}

it('tallies the week, says whether skipped questions moved the price, and keeps businesses apart', async () => {
  const b = seeded.first;
  // Skippable at 5% (3% swing), the desk asked it, and the later version moved 12%.
  await draft(b, daysAgo(1), [{ swingBp: 300, twoAnswers: false, asked: true }], 11_200);
  // Skippable, the later version moved 2%: the skip was safe.
  await draft(b, daysAgo(2), [{ swingBp: 300, twoAnswers: false, asked: true }], 10_200);
  // Big (15%) and not asked by the desk: price-first adds it.
  await draft(b, daysAgo(3), [{ swingBp: 1_500, twoAnswers: false, asked: false }]);
  // Three weeks ago: in the test window, not in the week.
  await draft(b, daysAgo(20), [{ swingBp: 300, twoAnswers: false, asked: true }]);
  // The other business's draft is never read.
  await draft(seeded.second, daysAgo(1), [{ swingBp: 5_000, twoAnswers: false, asked: true }]);

  const view = await withBusiness(t.db, b, (scope) => priceFirstView(scope, now));
  expect(view.week.drafts).toBe(3);
  expect(view.test.drafts).toBe(4);
  const five = view.week.lines.find((l) => l.line === 0.05)!;
  expect(five).toMatchObject({
    questions: 3,
    wouldAsk: 1,
    asked: 2,
    skipped: 2,
    addedByPriceFirst: 1,
    skippedDrafts: 2,
    skippedMoved: 1,
    skippedUnread: 0,
  });
  // At 20% the 12% move is under the line, so no skipped draft counts as moved.
  expect(view.week.lines.find((l) => l.line === 0.2)).toMatchObject({ wouldAsk: 0, skippedMoved: 0 });
  expect(view.test.lines.find((l) => l.line === 0.05)).toMatchObject({ skippedUnread: 1 });
  expect(view.week.minorEditShare).toBeNull();
});
