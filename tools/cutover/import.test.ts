// The old schema's timestamps carry no zone. Run far from UTC and London so a reading that leans on
// the process's zone fails here, not only on a developer's machine.
process.env.TZ = 'Asia/Ho_Chi_Minh';
// Intent: the import rules in docs/cutover.md. The rows are invented, as the project requires.
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createTestDatabase,
  seedTestBusinesses,
  type TestDatabase,
  type SeededBusinesses,
} from '@handy-os/db/testing';
import { withBusiness } from '@handy-os/db';
import { recordServiceAddress, serviceAddressNeed } from '@handy-os/desk';
import {
  accountBalance,
  balanceExceptions,
  recordCustomerPayment,
  refundCustomer,
  requestOpeningBalances,
  createFakePaymentProvider,
  settleBalancePayment,
  type BalanceNotice,
} from '@handy-os/money';
import { systemActor } from '@handy-os/contracts';
import { approveOrEditQuote } from '@handy-os/quoting';
import { importSnapshot, type ImportOptions } from './import';
import { readSource, type SourceTable, type Snapshot } from './source';

let target: TestDatabase;
let businesses: SeededBusinesses;
let source: PGlite;
let snapshot: Snapshot;
let options: ImportOptions;
async function insert(table: SourceTable, row: Record<string, unknown>): Promise<void> {
  const keys = Object.keys(row);
  await source.query(
    `INSERT INTO ${table} (${keys.join(', ')}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(', ')})`,
    Object.values(row),
  );
}
beforeAll(async () => {
  target = await createTestDatabase();
  businesses = await seedTestBusinesses(target.db);
  source = new PGlite();
  await source.exec(await readFile(new URL('./source-schema.sql', import.meta.url), 'utf8'));
  await insert('service_clients', {
    id: 'client-1',
    display_name: 'Synthetic Customer',
    primary_phone: '+447700900711',
    primary_email: 'customer@cutover.invalid',
  });
  await insert('service_clients', {
    id: 'client-bad',
    display_name: 'Invalid identifier',
    primary_phone: 'not-a-phone',
  });
  await insert('service_properties', {
    id: 'property-1',
    client_id: 'client-1',
    address: '1 Invented Test Lane',
    postcode: 'ZZ1 1ZZ',
    dedupe_key: 'synthetic-property',
  });
  await insert('users', {
    id: 'user-1',
    first_name: 'Synthetic',
    last_name: 'Contractor',
    email: 'contractor@cutover.invalid',
    phone: '+447700900712',
    role: 'contractor',
    is_active: true,
  });
  await insert('users', { id: 'staff-1', first_name: 'Synthetic', role: 'admin', is_active: true });
  await insert('handyman_profiles', { id: 'contractor-1', user_id: 'user-1', radius_miles: 10 });
  await insert('handyman_skills', {
    id: 'skill-1',
    handyman_id: 'contractor-1',
    category_slug: 'tv_mounting',
  });
  await insert('handyman_availability', {
    id: 'week-1',
    handyman_id: 'contractor-1',
    day_of_week: 1,
    start_time: '09:00',
    end_time: '17:00',
    is_active: true,
  });
  await insert('contractor_availability_dates', {
    id: 'date-1',
    contractor_id: 'contractor-1',
    date: '2026-10-19',
    is_available: false,
  });
  await insert('comms_opt_outs', {
    id: 'stop-1',
    created_at: '2026-09-01T10:00:00Z',
    phone_key: '7700900711',
    email_key: 'customer@cutover.invalid',
    scope: 'all',
  });
  await insert('personalized_quotes', {
    id: 'quote-1',
    pricing_line_items: JSON.stringify([{ timeEstimateMinutes: 120 }]),
    property_id: 'property-1',
    client_id: 'client-1',
    customer_name: 'Synthetic Customer',
    phone: '+447700900711',
    job_description: 'Fit a synthetic shelf',
    base_price: 12000,
    materials_cost_with_markup_pence: 2000,
    deposit_amount_pence: 4000,
    is_draft: false,
    expires_at: '2026-11-01',
  });
  await insert('personalized_quotes', {
    id: 'quote-expired',
    customer_name: 'Synthetic Customer',
    phone: '+447700900711',
    base_price: 1000,
    expires_at: '2026-01-01',
  });
  await insert('contractor_booking_requests', {
    id: 'booking-1',
    quote_id: 'quote-1',
    contractor_id: 'contractor-1',
    customer_name: 'Synthetic Customer',
    status: 'accepted',
    scheduled_date: '2026-10-20',
    scheduled_slot: 'am',
    duration_days: 1,
  });
  await insert('invoices', {
    id: 'invoice-1',
    customer_name: 'Synthetic Customer',
    quote_id: 'quote-1',
    property_id: 'property-1',
    client_id: 'client-1',
    invoice_number: 'SYNTHETIC-1',
    total_amount: 12000,
    deposit_paid: 4000,
    balance_due: 8000,
    status: 'sent',
    due_date: '2026-10-27',
  });
  await insert('invoices', {
    id: 'invoice-bad',
    invoice_number: 'SYNTHETIC-2',
    customer_name: 'Synthetic Customer',
    total_amount: 5000,
    deposit_paid: 0,
    balance_due: 4000,
    status: 'sent',
  });
  snapshot = await readSource({ query: (sql) => source.query(sql) });
  options = {
    businessId: businesses.first.businessId,
    approverPartyId: businesses.first.parties.operator,
    agreedLabourShares: { 'quote-1': 63, 'quote-done': 60, 'quote-unsorted': 55 },
    cutoverAt: new Date('2026-10-07T08:00:00Z'),
    dryRun: true,
  };
});
afterAll(async () => {
  await Promise.all([source?.close(), target?.close()]);
});

describe('synthetic old-schema cutover', () => {
  it('executes a read-only source snapshot and releases it even on failure', async () => {
    let readonly = false;
    const loaded = await readSource({
      query: async (query) => {
        if (query.startsWith('SELECT')) {
          const result = await source.query<{ transaction_read_only: string }>('SHOW transaction_read_only');
          readonly = result.rows[0]?.transaction_read_only === 'on';
        }
        return source.query(query);
      },
    });
    expect(readonly).toBe(true);
    expect(loaded.invoices).toHaveLength(2);
    expect(loaded.comms_opt_outs[0]?.created_at).toEqual(new Date('2026-09-01T10:00:00Z'));
    expect(loaded.contractor_booking_requests[0]?.scheduled_date).toEqual(new Date('2026-10-20T00:00:00Z'));
    await expect(
      readSource({
        query: async (query) => {
          if (query.includes('FROM invoices')) throw new Error('synthetic read failure');
          return source.query(query);
        },
      }),
    ).rejects.toThrow('synthetic read failure');
    expect(
      (await source.query<{ transaction_read_only: string }>('SHOW transaction_read_only')).rows[0]
        ?.transaction_read_only,
    ).toBe('off');
  });
  it('rolls back the complete preview, applies once, preserves reruns and reconciles every row and penny', async () => {
    const bBefore = await target.admin('select * from events where business_id = $1 order by id', [
      businesses.second.businessId,
    ]);
    const before = await target.admin('select count(*)::int as n from events');
    const preview = await importSnapshot(target.db, snapshot, options);
    expect(await target.admin('select count(*)::int as n from events')).toEqual(before);
    expect(preview.unpaid).toEqual({
      sourcePence: 12000,
      importedPence: 8000,
      existingPence: 0,
      skippedPence: 4000,
      unquantifiedRows: 0,
    });
    expect(preview.rows.filter((r) => r.outcome === 'skipped').map((r) => [r.id, r.reason])).toContainEqual([
      'client-bad',
      'invalid phone identifier',
    ]);
    await expect(
      importSnapshot(target.db, snapshot, { ...options, dryRun: false, expectedFingerprint: 'wrong' }),
    ).rejects.toThrow('matching dry-run');
    const applied = await importSnapshot(target.db, snapshot, {
      ...options,
      dryRun: false,
      expectedFingerprint: preview.fingerprint,
    });
    expect(applied.counts).toEqual(preview.counts);
    const committed = await target.admin('select count(*)::int as n from events');
    const repeated = await importSnapshot(target.db, snapshot, {
      ...options,
      dryRun: false,
      expectedFingerprint: preview.fingerprint,
    });
    expect(await target.admin('select count(*)::int as n from events')).toEqual(committed);
    expect(repeated.unpaid).toEqual({
      sourcePence: 12000,
      importedPence: 0,
      existingPence: 8000,
      skippedPence: 4000,
      unquantifiedRows: 0,
    });
    for (const count of Object.values(applied.counts))
      expect(count.source).toBe(count.imported + count.existing + count.skipped);
    expect(
      await target.admin(
        "select version_no, total_pence, pricing->'handymanLabourSharePercent' as share from quote_versions where pricing @> '{\"imported\": true}'",
      ),
    ).toEqual([{ version_no: 1, total_pence: 12000, share: 63 }]);
    expect(await target.admin("select minutes from quote_lines where flags @> ARRAY['imported']")).toEqual([
      { minutes: 120 },
    ]);
    expect(
      await target.admin("select skills from contractor_profiles where skills @> ARRAY['tv_mounting']"),
    ).toHaveLength(1);
    expect(
      await target.admin('select confirmed_by from availability_patterns where confirmed_by is null'),
    ).toHaveLength(1);
    expect(await target.admin("select count(*)::int as n from consents where scope = 'all'")).toEqual([
      { n: 2 },
    ]);
    expect(
      await target.admin(
        "select count(*)::int as n from consents where recorded_at = '2026-09-01T10:00:00Z'",
      ),
    ).toEqual([{ n: 2 }]);
    const [opening] = await target.admin<{ job_id: string }>(
      "select job_id from ledger_entries where kind = 'adjustment'",
    );
    expect(
      await withBusiness(target.db, options, (scope) =>
        accountBalance(scope, 'accounts_receivable', { jobId: opening!.job_id }),
      ),
    ).toBe(8000);
    expect(
      await target.admin('select * from events where business_id = $1 order by id', [
        businesses.second.businessId,
      ]),
    ).toEqual(bBefore);
  });
  it('collects an opening receivable without recognising the sale again', async () => {
    const [invoice] = await target.admin<{ id: string; job_id: string }>(
      'select id, job_id from invoices where total_gross_pence = 8000',
    );
    const salesBefore = await withBusiness(target.db, options, (scope) =>
      accountBalance(scope, 'sales', { jobId: invoice!.job_id }),
    );
    await withBusiness(target.db, options, (scope) =>
      recordCustomerPayment(scope, {
        invoiceId: invoice!.id,
        amountPence: 8000,
        provider: 'fake',
        providerReference: 'synthetic-opening-receipt',
        receivedAt: options.cutoverAt,
        by: systemActor('cutover-test'),
      }),
    );
    expect(
      await withBusiness(target.db, options, (scope) =>
        accountBalance(scope, 'accounts_receivable', { jobId: invoice!.job_id }),
      ),
    ).toBe(0);
    expect(
      await withBusiness(target.db, options, (scope) =>
        accountBalance(scope, 'sales', { jobId: invoice!.job_id }),
      ),
    ).toBe(salesBefore);
  });
  it('reports identity and diary conflicts and leaves no orphan rows when applying skips', async () => {
    const changed = structuredClone(snapshot);
    changed.service_clients.push({
      id: 'client-conflict',
      display_name: 'Conflicting synthetic identity',
      primary_phone: '+447700900711',
      primary_email: 'contractor@cutover.invalid',
    });
    changed.contractor_booking_requests.push({
      id: 'booking-conflict',
      contractor_id: 'contractor-1',
      customer_name: 'Synthetic overlap',
      customer_phone: '+447700900713',
      status: 'accepted',
      scheduled_date: '2026-10-20',
      scheduled_slot: 'full_day',
      duration_days: 1,
    });
    const before = await target.admin('select count(*)::int as n from parties');
    const eventsBefore = await target.admin('select count(*)::int as n from events');
    const preview = await importSnapshot(target.db, changed, options);
    expect(preview.rows.find((r) => r.id === 'client-conflict')?.reason).toMatch('different parties');
    expect(preview.rows.find((r) => r.id === 'booking-conflict')?.reason).toMatch('overlaps');
    await importSnapshot(target.db, changed, {
      ...options,
      dryRun: false,
      expectedFingerprint: preview.fingerprint,
    });
    expect(await target.admin('select count(*)::int as n from parties')).toEqual(before);
    expect(await target.admin('select count(*)::int as n from events')).toEqual(eventsBefore);
  });
  it('reports an unquantifiable invoice and refuses application with the entire transaction rolled back', async () => {
    const changed = structuredClone(snapshot);
    changed.invoices.push({
      id: 'invoice-negative',
      customer_name: 'Synthetic invalid invoice',
      status: 'sent',
      total_amount: 1000,
      balance_due: -1,
      deposit_paid: 0,
    });
    const before = await target.admin('select count(*)::int as n from events');
    const preview = await importSnapshot(target.db, changed, options);
    expect(preview.unpaid.unquantifiedRows).toBe(1);
    expect(preview.rows.find((r) => r.id === 'invoice-negative')?.reason).toBe('invalid whole-pence amount');
    await expect(
      importSnapshot(target.db, changed, {
        ...options,
        dryRun: false,
        expectedFingerprint: preview.fingerprint,
      }),
    ).rejects.toThrow('unquantified');
    expect(await target.admin('select count(*)::int as n from events')).toEqual(before);
  });
  it('rejects an approver from another business before any destination writes', async () => {
    await expect(
      importSnapshot(target.db, snapshot, {
        ...options,
        approverPartyId: businesses.second.parties.operator,
      }),
    ).rejects.toThrow('must exist in this business');
  });
  it('refuses approved import pay without a reconciled share and fingerprints it', async () => {
    const preview = await importSnapshot(target.db, snapshot, { ...options, agreedLabourShares: {} });
    expect(preview.rows.find((row) => row.id === 'quote-1')?.reason).toBe(
      'approved quote needs its reconciled old-system labour share',
    );
    const original = await importSnapshot(target.db, snapshot, options);
    await expect(
      importSnapshot(target.db, snapshot, {
        ...options,
        agreedLabourShares: { 'quote-1': 64 },
        dryRun: false,
        expectedFingerprint: original.fingerprint,
      }),
    ).rejects.toThrow('matching dry-run');
  });

  it('skips a fractional agreed share before writing any quote or event', async () => {
    const before = await target.admin('select count(*)::int as n from events');
    const preview = await importSnapshot(target.db, snapshot, {
      ...options,
      agreedLabourShares: { 'quote-1': 63.5 },
    });
    expect(preview.rows.find((row) => row.id === 'quote-1')).toMatchObject({
      outcome: 'skipped',
      reason: 'approved quote needs its reconciled old-system labour share',
    });
    expect(await target.admin('select count(*)::int as n from events')).toEqual(before);
  });

  it('uses the one permission check for the person standing behind sent prices', async () => {
    await expect(
      importSnapshot(target.db, snapshot, { ...options, approverPartyId: businesses.first.parties.customer }),
    ).rejects.toThrow('approvals.decide');
  });
  it('reports open quotes with missing duration instead of importing an unbookable price', async () => {
    const changed = structuredClone(snapshot);
    changed.personalized_quotes.push({
      id: 'quote-no-time',
      customer_name: 'Synthetic Customer',
      phone: '+447700900711',
      job_description: 'Synthetic quote with no estimate',
      base_price: 2000,
    });
    const preview = await importSnapshot(target.db, changed, options);
    expect(preview.rows.find((r) => r.id === 'quote-no-time')?.reason).toMatch('no trustworthy duration');
  });
  it('keeps imported identities unchanged when the source contacts change between retries', async () => {
    const changed = structuredClone(snapshot);
    changed.service_clients.find((r) => r.id === 'client-1')!.primary_phone = '+447700900714';
    changed.users.find((r) => r.id === 'user-1')!.email = 'changed-contractor@cutover.invalid';
    const before = await target.admin('select count(*)::int as n from events');
    const preview = await importSnapshot(target.db, changed, options);
    await importSnapshot(target.db, changed, {
      ...options,
      dryRun: false,
      expectedFingerprint: preview.fingerprint,
    });
    expect(await target.admin('select count(*)::int as n from events')).toEqual(before);
    expect(
      await target.admin("select count(*)::int as n from party_identifiers where value = '+447700900714'"),
    ).toEqual([{ n: 0 }]);
  });
  it('leaves past bookings, draft quotes and finished jobs out of the diary', async () => {
    const changed = structuredClone(snapshot);
    const line = [{ timeEstimateMinutes: 60 }];
    changed.personalized_quotes.push(
      {
        id: 'quote-draft',
        customer_name: 'Synthetic Customer',
        phone: '+447700900715',
        base_price: 5000,
        is_draft: true,
        pricing_line_items: line,
      },
      {
        id: 'quote-done',
        customer_name: 'Synthetic Customer',
        phone: '+447700900715',
        base_price: 5000,
        completed_at: '2026-09-30T10:00:00Z',
        pricing_line_items: line,
      },
      {
        id: 'quote-history',
        customer_name: 'Synthetic Customer',
        phone: '+447700900715',
        base_price: 5000,
        expires_at: '2026-09-20',
        pricing_line_items: line,
      },
    );
    const booking = { contractor_id: 'contractor-1', customer_name: 'Synthetic', status: 'accepted' };
    changed.contractor_booking_requests.push(
      {
        ...booking,
        id: 'booking-draft',
        quote_id: 'quote-draft',
        scheduled_date: '2026-10-22',
        scheduled_slot: 'pm',
      },
      {
        ...booking,
        id: 'booking-done',
        quote_id: 'quote-done',
        scheduled_date: '2026-10-23',
        scheduled_slot: 'pm',
      },
      {
        ...booking,
        id: 'booking-past',
        customer_phone: '+447700900716',
        scheduled_date: '2026-09-15',
        scheduled_slot: 'am',
      },
      {
        ...booking,
        id: 'booking-history',
        quote_id: 'quote-history',
        scheduled_date: '2026-09-15',
        scheduled_slot: 'pm',
      },
    );
    const preview = await importSnapshot(target.db, changed, options);
    const reason = (id: string) => preview.rows.find((r) => r.id === id)?.reason;
    expect(reason('booking-draft')).toMatch('draft');
    expect(reason('booking-done')).toMatch('past scheduling');
    expect(reason('booking-past')).toMatch('before the cutover');
    expect(reason('quote-history')).toBe('quote is closed or expired');
  });
  it('places a booking whose explicit dates are listed out of order', async () => {
    const changed = structuredClone(snapshot);
    changed.personalized_quotes.push({
      id: 'quote-unsorted',
      customer_name: 'Synthetic Customer',
      phone: '+447700900717',
      base_price: 5000,
      expires_at: '2026-09-20',
      pricing_line_items: [{ timeEstimateMinutes: 60 }],
    });
    changed.contractor_booking_requests.push({
      id: 'booking-unsorted',
      quote_id: 'quote-unsorted',
      contractor_id: 'contractor-1',
      customer_name: 'Synthetic',
      status: 'accepted',
      scheduled_dates: ['2026-10-28', '2026-10-27', '2026-10-28'],
      scheduled_slot: 'full_day',
    });
    const preview = await importSnapshot(target.db, changed, options);
    const row = preview.rows.find((r) => r.id === 'booking-unsorted');
    expect(row?.reason).toBeUndefined();
    expect(row?.outcome).toBe('imported');
  });
  it('suppresses every identifier that parses, even when they belong to different parties', async () => {
    const changed = structuredClone(snapshot);
    changed.comms_opt_outs.push(
      {
        id: 'stop-split',
        phone_key: '7700900711',
        email_key: 'contractor@cutover.invalid',
        scope: 'marketing',
      },
      { id: 'stop-bad-email', e164: '+447700900717', email_key: 'not-an-email', scope: 'all' },
      { id: 'stop-stranger', e164: '+447700900719', email_key: 'stranger@cutover.invalid', scope: 'all' },
    );
    const preview = await importSnapshot(target.db, changed, options);
    expect(preview.rows.find((r) => r.id === 'stop-split')?.outcome).toBe('imported');
    expect(preview.rows.find((r) => r.id === 'stop-bad-email')).toMatchObject({
      outcome: 'imported',
      reason: 'invalid email identifier',
    });
    await importSnapshot(target.db, changed, {
      ...options,
      dryRun: false,
      expectedFingerprint: preview.fingerprint,
    });
    expect(
      await target.admin(
        `select i.value, c.scope from consents c
         join party_identifiers i on i.business_id = c.business_id and i.id = c.party_identifier_id
         where i.value in ('+447700900711', 'contractor@cutover.invalid', '+447700900717')
         and c.kind = 'opt_out' order by i.value, c.scope`,
      ),
    ).toEqual([
      { value: '+447700900711', scope: 'all' },
      { value: '+447700900711', scope: 'marketing' },
      { value: '+447700900717', scope: 'all' },
      { value: 'contractor@cutover.invalid', scope: 'marketing' },
    ]);
    expect(
      await target.admin(
        `select count(distinct party_id)::int as n from party_identifiers
         where value in ('+447700900719', 'stranger@cutover.invalid')`,
      ),
    ).toEqual([{ n: 1 }]);
  });
  it('puts an unpaid invoice with no due date in front of Ben', async () => {
    const changed = structuredClone(snapshot);
    changed.invoices.push({
      id: 'invoice-undated',
      invoice_number: 'SYNTHETIC-3',
      customer_name: 'Synthetic undated customer',
      customer_phone: '+447700900718',
      total_amount: 3000,
      deposit_paid: 0,
      balance_due: 3000,
      status: 'overdue',
    });
    const preview = await importSnapshot(target.db, changed, options);
    await importSnapshot(target.db, changed, {
      ...options,
      dryRun: false,
      expectedFingerprint: preview.fingerprint,
    });
    const [invoice] = await target.admin<{ id: string; balance_due_on: string }>(
      'select id, balance_due_on::text from invoices where total_gross_pence = 3000',
    );
    expect(invoice!.balance_due_on).toBe('2026-10-21');
    const exceptions = await withBusiness(target.db, options, (scope) =>
      balanceExceptions(scope, options.cutoverAt),
    );
    expect(exceptions).toContainEqual(
      expect.objectContaining({ invoiceId: invoice!.id, reason: 'no_payment_link', balancePence: 3000 }),
    );
  });
  // The old app marked an invoice sent when the send was refused or failed, so neither that status
  // nor the due date beside it shows the customer was ever told.
  it('gives a balance the old app marked sent the full term unless its old date is later', async () => {
    const changed = structuredClone(snapshot);
    const marked = (id: string, status: string, due: string, pence: number) => ({
      id,
      invoice_number: id.toUpperCase(),
      customer_name: 'Synthetic marked customer',
      customer_phone: '+447700900720',
      total_amount: pence,
      deposit_paid: 0,
      balance_due: pence,
      status,
      due_date: new Date(due),
    });
    changed.invoices.push(
      marked('invoice-lapsed', 'overdue', '2026-09-01T00:00:00Z', 3100),
      marked('invoice-soon', 'sent', '2026-10-12T00:00:00Z', 3200),
      marked('invoice-later', 'sent', '2026-11-30T00:00:00Z', 3300),
    );
    const preview = await importSnapshot(target.db, changed, options);
    await importSnapshot(target.db, changed, {
      ...options,
      dryRun: false,
      expectedFingerprint: preview.fingerprint,
    });
    expect(
      await target.admin(
        `select total_gross_pence as pence, balance_due_on::text as due from invoices
         where total_gross_pence in (3100, 3200, 3300) order by 1`,
      ),
    ).toEqual([
      { pence: 3100, due: '2026-10-21' },
      { pence: 3200, due: '2026-10-21' },
      { pence: 3300, due: '2026-11-30' },
    ]);
  });
  it('collects a real imported opening invoice with the normal provider reference and no new sale', async () => {
    const [invoice] = await target.admin<{ id: string; job_id: string }>(
      'select id, job_id from invoices where total_gross_pence = 3000',
    );
    const provider = createFakePaymentProvider();
    const notices: unknown[] = [];
    const at = new Date('2026-10-08T10:00:00Z');
    const input = { invoiceId: invoice!.id, dryRun: false, by: systemActor('cutover-test') };
    const result = await requestOpeningBalances(target.db, options, input, {
      provider,
      at,
      deliver: async (sent) => {
        notices.push(...sent);
      },
    });
    expect(result).toMatchObject([{ outcome: 'linked', balancePence: 3000 }]);
    expect(notices).toHaveLength(1);
    const [linked] = await target.admin<{ balance_provider_reference: string; balance_pay_url: string }>(
      'select balance_provider_reference, balance_pay_url from invoices where id = $1',
      [invoice!.id],
    );
    expect(linked!.balance_pay_url).toContain('https://pay.example.invalid/');
    provider.settlePayment(linked!.balance_provider_reference, at);
    await withBusiness(target.db, options, async (scope) => {
      await settleBalancePayment(scope, {
        invoiceId: invoice!.id,
        by: input.by,
        provider: provider.name,
        payment: await provider.getPayment(linked!.balance_provider_reference),
      });
      expect(await accountBalance(scope, 'accounts_receivable', { jobId: invoice!.job_id })).toBe(0);
      expect(await accountBalance(scope, 'sales', { jobId: invoice!.job_id })).toBe(0);
    });
  });
  // The opening invoice holds only the unpaid balance, with nothing paid and no VAT, so its own
  // figures told a customer who paid a deposit in the old app that nothing had been paid, beside a
  // VAT line the old invoice, still the tax document, may contradict.
  it('asks for a carried-over balance without stating what was paid or its VAT', async () => {
    const changed = structuredClone(snapshot);
    changed.invoices.push({
      id: 'invoice-deposit',
      invoice_number: 'SYNTHETIC-DEPOSIT',
      customer_name: 'Synthetic deposit customer',
      customer_phone: '+447700900721',
      customer_email: 'deposit@cutover.invalid',
      total_amount: 12500,
      deposit_paid: 4000,
      balance_due: 8500,
      status: 'sent',
      due_date: new Date('2026-10-01T00:00:00Z'),
    });
    const preview = await importSnapshot(target.db, changed, options);
    await importSnapshot(target.db, changed, {
      ...options,
      dryRun: false,
      expectedFingerprint: preview.fingerprint,
    });
    const [invoice] = await target.admin<{ id: string }>(
      'select id from invoices where total_gross_pence = 8500',
    );
    const notices: BalanceNotice[] = [];
    await requestOpeningBalances(
      target.db,
      options,
      { invoiceId: invoice!.id, dryRun: false, by: systemActor('cutover-test') },
      {
        provider: createFakePaymentProvider(),
        at: new Date('2026-10-08T10:00:00Z'),
        deliver: async (sent) => {
          notices.push(...sent);
        },
      },
    );
    const [linked] = await target.admin<{ balance_pay_url: string }>(
      'select balance_pay_url from invoices where id = $1',
      [invoice!.id],
    );
    expect(notices.map((notice) => notice.channel).sort()).toEqual(['email', 'whatsapp']);
    for (const notice of notices) {
      const [said, link] = notice.body.split('\n\nPay here: ');
      expect(said).toMatch(
        /^Your balance of £85\.00 from an earlier invoice is due by 22 October 2026\. It is what is left after the payments we have on record\. Our reference for it is now INV-\d{4}\.$/,
      );
      expect(link).toBe(linked!.balance_pay_url);
    }
  });
  it('refunds a collected opening balance, and no more than was collected', async () => {
    const [invoice] = await target.admin<{ job_id: string }>(
      'select job_id from invoices where total_gross_pence = 8000',
    );
    const refund = (amountPence: number, idempotencyKey: string) =>
      withBusiness(target.db, options, (scope) =>
        refundCustomer(scope, {
          jobId: invoice!.job_id,
          amountPence,
          by: systemActor('cutover-test'),
          at: options.cutoverAt,
          idempotencyKey,
        }),
      );
    await expect(refund(8001, 'synthetic-refund-too-much')).rejects.toThrow('more than');
    await expect(refund(8000, 'synthetic-refund')).resolves.toMatchObject({ recorded: true });
    await expect(refund(1, 'synthetic-refund-again')).rejects.toThrow('more than');
  });
  const quoted = (id: string, phone: string, extra: Record<string, unknown> = {}) => ({
    id,
    customer_name: 'Synthetic Customer',
    phone,
    base_price: 12000,
    deposit_amount_pence: 4000,
    pricing_line_items: [{ timeEstimateMinutes: 60 }],
    ...extra,
  });
  const applyOnce = async (changed: Snapshot, shares: Record<string, number>) => {
    const chosen = { ...options, agreedLabourShares: shares };
    const preview = await importSnapshot(target.db, changed, chosen);
    return importSnapshot(target.db, changed, {
      ...chosen,
      dryRun: false,
      expectedFingerprint: preview.fingerprint,
    });
  };
  it('holds back an unpaid invoice whose quote has a paid one, and keeps no closed quote for it', async () => {
    const changed = structuredClone(snapshot);
    changed.personalized_quotes.push(
      quoted('quote-paid-later', '+447700900721'),
      quoted('quote-paid-closed', '+447700900722', { expires_at: '2026-09-20' }),
      quoted('quote-other-cancelled', '+447700900723'),
    );
    const invoice = (id: string, quote: string, status: string, balance: number) => ({
      id,
      quote_id: quote,
      invoice_number: id.toUpperCase(),
      customer_name: 'Synthetic Customer',
      total_amount: balance + 4000,
      deposit_paid: 4000,
      balance_due: status === 'paid' ? 0 : balance,
      status,
    });
    changed.invoices.push(
      invoice('invoice-at-deposit', 'quote-paid-later', 'sent', 8100),
      invoice('invoice-final', 'quote-paid-later', 'paid', 8100),
      invoice('invoice-closed-at-deposit', 'quote-paid-closed', 'overdue', 8200),
      invoice('invoice-closed-final', 'quote-paid-closed', 'paid', 8200),
      invoice('invoice-owed', 'quote-other-cancelled', 'sent', 8300),
      invoice('invoice-cancelled', 'quote-other-cancelled', 'cancelled', 8300),
    );
    const applied = await applyOnce(changed, {
      'quote-paid-later': 60,
      'quote-paid-closed': 60,
      'quote-other-cancelled': 60,
    });
    const row = (id: string) => applied.rows.find((r) => r.id === id);
    const reason = 'another invoice on this quote is marked paid; manual reconciliation required';
    expect(row('invoice-at-deposit')).toMatchObject({ outcome: 'skipped', reason, pence: 8100 });
    expect(row('invoice-closed-at-deposit')).toMatchObject({ outcome: 'skipped', reason, pence: 8200 });
    expect(row('quote-paid-closed')?.reason).toBe('quote is closed or expired');
    expect(row('quote-paid-later')?.outcome).toBe('imported');
    expect(row('invoice-owed')).toMatchObject({ outcome: 'imported', pence: 8300 });
    expect(
      await target.admin(
        `select j.scope->>'cutoverSource' as source, i.total_gross_pence as pence from invoices i
         join jobs j on j.business_id = i.business_id and j.id = i.job_id
         where j.scope->>'cutoverSource' like 'personalized_quotes:quote-%paid%'
         or j.scope->>'cutoverSource' = 'personalized_quotes:quote-other-cancelled'`,
      ),
    ).toEqual([{ source: 'personalized_quotes:quote-other-cancelled', pence: 8300 }]);
    expect(
      await target.admin(
        `select count(*)::int as n from ledger_postings where amount_pence in (8100, 8200, -8100, -8200)`,
      ),
    ).toEqual([{ n: 0 }]);
  });
  it("posts nothing to the handymen's Feed for a moved quote until its next version is written", async () => {
    const changed = structuredClone(snapshot);
    changed.personalized_quotes.push(quoted('quote-quiet', '+447700900724'));
    const queued = () =>
      target.admin<{ type: string; job_id: string }>(
        `select type, payload->>'jobId' as job_id from queue.jobs where business_id = $1 order by id`,
        [options.businessId],
      );
    const before = await queued();
    const applied = await applyOnce(changed, { 'quote-quiet': 60 });
    const jobId = applied.rows.find((r) => r.id === 'quote-quiet')!.targetId!;
    expect(await queued()).toEqual(before);
    const [version] = await target.admin<{ id: string }>(
      `select v.id from quote_versions v
       join quotes q on q.business_id = v.business_id and q.id = v.quote_id where q.job_id = $1`,
      [jobId],
    );
    await approveOrEditQuote(target.db, options, {
      versionId: version!.id,
      byPartyId: options.approverPartyId,
      edit: { lines: [{ lineKey: 'imported-0', minutes: 90 }] },
    });
    expect((await queued()).filter((job) => job.job_id === jobId)).toContainEqual({
      type: 'feed.post_job',
      job_id: jobId,
    });
  });
  // Intent: the captain's answer that old quotes with only a postcode move, the postcode standing as
  // the address.
  it('moves a record with only a postcode, and one street given later changes no other job', async () => {
    const changed = structuredClone(snapshot);
    changed.service_properties.push(
      {
        id: 'old-postcode',
        address: '',
        postcode: 'zz2 2zz,',
        dedupe_key: 'old-postcode',
        coordinates: { lat: 52.9, lng: -1.2 },
      },
      { id: 'old-no-postcode', address: null, postcode: 'TBC', dedupe_key: 'old-no-postcode' },
    );
    const onRecord = { property_id: 'old-postcode' };
    changed.personalized_quotes.push(
      quoted('pc-first', '+447700900731', { ...onRecord, postcode: 'ZZ22ZZ' }),
      quoted('pc-second', '+447700900732', onRecord),
      quoted('pc-own-street', '+447700900733', {
        ...onRecord,
        address: '7 Invented Test Lane',
        postcode: 'ZZ2 2ZZ',
      }),
      quoted('pc-elsewhere', '+447700900734', { ...onRecord, postcode: 'ZZ3 3ZZ' }),
      quoted('pc-district', '+447700900735', { postcode: 'zz4' }),
      quoted('pc-unreadable', '+447700900736', { property_id: 'old-no-postcode' }),
      quoted('pc-no-place', '+447700900737'),
    );
    const unquoted = (id: string, phone: string, address: string) => ({
      id,
      ...onRecord,
      invoice_number: id.toUpperCase(),
      customer_name: 'Synthetic Customer',
      customer_phone: phone,
      customer_address: address,
      total_amount: 8400,
      deposit_paid: 0,
      balance_due: 8400,
      status: 'sent',
    });
    changed.invoices.push(
      unquoted('pc-invoice-street', '+447700900738', '8 Invented Test Lane'),
      unquoted('pc-invoice-postcode', '+447700900739', 'ZZ2 2ZZ'),
    );
    const ids = changed.personalized_quotes.map((q) => q.id).filter((id) => String(id).startsWith('pc-'));
    const applied = await applyOnce(changed, Object.fromEntries(ids.map((id) => [id, 60])));
    const row = (id: string) => applied.rows.find((r) => r.id === id)!;
    expect(row('old-no-postcode').reason).toBe('property has no address or postcode, or no dedupe key');
    expect(row('pc-unreadable').reason).toBe('linked property was not imported');
    expect(row('pc-invoice-street')).toMatchObject({ outcome: 'imported', pence: 8400 });
    const places = () =>
      target.admin<{ source: string; property_id: string | null }>(
        `select split_part(j.scope->>'cutoverSource', ':', 2) as source, j.property_id,
           p.address->>'line1' as line1, p.postcode, p.latitude
         from jobs j left join properties p on p.business_id = j.business_id and p.id = j.property_id
         where split_part(j.scope->>'cutoverSource', ':', 2) like 'pc-%' order by 1`,
      );
    const moved = await places();
    const place = (source: string, line1: string | null, postcode: string | null, latitude: number | null) =>
      expect.objectContaining({ source, line1, postcode, latitude });
    expect(moved).toEqual([
      place('pc-district', 'ZZ4', 'ZZ4', null),
      place('pc-elsewhere', 'ZZ3 3ZZ', 'ZZ3 3ZZ', null),
      place('pc-first', 'ZZ2 2ZZ', 'ZZ2 2ZZ', 52.9),
      place('pc-invoice-postcode', 'ZZ2 2ZZ', 'ZZ2 2ZZ', 52.9),
      place('pc-invoice-street', '8 Invented Test Lane', 'ZZ2 2ZZ', 52.9),
      place('pc-no-place', null, null, null),
      place('pc-own-street', '7 Invented Test Lane', 'ZZ2 2ZZ', 52.9),
      place('pc-second', 'ZZ2 2ZZ', 'ZZ2 2ZZ', 52.9),
    ]);
    const propertyOf = (rows: typeof moved, source: string) =>
      rows.find((r) => r.source === source)!.property_id;
    expect(propertyOf(moved, 'pc-second')).toBe(propertyOf(moved, 'pc-first'));
    const jobId = row('pc-first').targetId!;
    const other = row('pc-second').targetId!;
    await withBusiness(target.db, options, async (scope) => {
      expect(await serviceAddressNeed(scope, jobId)).toEqual({ needed: true, postcode: 'ZZ2 2ZZ' });
      expect(
        await recordServiceAddress(scope, {
          jobId,
          address: { line1: '9 Invented Test Lane', town: 'Testville', postcode: 'ZZ2 2ZZ' },
          by: systemActor('cutover-test'),
        }),
      ).toMatchObject({ recorded: true });
      expect(await serviceAddressNeed(scope, other)).toMatchObject({ needed: true });
    });
    const after = await places();
    expect(after.find((r) => r.source === 'pc-first')).toMatchObject({ line1: '9 Invented Test Lane' });
    expect(after.filter((r) => r.source !== 'pc-first')).toEqual(
      moved.filter((r) => r.source !== 'pc-first'),
    );
  });
  // Intent: a moved quote carries no deposit, so every paid one neither finished nor refunded stays
  // behind, whatever its day or booking, rather than be asked for twice (docs/cutover.md).
  it('holds back every unfinished paid deposit, with its bills and bookings', async () => {
    const changed = structuredClone(snapshot);
    const paid = { deposit_paid_at: '2026-08-14T09:00:00Z' };
    changed.personalized_quotes.push(
      quoted('dep-waiting', '+447700900741', paid),
      quoted('dep-lapsed', '+447700900742', { ...paid, expires_at: '2026-09-20' }),
      quoted('dep-declined-day', '+447700900743', paid),
      quoted('dep-chosen', '+447700900744', { ...paid, selected_date: '2026-11-10T00:00:00Z' }),
      quoted('dep-booked', '+447700900745', paid),
      quoted('dep-attended', '+447700900746', paid),
      quoted('dep-finished', '+447700900747', { ...paid, completed_at: '2026-09-01T10:00:00Z' }),
      quoted('dep-refunded', '+447700900748', {
        ...paid,
        refunded_at: '2026-09-01T10:00:00Z',
        expires_at: '2026-09-20',
      }),
      quoted('dep-unpaid', '+447700900749'),
    );
    const booking = (id: string, quote: string, status: string, extra: Record<string, unknown>) => ({
      id,
      quote_id: quote,
      contractor_id: 'contractor-1',
      customer_name: 'Synthetic Customer',
      status,
      scheduled_slot: 'am',
      ...extra,
    });
    changed.contractor_booking_requests.push(
      booking('dep-request', 'dep-declined-day', 'declined', { scheduled_date: '2026-11-11' }),
      booking('dep-accepted', 'dep-booked', 'accepted', { scheduled_date: '2026-11-12' }),
      booking('dep-done', 'dep-attended', 'completed', { scheduled_dates: ['2026-09-10'] }),
    );
    const bill = (quote: string, balance: number) => ({
      id: `${quote}-bill`,
      quote_id: quote,
      invoice_number: `${quote}-bill`.toUpperCase(),
      customer_name: 'Synthetic Customer',
      total_amount: balance + 4000,
      deposit_paid: 4000,
      balance_due: balance,
      status: 'sent',
    });
    changed.invoices.push(
      bill('dep-waiting', 8600),
      bill('dep-lapsed', 8700),
      bill('dep-attended', 8900),
      bill('dep-finished', 8800),
    );
    const ids = changed.personalized_quotes.map((q) => String(q.id)).filter((id) => id.startsWith('dep-'));
    const applied = await applyOnce(changed, Object.fromEntries(ids.map((id) => [id, 60])));
    const row = (id: string) => applied.rows.find((r) => r.id === id)!;
    const states = {
      'dep-waiting': 'no day booked',
      'dep-lapsed': 'no day booked',
      'dep-declined-day': 'no day booked',
      'dep-chosen': 'day booked',
      'dep-booked': 'day booked',
      'dep-attended': 'booking marked completed',
    };
    for (const [id, state] of Object.entries(states))
      expect(row(id), id).toMatchObject({
        outcome: 'skipped',
        reason: `deposit paid, quote not finished, ${state}; held back`,
      });
    const linked = (state: string) => `its quote has a paid deposit and is not finished, ${state}; held back`;
    for (const [id, state, pence] of [
      ['dep-waiting-bill', 'no day booked', 8600],
      ['dep-lapsed-bill', 'no day booked', 8700],
      ['dep-attended-bill', 'booking marked completed', 8900],
    ] as const)
      expect(row(id), id).toMatchObject({ outcome: 'skipped', reason: linked(state), pence });
    expect(row('dep-accepted')).toMatchObject({ outcome: 'skipped', reason: linked('day booked') });
    for (const id of ['dep-finished', 'dep-finished-bill', 'dep-unpaid'])
      expect(row(id).outcome, id).toBe('imported');
    expect(row('dep-refunded').reason).toBe('quote is closed or expired');
    expect(
      await target.admin(
        `select split_part(j.scope->>'cutoverSource', ':', 2) as source, i.total_gross_pence as pence
         from jobs j left join invoices i on i.business_id = j.business_id and i.job_id = j.id
         where split_part(j.scope->>'cutoverSource', ':', 2) like 'dep-%' order by 1`,
      ),
    ).toEqual([
      { source: 'dep-finished', pence: 8800 },
      { source: 'dep-unpaid', pence: null },
    ]);
  });
});
