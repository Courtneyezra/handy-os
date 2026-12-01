/** Explicit field allowlist from the old schema; no auth/media columns. Quote-line JSON supplies duration only. */
export const SOURCE_COLUMNS = {
  service_clients: 'id, display_name, primary_phone, primary_email, phones, emails, archived_at',
  service_properties: 'id, client_id, address, postcode, dedupe_key, place_id, coordinates, access_notes',
  users: 'id, first_name, last_name, email, phone, role, is_active',
  handyman_profiles: 'id, user_id, latitude, longitude, radius_miles',
  handyman_skills: 'id, handyman_id, category_slug, service_id',
  productized_services: 'id, category',
  handyman_availability: 'id, handyman_id, day_of_week, start_time, end_time, is_active',
  contractor_availability_dates: 'id, contractor_id, date, is_available, start_time, end_time',
  comms_opt_outs: 'id, phone_key, email_key, e164, scope, created_at, revoked_at',
  personalized_quotes:
    'id, client_id, property_id, address, postcode, customer_name, phone, email, job_description, base_price, materials_cost_with_markup_pence, deposit_amount_pence, is_draft, expires_at, completed_at, refunded_at, rejection_reason, pricing_line_items, deferred_line_items, deposit_paid_at, selected_date',
  contractor_booking_requests:
    'id, quote_id, property_id, contractor_id, assigned_contractor_id, customer_name, customer_phone, customer_email, description, status, scheduled_date, scheduled_slot, scheduled_dates, duration_days',
  invoices:
    'id, quote_id, client_id, property_id, customer_address, customer_name, customer_phone, customer_email, invoice_number, total_amount, deposit_paid, balance_due, status, due_date, created_at',
} as const;
/**
 * The old schema's `timestamp` columns carry no zone. The old app wrote them as UTC wall-clock time
 * (Drizzle sends `toISOString()`, and Postgres drops the `Z`), but a driver parses a zoneless value in
 * the process's own zone. Each is read as `timestamptz` at UTC, so the instant never depends on where
 * the importer runs.
 */
export const SOURCE_NAIVE_TIMESTAMPS: Partial<Record<keyof typeof SOURCE_COLUMNS, readonly string[]>> = {
  service_clients: ['archived_at'],
  contractor_availability_dates: ['date'],
  comms_opt_outs: ['created_at', 'revoked_at'],
  personalized_quotes: ['expires_at', 'completed_at', 'refunded_at', 'deposit_paid_at', 'selected_date'],
  contractor_booking_requests: ['scheduled_date'],
  invoices: ['due_date', 'created_at'],
};
function selectList(table: keyof typeof SOURCE_COLUMNS): string {
  const naive = SOURCE_NAIVE_TIMESTAMPS[table] ?? [];
  return SOURCE_COLUMNS[table]
    .split(',')
    .map((column) => column.trim())
    .map((column) => (naive.includes(column) ? `(${column} AT TIME ZONE 'UTC') AS ${column}` : column))
    .join(', ');
}
/** A refusal of the importer's own, worded without credentials or row values, so it can be shown. */
export class CutoverError extends Error {}
export type SourceTable = keyof typeof SOURCE_COLUMNS;
export type SourceRow = Record<string, unknown> & { id: string };
export type Snapshot = Record<SourceTable, SourceRow[]>;
export interface SourceConnection {
  query(sql: string): Promise<{ rows: Record<string, unknown>[] }>;
}

/** One consistent source snapshot. ROLLBACK closes it on success as well as failure. */
export async function readSource(source: SourceConnection): Promise<Snapshot> {
  await source.query('BEGIN READ ONLY');
  try {
    await source.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
    const snapshot = {} as Snapshot;
    for (const table of Object.keys(SOURCE_COLUMNS) as SourceTable[]) {
      const result = await source.query(`SELECT ${selectList(table)} FROM ${table} ORDER BY id`);
      snapshot[table] = result.rows.map((row) => {
        if (typeof row.id !== 'string' || !row.id) throw new CutoverError(`source ${table} has no row id`);
        return { ...row, id: row.id };
      });
    }
    return snapshot;
  } finally {
    await source.query('ROLLBACK');
  }
}
