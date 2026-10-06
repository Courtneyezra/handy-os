/**
 * The one ledger: balanced, in whole pence, append-only, tagged to business and job, and held by the
 * database as well as by the code.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LEDGER_ACCOUNTS } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness, type BusinessScope } from '@handy-os/db';
import {
  createTestDatabase,
  failure,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { eq, sql } from 'drizzle-orm';
import {
  accountBalance,
  credit,
  debit,
  InvalidEntryError,
  postEntry,
  trialBalance,
  UnbalancedEntryError,
  type NewEntry,
} from './ledger';
import { newJob, TEST } from './test-support';

let t: TestDatabase;
let seeded: SeededBusinesses;
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
});
afterAll(() => t.close());

const at = new Date('2026-10-12T10:00:00Z');
const entry = (over: Partial<NewEntry> = {}): NewEntry => ({
  kind: 'customer_payment',
  occurredAt: at,
  postings: [debit('provider_clearing', 12000), credit('vat_control', 2000), credit('sales', 10000)],
  by: TEST,
  idempotencyKey: randomUUID(),
  ...over,
});
const first = <T>(work: (scope: BusinessScope) => Promise<T>) => withBusiness(t.db, seeded.first, work);

describe('postEntry', () => {
  it('writes a balanced entry with its postings, each tagged to the business and the job', async () => {
    const { jobId, entryId } = await first(async (scope) => {
      const jobId = await newJob(scope, seeded.first);
      return { jobId, ...(await postEntry(scope, entry({ jobId, taxPoint: '2026-10-12' }))) };
    });
    const [header] = await t.admin(
      `select kind, job_id, tax_point::text, recorded_by, business_id from ledger_entries where id = $1`,
      [entryId],
    );
    expect(header).toEqual({
      kind: 'customer_payment',
      job_id: jobId,
      tax_point: '2026-10-12',
      recorded_by: 'system:test',
      business_id: seeded.first.businessId,
    });
    const postings = await t.admin(
      `select account, direction, amount_pence, job_id, business_id from ledger_postings where entry_id = $1 order by amount_pence desc`,
      [entryId],
    );
    expect(postings).toEqual(
      [
        ['provider_clearing', 'debit', 12000],
        ['sales', 'credit', 10000],
        ['vat_control', 'credit', 2000],
      ].map(([account, direction, amount_pence]) => ({
        account,
        direction,
        amount_pence,
        job_id: jobId,
        business_id: seeded.first.businessId,
      })),
    );
  });

  it('records an event for the entry and for every posting', async () => {
    const { entryId } = await first((scope) => postEntry(scope, entry()));
    const events = await t.admin<{ type: string; n: number }>(
      `select e.type, count(*)::int as n from events e
       where (e.subject_table = 'ledger_entries' and e.subject_id = $1)
          or (e.subject_table = 'ledger_postings' and e.subject_id in (select id from ledger_postings where entry_id = $1))
       group by 1 order by 1`,
      [entryId],
    );
    expect(events).toEqual([
      { type: 'ledger.entry_posted', n: 1 },
      { type: 'ledger.posting_recorded', n: 3 },
    ]);
  });

  it('refuses an entry that does not balance', async () => {
    const lopsided = entry({ postings: [debit('provider_clearing', 12000), credit('sales', 11999)] });
    await expect(first((scope) => postEntry(scope, lopsided))).rejects.toBeInstanceOf(UnbalancedEntryError);
    await expect(first((scope) => postEntry(scope, lopsided))).rejects.toThrow(
      /debits 12000 pence, credits 11999 pence/,
    );
  });

  it('refuses money in a float, a negative amount, an unknown account and a one-sided entry', async () => {
    const attempt = (postings: NewEntry['postings']) =>
      first((scope) => postEntry(scope, entry({ postings })));
    await expect(attempt([debit('bank', 10.5), credit('sales', 10.5)])).rejects.toThrow(
      /whole number of pence/,
    );
    await expect(attempt([debit('bank', 0.1 + 0.2), credit('sales', 0.3)])).rejects.toBeInstanceOf(
      InvalidEntryError,
    );
    await expect(attempt([debit('bank', -100), credit('sales', -100)])).rejects.toThrow(
      /whole number of pence/,
    );
    await expect(attempt([debit('petty_cash' as 'bank', 100), credit('sales', 100)])).rejects.toThrow(
      /not a ledger account/,
    );
    await expect(attempt([debit('bank', 100)])).rejects.toThrow(/at least two postings/);
    await expect(attempt([])).rejects.toThrow(/at least two postings/);
  });

  it('leaves out a posting of nothing, and still needs two sides', async () => {
    const { entryId } = await first((scope) =>
      postEntry(
        scope,
        entry({
          postings: [debit('provider_clearing', 5000), credit('vat_control', 0), credit('sales', 5000)],
        }),
      ),
    );
    const [count] = await t.admin<{ n: number }>(
      `select count(*)::int as n from ledger_postings where entry_id = $1`,
      [entryId],
    );
    expect(count?.n).toBe(2);
    await expect(
      first((scope) => postEntry(scope, entry({ postings: [debit('bank', 0), credit('sales', 0)] }))),
    ).rejects.toThrow(/at least two postings/);
  });

  it('refuses the same movement twice', async () => {
    const once = entry();
    await first((scope) => postEntry(scope, once));
    expect(await failure(first((scope) => postEntry(scope, once)))).toMatch(/already recorded/);
    const [count] = await t.admin<{ n: number }>(
      `select count(*)::int as n from events where idempotency_key = $1`,
      [`ledger.entry_posted:${once.idempotencyKey}`],
    );
    expect(count?.n).toBe(1);
  });
});

describe('the database holds the ledger whatever code writes to it', () => {
  /** Write an entry round postEntry, with its events, so only the ledger's own guard can object. */
  const bypass = (scope: BusinessScope, entryId: string, postings: Array<['debit' | 'credit', number]>) =>
    Promise.all(
      postings.map(async ([direction, amountPence]) => {
        const id = randomUUID();
        await scope.tx.execute(
          sql`insert into ledger_postings (id, business_id, entry_id, account, direction, amount_pence)
              values (${id}, ${scope.businessId}, ${entryId}, 'sales', ${direction}, ${amountPence})`,
        );
        await appendEvent(scope, {
          type: 'ledger.posting_recorded',
          actor: TEST,
          subjectId: id,
          payload: { entryId, account: 'sales', direction, amountPence },
          idempotencyKey: `test:${id}`,
        });
      }),
    );
  const header = async (scope: BusinessScope) => {
    const id = randomUUID();
    await scope.tx.execute(
      sql`insert into ledger_entries (id, business_id, kind, occurred_at, recorded_by)
          values (${id}, ${scope.businessId}, 'adjustment', now(), 'system:test')`,
    );
    await appendEvent(scope, {
      type: 'ledger.entry_posted',
      actor: TEST,
      subjectId: id,
      payload: { kind: 'adjustment', postings: 2 },
      idempotencyKey: `test:${id}`,
    });
    return id;
  };

  it('refuses to commit an entry whose debits and credits differ', async () => {
    expect(
      await failure(
        first(async (scope) =>
          bypass(scope, await header(scope), [
            ['debit', 500],
            ['credit', 499],
          ]),
        ),
      ),
    ).toMatch(/does not balance: 2 postings, debits 500 pence, credits 499 pence/);
  });

  it('refuses an entry with no postings, or one', async () => {
    expect(await failure(first((scope) => header(scope)))).toMatch(/does not balance: 0 postings/);
  });

  it('refuses a posting added to an entry after the fact, even a balanced pair', async () => {
    const { entryId } = await first((scope) => postEntry(scope, entry()));
    expect(
      await failure(
        first((scope) =>
          bypass(scope, entryId, [
            ['debit', 100],
            ['credit', 100],
          ]),
        ),
      ),
    ).toMatch(/was not written with its ledger entry/);
  });

  it('refuses an amount of nothing or less, and an account that is not on the chart', async () => {
    expect(
      await failure(
        first(async (scope) =>
          bypass(scope, await header(scope), [
            ['debit', 0],
            ['credit', 0],
          ]),
        ),
      ),
    ).toMatch(/ledger_postings_amount_check/);
    expect(
      await failure(
        first(async (scope) => {
          const entryId = await header(scope);
          await scope.tx.execute(
            sql`insert into ledger_postings (business_id, entry_id, account, direction, amount_pence)
                values (${scope.businessId}, ${entryId}, 'petty_cash', 'debit', 100)`,
          );
        }),
      ),
    ).toMatch(/ledger_postings_account_check/);
  });

  it('never lets an entry or a posting be changed or removed, by the application or by anyone', async () => {
    const { entryId } = await first((scope) => postEntry(scope, entry()));
    expect(
      await failure(
        first(({ tx }) =>
          tx
            .update(schema.ledgerPostings)
            .set({ amountPence: 1 })
            .where(eq(schema.ledgerPostings.entryId, entryId)),
        ),
      ),
    ).toMatch(/permission denied/);
    expect(
      await failure(
        first(({ tx }) => tx.delete(schema.ledgerEntries).where(eq(schema.ledgerEntries.id, entryId))),
      ),
    ).toMatch(/permission denied/);
    for (const change of [
      `update ledger_postings set amount_pence = 1 where entry_id = $1`,
      `delete from ledger_postings where entry_id = $1`,
      `update ledger_entries set kind = 'adjustment' where id = $1`,
      `delete from ledger_entries where id = $1`,
    ])
      await expect(t.admin(change, [entryId])).rejects.toThrow(/append-only/);
    await expect(t.admin(`truncate ledger_postings`)).rejects.toThrow(/append-only/);
  });
});

describe('balances', () => {
  it('reads each account the way that kind of account is read, narrowed to a job or a person', async () => {
    const handyman = seeded.first.parties.contractor;
    const jobId = await first(async (scope) => {
      const jobId = await newJob(scope, seeded.first);
      await postEntry(scope, entry({ jobId }));
      await postEntry(
        scope,
        entry({
          kind: 'contractor_payout_due',
          jobId,
          postings: [
            debit('subcontract_labour', 5000),
            credit('cis_control', 1000),
            credit('contractor_payable', 4000, handyman),
          ],
        }),
      );
      return jobId;
    });
    await first(async (scope) => {
      const of = (account: (typeof LEDGER_ACCOUNTS)[number]) => accountBalance(scope, account, { jobId });
      expect(await of('provider_clearing')).toBe(12000);
      expect(await of('sales')).toBe(10000);
      expect(await of('vat_control')).toBe(2000);
      expect(await of('subcontract_labour')).toBe(5000);
      expect(await of('cis_control')).toBe(1000);
      expect(await accountBalance(scope, 'contractor_payable', { jobId, partyId: handyman })).toBe(4000);
      expect(
        await accountBalance(scope, 'contractor_payable', {
          jobId,
          partyId: seeded.first.parties.vatContractor,
        }),
      ).toBe(0);

      // Paying him brings what he is owed for the job back to nothing.
      await postEntry(
        scope,
        entry({
          kind: 'contractor_payout_paid',
          jobId,
          postings: [debit('contractor_payable', 4000, handyman), credit('provider_clearing', 4000)],
        }),
      );
      expect(await accountBalance(scope, 'contractor_payable', { jobId, partyId: handyman })).toBe(0);
      expect(await of('provider_clearing')).toBe(8000);
    });
  });

  it('the trial balance lists every account and its two sides agree', async () => {
    await first(async (scope) => {
      const rows = await trialBalance(scope);
      expect(rows.map((r) => r.account)).toEqual(LEDGER_ACCOUNTS);
      const debits = rows.reduce((sum, r) => sum + r.debitPence, 0);
      const credits = rows.reduce((sum, r) => sum + r.creditPence, 0);
      expect(debits).toBeGreaterThan(0);
      expect(debits).toBe(credits);
    });
  });

  it('one business sees none of another’s money', async () => {
    const before = await withBusiness(t.db, seeded.second, (scope) => trialBalance(scope));
    await first((scope) => postEntry(scope, entry({ postings: [debit('bank', 777), credit('sales', 777)] })));
    expect(await withBusiness(t.db, seeded.second, (scope) => trialBalance(scope))).toEqual(before);
    // The second business cannot post against the first's job either.
    expect(
      await failure(
        withBusiness(t.db, seeded.second, (scope) => postEntry(scope, entry({ jobId: seeded.first.jobId }))),
      ),
    ).toMatch(/ledger_entries_job_fk/);
  });
});
