// Intent: re-filing a moved-over line changes no pound. A plumbing-only moved-over job, read from its
// stored rows before and after it is re-filed, gives the same invoice, VAT, contractor pay, withholding
// and net payout; an ordinary plumbing job (no cutover flag) keeps its own treatment, with no withholding.
import { afterAll, beforeAll, expect, it } from 'vitest';
import { systemActor } from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import { createTestDatabase, seedTestBusinesses, type TestDatabase } from '@handy-os/db/testing';
import { vatWithin } from '@handy-os/domain';
import { jobWithinCis, payoutAmounts, pricedLinesOfQuote } from '@handy-os/money';
import { addTestJob } from '@handy-os/orchestration/testing';
import {
  importedLinesToRefile,
  loadQuoteVersion,
  recordImportedQuote,
  refileImportedLine,
} from '@handy-os/quoting';
import { payAmounts } from './job-money';

let t: TestDatabase;
let seeded: Awaited<ReturnType<typeof seedTestBusinesses>>;
const by = systemActor('test');

beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
});
afterAll(() => t.close());

/** One moved-over plumbing job, its version stored as the cutover writes it. */
async function importedJob(words: string) {
  const jobId = await addTestJob(t.db, seeded.first, {
    customerPartyId: seeded.first.parties.customer,
    skills: ['general'],
    postcode: 'NG1 1AA',
  });
  const { versionId } = await withBusiness(t.db, seeded.first, (scope) =>
    recordImportedQuote(scope, {
      jobId,
      sourceKey: `test:refile-money:${jobId}`,
      standing: 'approved',
      approvedByPartyId: seeded.first.parties.operator,
      agreedLabourSharePercent: 60,
      lines: [
        { description: words, category: 'other', minutes: 90, labourPence: 18000, materialsPence: 2500 },
      ],
      depositPence: 0,
      by,
    }),
  );
  return { jobId, versionId };
}

/** What the invoice and the payout read from the stored version, with every figure the handyman is paid. */
async function moneyOf(versionId: string) {
  const version = (await withBusiness(t.db, seeded.first, (scope) => loadQuoteVersion(scope, versionId)))!;
  const priced = pricedLinesOfQuote(version.lines);
  const invoicePence = priced.reduce((sum, line) => sum + line.grossPence, 0);
  const vatPence = priced.reduce((sum, line) => sum + vatWithin(line.grossPence, line.vatRateBps), 0);
  const cisInScope = jobWithinCis(priced);
  const pay = payAmounts(version, []);
  const payout = (cisStatus: 'registered_net' | 'unverified') =>
    payoutAmounts({
      labourPence: pay.labourPence!,
      materialsPence: pay.materialsPence,
      cisInScope,
      cisStatus,
      contractorVatRegistered: false,
      businessVatRegistered: false,
    });
  return {
    invoicePence,
    vatPence,
    cisInScope,
    contractorLabourPence: pay.labourPence,
    net: payout('registered_net'),
    netUnverified: payout('unverified'),
  };
}

it('leaves the invoice, VAT, contractor pay, withholding and net payout as they were once the line is re-filed', async () => {
  const moved = await importedJob('Fix the dripping kitchen tap');
  const before = await moneyOf(moved.versionId);
  const [line] = (await withBusiness(t.db, seeded.first, importedLinesToRefile)).filter(
    (l) => l.description === 'Fix the dripping kitchen tap',
  );
  const done = await withBusiness(t.db, seeded.first, (scope) =>
    refileImportedLine(scope, {
      lineId: line!.lineId,
      category: 'plumbing_minor',
      subcategories: ['taps'],
      by,
    }),
  );
  expect(done).toBe('refiled');
  const after = await moneyOf(moved.versionId);
  // The old job was inside the scheme, so the withholding was real money, not a zero that matches by chance.
  expect(before.cisInScope).toBe(true);
  expect(before.net.cisDeductionPence).toBeGreaterThan(0);
  expect(after).toEqual(before);
});

it('keeps an ordinary plumbing job outside the scheme, whatever flag the model wrote on it', async () => {
  const ordinary = await importedJob('Fix the dripping utility tap');
  const [line] = (await withBusiness(t.db, seeded.first, importedLinesToRefile)).filter(
    (l) => l.description === 'Fix the dripping utility tap',
  );
  await withBusiness(t.db, seeded.first, (scope) =>
    refileImportedLine(scope, {
      lineId: line!.lineId,
      category: 'plumbing_minor',
      subcategories: ['taps'],
      by,
    }),
  );
  // A version no cutover wrote: the database's event guard is lifted for this one statement.
  await t.admin('set session_replication_role = replica');
  await t.admin(
    `update quote_versions set pricing = '{"handymanLabourSharePercent": 60}'::jsonb where id = $1`,
    [ordinary.versionId],
  );
  await t.admin('reset session_replication_role');
  const control = await moneyOf(ordinary.versionId);
  expect(control.cisInScope).toBe(false);
  expect(control.net.cisDeductionPence).toBe(0);
});
