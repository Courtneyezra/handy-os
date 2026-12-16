// Intent: re-filing a moved-over line changes no pound. Two equal plumbing-only moved-over jobs, one
// re-filed and one not, are invoiced, paid for and signed off through the real writers; the stored
// invoice and payout rows (VAT, contractor pay, withholding, net) are the same. A job the cutover did
// not write keeps its own treatment, with no withholding.
import { afterAll, beforeAll, expect, it } from 'vitest';
import { partyActor, systemActor } from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import { createTestDatabase, seedTestBusinesses, type TestDatabase } from '@handy-os/db/testing';
import { transitionJobStage } from '@handy-os/desk';
import {
  acceptContractorAgreement,
  issueInvoice,
  pricedLinesOfQuote,
  setContractorTaxProfile,
  setMoneySetting,
  signOffJob,
} from '@handy-os/money';
import { pay } from '@handy-os/money/testing';
import { addTestHandyman, addTestJob } from '@handy-os/orchestration/testing';
import {
  importedLinesToRefile,
  loadQuoteVersion,
  recordImportedQuote,
  refileImportedLine,
} from '@handy-os/quoting';
import { createHash, randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { appendEvent, schema } from '@handy-os/db';
import { payAmounts } from './job-money';

const NOW = new Date('2026-11-30T10:00:00Z');
let t: TestDatabase;
let contractor: string;
let seeded: Awaited<ReturnType<typeof seedTestBusinesses>>;
const by = systemActor('test');

beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  contractor = await addTestHandyman(t.db, seeded.first, { skills: ['general'], now: NOW, days: [] });
  await withBusiness(t.db, seeded.first, async (scope) => {
    await setMoneySetting(scope, 'cis.employer_reference', '000/XX00000', by);
    await setContractorTaxProfile(scope, {
      partyId: contractor,
      legalName: 'Ravi Example',
      address: { line1: '3 Test Street', town: 'Nottingham', postcode: 'NG5 2BB' },
      cisStatus: 'registered_net',
      utr: '1234567890',
      cisVerificationReference: 'V0000000001',
      cisVerifiedAt: NOW,
      by,
    });
    await acceptContractorAgreement(scope, {
      partyId: contractor,
      acceptedAt: NOW,
      by: partyActor(contractor),
    });
  });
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

/**
 * The job invoiced from its stored version, paid in full, finished and signed off through the real
 * writers, then read back from the rows they wrote.
 */
async function storedMoney(jobId: string, versionId: string) {
  return withBusiness(t.db, seeded.first, async (scope) => {
    const version = (await loadQuoteVersion(scope, versionId))!;
    const invoice = await issueInvoice(scope, {
      jobId,
      lines: pricedLinesOfQuote(version.lines),
      paymentOption: 'pay_in_full',
      by,
    });
    await pay(scope, invoice.invoiceId, invoice.dueOnAcceptancePence, NOW);
    if (invoice.balancePence > 0) await pay(scope, invoice.invoiceId, invoice.balancePence, NOW);
    for (const to of ['quoted', 'accepted', 'scheduled', 'in_progress', 'verifying', 'done'] as const)
      await transitionJobStage(scope, { jobId, to, by, evidence: 'fixture', at: NOW });
    // The two facts sign-off asks of the job besides its money: who it was assigned to, and the photos.
    const assignmentId = randomUUID();
    await scope.tx.insert(schema.assignments).values({
      id: assignmentId,
      businessId: scope.businessId,
      jobId,
      contractorPartyId: contractor,
      role: 'lead',
      assignedAt: NOW,
    });
    await appendEvent(scope, {
      type: 'assignment.made',
      actor: by,
      subjectId: assignmentId,
      payload: { jobId, contractorPartyId: contractor, role: 'lead' },
      idempotencyKey: `refile-money:assignment:${assignmentId}`,
      jobId,
    });
    const photoId = randomUUID();
    await scope.tx.insert(schema.documents).values({
      id: photoId,
      businessId: scope.businessId,
      kind: 'after',
      storageKey: `test/${photoId}.jpg`,
      contentHash: createHash('sha256').update(photoId).digest('hex'),
      durability: 'stored',
      retentionClass: 'job_record',
      jobId,
    });
    await appendEvent(scope, {
      type: 'document.recorded',
      actor: by,
      subjectId: photoId,
      payload: { kind: 'after' },
      idempotencyKey: `refile-money:document:${photoId}`,
      jobId,
    });
    const amounts = payAmounts(version, []);
    await signOffJob(scope, {
      jobId,
      contractorPartyId: contractor,
      labourPence: amounts.labourPence!,
      materialsPence: amounts.materialsPence,
      signedOffAt: NOW,
      by,
    });
    const [stored] = await scope.tx.select().from(schema.invoices).where(eq(schema.invoices.jobId, jobId));
    const [paid] = await scope.tx.select().from(schema.payouts).where(eq(schema.payouts.jobId, jobId));
    return {
      invoice: {
        totalGrossPence: stored!.totalGrossPence,
        vatPence: stored!.vatPence,
        cisInScope: stored!.cisInScope,
      },
      payout: {
        labourPence: paid!.labourPence,
        materialsPence: paid!.materialsPence,
        cisInScope: paid!.cisInScope,
        cisDeductionPence: paid!.cisDeductionPence,
        vatPence: paid!.vatPence,
        netPence: paid!.netPence,
      },
    };
  });
}

async function refile(words: string) {
  const [line] = (await withBusiness(t.db, seeded.first, importedLinesToRefile)).filter(
    (l) => l.description === words,
  );
  return withBusiness(t.db, seeded.first, (scope) =>
    refileImportedLine(scope, {
      lineId: line!.lineId,
      category: 'plumbing_minor',
      subcategories: ['taps'],
      by,
    }),
  );
}

it('stores the same invoice and payout, withholding included, for a re-filed moved-over job as for one left as it was', async () => {
  const left = await importedJob('Fix the dripping kitchen tap');
  const moved = await importedJob('Fix the dripping bathroom tap');
  const leftMoney = await storedMoney(left.jobId, left.versionId);
  expect(await refile('Fix the dripping bathroom tap')).toBe('refiled');
  const movedMoney = await storedMoney(moved.jobId, moved.versionId);
  // The job was inside the scheme, so the withholding is real money, not a zero that matches by chance.
  expect(leftMoney.payout.cisInScope).toBe(true);
  expect(leftMoney.payout.cisDeductionPence).toBeGreaterThan(0);
  expect(leftMoney.payout.labourPence).toBe(9000); // 18,000 with VAT inside is 15,000 net, at the agreed 60%
  expect(movedMoney).toEqual(leftMoney);
});

it('keeps a job the cutover did not write outside the scheme, with no withholding', async () => {
  const ordinary = await importedJob('Fix the dripping utility tap');
  await refile('Fix the dripping utility tap');
  // A version no cutover wrote: the database's event guard is lifted for this one statement.
  await t.admin('set session_replication_role = replica');
  await t.admin(
    `update quote_versions set pricing = '{"handymanLabourSharePercent": 60}'::jsonb where id = $1`,
    [ordinary.versionId],
  );
  await t.admin('reset session_replication_role');
  const control = await storedMoney(ordinary.jobId, ordinary.versionId);
  expect(control.payout.cisInScope).toBe(false);
  expect(control.payout.cisDeductionPence).toBe(0);
});
