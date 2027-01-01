/**
 * The money fixes a staff member makes through the operator program, on their own decision: a balance
 * presented on their word that the work is done, and the handyman paid on that word once the customer
 * pays; a line taken off an invoice before its balance is presented, a line of agreed work added before
 * it is presented, and a balance carried over from the old app voided.
 *
 * Intent: packages/money/README.md, "Staff fixes", written for the unpaid jobs the founder approved
 * putting right: seven invoices sent though no handyman confirmed the work finished, one line of work
 * that was not done taken off, a £25 extra for a second visit added, and three carried-over balances
 * nobody owes voided.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { partyActor } from '@handy-os/contracts';
import { schema, withBusiness, type BusinessScope } from '@handy-os/db';
import { addIdentifier, createParty } from '@handy-os/identity';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { completeJob, requestOpeningBalances, voidOpeningInvoice } from './balance';
import { InvalidLinesError, MoneyRuleError, TotalBelowPaidError } from './errors';
import {
  addInvoiceLine,
  extendInvoice,
  invoiceAgainstQuotePence,
  issueInvoice,
  removeInvoiceLine,
} from './invoices';
import {
  balanceInvoice,
  createFakeDocumentStore,
  createFakePaymentProvider,
  type PaymentProvider,
  type ProviderStatus,
} from './index';
import { accountBalance } from './ledger';
import { approvePayout } from './payouts';
import { setMoneySetting } from './settings';
import { carriedOverInvoice, CARRIED_OVER_PENCE, newJob, pay, TEST } from './test-support';
import type { QuotedLine } from './quote-lines';
import { pricedLine } from './vat';

let t: TestDatabase;
let seeded: SeededBusinesses;
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  // The handyman's payment and deduction statement names it, so no payout is approved without it.
  await first((scope) => setMoneySetting(scope, 'cis.employer_reference', '000/XX00000', TEST));
});
afterAll(() => t.close());

const first = <T>(work: (scope: BusinessScope) => Promise<T>) => withBusiness(t.db, seeded.first, work);
const at = new Date('2026-12-14T10:00:00Z');
const admin = () => partyActor(seeded.first.parties.admin);

/** A repair with a curtain pole sold alongside it: £50 labour, £15 materials and a £93 pole fitted. */
const WITH_POLE = [
  pricedLine('general_repairs', 'labour', 5000),
  pricedLine('general_repairs', 'materials', 1500),
  pricedLine('curtain_blind_fitting', 'labour', 9300),
];

/** The quote the customer accepted, which `WITH_POLE` charges: each line under its key. */
const SOLD: QuotedLine[] = [
  {
    category: 'general_fixing',
    labourPence: 5000,
    materialsPence: 1500,
    adjustmentPence: 0,
    vatRateBps: 2000,
    lineKey: 'repair',
  },
  {
    category: 'curtain_blinds',
    labourPence: 9300,
    materialsPence: 0,
    adjustmentPence: 0,
    vatRateBps: 2000,
    lineKey: 'pole',
  },
];

/** A line of labour the handyman found on site. */
const found = (category: QuotedLine['category'], labourPence: number, lineKey: string): QuotedLine => ({
  category,
  labourPence,
  materialsPence: 0,
  adjustmentPence: 0,
  vatRateBps: 2000,
  lineKey,
});

/** The job's quote with a £40 shelf the handyman found on site, which the customer accepted: £198. */
const WITH_SHELF: QuotedLine[] = [...SOLD, found('shelving', 4000, 'shelf')];

const acceptExtraWork = (jobId: string, lines = WITH_SHELF) =>
  first((scope) =>
    extendInvoice(scope, {
      jobId,
      lines,
      totalPence: lines.reduce((sum, line) => sum + line.labourPence + line.materialsPence, 0),
      by: TEST,
      extraWorkId: randomUUID(),
    }),
  );

/** A job invoiced and its deposit paid; nobody has confirmed the work finished. */
async function depositPaid(scope: BusinessScope, lines = WITH_POLE) {
  const jobId = await newJob(scope, seeded.first);
  const invoice = await issueInvoice(scope, {
    jobId,
    lines,
    paymentOption: 'deposit_then_balance',
    by: TEST,
  });
  await pay(scope, invoice.invoiceId, invoice.dueOnAcceptancePence, at);
  return { jobId, invoiceId: invoice.invoiceId, deposit: invoice.dueOnAcceptancePence };
}

const eventsOf = (scope: BusinessScope, subjectId: string, type: string) =>
  scope.tx
    .select()
    .from(schema.events)
    .where(
      and(
        eq(schema.events.businessId, scope.businessId),
        eq(schema.events.subjectId, subjectId),
        eq(schema.events.type, type),
      ),
    );

const presenting = () => ({
  provider: createFakePaymentProvider(),
  pdf: { documents: createFakeDocumentStore(), publicBaseUrl: 'https://api.example.invalid/' },
  at,
  deliver: async () => {},
});

describe('presenting a balance on a staff member’s word', () => {
  it('presents a job with no photo and no sign-offs, and records who vouched for it', async () => {
    const job = await first((scope) => depositPaid(scope));
    const presented = await completeJob(
      t.db,
      seeded.first,
      { jobId: job.jobId, by: admin(), vouched: true },
      presenting(),
    );
    expect(presented.balancePence).toBe(15_800 - job.deposit);
    expect(presented.payUrl).toBeTruthy();
    await first(async (scope) => {
      const [row] = await scope.tx
        .select({ stage: schema.jobs.stage })
        .from(schema.jobs)
        .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, job.jobId)));
      expect(row?.stage).toBe('done');
      const vouched = await eventsOf(scope, job.invoiceId, 'invoice.completion_vouched');
      expect(vouched.map((event) => event.actor)).toEqual([admin()]);
    });
  });

  it('lets the handyman’s payout be approved with no photos once the customer pays the balance', async () => {
    const job = await first((scope) => depositPaid(scope));
    await completeJob(t.db, seeded.first, { jobId: job.jobId, by: admin(), vouched: true }, presenting());
    const signOff = (jobId: string) =>
      first((scope) =>
        approvePayout(scope, {
          jobId,
          contractorPartyId: seeded.first.parties.contractor,
          labourPence: 8000,
          materialsPence: 0,
          signedOffAt: at,
          by: admin(),
        }),
      );
    await expect(signOff(job.jobId)).rejects.toMatchObject({ blockers: ['balance_unpaid'] });
    await first((scope) => pay(scope, job.invoiceId, 15_800 - job.deposit, at));
    expect((await signOff(job.jobId)).approved).toBe(true);

    // The same job paid in full with nobody's word for the work still waits for its photos.
    const unvouched = await first((scope) => depositPaid(scope));
    await first((scope) => pay(scope, unvouched.invoiceId, 15_800 - unvouched.deposit, at));
    await expect(signOff(unvouched.jobId)).rejects.toMatchObject({ blockers: ['no_completion_photos'] });
  });

  it('is refused for anyone but a person, and nothing is presented', async () => {
    const job = await first((scope) => depositPaid(scope));
    await expect(
      completeJob(t.db, seeded.first, { jobId: job.jobId, by: TEST, vouched: true }, presenting()),
    ).rejects.toThrow(MoneyRuleError);
    const view = await first((scope) => balanceInvoice(scope, job.invoiceId));
    expect(view.presentedAt).toBeNull();
  });
});

describe('taking a line off an invoice', () => {
  it('takes the pole off: the total, the balance and the record follow', async () => {
    const job = await first((scope) => depositPaid(scope));
    const removed = await first((scope) =>
      removeInvoiceLine(scope, {
        jobId: job.jobId,
        index: 2,
        grossPence: 9300,
        quote: SOLD,
        by: admin(),
        at,
      }),
    );
    expect(removed.totalGrossPence).toBe(6500);
    expect(removed.outstandingPence).toBe(6500 - job.deposit);
    await first(async (scope) => {
      const view = await balanceInvoice(scope, job.invoiceId);
      expect(view.lines.map((line) => line.grossPence)).toEqual([5000, 1500]);
      expect(view.totalGrossPence).toBe(6500);
      expect(view.balancePence).toBe(6500 - job.deposit);
      expect(view.status).toBe('open');
      const [event] = await eventsOf(scope, job.invoiceId, 'invoice.line_removed');
      expect(event?.actor).toBe(admin());
      expect(event?.payload).toMatchObject({
        category: 'curtain_blind_fitting',
        quoteLineKey: 'pole',
        kind: 'labour',
        grossPence: 9300,
        totalGrossPence: 6500,
        balancePence: 6500 - job.deposit,
      });
    });
  });

  it('marks the invoice paid when what is left is what the customer has paid', async () => {
    const job = await first((scope) => depositPaid(scope));
    await first((scope) => pay(scope, job.invoiceId, 6500 - job.deposit, at));
    await first((scope) =>
      removeInvoiceLine(scope, {
        jobId: job.jobId,
        index: 2,
        grossPence: 9300,
        quote: SOLD,
        by: admin(),
        at,
      }),
    );
    await first(async (scope) => {
      expect((await balanceInvoice(scope, job.invoiceId)).status).toBe('paid');
      expect(await eventsOf(scope, job.invoiceId, 'invoice.paid')).toHaveLength(1);
    });
  });

  it('refuses, changing nothing, a line that is not the one named, the last line, or one paid for', async () => {
    const job = await first((scope) => depositPaid(scope));
    const remove = (jobId: string, index: number, grossPence: number) =>
      first((scope) => removeInvoiceLine(scope, { jobId, index, grossPence, quote: SOLD, by: admin(), at }));
    await expect(remove(job.jobId, 2, 9200)).rejects.toThrow(MoneyRuleError);
    await expect(remove(job.jobId, 3, 9300)).rejects.toThrow(MoneyRuleError);
    // £80 paid, and £65 would be left once the pole is off.
    await first((scope) => pay(scope, job.invoiceId, 8000 - job.deposit, at));
    await expect(remove(job.jobId, 2, 9300)).rejects.toThrow(TotalBelowPaidError);
    expect((await first((scope) => balanceInvoice(scope, job.invoiceId))).totalGrossPence).toBe(15_800);

    const single = await first((scope) =>
      depositPaid(scope, [pricedLine('general_repairs', 'labour', 9300)]),
    );
    await expect(remove(single.jobId, 0, 9300)).rejects.toThrow(InvalidLinesError);
  });

  it('refuses once the balance is presented, with a pay link for the old amount', async () => {
    const job = await first((scope) => depositPaid(scope));
    await completeJob(t.db, seeded.first, { jobId: job.jobId, by: admin(), vouched: true }, presenting());
    await expect(
      first((scope) =>
        removeInvoiceLine(scope, {
          jobId: job.jobId,
          index: 2,
          grossPence: 9300,
          quote: SOLD,
          by: admin(),
          at,
        }),
      ),
    ).rejects.toThrow(MoneyRuleError);
  });

  // Intent: a line staff took off is work not done; accepting extra work later must not charge it again.
  it('keeps the pole off when the customer later accepts extra work on a quote that still holds it', async () => {
    const job = await first((scope) => depositPaid(scope));
    await first((scope) =>
      removeInvoiceLine(scope, {
        jobId: job.jobId,
        index: 2,
        grossPence: 9300,
        quote: SOLD,
        by: admin(),
        at,
      }),
    );
    const extended = await acceptExtraWork(job.jobId);
    expect(extended?.totalGrossPence).toBe(19_800 - 9300);
    await first(async (scope) => {
      const view = await balanceInvoice(scope, job.invoiceId);
      expect(view.lines.map((line) => [line.category, line.grossPence])).toEqual([
        ['general_repairs', 5000],
        ['general_repairs', 1500],
        ['general_repairs', 4000],
      ]);
      // What the customer's page and the desk take off the quote's total, as the invoice charges it.
      expect(await invoiceAgainstQuotePence(scope, job.jobId, WITH_SHELF)).toBe(-9300);
    });
  });

  it('takes no other line off once the extra work drops the line staff took off, then or later', async () => {
    // Sold with the shelf, which staff took off; the handyman then drops it and finds a £30 TV to
    // mount, general repairs labour like the repair's and nearer the shelf's price.
    const job = await first((scope) =>
      depositPaid(scope, [...WITH_POLE, pricedLine('general_repairs', 'labour', 4000)]),
    );
    await first((scope) =>
      removeInvoiceLine(scope, {
        jobId: job.jobId,
        index: 3,
        grossPence: 4000,
        quote: WITH_SHELF,
        by: admin(),
        at,
      }),
    );
    const withTv = [...SOLD, found('tv_mounting', 3000, 'tv')];
    expect((await acceptExtraWork(job.jobId, withTv))?.totalGrossPence).toBe(15_800 + 3000);
    const withGutter = [...withTv, found('guttering', 4000, 'gutter')];
    expect((await acceptExtraWork(job.jobId, withGutter))?.totalGrossPence).toBe(15_800 + 3000 + 4000);
  });

  it('does not take a quote line off for a line staff added and took off again', async () => {
    // Paid in full at 5% off, so the repair's labour is charged at £47.50 against the quote's £50.
    const discounted = [pricedLine('general_repairs', 'labour', 4750), ...WITH_POLE.slice(1)];
    const job = await first((scope) => depositPaid(scope, discounted));
    await first((scope) =>
      addInvoiceLine(scope, {
        jobId: job.jobId,
        category: 'general_repairs',
        kind: 'labour',
        grossPence: 2500,
        by: admin(),
        at,
      }),
    );
    const removed = await first((scope) =>
      removeInvoiceLine(scope, {
        jobId: job.jobId,
        index: 3,
        grossPence: 2500,
        quote: SOLD,
        by: admin(),
        at,
      }),
    );
    expect(removed.quoteLine).toBeNull();
    expect((await acceptExtraWork(job.jobId))?.totalGrossPence).toBe(19_800);
  });

  it('takes off the shelf staff named when two shelves sold at a discount are near in price', async () => {
    // Sold at 5% off with a £40 and a £39 shelf: the invoice charges them £38 and £37.05, and staff
    // take the £38 one off. Its discounted price is nearer the £39 shelf's quoted one.
    const twoShelves = [...SOLD, found('shelving', 4000, 'shelf-a'), found('shelving', 3900, 'shelf-b')];
    const job = await first((scope) =>
      depositPaid(scope, [
        pricedLine('general_repairs', 'labour', 4750),
        pricedLine('general_repairs', 'materials', 1425),
        pricedLine('curtain_blind_fitting', 'labour', 8835),
        pricedLine('general_repairs', 'labour', 3800),
        pricedLine('general_repairs', 'labour', 3705),
      ]),
    );
    const removed = await first((scope) =>
      removeInvoiceLine(scope, {
        jobId: job.jobId,
        index: 3,
        grossPence: 3800,
        quote: twoShelves,
        by: admin(),
        at,
      }),
    );
    expect(removed.quoteLine?.lineKey).toBe('shelf-a');
    expect((await acceptExtraWork(job.jobId, twoShelves))?.totalGrossPence).toBe(15_800 + 3900);
  });

  it('refuses, changing nothing, extra work that would leave no line of the quote once the pole is off', async () => {
    const job = await first((scope) => depositPaid(scope));
    await first((scope) =>
      removeInvoiceLine(scope, {
        jobId: job.jobId,
        index: 2,
        grossPence: 9300,
        quote: SOLD,
        by: admin(),
        at,
      }),
    );
    const onlyPole = SOLD.filter((line) => line.lineKey === 'pole');
    await expect(acceptExtraWork(job.jobId, onlyPole)).rejects.toThrow(InvalidLinesError);
    expect((await first((scope) => balanceInvoice(scope, job.invoiceId))).totalGrossPence).toBe(6500);
  });

  it('refuses, changing nothing, a line taken off or added again as it was once already', async () => {
    // Intent: a repeated fix is refused as a money rule, never stopped by a duplicate-event fault.
    const job = await first((scope) => depositPaid(scope));
    const pole = { jobId: job.jobId, index: 2, grossPence: 9300, quote: SOLD, by: admin(), at };
    const putBack = {
      jobId: job.jobId,
      category: 'curtain_blind_fitting',
      kind: 'labour',
      grossPence: 9300,
      by: admin(),
      at,
    } as const;
    await first((scope) => removeInvoiceLine(scope, pole));
    await first((scope) => addInvoiceLine(scope, putBack));
    await expect(first((scope) => removeInvoiceLine(scope, pole))).rejects.toThrow(/taken off once already/);
    expect((await first((scope) => balanceInvoice(scope, job.invoiceId))).totalGrossPence).toBe(15_800);

    const other = await first((scope) => depositPaid(scope));
    const secondVisit = {
      jobId: other.jobId,
      category: 'general_repairs',
      kind: 'labour',
      grossPence: 2500,
      by: admin(),
      at,
    } as const;
    await first((scope) => addInvoiceLine(scope, secondVisit));
    await first((scope) =>
      removeInvoiceLine(scope, {
        jobId: other.jobId,
        index: 3,
        grossPence: 2500,
        quote: SOLD,
        by: admin(),
        at,
      }),
    );
    await expect(first((scope) => addInvoiceLine(scope, secondVisit))).rejects.toThrow(/added once already/);
    expect((await first((scope) => balanceInvoice(scope, other.invoiceId))).totalGrossPence).toBe(15_800);
  });
});

describe('adding a line to an invoice', () => {
  const secondVisit = { category: 'general_repairs', kind: 'labour', grossPence: 2500 } as const;

  it('adds the £25 extra: the total, the balance and the record follow', async () => {
    const job = await first((scope) => depositPaid(scope));
    const added = await first((scope) =>
      addInvoiceLine(scope, { jobId: job.jobId, ...secondVisit, by: admin(), at }),
    );
    expect(added.totalGrossPence).toBe(18_300);
    expect(added.outstandingPence).toBe(18_300 - job.deposit);
    await first(async (scope) => {
      const view = await balanceInvoice(scope, job.invoiceId);
      expect(view.lines.at(-1)).toMatchObject(pricedLine('general_repairs', 'labour', 2500));
      expect(view.totalGrossPence).toBe(18_300);
      expect(view.balancePence).toBe(18_300 - job.deposit);
      const [event] = await eventsOf(scope, job.invoiceId, 'invoice.extended');
      expect(event?.actor).toBe(admin());
      expect(event?.payload).toMatchObject({ totalGrossPence: 18_300, balancePence: 18_300 - job.deposit });
    });
  });

  it('keeps the added line when the customer later accepts extra work', async () => {
    const job = await first((scope) => depositPaid(scope));
    await first((scope) => addInvoiceLine(scope, { jobId: job.jobId, ...secondVisit, by: admin(), at }));
    const extended = await acceptExtraWork(job.jobId);
    expect(extended?.totalGrossPence).toBe(19_800 + 2500);
    await first(async (scope) => {
      const view = await balanceInvoice(scope, job.invoiceId);
      expect(view.lines.at(-1)).toMatchObject(pricedLine('general_repairs', 'labour', 2500));
      // What the customer's page and the desk add to the quote's total, as the invoice charges it.
      expect(await invoiceAgainstQuotePence(scope, job.jobId, WITH_SHELF)).toBe(2500);
    });
  });

  it('opens again an invoice the customer had paid in full', async () => {
    const job = await first((scope) => depositPaid(scope));
    await first((scope) => pay(scope, job.invoiceId, 15_800 - job.deposit, at));
    expect((await first((scope) => balanceInvoice(scope, job.invoiceId))).status).toBe('paid');
    await first((scope) => addInvoiceLine(scope, { jobId: job.jobId, ...secondVisit, by: admin(), at }));
    const view = await first((scope) => balanceInvoice(scope, job.invoiceId));
    expect(view.status).toBe('open');
    expect(view.balancePence).toBe(2500);
  });

  it('refuses, changing nothing, a fee, and a line once the balance is presented', async () => {
    const job = await first((scope) => depositPaid(scope));
    const add = (line: Pick<Parameters<typeof addInvoiceLine>[1], 'category' | 'kind'>) =>
      first((scope) =>
        addInvoiceLine(scope, { jobId: job.jobId, ...line, grossPence: 2500, by: admin(), at }),
      );
    await expect(add({ category: 'general_repairs', kind: 'fee' })).rejects.toThrow(MoneyRuleError);
    await expect(add({ category: 'evening_fee', kind: 'labour' })).rejects.toThrow(MoneyRuleError);
    expect((await first((scope) => balanceInvoice(scope, job.invoiceId))).totalGrossPence).toBe(15_800);

    await completeJob(t.db, seeded.first, { jobId: job.jobId, by: admin(), vouched: true }, presenting());
    await expect(add(secondVisit)).rejects.toThrow(MoneyRuleError);
    expect((await first((scope) => balanceInvoice(scope, job.invoiceId))).totalGrossPence).toBe(15_800);
  });
});

describe('voiding a balance carried over from the old app', () => {
  /** The pay link the cutover pass sends for it, from the provider: its reference. */
  async function payLinkSent(invoiceId: string, provider: PaymentProvider): Promise<string> {
    await requestOpeningBalances(
      t.db,
      seeded.first,
      { by: TEST, invoiceId, dryRun: false },
      { provider, at, deliver: async () => {} },
    );
    const [row] = await first((scope) =>
      scope.tx
        .select({ reference: schema.invoices.balanceProviderReference })
        .from(schema.invoices)
        .where(and(eq(schema.invoices.businessId, scope.businessId), eq(schema.invoices.id, invoiceId))),
    );
    if (!row?.reference) throw new Error('fixture expects the pay link to be sent');
    return row.reference;
  }

  it('voids it and reverses its opening entry, once', async () => {
    const opening = await first((scope) => carriedOverInvoice(scope, seeded.first));
    const voided = await first((scope) =>
      voidOpeningInvoice(scope, { invoiceId: opening.invoiceId, by: admin(), at }),
    );
    expect(voided).toMatchObject({ voided: true, balancePence: CARRIED_OVER_PENCE });
    await first(async (scope) => {
      expect((await balanceInvoice(scope, opening.invoiceId)).status).toBe('void');
      expect(await accountBalance(scope, 'accounts_receivable', { jobId: opening.jobId })).toBe(0);
      expect(await accountBalance(scope, 'owner_equity', { jobId: opening.jobId })).toBe(0);
      const [event] = await eventsOf(scope, opening.invoiceId, 'invoice.voided');
      expect(event?.actor).toBe(admin());
      expect(event?.payload).toMatchObject({ balancePence: CARRIED_OVER_PENCE, payLinkWithdrawn: false });
    });
    const again = await first((scope) =>
      voidOpeningInvoice(scope, { invoiceId: opening.invoiceId, by: admin(), at }),
    );
    expect(again.voided).toBe(false);
    expect(await first((scope) => accountBalance(scope, 'owner_equity', { jobId: opening.jobId }))).toBe(0);
  });

  it('waits for the provider to withdraw a pay link the customer holds', async () => {
    // The seeded customer has withdrawn marketing, which the cutover pass sends no link to.
    const opening = await first(async (scope) => {
      const customer = await createParty(scope, {
        createdFrom: 'import',
        displayName: 'Test Carryover',
        by: TEST,
      });
      await addIdentifier(scope, {
        partyId: customer,
        address: { kind: 'phone_e164', value: '+447700900461' },
        source: 'staff',
        by: TEST,
      });
      return carriedOverInvoice(scope, seeded.first, customer);
    });
    const provider = createFakePaymentProvider();
    const link = await payLinkSent(opening.invoiceId, provider);
    const voidIt = (withdrawn?: { reference: string; status: ProviderStatus }) =>
      first((scope) =>
        voidOpeningInvoice(scope, {
          invoiceId: opening.invoiceId,
          by: admin(),
          at,
          ...(withdrawn ? { withdrawn } : {}),
        }),
      );
    await expect(voidIt()).rejects.toThrow(MoneyRuleError);
    await expect(voidIt({ reference: link, status: 'pending' })).rejects.toThrow(MoneyRuleError);
    const answer = await provider.cancelPayment(link);
    if (!answer) throw new Error('the fake provider knows the link it made');
    await expect(voidIt({ reference: `${link}_other`, status: answer.status })).rejects.toThrow(
      MoneyRuleError,
    );
    expect((await voidIt({ reference: link, status: answer.status })).voided).toBe(true);
    const [event] = await first((scope) => eventsOf(scope, opening.invoiceId, 'invoice.voided'));
    expect(event?.payload).toMatchObject({ payLinkWithdrawn: true });
  });

  it('refuses one with a payment against it, and one Handy OS issued', async () => {
    const opening = await first((scope) => carriedOverInvoice(scope, seeded.first));
    await first((scope) => pay(scope, opening.invoiceId, 4000, at));
    await expect(
      first((scope) => voidOpeningInvoice(scope, { invoiceId: opening.invoiceId, by: admin(), at })),
    ).rejects.toThrow(MoneyRuleError);

    const issued = await first((scope) => depositPaid(scope));
    await expect(
      first((scope) => voidOpeningInvoice(scope, { invoiceId: issued.invoiceId, by: admin(), at })),
    ).rejects.toThrow(MoneyRuleError);
    expect((await first((scope) => balanceInvoice(scope, opening.invoiceId))).status).toBe('open');
  });
});
