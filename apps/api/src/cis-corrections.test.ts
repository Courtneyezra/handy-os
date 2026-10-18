import { afterAll, beforeAll, expect, it } from 'vitest';
import { withBusiness, type BusinessScope } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type TestDatabase,
  type SeededBusinesses,
} from '@handy-os/db/testing';
import { HandymanStatementsView } from '@handy-os/contracts';
import {
  approvePayout,
  markPayoutPaid,
  issueCisStatements,
  cisStatementsFor,
  cisReturnFor,
  setMoneySetting,
  setPayoutRecipient,
  runWeeklyPayouts,
  createRecordedBankProvider,
} from '@handy-os/money';
import { signedOffJob, TEST } from '@handy-os/money/testing';
import { handymanStatements } from './job-money';

let t: TestDatabase;
let seeded: SeededBusinesses;
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
}, 180_000);
afterAll(() => t.close());

it('preserves issued versions and corrects late manual and recovered bank payments', async () => {
  const business = seeded.first;
  const partyId = business.parties.contractor;
  const issuedAt = new Date('2026-11-06T07:00:00Z');
  const first = <T>(work: (scope: BusinessScope) => Promise<T>) => withBusiness(t.db, business, work);
  const prepare = () =>
    first(async (scope) => {
      const { jobId } = await signedOffJob(scope, business, { contractorPartyId: partyId });
      return approvePayout(scope, {
        jobId,
        contractorPartyId: partyId,
        labourPence: 5000,
        materialsPence: 1200,
        signedOffAt: new Date('2026-10-12T16:00:00Z'),
        by: TEST,
      });
    });
  await first((scope) => setMoneySetting(scope, 'cis.employer_reference', '000/XX00000', TEST));
  await first((scope) =>
    markPayoutPaid(scope, {
      payoutId: business.payoutId,
      provider: 'manual_bank_transfer',
      providerReference: 'seed',
      paidAt: new Date('2026-10-16T12:00:00Z'),
      by: TEST,
    }),
  );
  const originalPayout = await prepare();
  await first((scope) =>
    markPayoutPaid(scope, {
      payoutId: originalPayout.payoutId,
      provider: 'manual_bank_transfer',
      providerReference: 'first',
      paidAt: new Date('2026-10-16T12:00:00Z'),
      by: TEST,
    }),
  );
  await first((scope) => issueCisStatements(scope, { asOf: '2026-11-06', at: issuedAt, by: TEST }));
  const [original] = await first((scope) => cisStatementsFor(scope, partyId));
  expect(original).toMatchObject({ version: 1, current: true, payments: 1 });

  const late = await prepare();
  await first((scope) =>
    markPayoutPaid(scope, {
      payoutId: late.payoutId,
      provider: 'manual_bank_transfer',
      providerReference: 'late',
      paidAt: new Date('2026-10-30T12:00:00Z'),
      by: TEST,
    }),
  );
  await first((scope) =>
    issueCisStatements(scope, { asOf: '2026-11-07', at: new Date('2026-11-07T07:00:00Z'), by: TEST }),
  );
  const versions = (await first((scope) => cisStatementsFor(scope, partyId))).filter(
    (statement) => statement.taxMonthStartsOn === '2026-10-06',
  );
  expect(versions).toHaveLength(2);
  expect(versions[0]).toMatchObject({
    version: 2,
    current: true,
    payments: 2,
    grossPence: 12400,
    materialsPence: 2400,
    deductedPence: 2000,
  });
  expect(versions[0]!.document.payments.map((p) => p.payoutId)).toContain(late.payoutId);
  expect(versions[1]).toEqual({ ...original, current: false });

  const bankPayout = await prepare();
  await first((scope) =>
    setPayoutRecipient(scope, { partyId, provider: 'revolut', recipientReference: 'cp_test_late', by: TEST }),
  );
  const unknown = await runWeeklyPayouts(
    t.db,
    business,
    { weekEndingOn: '2026-10-30', now: new Date('2026-10-30T07:00:00Z') },
    { provider: createRecordedBankProvider({ provider: 'revolut', transfers: [] }) },
  );
  expect(unknown.unknown.map((p) => p.payoutId)).toContain(bankPayout.payoutId);
  const recovered = await runWeeklyPayouts(
    t.db,
    business,
    { weekEndingOn: '2026-11-13', now: new Date('2026-11-13T07:00:00Z') },
    {
      provider: createRecordedBankProvider(
        {
          provider: 'revolut',
          transfers: [{ status: 'succeeded', reference: 'bank_recovered', recipient: 'cp_test_late' }],
        },
        { now: () => new Date('2026-10-30T07:00:00Z') },
      ),
    },
  );
  expect(recovered.sent.map((p) => p.payoutId)).toContain(bankPayout.payoutId);
  const corrected = await first((scope) => cisStatementsFor(scope, partyId));
  const current = corrected.find((s) => s.taxMonthStartsOn === '2026-10-06' && s.current)!;
  expect(current).toMatchObject({
    version: 3,
    payments: 3,
    grossPence: 18600,
    materialsPence: 3600,
    deductedPence: 3000,
  });
  expect(corrected.find((s) => s.id === original!.id)).toEqual({ ...original, current: false });
  const monthlyReturn = await first((scope) => cisReturnFor(scope, '2026-10-30'));
  expect(monthlyReturn.rows.find((row) => row.partyId === partyId)).toMatchObject({
    grossPence: current.grossPence,
    materialsPence: current.materialsPence,
    deductedPence: current.deductedPence,
  });
  const view = HandymanStatementsView.parse(await first((scope) => handymanStatements(scope, partyId)));
  expect(
    view.monthly.filter((s) => s.taxMonthStartsOn === '2026-10-06').map((s) => [s.version, s.current]),
  ).toEqual([
    [3, true],
    [2, false],
    [1, false],
  ]);
  const retry = await first((scope) =>
    issueCisStatements(scope, { asOf: '2026-11-14', at: new Date('2026-11-14T07:00:00Z'), by: TEST }),
  );
  expect(retry.issued).toEqual([]);
});
