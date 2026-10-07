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
import { accountBalance, recordCustomerPayment } from '@handy-os/money';
import { systemActor } from '@handy-os/contracts';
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
        'select version_no, total_pence from quote_versions where pricing @> \'{"imported": true}\'',
      ),
    ).toEqual([{ version_no: 1, total_pence: 12000 }]);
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
});
