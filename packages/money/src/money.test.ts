/**
 * Money end to end, on the working assumption that the business sells the job as principal: the
 * invoice and its VAT, the tax point at the deposit, the handyman's payout after sign-off with the
 * Construction Industry Scheme applied, his agreements, and every document built from what was paid.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { partyActor } from '@handy-os/contracts';
import { withBusiness, type BusinessScope } from '@handy-os/db';
import {
  createTestDatabase,
  failure,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import {
  acceptContractorAgreement,
  agreeSelfBilling,
  endSelfBilling,
  getContractorTaxProfile,
  latestAcceptedAgreement,
  reviewSelfBilling,
  selfBillingInForce,
  setContractorTaxProfile,
  type TaxProfile,
} from './contractors';
import {
  AgreementRequiredError,
  InvoiceExistsError,
  MissingDocumentFactError,
  OverpaymentError,
  PaymentMismatchError,
  PayoutNotDueError,
  SelfBillingAgreementRequiredError,
  TaxProfileRequiredError,
} from './errors';
import { invoiceBalance, issueInvoice, recordCustomerPayment } from './invoices';
import { accountBalance, trialBalance } from './ledger';
import { approvePayout, markPayoutPaid } from './payouts';
import { createFakePaymentProvider } from './provider';
import { renderDocument } from './render';
import {
  loadVatAccounting,
  MoneySettingError,
  readMoneySetting,
  setMoneySetting,
  setVatRegistration,
} from './settings';
import { jobStatementFor, monthlyCisStatementFor, thresholdWatchFor, yearSummaryFor } from './statements';
import {
  addCompletionPhoto,
  BLINDS_LINES,
  newJob,
  pay,
  REPAIR_LINES,
  signedOffJob,
  TEST,
  useVat,
} from './test-support';
import { pricedLine } from './vat';

let t: TestDatabase;
let seeded: SeededBusinesses;
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
});
afterAll(() => t.close());

const first = <T>(work: (scope: BusinessScope) => Promise<T>) => withBusiness(t.db, seeded.first, work);
const second = <T>(work: (scope: BusinessScope) => Promise<T>) => withBusiness(t.db, seeded.second, work);
const handyman = () => seeded.first.parties.contractor;
const joiner = () => seeded.first.parties.vatContractor;
const jobAccounts = async (scope: BusinessScope, jobId: string) =>
  Object.fromEntries(
    (await trialBalance(scope, { jobId }))
      .filter((r) => r.balancePence !== 0)
      .map((r) => [r.account, r.balancePence]),
  );

describe('VAT accounting is a fact of the business and a setting, not code', () => {
  it('charges no VAT until the business is registered', async () => {
    await second(async (scope) => {
      expect(await loadVatAccounting(scope)).toEqual({ scheme: 'not_registered' });
      // A scheme chosen ahead of registration changes nothing yet.
      await setMoneySetting(scope, 'vat.scheme', 'flat_rate', TEST);
      await setMoneySetting(scope, 'vat.flat_rate_bps', 950, TEST);
      expect(await loadVatAccounting(scope)).toEqual({ scheme: 'not_registered' });
    });
  });

  it('accounts on the standard basis once registered, and on the Flat Rate Scheme when that is set', async () => {
    await first(async (scope) => {
      expect(await setVatRegistration(scope, { vatNumber: 'GB000000000', by: TEST })).toEqual({
        changed: true,
      });
      expect(await setVatRegistration(scope, { vatNumber: 'GB000000000', by: TEST })).toEqual({
        changed: false,
      });
      expect(await loadVatAccounting(scope)).toEqual({ scheme: 'standard' });
      await setMoneySetting(scope, 'vat.scheme', 'flat_rate', TEST);
      await expect(loadVatAccounting(scope)).rejects.toBeInstanceOf(MoneySettingError);
      await setMoneySetting(scope, 'vat.flat_rate_bps', 950, TEST);
      expect(await loadVatAccounting(scope)).toEqual({ scheme: 'flat_rate', flatRateBps: 950 });
      // The first-year rate is a change of setting, not of code.
      expect(await setMoneySetting(scope, 'vat.flat_rate_bps', 850, TEST)).toEqual({ changed: true });
      expect(await setMoneySetting(scope, 'vat.flat_rate_bps', 850, TEST)).toEqual({ changed: false });
      expect(await loadVatAccounting(scope)).toEqual({ scheme: 'flat_rate', flatRateBps: 850 });
      expect(await readMoneySetting(scope, 'vat.flat_rate_bps')).toBe(850);
    });
    const events = await t.admin<{ type: string }>(
      `select type from events where business_id = $1 and type in ('business.vat_registration_changed', 'setting.changed') and actor = 'system:test'`,
      [seeded.first.businessId],
    );
    expect(events.map((e) => e.type).sort()).toEqual([
      'business.vat_registration_changed',
      'setting.changed',
      'setting.changed',
      'setting.changed',
    ]);
  });

  it('refuses a setting that is not what it should be', async () => {
    await expect(
      first((scope) => setMoneySetting(scope, 'vat.flat_rate_bps', 9.5, TEST)),
    ).rejects.toBeInstanceOf(MoneySettingError);
    await expect(
      first((scope) => setMoneySetting(scope, 'vat.scheme', 'not_registered' as 'standard', TEST)),
    ).rejects.toThrow(/not a valid value/);
    await expect(
      first((scope) =>
        setMoneySetting(
          scope,
          'insurance.policy',
          { insurer: 'Example Mutual', validFrom: '2026-12-31', validUntil: '2026-01-01', limits: ['Cover'] },
          TEST,
        ),
      ),
    ).rejects.toBeInstanceOf(MoneySettingError);
  });
});

describe('the invoice', () => {
  it('is issued from the accepted lines with the deposit, the VAT inside it and the scheme flag', async () => {
    await first(async (scope) => {
      await useVat(scope, 'standard');
      const jobId = await newJob(scope, seeded.first);
      const invoice = await issueInvoice(scope, {
        jobId,
        lines: REPAIR_LINES,
        paymentOption: 'deposit_then_balance',
        by: TEST,
      });
      expect(invoice).toMatchObject({
        totalGrossPence: 10100,
        vatPence: 1683,
        discountPence: 0,
        dueOnAcceptancePence: 4100,
        balancePence: 6000,
        cisInScope: true,
      });
      expect(invoice.number).toBeGreaterThan(1);
      expect(await invoiceBalance(scope, invoice.invoiceId)).toEqual({
        totalGrossPence: 10100,
        paidPence: 0,
        outstandingPence: 10100,
      });
      // One invoice per job.
      await expect(
        issueInvoice(scope, { jobId, lines: REPAIR_LINES, paymentOption: 'pay_in_full', by: TEST }),
      ).rejects.toBeInstanceOf(InvoiceExistsError);
    });
  });

  it('takes 3% off for paying in full, and the VAT follows the discounted price', async () => {
    await first(async (scope) => {
      await useVat(scope, 'standard');
      const jobId = await newJob(scope, seeded.first);
      const invoice = await issueInvoice(scope, {
        jobId,
        lines: REPAIR_LINES,
        paymentOption: 'pay_in_full',
        by: TEST,
      });
      expect(invoice).toMatchObject({
        totalGrossPence: 9797,
        discountPence: 303,
        dueOnAcceptancePence: 9797,
        balancePence: 0,
        vatPence: 1390 + 243, // a sixth of £83.42 and of £14.55
      });
      const paid = await pay(scope, invoice.invoiceId, 9797, new Date('2026-10-12T10:00:00Z'));
      expect(paid).toMatchObject({ kind: 'full', vatPence: 1633, vatDuePence: 1633, invoicePaid: true });
    });
  });

  it('carries VAT rates on its lines while the business is unregistered, and charges none', async () => {
    await second(async (scope) => {
      const jobId = await newJob(scope, seeded.second);
      const invoice = await issueInvoice(scope, {
        jobId,
        lines: REPAIR_LINES,
        paymentOption: 'deposit_then_balance',
        by: TEST,
      });
      expect(invoice).toMatchObject({ totalGrossPence: 10100, vatPence: 0, dueOnAcceptancePence: 4100 });
      expect(invoice.lines.map((l) => l.vatRateBps)).toEqual([2000, 2000]);
    });
  });

  it('refuses lines that are not priced lines, and a job from another business', async () => {
    const attempt = (jobId: string, lines: unknown) =>
      first((scope) =>
        issueInvoice(scope, {
          jobId,
          lines: lines as never,
          paymentOption: 'deposit_then_balance',
          by: TEST,
        }),
      );
    const jobId = await first((scope) => newJob(scope, seeded.first));
    await expect(attempt(jobId, [])).rejects.toThrow(/needs priced lines/);
    await expect(attempt(jobId, [{ ...REPAIR_LINES[0], grossPence: 86.5 }])).rejects.toThrow(
      /needs priced lines/,
    );
    await expect(attempt(jobId, [{ ...REPAIR_LINES[0], vatRateBps: undefined }])).rejects.toThrow(
      /needs priced lines/,
    );
    await expect(attempt(seeded.second.jobId, REPAIR_LINES)).rejects.toThrow(/no job/);
  });
});

describe('the tax point is the day each payment is received, the deposit first', () => {
  it('standard accounting: the VAT in the deposit falls due on the deposit, the rest on the balance', async () => {
    await first(async (scope) => {
      await useVat(scope, 'standard');
      const jobId = await newJob(scope, seeded.first);
      const invoice = await issueInvoice(scope, {
        jobId,
        lines: REPAIR_LINES,
        paymentOption: 'deposit_then_balance',
        by: TEST,
      });
      // 23:30 UTC on 30 June is already 1 July in the UK.
      const deposit = await pay(scope, invoice.invoiceId, 4100, new Date('2026-06-30T23:30:00Z'));
      expect(deposit).toMatchObject({
        kind: 'deposit',
        taxPoint: '2026-07-01',
        vatPence: 683,
        vatDuePence: 683,
        invoicePaid: false,
        recorded: true,
      });
      expect(await jobAccounts(scope, jobId)).toEqual({
        provider_clearing: 4100,
        vat_control: 683,
        sales: 3417,
      });
      expect(await invoiceBalance(scope, invoice.invoiceId)).toMatchObject({
        paidPence: 4100,
        outstandingPence: 6000,
      });

      const balance = await pay(scope, invoice.invoiceId, 6000, new Date('2026-07-09T15:00:00Z'));
      expect(balance).toMatchObject({
        kind: 'balance',
        taxPoint: '2026-07-09',
        vatPence: 1000,
        vatDuePence: 1000,
        invoicePaid: true,
      });
      // The two tax points carry the invoice's VAT between them, to the penny.
      expect(await jobAccounts(scope, jobId)).toEqual({
        provider_clearing: 10100,
        vat_control: 1683,
        sales: 8417,
      });
    });
    const entries = await t.admin(
      `select tax_point::text from ledger_entries where kind = 'customer_payment' and tax_point in ('2026-07-01', '2026-07-09') order by 1`,
    );
    expect(entries).toEqual([{ tax_point: '2026-07-01' }, { tax_point: '2026-07-09' }]);
  });

  it('Flat Rate Scheme: owes HMRC the flat percentage of each payment, and keeps the rest as income', async () => {
    await first(async (scope) => {
      await useVat(scope, 'flat_rate');
      const jobId = await newJob(scope, seeded.first);
      const invoice = await issueInvoice(scope, {
        jobId,
        lines: REPAIR_LINES,
        paymentOption: 'deposit_then_balance',
        by: TEST,
      });
      // The customer's paperwork still shows VAT at the lines' rate.
      expect(invoice.vatPence).toBe(1683);
      const deposit = await pay(scope, invoice.invoiceId, 4100, new Date('2026-10-12T10:00:00Z'));
      expect(deposit).toMatchObject({ vatPence: 683, vatDuePence: 390 }); // 9.5% of £41.00
      const balance = await pay(scope, invoice.invoiceId, 6000, new Date('2026-10-14T10:00:00Z'));
      expect(balance).toMatchObject({ vatPence: 1000, vatDuePence: 570 });
      expect(await jobAccounts(scope, jobId)).toEqual({
        provider_clearing: 10100,
        vat_control: 960,
        sales: 9140,
      });
    });
    const [payment] = await t.admin(
      `select vat_scheme, tax_point::text from payments where vat_due_pence = 390 and business_id = $1`,
      [seeded.first.businessId],
    );
    expect(payment).toEqual({ vat_scheme: 'flat_rate', tax_point: '2026-10-12' });
  });

  it('records a payment once however often the provider reports it', async () => {
    await first(async (scope) => {
      await useVat(scope, 'standard');
      const jobId = await newJob(scope, seeded.first);
      const invoice = await issueInvoice(scope, {
        jobId,
        lines: REPAIR_LINES,
        paymentOption: 'deposit_then_balance',
        by: TEST,
      });
      const webhook = {
        invoiceId: invoice.invoiceId,
        amountPence: 4100,
        provider: 'fake',
        providerReference: `fake_pay_${jobId}`,
        receivedAt: new Date('2026-10-12T10:00:00Z'),
        by: TEST,
      };
      const once = await recordCustomerPayment(scope, webhook);
      const again = await recordCustomerPayment(scope, webhook);
      expect(again).toEqual({ ...once, recorded: false });
      expect(await accountBalance(scope, 'provider_clearing', { jobId })).toBe(4100);
      // The same reference for a different amount is a different thing, and refused.
      await expect(recordCustomerPayment(scope, { ...webhook, amountPence: 4200 })).rejects.toBeInstanceOf(
        PaymentMismatchError,
      );
    });
  });

  it('refuses to take more than is owed, or anything in a float', async () => {
    await first(async (scope) => {
      const jobId = await newJob(scope, seeded.first);
      const invoice = await issueInvoice(scope, {
        jobId,
        lines: REPAIR_LINES,
        paymentOption: 'deposit_then_balance',
        by: TEST,
      });
      const at = new Date('2026-10-12T10:00:00Z');
      await expect(pay(scope, invoice.invoiceId, 10101, at)).rejects.toBeInstanceOf(OverpaymentError);
      await expect(pay(scope, invoice.invoiceId, 41.5, at)).rejects.toThrow(/whole number of pence/);
      await pay(scope, invoice.invoiceId, 10100, at);
      await expect(pay(scope, invoice.invoiceId, 1, at)).rejects.toThrow(/is paid: it takes no payment/);
    });
  });
});

describe('a handyman’s standing and agreements', () => {
  const profile = (over: Partial<TaxProfile> = {}): TaxProfile => ({
    partyId: seeded.first.parties.tenant,
    legalName: 'Test Tenant',
    address: { line1: '3 Test Street', town: 'Nottingham', postcode: 'NG1 1AA' },
    cisStatus: 'unverified',
    by: TEST,
    ...over,
  });

  it('records his scheme status and VAT status, and keeps the latest', async () => {
    await first(async (scope) => {
      const { profileId } = await setContractorTaxProfile(scope, profile());
      expect(await getContractorTaxProfile(scope, profile().partyId)).toMatchObject({
        id: profileId,
        cisStatus: 'unverified',
        vatRegistered: false,
        vatNumber: null,
      });
      const verified = profile({
        utr: '0000000002',
        cisStatus: 'registered_net',
        cisVerificationReference: 'V0000000002',
        cisVerifiedAt: new Date('2026-10-10T09:00:00Z'),
        vatNumber: 'GB000000002',
      });
      expect(await setContractorTaxProfile(scope, verified)).toEqual({ profileId });
      expect(await getContractorTaxProfile(scope, profile().partyId)).toMatchObject({
        cisStatus: 'registered_net',
        vatRegistered: true,
        vatNumber: 'GB000000002',
      });
    });
  });

  it('will not take him off the 30% rate without a verification on record', async () => {
    await expect(
      first((scope) => setContractorTaxProfile(scope, profile({ cisStatus: 'registered_net' }))),
    ).rejects.toThrow(/only a verification on record/);
    await expect(
      first((scope) => setContractorTaxProfile(scope, profile({ cisStatus: 'registered_gross' }))),
    ).rejects.toThrow(/only a verification on record/);
    // The database holds the same rule.
    await expect(
      t.admin(
        `update contractor_tax_profiles set cis_verification_reference = null where cis_status <> 'unverified'`,
      ),
    ).rejects.toThrow(/contractor_tax_profiles_verified_check/);
  });

  it('keeps his identifiers out of the event record', async () => {
    const payloads = await t.admin<{ payload: unknown }>(
      `select payload from events where type = 'contractor.tax_profile_set'`,
    );
    expect(payloads.length).toBeGreaterThan(0);
    for (const { payload } of payloads)
      expect(Object.keys(payload as object).sort()).toEqual(['cisStatus', 'partyId', 'vatRegistered']);
  });

  it('records his acceptance of a version of the agreement, with its clauses, once', async () => {
    const partyId = seeded.first.parties.tenant;
    await first(async (scope) => {
      expect(await latestAcceptedAgreement(scope, partyId)).toBeNull();
      const acceptance = { partyId, acceptedAt: new Date('2026-10-10T09:00:00Z'), by: partyActor(partyId) };
      const { agreementId, accepted } = await acceptContractorAgreement(scope, acceptance);
      expect(accepted).toBe(true);
      expect(await acceptContractorAgreement(scope, acceptance)).toEqual({ agreementId, accepted: false });
      expect(await latestAcceptedAgreement(scope, partyId)).toMatchObject({
        version: 1,
        clauses: ['statements', 'self_billing', 'substitute_or_helper'],
        reviewDueOn: '2027-10-10',
      });
    });
  });

  it('is his to accept: nobody accepts on his behalf, and only a version that exists', async () => {
    const partyId = seeded.first.parties.operator;
    const at = new Date('2026-10-10T09:00:00Z');
    await expect(
      first((scope) => acceptContractorAgreement(scope, { partyId, acceptedAt: at, by: TEST })),
    ).rejects.toThrow(/by the handyman himself/);
    await expect(
      first((scope) =>
        acceptContractorAgreement(scope, { partyId, version: 2, acceptedAt: at, by: partyActor(partyId) }),
      ),
    ).rejects.toThrow(/no version 2/);
  });

  it('makes a self-billing agreement only with a VAT-registered handyman, with a start and a yearly review', async () => {
    await first(async (scope) => {
      // The seeded handyman is not VAT registered.
      await expect(
        agreeSelfBilling(scope, {
          partyId: handyman(),
          startsOn: '2026-10-10',
          agreedAt: new Date('2026-10-10T09:00:00Z'),
          by: partyActor(handyman()),
        }),
      ).rejects.toThrow(/VAT registered/);

      const partyId = seeded.first.parties.tenant; // VAT registered above
      const made = await agreeSelfBilling(scope, {
        partyId,
        startsOn: '2026-10-10',
        agreedAt: new Date('2026-10-10T09:00:00Z'),
        by: partyActor(partyId),
      });
      expect(made.agreed).toBe(true);
      expect(await selfBillingInForce(scope, partyId, '2026-10-09')).toBeNull();
      expect(await selfBillingInForce(scope, partyId, '2026-10-10')).toMatchObject({
        startsOn: '2026-10-10',
        endsOn: null,
        reviewDueOn: '2027-10-10',
      });
      expect(
        await reviewSelfBilling(scope, { agreementId: made.agreementId, reviewedOn: '2027-09-20', by: TEST }),
      ).toEqual({ reviewDueOn: '2028-09-20' });

      expect(
        await endSelfBilling(scope, { agreementId: made.agreementId, endsOn: '2027-12-31', by: TEST }),
      ).toEqual({
        ended: true,
      });
      expect(
        await endSelfBilling(scope, { agreementId: made.agreementId, endsOn: '2028-01-31', by: TEST }),
      ).toEqual({
        ended: false,
      });
      expect(await selfBillingInForce(scope, partyId, '2027-12-31')).not.toBeNull();
      expect(await selfBillingInForce(scope, partyId, '2028-01-01')).toBeNull();
    });
  });
});

describe('the payout: after sign-off, with the scheme deduction on labour only', () => {
  const approve = (scope: BusinessScope, jobId: string, contractorPartyId = handyman()) =>
    approvePayout(scope, {
      jobId,
      contractorPartyId,
      labourPence: 5000,
      materialsPence: 1200,
      signedOffAt: new Date('2026-10-12T16:00:00Z'),
      by: TEST,
    });

  it('will not pay within the scheme, nor issue its statement, until the business’s employer reference is set', async () => {
    expect(await failure(first((scope) => monthlyCisStatementFor(scope, handyman(), '2026-10-31')))).toMatch(
      /cis\.employer_reference/,
    );
    await first(async (scope) => {
      const { jobId } = await signedOffJob(scope, seeded.first);
      await expect(approve(scope, jobId)).rejects.toThrow(/cis\.employer_reference/);
      // Outside the scheme no statement needs it.
      const blinds = await signedOffJob(scope, seeded.first, { lines: BLINDS_LINES });
      expect(await approve(scope, blinds.jobId)).toMatchObject({ approved: true, cisInScope: false });
      await setMoneySetting(scope, 'cis.employer_reference', '000/XX00000', TEST);
      expect(await approve(scope, jobId)).toMatchObject({ approved: true, cisInScope: true });
    });
  });

  it('is not due until there are completion photos and the balance is paid', async () => {
    await first(async (scope) => {
      const jobId = await newJob(scope, seeded.first);
      const blocked = async () => {
        try {
          await approve(scope, jobId);
        } catch (error) {
          if (error instanceof PayoutNotDueError) return error.blockers;
          throw error;
        }
        return 'approved';
      };
      expect(await blocked()).toEqual(['no_invoice', 'no_completion_photos']);
      const invoice = await issueInvoice(scope, {
        jobId,
        lines: REPAIR_LINES,
        paymentOption: 'deposit_then_balance',
        by: TEST,
      });
      await pay(scope, invoice.invoiceId, 4100, new Date('2026-10-10T10:00:00Z'));
      expect(await blocked()).toEqual(['balance_unpaid', 'no_completion_photos']);
      await addCompletionPhoto(scope, jobId);
      expect(await blocked()).toEqual(['balance_unpaid']);
      await pay(scope, invoice.invoiceId, 6000, new Date('2026-10-12T15:00:00Z'));
      expect(await blocked()).toBe('approved');
    });
  });

  it('withholds 20% of a registered handyman’s labour on a job within the scheme, and none of his materials', async () => {
    await first(async (scope) => {
      await useVat(scope, 'standard');
      const { jobId } = await signedOffJob(scope, seeded.first);
      const before = await jobAccounts(scope, jobId);
      const payout = await approve(scope, jobId);
      expect(payout).toMatchObject({
        approved: true,
        cisInScope: true,
        cisDeductionBps: 2000,
        cisDeductionPence: 1000,
        selfBilled: false,
        vatPence: 0,
        netPence: 5200,
      });
      expect(await jobAccounts(scope, jobId)).toEqual({
        ...before,
        subcontract_labour: 5000,
        materials: 1200,
        cis_control: 1000,
        contractor_payable: 5200,
      });
      expect(await accountBalance(scope, 'contractor_payable', { jobId, partyId: handyman() })).toBe(5200);

      // Approving again changes nothing.
      expect(await approve(scope, jobId)).toEqual({ ...payout, approved: false });

      const paid = await markPayoutPaid(scope, {
        payoutId: payout.payoutId,
        paidAt: new Date('2026-10-12T17:00:00Z'),
        provider: 'fake',
        providerReference: 'fake_po_1',
        by: TEST,
      });
      expect(paid).toEqual({ paid: true, paidOn: '2026-10-12' });
      expect(await accountBalance(scope, 'contractor_payable', { jobId, partyId: handyman() })).toBe(0);
      expect(await accountBalance(scope, 'cis_control', { jobId })).toBe(1000);
      expect(await accountBalance(scope, 'provider_clearing', { jobId })).toBe(10100 - 5200);
      expect(
        await markPayoutPaid(scope, {
          payoutId: payout.payoutId,
          paidAt: new Date('2026-10-13T17:00:00Z'),
          provider: 'fake',
          providerReference: 'fake_po_1',
          by: TEST,
        }),
      ).toEqual({ paid: false, paidOn: '2026-10-12' });
    });
  });

  it('withholds nothing on a job outside the scheme', async () => {
    await first(async (scope) => {
      const { jobId, invoice } = await signedOffJob(scope, seeded.first, { lines: BLINDS_LINES });
      expect(invoice.cisInScope).toBe(false);
      expect(await approve(scope, jobId)).toMatchObject({
        cisInScope: false,
        cisDeductionPence: 0,
        netPence: 6200,
      });
      expect(await accountBalance(scope, 'cis_control', { jobId })).toBe(0);
    });
  });

  it('brings a mixed job wholly within the scheme', async () => {
    await first(async (scope) => {
      const { jobId, invoice } = await signedOffJob(scope, seeded.first, {
        lines: [...BLINDS_LINES, pricedLine('plastering', 'labour', 4000)],
      });
      expect(invoice.cisInScope).toBe(true);
      expect(await approve(scope, jobId)).toMatchObject({ cisDeductionPence: 1000 });
    });
  });

  it('withholds 30% from an unverified handyman', async () => {
    const partyId = seeded.first.parties.admin;
    const profile = {
      partyId,
      legalName: 'Test Admin',
      address: { line1: '4 Test Street', town: 'Nottingham', postcode: 'NG1 1AA' },
      utr: '0000000004',
      by: TEST,
    };
    await first(async (scope) => {
      await setContractorTaxProfile(scope, {
        ...profile,
        cisStatus: 'unverified',
        cisVerificationReference: 'V0000000004/AA',
      });
      await acceptContractorAgreement(scope, {
        partyId,
        acceptedAt: new Date('2026-10-01T09:00:00Z'),
        by: partyActor(partyId),
      });
      const { jobId } = await signedOffJob(scope, seeded.first, { contractorPartyId: partyId });
      const payout = await approve(scope, jobId, partyId);
      expect(payout).toMatchObject({ cisDeductionBps: 3000, cisDeductionPence: 1500, netPence: 4700 });
      await markPayoutPaid(scope, {
        payoutId: payout.payoutId,
        paidAt: new Date('2026-10-12T17:00:00Z'),
        provider: 'fake',
        providerReference: 'fake_po_30',
        by: TEST,
      });
      // Verified later, under a new name and number, and the business's employer reference changed.
      await setContractorTaxProfile(scope, {
        ...profile,
        legalName: 'Test Admin Renamed',
        cisStatus: 'registered_net',
        cisVerificationReference: 'V0000000044',
        cisVerifiedAt: new Date('2026-11-01T09:00:00Z'),
      });
      await setMoneySetting(scope, 'cis.employer_reference', '000/YY00000', TEST);
      // The month's statement still says what it said when he was paid: the verification number the
      // higher rate was taken under, his name then, and the employer reference then.
      const statement = await monthlyCisStatementFor(scope, partyId, '2026-10-12');
      expect(statement).toMatchObject({
        deductedPence: 1500,
        verificationReference: 'V0000000004/AA',
        subcontractor: { legalName: 'Test Admin' },
        issuer: { cisEmployerReference: '000/XX00000' },
      });
      expect((await jobStatementFor(scope, payout.payoutId)).subcontractor.legalName).toBe('Test Admin');
    });
  });

  it('needs him on record: a tax profile, an accepted agreement, and an assignment to the job', async () => {
    const stranger = seeded.first.parties.operator;
    await first(async (scope) => {
      const { jobId } = await signedOffJob(scope, seeded.first, { contractorPartyId: stranger });
      await expect(approve(scope, jobId, stranger)).rejects.toBeInstanceOf(TaxProfileRequiredError);
      await setContractorTaxProfile(scope, {
        partyId: stranger,
        legalName: 'Test Operator',
        address: { line1: '5 Test Street', town: 'Nottingham', postcode: 'NG1 1AA' },
        cisStatus: 'unverified',
        by: TEST,
      });
      await expect(approve(scope, jobId, stranger)).rejects.toBeInstanceOf(AgreementRequiredError);
      // The seeded handyman has both, but was never on this job.
      await expect(approve(scope, jobId, handyman())).rejects.toThrow(/was never assigned/);
      await acceptContractorAgreement(scope, {
        partyId: stranger,
        acceptedAt: new Date('2026-10-01T09:00:00Z'),
        by: partyActor(stranger),
      });
      // His statements for a job within the scheme must show his taxpayer reference, and, at 30%,
      // the verification number: neither can be added to a payout once it is approved.
      await expect(approve(scope, jobId, stranger)).rejects.toThrow(/Unique Taxpayer Reference/);
      const operator = {
        partyId: stranger,
        legalName: 'Test Operator',
        address: { line1: '5 Test Street', town: 'Nottingham', postcode: 'NG1 1AA' },
        cisStatus: 'unverified',
        utr: '0000000005',
        by: TEST,
      } as const;
      await setContractorTaxProfile(scope, operator);
      await expect(approve(scope, jobId, stranger)).rejects.toBeInstanceOf(MissingDocumentFactError);
      await setContractorTaxProfile(scope, { ...operator, cisVerificationReference: 'V0000000005/AA' });
      expect(await approve(scope, jobId, stranger)).toMatchObject({ approved: true, cisDeductionBps: 3000 });
    });
  });

  it('self-bills a VAT-registered handyman with the reverse charge on a job within the scheme', async () => {
    await first(async (scope) => {
      await useVat(scope, 'standard');
      const { jobId } = await signedOffJob(scope, seeded.first, { contractorPartyId: joiner() });
      const payout = await approve(scope, jobId, joiner());
      // Gross payment status: nothing withheld. Reverse charge: no VAT paid to him.
      expect(payout).toMatchObject({
        selfBilled: true,
        reverseCharge: true,
        vatPence: 0,
        reverseChargeVatPence: 1240,
        cisDeductionPence: 0,
        netPence: 6200,
      });
      const statement = await jobStatementFor(scope, payout.payoutId);
      expect(statement.document).toBe('self_billed_invoice');
      expect(renderDocument(statement)).toContain('Reverse charge: customer to pay the VAT to HMRC.');
    });
  });

  it('pays his VAT on a job outside the scheme: reclaimed on standard accounting, a cost on the Flat Rate Scheme', async () => {
    await first(async (scope) => {
      await useVat(scope, 'standard');
      const standard = await signedOffJob(scope, seeded.first, {
        contractorPartyId: joiner(),
        lines: BLINDS_LINES,
      });
      expect(await approve(scope, standard.jobId, joiner())).toMatchObject({
        selfBilled: true,
        reverseCharge: false,
        vatPence: 1240,
        netPence: 7440,
      });
      // £16.83 of output VAT on the customer's payments, less £12.40 reclaimed.
      expect(await accountBalance(scope, 'vat_control', { jobId: standard.jobId })).toBe(1683 - 1240);
      expect(await accountBalance(scope, 'irrecoverable_vat', { jobId: standard.jobId })).toBe(0);

      await useVat(scope, 'flat_rate');
      const flat = await signedOffJob(scope, seeded.first, {
        contractorPartyId: joiner(),
        lines: BLINDS_LINES,
      });
      await approve(scope, flat.jobId, joiner());
      expect(await accountBalance(scope, 'vat_control', { jobId: flat.jobId })).toBe(390 + 570);
      expect(await accountBalance(scope, 'irrecoverable_vat', { jobId: flat.jobId })).toBe(1240);
    });
  });

  it('will not self-bill without a self-billing agreement in force on the day', async () => {
    const partyId = seeded.first.parties.landlordAgent;
    await first(async (scope) => {
      await useVat(scope, 'standard');
      await setContractorTaxProfile(scope, {
        partyId,
        legalName: 'Test Agent',
        address: { line1: '6 Test Street', town: 'Nottingham', postcode: 'NG1 1AA' },
        cisStatus: 'unverified',
        vatNumber: 'GB000000006',
        by: TEST,
      });
      await acceptContractorAgreement(scope, {
        partyId,
        acceptedAt: new Date('2026-10-01T09:00:00Z'),
        by: partyActor(partyId),
      });
      const { jobId } = await signedOffJob(scope, seeded.first, { contractorPartyId: partyId });
      await expect(approve(scope, jobId, partyId)).rejects.toBeInstanceOf(SelfBillingAgreementRequiredError);
      // An agreement that starts tomorrow does not cover today's sign-off.
      await agreeSelfBilling(scope, {
        partyId,
        startsOn: '2026-10-13',
        agreedAt: new Date('2026-10-12T09:00:00Z'),
        by: partyActor(partyId),
      });
      await expect(approve(scope, jobId, partyId)).rejects.toBeInstanceOf(SelfBillingAgreementRequiredError);
    });
  });

  it('the database refuses a payout that deducts from materials, or whose sums do not add up', async () => {
    const update = (set: string) =>
      t.admin(`update payouts set ${set} where business_id = $1 and statement_number = 1`, [
        seeded.first.businessId,
      ]);
    // The seeded payout: £50 labour on a job outside the scheme.
    await expect(update(`cis_deduction_pence = 100, net_pence = 4900`)).rejects.toThrow(
      /payouts_deduction_check/,
    );
    await expect(update(`cis_in_scope = true, cis_deduction_pence = 5001, net_pence = 0`)).rejects.toThrow(
      /payouts_deduction_check|payouts_amounts_check/,
    );
    await expect(update(`net_pence = 5001`)).rejects.toThrow(/payouts_net_check/);
  });
});

describe('his paperwork, produced for him from what was paid', () => {
  it('the job statement, the monthly statement, the year summary and the threshold watch agree', async () => {
    const partyId = seeded.second.parties.contractor;
    await second(async (scope) => {
      await setMoneySetting(scope, 'cis.employer_reference', '000/XX00000', TEST);
      const jobs = [
        // Within the scheme, paid in the tax month to 5 November.
        { lines: REPAIR_LINES, labourPence: 8600, materialsPence: 1500, paidAt: '2026-10-12T17:00:00Z' },
        { lines: REPAIR_LINES, labourPence: 10000, materialsPence: 0, paidAt: '2026-11-05T17:00:00Z' },
        // Outside the scheme, same month: on the year summary, not on the scheme statement.
        { lines: BLINDS_LINES, labourPence: 4000, materialsPence: 0, paidAt: '2026-10-20T17:00:00Z' },
        // Within the scheme, the next tax month.
        { lines: REPAIR_LINES, labourPence: 6000, materialsPence: 0, paidAt: '2026-11-06T17:00:00Z' },
      ];
      const payoutIds: string[] = [];
      for (const [i, job] of jobs.entries()) {
        const { jobId } = await signedOffJob(scope, seeded.second, { lines: job.lines });
        const payout = await approvePayout(scope, {
          jobId,
          contractorPartyId: partyId,
          labourPence: job.labourPence,
          materialsPence: job.materialsPence,
          signedOffAt: new Date(job.paidAt),
          by: TEST,
        });
        await markPayoutPaid(scope, {
          payoutId: payout.payoutId,
          paidAt: new Date(job.paidAt),
          provider: 'fake',
          providerReference: `fake_po_doc_${i}`,
          by: TEST,
        });
        payoutIds.push(payout.payoutId);
      }

      const statement = await jobStatementFor(scope, payoutIds[0]!);
      expect(statement).toMatchObject({
        document: 'job_statement',
        date: '2026-10-12',
        labourPence: 8600,
        materialsPence: 1500,
        cisDeductionPence: 1720,
        netPence: 8380,
      });
      expect(statement.subcontractor).toMatchObject({ legalName: 'Test Handyman', utr: '0000000000' });
      expect(renderDocument(statement)).toMatch(/Paid to you\s+£83\.80/);

      const october = await monthlyCisStatementFor(scope, partyId, '2026-10-31');
      expect(october).toMatchObject({
        taxMonth: { startsOn: '2026-10-06', endsOn: '2026-11-05' },
        grossPence: 20100,
        materialsPence: 1500,
        liableToDeductionPence: 18600,
        deductedPence: 3720,
        payablePence: 16380,
        verificationReference: null,
      });
      expect(october.payments).toHaveLength(2);
      expect(october.issuer.cisEmployerReference).toBe('000/XX00000');
      const november = await monthlyCisStatementFor(scope, partyId, '2026-11-06');
      expect(november).toMatchObject({ grossPence: 6000, deductedPence: 1200 });

      const year = await yearSummaryFor(scope, partyId, '2026-12-01');
      expect(year).toMatchObject({
        taxYear: { label: '2026-27' },
        jobs: 4,
        grossPaidPence: 30100,
        labourPence: 28600,
        materialsPence: 1500,
        cisDeductedPence: 4920,
        netPaidPence: 25180,
      });
      // What the ledger says is owed to HMRC for him is what his year summary says was deducted.
      expect(await accountBalance(scope, 'cis_control')).toBe(4920);

      const watch = await thresholdWatchFor(scope, partyId, '2026-12-01');
      expect(watch.turnoverPence).toBe(30100);
      expect(watch.readings.every((r) => r.level === 'clear')).toBe(true);
      // The seeded payout is still due, not paid: it is on none of these.
      expect(await thresholdWatchFor(scope, partyId, '2026-10-11')).toMatchObject({ turnoverPence: 0 });
    });
  });

  it('shows one business nothing of another’s handymen', async () => {
    await first(async (scope) => {
      const theirs = seeded.second.parties.contractor;
      expect(await getContractorTaxProfile(scope, theirs)).toBeNull();
      await expect(yearSummaryFor(scope, theirs, '2026-12-01')).rejects.toBeInstanceOf(
        TaxProfileRequiredError,
      );
      expect(await thresholdWatchFor(scope, theirs, '2026-12-01')).toMatchObject({ turnoverPence: 0 });
    });
  });
});

describe('through the payment provider seam', () => {
  it('a job from acceptance to payout, with the fake provider standing in for Stripe', async () => {
    const provider = createFakePaymentProvider({ now: () => new Date('2026-10-12T17:00:00Z') });
    await first(async (scope) => {
      await useVat(scope, 'flat_rate');
      const jobId = await newJob(scope, seeded.first);
      const invoice = await issueInvoice(scope, {
        jobId,
        lines: REPAIR_LINES,
        paymentOption: 'deposit_then_balance',
        by: TEST,
      });

      const collect = async (amountPence: number, stage: string, at: Date) => {
        const asked = await provider.requestPayment({
          idempotencyKey: `${invoice.invoiceId}:${stage}`,
          amountPence,
          currency: 'GBP',
          invoiceId: invoice.invoiceId,
          jobId,
        });
        const settled = provider.settlePayment(asked.reference, at);
        return recordCustomerPayment(scope, {
          invoiceId: invoice.invoiceId,
          amountPence: settled.amountPence,
          provider: provider.name,
          providerReference: settled.reference,
          receivedAt: settled.succeededAt!,
          by: TEST,
        });
      };
      expect(
        await collect(invoice.dueOnAcceptancePence, 'deposit', new Date('2026-10-08T09:00:00Z')),
      ).toMatchObject({
        kind: 'deposit',
        taxPoint: '2026-10-08',
      });
      await addCompletionPhoto(scope, jobId);
      expect(await collect(invoice.balancePence, 'balance', new Date('2026-10-12T15:00:00Z'))).toMatchObject({
        kind: 'balance',
        invoicePaid: true,
      });

      const payout = await approvePayout(scope, {
        jobId,
        contractorPartyId: handyman(),
        labourPence: 5000,
        materialsPence: 0,
        signedOffAt: new Date('2026-10-12T16:00:00Z'),
        by: TEST,
      });
      const transfer = await provider.sendPayout({
        idempotencyKey: payout.payoutId,
        amountPence: payout.netPence,
        currency: 'GBP',
        payoutId: payout.payoutId,
        recipient: handyman(),
      });
      expect(transfer.status).toBe('succeeded');
      await markPayoutPaid(scope, {
        payoutId: payout.payoutId,
        paidAt: transfer.succeededAt!,
        provider: provider.name,
        providerReference: transfer.reference,
        by: TEST,
      });

      // Every pound is somewhere: held at the provider, owed to HMRC, earned, or spent.
      expect(await jobAccounts(scope, jobId)).toEqual({
        provider_clearing: 10100 - 4000,
        vat_control: 960,
        cis_control: 1000,
        sales: 9140,
        subcontract_labour: 5000,
      });
    });
  });
});

it('records two manual transfers with a reused reference and keeps payout retries idempotent', async () => {
  const records = await first(async (scope) => {
    const payouts = [];
    for (let n = 0; n < 2; n++) {
      const { jobId } = await signedOffJob(scope, seeded.first, { lines: BLINDS_LINES });
      const payout = await approvePayout(scope, {
        jobId,
        contractorPartyId: handyman(),
        labourPence: 5000,
        materialsPence: 0,
        signedOffAt: new Date('2026-10-12T16:00:00Z'),
        by: TEST,
      });
      const input = {
        payoutId: payout.payoutId,
        paidAt: new Date('2026-10-12T17:00:00Z'),
        provider: 'manual_bank_transfer',
        providerReference: 'Handy payment',
        by: TEST,
      };
      expect(await markPayoutPaid(scope, input)).toEqual({ paid: true, paidOn: '2026-10-12' });
      expect(await markPayoutPaid(scope, input)).toEqual({ paid: false, paidOn: '2026-10-12' });
      expect(await accountBalance(scope, 'contractor_payable', { jobId, partyId: handyman() })).toBe(0);
      expect(await accountBalance(scope, 'bank', { jobId })).toBe(-payout.netPence);
      payouts.push(input);
    }
    return payouts;
  });
  for (const original of records) {
    for (const changed of [
      { ...original, providerReference: 'Changed reference' },
      { ...original, paidAt: new Date('2026-10-13T17:00:00Z') },
    ]) {
      await expect(first((scope) => markPayoutPaid(scope, changed))).rejects.toThrow(
        'different payment record',
      );
    }
  }
});
