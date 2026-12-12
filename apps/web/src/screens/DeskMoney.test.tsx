// @vitest-environment jsdom
/**
 * Quotes, invoices and money on the desk's Customer and Job cards. Intent, the plan for the desk
 * as one hub (piece 3): what a customer owes and has paid, each quote version with its state, each
 * invoice with its payments, and the quote the job was paid on, drawn from the views as they are
 * served, with a preview that never touches the customer's own link.
 */
import type { DeskCustomerView, DeskInvoiceRow, DeskQuoteRow, PipelineCard } from '@handy-os/contracts';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { emptyDeskHome, job, meAs, minutesAgo, sheet, uuid } from '../test/fixtures';
import { EXPRESS_VIEW } from '../quote/express/fixtures';
import { answer, renderApp } from '../test/harness';

const PARTY = uuid(600);
const JOB = uuid(7);
const tile: PipelineCard = {
  key: 'call:one',
  place: 'calls',
  jobId: null,
  callerPartyId: PARTY,
  exceptionId: null,
  title: 'New caller',
  district: null,
  holder: null,
  standing: 'missed_call',
  since: minutesAgo(12),
  bookedDay: null,
  slot: null,
  hold: null,
};

const quote = (over: Partial<DeskQuoteRow>): DeskQuoteRow => ({
  jobId: JOB,
  title: 'Repair the garden fence',
  versionId: uuid(70),
  versionNo: 2,
  state: 'not_opened',
  fromOldApp: false,
  totalPence: 42000,
  depositPence: 12600,
  sentAt: '2026-10-05T08:00:00.000Z',
  channel: 'whatsapp',
  openedAt: null,
  priceHeldUntil: null,
  followUps: 0,
  paid: null,
  handyman: null,
  invoice: null,
  ...over,
});

const invoice = (over: Partial<DeskInvoiceRow>): DeskInvoiceRow => ({
  invoiceId: uuid(80),
  number: 14,
  openingBalance: false,
  jobId: JOB,
  title: 'Repair the garden fence',
  issuedAt: '2026-10-05T09:00:00.000Z',
  status: 'open',
  paymentOption: 'deposit_then_balance',
  totalPence: 42000,
  vatPence: 7000,
  discountPence: 0,
  payments: [
    { kind: 'deposit', amountPence: 12600, receivedAt: '2026-10-05T09:30:00.000Z', provider: 'stripe' },
  ],
  paidPence: 12600,
  refundedPence: 0,
  leftPence: 29400,
  balanceAskedAt: null,
  balanceDueOn: null,
  balanceUndeliveredAt: null,
  pdfPath: null,
  ...over,
});

const customer = (over: Partial<DeskCustomerView> = {}): DeskCustomerView => ({
  partyId: PARTY,
  name: 'Priya Example',
  contact: [{ kind: 'phone_e164', value: '+447700900931' }],
  jobs: [
    {
      jobId: JOB,
      title: 'Repair the garden fence',
      stage: 'scheduled',
      createdAt: '2026-10-04T08:00:00.000Z',
      address: '3 Example Road, NG3 1AA',
      propertyId: null,
      bookedDay: '2026-11-10',
      handyman: 'Ravi Example',
      acceptedPence: 42000,
    },
  ],
  money: { owedPence: 29400, paidPence: 12600 },
  stopContact: null,
  firstContact: null,
  quotes: [],
  invoices: [],
  notCustomer: null,
  total: 0,
  timeline: [],
  ...over,
});

function open(view: DeskCustomerView, more = {}) {
  return renderApp({
    at: '/desk/pipeline',
    answers: {
      ...answer('me', meAs('operator', 'Test Operator')),
      ...answer('deskExceptions', { items: [] }),
      ...answer('deskHome', emptyDeskHome({ pipeline: [tile] })),
      ...answer('settingProposals', { proposals: [] }),
      ...answer('deskCustomer', view, { partyId: PARTY }),
      ...more,
    },
  });
}

const card = async () => {
  await userEvent.click(await screen.findByRole('button', { name: /New caller/ }));
  return screen.findByRole('region', { name: 'Customer' });
};

describe('a customer’s quotes and money', () => {
  it('the header says what they owe and have paid, and a stop-contact request', async () => {
    open(customer({ stopContact: { since: '2026-10-02T09:15:00.000Z', scopes: ['all'] } }));
    const one = await card();
    expect(await within(one).findByText('Owes £294.00')).toBeVisible();
    expect(within(one).getByText('Paid £126.00 in all')).toBeVisible();
    expect(within(one).getByText('Asked us to stop contact since Fri 2 Oct, 10:15.')).toBeVisible();
  });

  it('lists a sent version with its price and when it went, and a paid one as paid', async () => {
    open(
      customer({
        quotes: [
          quote({
            versionId: uuid(71),
            versionNo: 3,
            state: 'paid',
            handyman: 'Ravi Example',
            paid: { at: '2026-10-05T09:30:00.000Z', amountPence: 12600 },
            invoice: { number: 14, totalPence: 42000, paidPence: 12600, leftPence: 29400 },
          }),
          quote({ versionId: uuid(70), versionNo: 2, state: 'replaced', totalPence: 38000 }),
        ],
      }),
    );
    const one = await card();
    await userEvent.click(within(one).getByRole('tab', { name: /Quotes/ }));
    const live = within(one).getAllByRole('listitem')[0]!;
    expect(live).toHaveTextContent('Repair the garden fence · version 3');
    expect(live).toHaveTextContent('£420.00');
    expect(live.querySelector('.dk-tag')).toHaveTextContent('Paid');
    expect(live).toHaveTextContent('Mon 5 Oct, 9:00 by WhatsApp');
    expect(live).toHaveTextContent('No. 14');
    // The replaced version folds under Earlier.
    expect(within(one).getByText('Earlier (1)')).toBeVisible();
    expect(within(one).getByText('Earlier (1)').closest('details')).toHaveTextContent('version 2');
    expect(within(one).getByText('Earlier (1)').closest('details')).toHaveTextContent('£380.00');
  });

  it('marks an opening balance and a moved-over quote as from the old app', async () => {
    open(
      customer({
        quotes: [quote({ state: 'from_old_app', fromOldApp: true, sentAt: null, channel: null })],
        invoices: [
          invoice({ number: 3, openingBalance: true, payments: [], paidPence: 0, leftPence: 42000 }),
        ],
      }),
    );
    const one = await card();
    await userEvent.click(within(one).getByRole('tab', { name: /Quotes/ }));
    expect(within(one).getByText('From the old app')).toBeVisible();
    expect(within(one).getByText('Not sent from here')).toBeVisible();
    await userEvent.click(within(one).getByRole('tab', { name: /Invoices/ }));
    const row = within(one).getAllByRole('listitem')[0]!;
    expect(row).toHaveTextContent('Opening balance · Repair the garden fence');
    expect(within(row).getByText('From the old app')).toBeVisible();
  });

  it('an invoice shows its payments, what is left and a balance that did not arrive', async () => {
    open(
      customer({
        invoices: [
          invoice({
            balanceAskedAt: '2026-11-11T09:00:00.000Z',
            balanceDueOn: '2026-11-18',
            balanceUndeliveredAt: '2026-11-11T09:05:00.000Z',
            refundedPence: 1000,
          }),
        ],
      }),
    );
    const one = await card();
    await userEvent.click(within(one).getByRole('tab', { name: /Invoices/ }));
    const row = within(one).getAllByRole('listitem')[0]!;
    expect(row).toHaveTextContent('Invoice 14');
    expect(within(row).getByRole('list', { name: 'Payments' })).toHaveTextContent(
      'Deposit · Mon 5 Oct, 10:30 · stripe£126.00',
    );
    expect(row).toHaveTextContent('Left£294.00');
    expect(row).toHaveTextContent('Refunded£10.00');
    expect(row).toHaveTextContent('due Wed 18 Nov');
    expect(row).toHaveTextContent('The balance message did not arrive');
  });

  it('the Jobs tab adds each job’s address, day, handyman and accepted price', async () => {
    open(customer());
    const one = await card();
    await userEvent.click(within(one).getByRole('tab', { name: /Jobs/ }));
    expect(one).toHaveTextContent(
      '3 Example Road, NG3 1AA · booked Tue 10 Nov · Ravi Example · accepted £420.00',
    );
  });

  it('the timeline names the version and price, and the opening of the quote is a key moment', async () => {
    open(
      customer({
        quotes: [quote({ state: 'opened', openedAt: '2026-10-05T12:00:00.000Z' })],
        timeline: [
          {
            id: uuid(1),
            type: 'quote.link_created',
            at: '2026-10-05T08:00:00.000Z',
            by: 'staff',
            outcome: null,
            jobId: JOB,
            versionNo: 2,
            amountPence: 42000,
          },
          {
            id: uuid(2),
            type: 'payment.received',
            at: '2026-10-05T09:30:00.000Z',
            by: 'system',
            outcome: null,
            jobId: null,
            amountPence: 12600,
            invoiceNumber: 14,
          },
        ],
      }),
    );
    const one = await card();
    const lines = within(one)
      .getAllByRole('listitem')
      .map((item) => item.querySelector('b')!.textContent);
    expect(lines).toEqual(['Opened the quote', 'Payment received', 'Quote sent to the customer']);
    expect(one).toHaveTextContent('version 2 · £420.00');
    expect(one).toHaveTextContent('£126.00 · invoice 14');
  });

  it('opens the preview from the desk’s own read and never the customer’s link', async () => {
    const { calls } = open(customer({ quotes: [quote({ state: 'opened' })] }), {
      ...answer('deskQuotePreview', EXPRESS_VIEW, { jobId: JOB }),
    });
    const one = await card();
    await userEvent.click(within(one).getByRole('tab', { name: /Quotes/ }));
    await userEvent.click(within(one).getByRole('button', { name: 'Open as they see it' }));
    const preview = await within(one).findByRole('region', { name: 'The quote as they see it' });
    expect(await within(preview).findByText(EXPRESS_VIEW.jobTitle)).toBeVisible();
    expect(preview).toHaveTextContent('holds no price and books nothing');
    expect(calls.some((call) => call.path.endsWith(`/v1/desk/jobs/${JOB}/quote-preview`))).toBe(true);
    expect(calls.some((call) => /\/v1\/quotes?\//.test(call.path) && !call.path.includes('/desk/'))).toBe(
      false,
    );
  });
});

describe('a job’s quote on its card', () => {
  it('keeps the version they paid on, what is left and the invoice, with earlier versions folded', async () => {
    const paid = quote({
      versionNo: 3,
      state: 'paid',
      paid: { at: '2026-10-05T09:30:00.000Z', amountPence: 12600 },
      invoice: { number: 14, totalPence: 42000, paidPence: 12600, leftPence: 29400 },
    });
    open(customer({ quotes: [paid] }), {
      ...answer(
        'jobSheet',
        sheet({
          viewer: 'desk',
          job: job(7, { title: 'Repair the garden fence', stage: 'accepted' }),
          desk: {
            quote: null,
            versions: [
              paid,
              quote({
                versionId: uuid(71),
                versionNo: 1,
                state: 'replaced',
                fromOldApp: true,
                totalPence: 30000,
              }),
            ],
            paidPence: 12600,
            refundedPence: 0,
            leftPence: 29400,
          },
        }),
        { jobId: JOB },
      ),
    });
    const customerCard = await card();
    await userEvent.click(within(customerCard).getByRole('tab', { name: /Jobs/ }));
    await userEvent.click(
      await within(customerCard).findByRole('button', { name: /Repair the garden fence/ }),
    );
    const one = await screen.findByRole('region', { name: 'Job' });
    const accepted = await within(one).findByRole('region', { name: 'Accepted quote' });
    expect(accepted).toHaveTextContent('Version 3£420.00');
    expect(accepted).toHaveTextContent('Deposit£126.00');
    expect(accepted).toHaveTextContent('Left£294.00');
    expect(accepted).toHaveTextContent('No. 14');
    const earlier = within(one).getByText('Earlier versions (1)').closest('details')!;
    expect(earlier).toHaveTextContent('Version 1 · Replaced · From the old app');
    expect(earlier).toHaveTextContent('£300.00');
  });
});
