/**
 * The operator program's money commands, against an embedded database: what each previews, what its
 * confirmed run does, and who may be named as deciding it. Every person, number and address here is
 * invented.
 *
 * Intent: docs/deploy.md, "The operator program": staff put right, on production, the unpaid jobs the
 * founder approved (balances sent though no handyman confirmed the work finished, a line of work not
 * done taken off, a £25 extra for a second visit added, a deposit refunded, jobs cancelled and
 * carried-over balances voided) without a signed-in desk session or a hand-built script; and the desk
 * signs off the handyman's pay for a balance presented on a staff member's word once the customer pays.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { createFakeProviders } from '@handy-os/comms/testing';
import { partyActor } from '@handy-os/contracts';
import { schema, withBusiness, type BusinessScope, type Database } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { raiseComplaint } from '@handy-os/desk';
import { addIdentifier, createParty, loadPrincipal } from '@handy-os/identity';
import {
  balanceInvoice,
  completeJob,
  createFakeDocumentStore,
  createFakePaymentProvider,
  issueInvoice,
  keyedLinesOfQuote,
  paidAndNotRefunded,
  pricedLine,
  requestOpeningBalances,
  setMoneySetting,
  type FakePaymentProvider,
  type PaymentProvider,
} from '@handy-os/money';
import { carriedOverInvoice, newJob, pay, REPAIR_LINES, TEST } from '@handy-os/money/testing';
import { cancelJob, quotedLinesOf } from '@handy-os/orchestration';
import { loadQuoteVersion } from '@handy-os/quoting';
import { deskJobMoney, signOffFromDesk } from './job-money';
import {
  OperatorRefusal,
  parseOperatorArgs,
  runOperator,
  type OperatorConfig,
  type OperatorDeps,
} from './operator-commands';
import { seedQuoteFixture } from './quote-fixtures';

let t: TestDatabase;
let seeded: SeededBusinesses;
let config: OperatorConfig;
let business: string[];
const at = new Date('2026-12-14T10:00:00Z');

beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  config = {
    businessId: seeded.first.businessId,
    businessTradingName: 'Invented Services',
    staging: false,
    twilioFromNumber: '+441632960000',
    resendFromEmail: 'desk@example.invalid',
  };
  business = ['--business', config.businessId];
}, 120_000);
afterAll(() => t?.close());

const first = <T>(work: (scope: BusinessScope) => Promise<T>) => withBusiness(t.db, seeded.first, work);
const admin = () => seeded.first.parties.admin;
/** The founder, whose sign-in opens the shell the program runs in. */
const owner = () => seeded.first.parties.owner;

/** The live deps on fakes, with every payment-provider call and every message counted. */
function liveDeps(payments: FakePaymentProvider = createFakePaymentProvider({ now: () => at })) {
  const providers = createFakeProviders(`operator-money-${Math.random()}`);
  const calls: string[] = [];
  const watched: PaymentProvider = {
    ...payments,
    requestPayment: (request) => (calls.push('requestPayment'), payments.requestPayment(request)),
    refundPayment: (request) => (calls.push('refundPayment'), payments.refundPayment(request)),
    cancelPayment: (reference) => (calls.push('cancelPayment'), payments.cancelPayment(reference)),
  };
  const deps: OperatorDeps = {
    now: at,
    payments: watched,
    notices: { providers },
    invoicePdf: { documents: createFakeDocumentStore(), publicBaseUrl: 'https://api.example.invalid/' },
    webBaseUrl: 'https://app.example.invalid',
  };
  const outside = () => ({
    provider: [...calls],
    messages: providers.messaging.sent.length + providers.email.sent.length,
  });
  return { deps, outside };
}

/** A preview's run: it must ask the provider nothing and send nothing. */
async function preview(args: string[]) {
  const { deps, outside } = liveDeps();
  const run = await operate(args, deps);
  expect(run.code).toBe(0);
  expect(run.text).toContain('Nothing was changed');
  expect(outside()).toEqual({ provider: [], messages: 0 });
  return run;
}

async function operate(args: string[], deps: OperatorDeps = liveDeps().deps) {
  const lines: string[] = [];
  const code = await runOperator(t.db, config, parseOperatorArgs(args), (line) => lines.push(line), deps);
  return { code, text: lines.join('\n') };
}

/** A job invoiced (a £101 repair unless named) with its deposit paid; nobody confirmed the work finished. */
async function depositPaid(lines = REPAIR_LINES) {
  return first(async (scope) => {
    const jobId = await newJob(scope, seeded.first);
    const invoice = await issueInvoice(scope, {
      jobId,
      lines,
      paymentOption: 'deposit_then_balance',
      by: TEST,
    });
    await pay(scope, invoice.invoiceId, invoice.dueOnAcceptancePence, at);
    return { jobId, invoiceId: invoice.invoiceId, deposit: invoice.dueOnAcceptancePence };
  });
}

const jobRow = (jobId: string) =>
  first(async (scope) => {
    const [row] = await scope.tx
      .select({ stage: schema.jobs.stage })
      .from(schema.jobs)
      .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)));
    return row;
  });

/** What the program recorded of the refunds and cancels it made on a job. */
const runsOn = (jobId: string) =>
  first((scope) =>
    scope.tx
      .select({ actor: schema.events.actor, payload: schema.events.payload })
      .from(schema.events)
      .where(
        and(
          eq(schema.events.businessId, scope.businessId),
          eq(schema.events.subjectId, jobId),
          eq(schema.events.type, 'job.money_fix_run'),
        ),
      ),
  );

const eventsOf = (subjectId: string, type: string) =>
  first((scope) =>
    scope.tx
      .select({ actor: schema.events.actor })
      .from(schema.events)
      .where(
        and(
          eq(schema.events.businessId, scope.businessId),
          eq(schema.events.subjectId, subjectId),
          eq(schema.events.type, type),
        ),
      ),
  );

describe('the money commands’ arguments', () => {
  const job = '018f6c2e-7b4a-7c3d-8e1f-9a0b1c2d3e61';
  const by = '018f6c2e-7b4a-7c3d-8e1f-9a0b1c2d3e62';
  it.each([
    [['balance-present', '--job', job], /needs --by/],
    [['invoice-line-remove', '--job', job, '--line', '0', '--amount', '93', '--by', by], /--line must be/],
    [
      ['invoice-line-remove', '--job', job, '--line', '3', '--amount', '93.5', '--by', by],
      /--amount must be pounds/,
    ],
    [
      ['job-refund', '--job', job, '--amount', '180', '--reason', 'because', '--by', by],
      /--reason must be one of/,
    ],
    [['job-refund', '--job', job, '--amount', '0', '--reason', 'cancelled', '--by', by], /more than nothing/],
    [
      [
        'job-refund',
        '--job',
        job,
        '--amount',
        '20',
        '--reason',
        'goodwill',
        '--by',
        by,
        '--ran-by',
        by,
        '--confirm',
      ],
      /needs --refunded-before/,
    ],
    [['job-cancel', '--job', job, '--by', by], /needs --ran-by/],
    [
      ['invoice-line-remove', '--job', job, '--line', '3', '--amount', '93', '--by', by, '--confirm'],
      /needs --total-before/,
    ],
    [
      [
        'invoice-line-add',
        '--job',
        job,
        '--category',
        'general_repairs',
        '--kind',
        'fee',
        '--amount',
        '25',
        '--by',
        by,
      ],
      /--kind must be labour or materials/,
    ],
    [
      [
        'invoice-line-add',
        '--job',
        job,
        '--category',
        'evening_fee',
        '--kind',
        'labour',
        '--amount',
        '25',
        '--by',
        by,
      ],
      /--category must be one of/,
    ],
    [
      [
        'invoice-line-add',
        '--job',
        job,
        '--category',
        'general_repairs',
        '--kind',
        'labour',
        '--amount',
        '25',
        '--by',
        by,
        '--confirm',
      ],
      /needs --total-before/,
    ],
  ])('refuses %j', (args, message) => {
    expect(() => parseOperatorArgs([args[0]!, '--business', job, ...args.slice(1)])).toThrow(message);
  });

  it('reads pounds as pence', () => {
    expect(
      parseOperatorArgs([
        'job-refund',
        '--business',
        job,
        '--job',
        job,
        '--amount',
        '787.50',
        '--reason',
        'cancelled',
        '--by',
        by,
        '--ran-by',
        by,
      ]),
    ).toMatchObject({ amountPence: 78_750 });
  });

  it('refuses a decider who cannot make the decision on the desk, before anything is read', async () => {
    const job = await depositPaid();
    const refused = operate([
      'job-cancel',
      ...business,
      '--job',
      job.jobId,
      '--by',
      seeded.first.parties.contractor,
      '--ran-by',
      owner(),
    ]);
    await expect(refused).rejects.toThrow(OperatorRefusal);
    await expect(refused).rejects.toThrow(/--by is not a staff member/);
    expect((await jobRow(job.jobId))?.stage).toBe('accepted');
  });

  it('refuses a runner who is not staff of this business, before anything is read', async () => {
    const job = await depositPaid();
    await expect(
      operate([
        'job-cancel',
        ...business,
        '--job',
        job.jobId,
        '--by',
        admin(),
        '--ran-by',
        seeded.first.parties.customer,
        '--confirm',
      ]),
    ).rejects.toThrow(/--ran-by is not a staff member/);
    expect((await jobRow(job.jobId))?.stage).toBe('accepted');
    expect(await runsOn(job.jobId)).toEqual([]);
  });
});

describe('balance-present', () => {
  it('previews, then presents the balance on the named person’s word and sends the invoice', async () => {
    const job = await depositPaid();
    const args = ['balance-present', ...business, '--job', job.jobId, '--by', admin()];
    await preview(args);
    expect((await first((scope) => balanceInvoice(scope, job.invoiceId))).presentedAt).toBeNull();

    const { deps, outside } = liveDeps();
    const done = await operate([...args, '--confirm'], deps);
    expect(done.code).toBe(0);
    expect((await jobRow(job.jobId))?.stage).toBe('done');
    expect((await first((scope) => balanceInvoice(scope, job.invoiceId))).balancePence).toBe(
      10_100 - job.deposit,
    );
    expect(await eventsOf(job.invoiceId, 'invoice.completion_vouched')).toEqual([
      { actor: partyActor(admin()) },
    ]);
    const sent = outside().messages;
    expect(sent).toBeGreaterThan(0);

    // A rerun, as after a run that stopped before sending: nothing is sent twice.
    const rerun = await operate([...args, '--confirm'], deps);
    expect(rerun.code).toBe(0);
    expect(outside().messages).toBe(sent);
    expect(await eventsOf(job.invoiceId, 'invoice.balance_presented')).toHaveLength(1);
  });

  it('lets the desk sign off the handyman’s pay once the customer pays, with no photos or sign-offs', async () => {
    const fixture = await seedQuoteFixture(t.db, seeded.first, {
      handyman: seeded.first.parties.contractor,
      stage: 'accepted',
    });
    const invoice = await first(async (scope) => {
      // The handyman's payment and deduction statement names it, so no payout is approved without it.
      await setMoneySetting(scope, 'cis.employer_reference', '000/XX00000', TEST);
      const issued = await issueInvoice(scope, {
        jobId: fixture.jobId,
        lines: REPAIR_LINES,
        paymentOption: 'deposit_then_balance',
        by: TEST,
      });
      await pay(scope, issued.invoiceId, issued.dueOnAcceptancePence, at);
      return issued;
    });
    const presented = await operate([
      'balance-present',
      ...business,
      '--job',
      fixture.jobId,
      '--by',
      admin(),
      '--confirm',
    ]);
    expect(presented.code).toBe(0);
    const signOff = () =>
      first(async (scope) => {
        const principal = await loadPrincipal(scope, admin());
        return signOffFromDesk(scope, principal!, fixture.jobId, at);
      });
    expect((await first((scope) => deskJobMoney(scope, fixture.jobId, at))).blockers).toEqual([
      'balance_unpaid',
    ]);
    await expect(signOff()).rejects.toThrow('payout approval is waiting: balance_unpaid');

    await first((scope) => pay(scope, invoice.invoiceId, invoice.balancePence, at));
    const signed = await signOff();
    expect(signed.blockers).toEqual([]);
    expect(signed.payoutId).toBeTruthy();
    expect((await jobRow(fixture.jobId))?.stage).toBe('closed');
  });

  it('names in its preview the open cards it presents past', async () => {
    const job = await depositPaid();
    await first((scope) => raiseComplaint(scope, { jobId: job.jobId, subjectId: randomUUID(), by: TEST }));
    const run = await preview(['balance-present', ...business, '--job', job.jobId, '--by', admin()]);
    expect(run.text).toContain("presented past the cards open on Ben's list that hold it: complaint");
  });

  it('sends the invoice that a run stopped after presenting never sent', async () => {
    const job = await depositPaid();
    await completeJob(
      t.db,
      seeded.first,
      { jobId: job.jobId, by: partyActor(admin()), vouched: true },
      {
        provider: createFakePaymentProvider({ now: () => at }),
        pdf: { documents: createFakeDocumentStore(), publicBaseUrl: 'https://api.example.invalid/' },
        at,
        deliver: async () => {},
      },
    );
    const { deps, outside } = liveDeps();
    const rerun = await operate(
      ['balance-present', ...business, '--job', job.jobId, '--by', admin(), '--confirm'],
      deps,
    );
    expect(rerun.code).toBe(0);
    expect(outside().messages).toBeGreaterThan(0);
  });

  it('refuses where the payment provider is not configured, presenting nothing', async () => {
    const job = await depositPaid();
    const { deps } = liveDeps();
    delete deps.payments;
    await expect(
      operate(['balance-present', ...business, '--job', job.jobId, '--by', admin(), '--confirm'], deps),
    ).rejects.toThrow(/not configured here: payments/);
    expect((await jobRow(job.jobId))?.stage).toBe('accepted');
  });
});

describe('invoice-line-remove', () => {
  it('previews, then takes the named line off, and a rerun takes nothing else off', async () => {
    // Two lines of the same amount: a rerun by line and amount alone would take off the second.
    const job = await depositPaid([
      pricedLine('general_repairs', 'labour', 5000),
      pricedLine('general_repairs', 'labour', 5000),
      pricedLine('general_repairs', 'materials', 1500),
    ]);
    const args = [
      'invoice-line-remove',
      ...business,
      '--job',
      job.jobId,
      '--line',
      '1',
      '--amount',
      '50',
      '--by',
      admin(),
    ];
    expect((await preview(args)).text).toContain('add --confirm --total-before 115.00');
    expect((await first((scope) => balanceInvoice(scope, job.invoiceId))).totalGrossPence).toBe(11_500);

    const confirmed = [...args, '--confirm', '--total-before', '115.00'];
    expect((await operate(confirmed)).code).toBe(0);
    const view = await first((scope) => balanceInvoice(scope, job.invoiceId));
    expect(view.totalGrossPence).toBe(6500);
    expect(view.balancePence).toBe(6500 - job.deposit);

    await expect(operate(confirmed)).rejects.toThrow(/the invoice totals £65.00, not £115.00/);
    expect((await first((scope) => balanceInvoice(scope, job.invoiceId))).totalGrossPence).toBe(6500);
  });

  it('records the accepted quote’s line it takes off, which extra work accepted later leaves off', async () => {
    // Intent: a line taken off with invoice-line-remove must not come back when extra work is accepted.
    const fixture = await seedQuoteFixture(t.db, seeded.first, {
      handyman: seeded.first.parties.contractor,
      stage: 'accepted',
    });
    const { invoiceId, last } = await first(async (scope) => {
      const keyed = keyedLinesOfQuote(quotedLinesOf((await loadQuoteVersion(scope, fixture.versionId))!));
      const issued = await issueInvoice(scope, {
        jobId: fixture.jobId,
        lines: keyed.map(({ line }) => line),
        paymentOption: 'deposit_then_balance',
        by: TEST,
      });
      const { lineKey, line } = keyed.at(-1)!;
      return {
        invoiceId: issued.invoiceId,
        last: { place: keyed.length, lineKey, line, total: issued.totalGrossPence },
      };
    });
    const pounds = (amount: number) => (amount / 100).toFixed(2);
    const done = await operate([
      'invoice-line-remove',
      ...business,
      '--job',
      fixture.jobId,
      '--line',
      String(last.place),
      '--amount',
      pounds(last.line.grossPence),
      '--by',
      admin(),
      '--confirm',
      '--total-before',
      pounds(last.total),
    ]);
    expect(done.code).toBe(0);
    expect(done.text).toContain(
      `it is the accepted quote's ${last.line.category}, ${last.line.kind} line at £${pounds(last.line.grossPence)}`,
    );
    const [removal] = await first((scope) =>
      scope.tx
        .select({ payload: schema.events.payload })
        .from(schema.events)
        .where(and(eq(schema.events.subjectId, invoiceId), eq(schema.events.type, 'invoice.line_removed'))),
    );
    expect(removal?.payload).toMatchObject({ quoteLineKey: last.lineKey });
  });
});

describe('invoice-line-add', () => {
  it('previews, then adds the agreed line, and a rerun adds nothing', async () => {
    const job = await depositPaid();
    const args = [
      'invoice-line-add',
      ...business,
      '--job',
      job.jobId,
      '--category',
      'general_repairs',
      '--kind',
      'labour',
      '--amount',
      '25',
      '--by',
      admin(),
    ];
    const previewed = await preview(args);
    expect(previewed.text).toContain('add --confirm --total-before 101.00');
    expect(previewed.text).toContain('+3. general_repairs, labour: £25.00');
    expect((await first((scope) => balanceInvoice(scope, job.invoiceId))).totalGrossPence).toBe(10_100);

    const confirmed = [...args, '--confirm', '--total-before', '101.00'];
    const { deps, outside } = liveDeps();
    expect((await operate(confirmed, deps)).code).toBe(0);
    const view = await first((scope) => balanceInvoice(scope, job.invoiceId));
    expect(view.totalGrossPence).toBe(12_600);
    expect(view.balancePence).toBe(12_600 - job.deposit);
    expect(await eventsOf(job.invoiceId, 'invoice.extended')).toEqual([{ actor: partyActor(admin()) }]);
    expect(outside()).toEqual({ provider: [], messages: 0 });

    await expect(operate(confirmed)).rejects.toThrow(/the invoice totals £126.00, not £101.00/);
    expect((await first((scope) => balanceInvoice(scope, job.invoiceId))).totalGrossPence).toBe(12_600);
  });

  it('refuses, changing nothing, the same line added again after it was taken off', async () => {
    // Intent: a rerun of an add is refused by the program, never stopped by a duplicate-event fault.
    const job = await depositPaid();
    const add = [
      'invoice-line-add',
      ...business,
      '--job',
      job.jobId,
      '--category',
      'general_repairs',
      '--kind',
      'labour',
      '--amount',
      '25',
      '--by',
      admin(),
      '--confirm',
      '--total-before',
      '101.00',
    ];
    expect((await operate(add)).code).toBe(0);
    const remove = ['invoice-line-remove', ...business, '--job', job.jobId, '--line', '3', '--amount', '25'];
    expect((await operate([...remove, '--by', admin(), '--confirm', '--total-before', '126.00'])).code).toBe(
      0,
    );

    const again = operate(add);
    await expect(again).rejects.toBeInstanceOf(OperatorRefusal);
    await expect(again).rejects.toThrow(/the same line was added once already/);
    expect((await first((scope) => balanceInvoice(scope, job.invoiceId))).totalGrossPence).toBe(10_100);
  });
});

describe('job-refund', () => {
  it('refunds through the provider and the ledger together, and a rerun refunds nothing twice', async () => {
    const job = await depositPaid();
    const args = [
      'job-refund',
      ...business,
      '--job',
      job.jobId,
      '--amount',
      '20',
      '--reason',
      'goodwill',
      '--by',
      admin(),
      '--ran-by',
      owner(),
    ];
    expect((await preview(args)).text).toContain('add --confirm --refunded-before 0.00');
    expect(await first((scope) => paidAndNotRefunded(scope, job.jobId))).toBe(job.deposit);
    expect(await runsOn(job.jobId)).toEqual([]);

    const confirmed = [...args, '--confirm', '--refunded-before', '0.00'];
    const { deps, outside } = liveDeps();
    expect((await operate(confirmed, deps)).code).toBe(0);
    expect(await first((scope) => paidAndNotRefunded(scope, job.jobId))).toBe(job.deposit - 2000);
    const made = [
      {
        actor: 'system:operator-tool',
        payload: { command: 'job-refund', decidedBy: admin(), ranBy: owner(), amountPence: 2000 },
      },
    ];
    expect(await runsOn(job.jobId)).toEqual(made);

    await expect(operate(confirmed, deps)).rejects.toThrow(/£20.00 has been refunded on this job/);
    expect(outside().provider).toEqual(['refundPayment']);
    expect(await first((scope) => paidAndNotRefunded(scope, job.jobId))).toBe(job.deposit - 2000);
    expect(await runsOn(job.jobId)).toEqual(made);
  });

  it('answers 1 and keeps the card when the provider does not confirm it', async () => {
    const job = await depositPaid();
    const failing = createFakePaymentProvider({ now: () => at });
    failing.failRefunds('insufficient_funds');
    const { deps } = liveDeps(failing);
    const args = [
      'job-refund',
      ...business,
      '--job',
      job.jobId,
      '--amount',
      '20',
      '--reason',
      'goodwill',
      '--by',
      admin(),
      '--ran-by',
      owner(),
      '--confirm',
      '--refunded-before',
      '0',
    ];
    const done = await operate(args, deps);
    expect(done.code).toBe(1);
    expect(done.text).toContain('stays on Ben');
    expect(await first((scope) => paidAndNotRefunded(scope, job.jobId))).toBe(job.deposit);
    // Recorded before the provider was asked, so a refund it refused is on record as asked for.
    const asked = [{ command: 'job-refund', decidedBy: admin(), ranBy: owner(), amountPence: 2000 }];
    expect((await runsOn(job.jobId)).map((run) => run.payload)).toEqual(asked);

    // Tried again by the same people with the same figures: the one record stands.
    expect((await operate(args, deps)).code).toBe(1);
    expect((await runsOn(job.jobId)).map((run) => run.payload)).toEqual(asked);
  });
});

describe('job-cancel', () => {
  it('previews, then cancels and refunds what was paid', async () => {
    const job = await depositPaid();
    const args = ['job-cancel', ...business, '--job', job.jobId, '--by', admin(), '--ran-by', owner()];
    await preview(args);
    expect((await jobRow(job.jobId))?.stage).toBe('accepted');
    expect(await runsOn(job.jobId)).toEqual([]);

    const done = await operate([...args, '--confirm']);
    expect(done.code).toBe(0);
    expect((await jobRow(job.jobId))?.stage).toBe('cancelled');
    expect(await first((scope) => paidAndNotRefunded(scope, job.jobId))).toBe(0);
    expect(await runsOn(job.jobId)).toEqual([
      {
        actor: 'system:operator-tool',
        payload: { command: 'job-cancel', decidedBy: admin(), ranBy: owner(), amountPence: job.deposit },
      },
    ]);
  });

  it('cancels, and answers 1 with the refund left on Ben’s list, when the provider does not confirm it', async () => {
    const job = await depositPaid();
    const failing = createFakePaymentProvider({ now: () => at });
    failing.failRefunds('insufficient_funds');
    const done = await operate(
      ['job-cancel', ...business, '--job', job.jobId, '--by', admin(), '--ran-by', owner(), '--confirm'],
      liveDeps(failing).deps,
    );
    expect(done.code).toBe(1);
    expect((await jobRow(job.jobId))?.stage).toBe('cancelled');
    expect(await first((scope) => paidAndNotRefunded(scope, job.jobId))).toBe(job.deposit);
  });

  it('records nothing when the desk refuses the cancel after the preview read it as cancellable', async () => {
    // Intent: the run is recorded only as made; a cancel the desk refused was not made by this program.
    const job = await depositPaid();
    let rehearsed = false;
    const racing = new Proxy(t.db, {
      get(target, key) {
        if (key === 'transaction')
          return async (...args: Parameters<Database['transaction']>) => {
            if (rehearsed) {
              rehearsed = false;
              // Ben cancels the job on the desk between the program's rehearsal and its cancel.
              await withBusiness(target, seeded.first, async (scope) => {
                const principal = (await loadPrincipal(scope, admin()))!;
                await cancelJob(scope, { jobId: job.jobId, by: principal }, at);
              });
            }
            return target.transaction(...args).catch((error: unknown) => {
              if (error instanceof Error && error.message === 'rehearsed') rehearsed = true;
              throw error;
            });
          };
        const value: unknown = Reflect.get(target, key);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    const args = ['job-cancel', ...business, '--job', job.jobId, '--by', admin(), '--ran-by', owner()];
    await expect(
      runOperator(racing, config, parseOperatorArgs([...args, '--confirm']), () => {}, liveDeps().deps),
    ).rejects.toThrow(/the desk refused it: not_cancellable/);
    expect((await jobRow(job.jobId))?.stage).toBe('cancelled');
    expect(await runsOn(job.jobId)).toEqual([]);
  });
});

describe('invoice-void', () => {
  /**
   * A carried-over balance whose pay link the cutover pass sent, and that link's provider reference.
   * The seeded customer has withdrawn marketing, which the pass sends no link to, so it is another's.
   */
  async function linkedCarryOver(payments: FakePaymentProvider, phone: string) {
    const opening = await first(async (scope) => {
      const customer = await createParty(scope, {
        createdFrom: 'import',
        displayName: 'Test Carryover',
        by: TEST,
      });
      await addIdentifier(scope, {
        partyId: customer,
        address: { kind: 'phone_e164', value: phone },
        source: 'staff',
        by: TEST,
      });
      return carriedOverInvoice(scope, seeded.first, customer);
    });
    await requestOpeningBalances(
      t.db,
      seeded.first,
      { by: TEST, invoiceId: opening.invoiceId, dryRun: false },
      { provider: payments, at, deliver: async () => {} },
    );
    const [invoice] = await first((scope) =>
      scope.tx
        .select({ reference: schema.invoices.balanceProviderReference })
        .from(schema.invoices)
        .where(
          and(eq(schema.invoices.businessId, scope.businessId), eq(schema.invoices.id, opening.invoiceId)),
        ),
    );
    if (!invoice?.reference) throw new Error('fixture expects the pay link to be sent');
    return { ...opening, reference: invoice.reference };
  }
  const status = async (invoiceId: string) =>
    (await first((scope) => balanceInvoice(scope, invoiceId))).status;

  it('withdraws the pay link at the provider, then voids the carried-over balance', async () => {
    const payments = createFakePaymentProvider({ now: () => at });
    const opening = await linkedCarryOver(payments, '+447700900462');
    const args = ['invoice-void', ...business, '--invoice', opening.invoiceId, '--by', admin()];

    const preview = await operate(args, liveDeps(payments).deps);
    expect(preview.text).toContain('its pay link is withdrawn at the card provider first');
    expect(await status(opening.invoiceId)).toBe('open');
    expect((await payments.getPayment(opening.reference))?.status).toBe('pending');

    expect((await operate([...args, '--confirm'], liveDeps(payments).deps)).code).toBe(0);
    expect(await status(opening.invoiceId)).toBe('void');
    expect((await payments.getPayment(opening.reference))?.status).toBe('cancelled');
  });

  it('refuses an invoice Handy OS issued before its pay link is touched', async () => {
    const job = await depositPaid();
    const presenting = liveDeps();
    await operate(
      ['balance-present', ...business, '--job', job.jobId, '--by', admin(), '--confirm'],
      presenting.deps,
    );
    expect((await first((scope) => balanceInvoice(scope, job.invoiceId))).payUrl).toBeTruthy();

    const { deps, outside } = liveDeps();
    await expect(
      operate(['invoice-void', ...business, '--invoice', job.invoiceId, '--by', admin(), '--confirm'], deps),
    ).rejects.toThrow(/carried over from the old app/);
    expect(outside().provider).toEqual([]);
    expect(await status(job.invoiceId)).toBe('open');
  });

  it('voids nothing when the customer has paid the link', async () => {
    const payments = createFakePaymentProvider({ now: () => at });
    const opening = await linkedCarryOver(payments, '+447700900463');
    payments.settlePayment(opening.reference, at);
    await expect(
      operate(
        ['invoice-void', ...business, '--invoice', opening.invoiceId, '--by', admin(), '--confirm'],
        liveDeps(payments).deps,
      ),
    ).rejects.toThrow(/has paid its pay link/);
    expect(await status(opening.invoiceId)).toBe('open');
  });
});
