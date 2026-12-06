import { createHash } from 'node:crypto';
import { JOB_STAGES, systemActor, type JobStage } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness, type BusinessScope, type Database } from '@handy-os/db';
import {
  addIdentifier,
  assignRole,
  loadPrincipal,
  can,
  parseEmail,
  parsePhone,
  findPartyByAddress,
  recordOptOut,
  type Address,
} from '@handy-os/identity';
import { credit, debit, openingBalanceDueOn, postEntry } from '@handy-os/money';
import { recordImportedQuote } from '@handy-os/quoting';
import { importStandingDay, recordImportedBooking, setTypedDay, type SlotType } from '@handy-os/scheduling';
import { setContractorProfile } from '@handy-os/orchestration';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { CutoverError, type Snapshot, type SourceRow, type SourceTable } from './source';

const by = systemActor('cutover');
const {
  parties,
  jobs,
  objectives,
  events,
  invoices,
  assignments,
  properties,
  contractorProfiles,
  availabilityExceptions,
} = schema;
const string = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');
// A full postcode is read however the old app's users spaced or punctuated it. A district counts too.
const asPostcode = (value: unknown): string | null => {
  const text = string(value).toUpperCase();
  const full = /^([A-Z]{1,2}\d[A-Z\d]?)(\d[A-Z]{2})$/.exec(text.replace(/[^A-Z0-9]/g, ''));
  if (full) return `${full[1]} ${full[2]}`;
  return /^[A-Z]{1,2}\d[A-Z\d]?$/.test(text) ? text : null;
};
function list(value: unknown): string[] {
  if (value == null) return [];
  if (!Array.isArray(value) || !value.every((item) => typeof item === 'string'))
    throw new Skip('invalid source string array');
  return value as string[];
}
function whole(value: unknown): number {
  if (!Number.isSafeInteger(value) || Number(value) < 0) throw new Skip('invalid whole-pence amount');
  return Number(value);
}
class Skip extends Error {}
export type Outcome = 'imported' | 'existing' | 'skipped';
export interface RowReport {
  table: SourceTable;
  id: string;
  outcome: Outcome;
  targetId?: string;
  reason?: string;
  pence?: number;
}
export interface Report {
  dryRun: boolean;
  fingerprint: string;
  rows: RowReport[];
  counts: Record<SourceTable, { source: number; imported: number; existing: number; skipped: number }>;
  unpaid: {
    sourcePence: number;
    importedPence: number;
    existingPence: number;
    skippedPence: number;
    unquantifiedRows: number;
  };
}
export interface ImportOptions {
  businessId: string;
  cutoverAt: Date;
  approverPartyId: string;
  agreedLabourShares?: Readonly<Record<string, number>>;
  dryRun: boolean;
  expectedFingerprint?: string;
}
/** Stable scoped ids keep a rerun from creating duplicates, without a new mapping table. */
function stable(businessId: string, key: string): string {
  const h = createHash('sha256').update(`${businessId}:handyservices:${key}`).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
}
class PreviewRollback extends Error {
  constructor(readonly report: Report) {
    super('preview rollback');
  }
}

/** Run the exact write path for a preview, then roll its transaction back. No events or outbox survive. */
export async function importSnapshot(
  db: Database,
  snapshot: Snapshot,
  options: ImportOptions,
): Promise<Report> {
  if (!Number.isFinite(options.cutoverAt.getTime()))
    throw new CutoverError('cutoverAt must be a valid instant');
  const fingerprint = createHash('sha256')
    .update(
      JSON.stringify({
        snapshot,
        businessId: options.businessId,
        cutoverAt: options.cutoverAt.toISOString(),
        approverPartyId: options.approverPartyId,
        agreedLabourShares: options.agreedLabourShares ?? {},
      }),
    )
    .digest('hex');
  if (!options.dryRun && options.expectedFingerprint !== fingerprint)
    throw new CutoverError('apply requires the matching dry-run fingerprint');
  try {
    return await withBusiness(db, options, async (businessScope) => {
      const scope = { ...businessScope };
      // One importer at a time for this business, including previews; protects invoice numbering.
      await scope.tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`cutover:${scope.businessId}`}))`);
      const [approver] = await scope.tx
        .select({ id: parties.id })
        .from(parties)
        .where(and(eq(parties.businessId, scope.businessId), eq(parties.id, options.approverPartyId)));
      if (!approver) throw new CutoverError('the quote approver must exist in this business');
      const principal = await loadPrincipal(scope, options.approverPartyId);
      if (!principal || !can(principal, 'approvals.decide'))
        throw new CutoverError('the quote approver needs approvals.decide in this business');
      const rows: RowReport[] = [];
      const counts = {} as Report['counts'];
      const unpaid = {
        sourcePence: 0,
        importedPence: 0,
        existingPence: 0,
        skippedPence: 0,
        unquantifiedRows: 0,
      };
      const ids = new Map<string, string>();
      const notes = new Map<string, string>();
      const key = (table: string, id: string) => `${table}:${id}`;
      const seen = async (table: string, id: string): Promise<boolean> => {
        const [event] = await scope.tx
          .select({ id: events.id })
          .from(events)
          .where(
            and(
              eq(events.businessId, scope.businessId),
              eq(events.idempotencyKey, `cutover:${key(table, id)}`),
            ),
          );
        return Boolean(event);
      };
      const address = (phone: unknown, email: unknown): Address[] => {
        const result: Address[] = [];
        if (string(phone)) {
          const value = parsePhone(string(phone));
          if (!value) throw new Skip('invalid phone identifier');
          result.push({ kind: 'phone_e164', value });
        }
        if (string(email)) {
          const value = parseEmail(string(email));
          if (!value) throw new Skip('invalid email identifier');
          result.push({ kind: 'email', value });
        }
        return result;
      };
      const party = async (sourceKey: string, name: unknown, addresses: Address[]): Promise<string> => {
        const [imported] = await scope.tx
          .select({ subjectId: events.subjectId })
          .from(events)
          .where(
            and(
              eq(events.businessId, scope.businessId),
              inArray(events.type, ['party.created', 'cutover.row_recorded']),
              inArray(events.idempotencyKey, [`cutover:${sourceKey}`, `cutover:party:${sourceKey}`]),
            ),
          );
        if (imported) return imported.subjectId;
        const id = stable(scope.businessId, `party:${sourceKey}`);
        const matches: Awaited<ReturnType<typeof findPartyByAddress>>[] = [];
        for (const a of addresses) matches.push(await findPartyByAddress(scope, a));
        const heldIds = new Set(matches.filter((m) => m !== null).map((m) => m.partyId));
        if (heldIds.size > 1)
          throw new Skip('identifiers belong to different parties; manual identity reconciliation required');
        const [own] = await scope.tx
          .select({ id: parties.id })
          .from(parties)
          .where(and(eq(parties.businessId, scope.businessId), eq(parties.id, id)));
        const partyId = own?.id ?? matches.find((m) => m !== null)?.partyId ?? id;
        if (own && [...heldIds].some((held) => held !== own.id))
          throw new Skip('source identity conflicts with an existing imported party');
        if (!own && partyId === id) {
          await scope.tx.insert(parties).values({
            id,
            businessId: scope.businessId,
            displayName: string(name) || 'Unknown',
            kind: 'person',
            createdFrom: 'import',
          });
          await appendEvent(scope, {
            type: 'party.created',
            actor: by,
            subjectId: id,
            payload: { kind: 'person', createdFrom: 'import' },
            idempotencyKey: `cutover:party:${sourceKey}`,
          });
        }
        for (const a of addresses)
          if (!(await findPartyByAddress(scope, a)))
            await addIdentifier(scope, { partyId, address: a, source: 'cutover', by });
        return partyId;
      };
      const run = async (table: SourceTable, action: (row: SourceRow) => Promise<Outcome>): Promise<void> => {
        counts[table] = { source: snapshot[table].length, imported: 0, existing: 0, skipped: 0 };
        for (const row of snapshot[table]) {
          let result: RowReport;
          try {
            // A row that fails validation rolls back its related rows as well.
            const outcome = await scope.tx.transaction(async (tx) => actionInScope(tx));
            async function actionInScope(tx: BusinessScope['tx']) {
              const previous = scope.tx;
              // All closures share this scoped transaction; restore it before the next row.
              Object.assign(scope, { tx });
              try {
                return await action(row);
              } finally {
                Object.assign(scope, { tx: previous });
              }
            }
            const note = notes.get(key(table, row.id));
            result = {
              table,
              id: row.id,
              outcome,
              targetId: ids.get(key(table, row.id)),
              ...(note ? { reason: note } : {}),
            };
          } catch (error) {
            if (!(error instanceof Skip)) throw error;
            result = { table, id: row.id, outcome: 'skipped', reason: error.message };
          }
          if (table === 'invoices' && ['sent', 'overdue'].includes(string(row.status))) {
            if (Number.isSafeInteger(row.balance_due) && Number(row.balance_due) >= 0) {
              result.pence = Number(row.balance_due);
              unpaid.sourcePence += result.pence;
              unpaid[`${result.outcome}Pence`] += result.pence;
            } else {
              unpaid.unquantifiedRows++;
            }
          }
          rows.push(result);
          counts[table][result.outcome]++;
        }
      };
      const mark = async (table: string, row: SourceRow, partyId: string) => {
        // A source row with no domain row of its own records its provenance against the party.
        await appendEvent(scope, {
          type: 'cutover.row_recorded',
          actor: by,
          subjectId: partyId,
          payload: {},
          idempotencyKey: `cutover:${key(table, row.id)}`,
        });
      };
      await run('service_clients', async (r) => {
        if (r.archived_at) throw new Skip('archived client');
        const addresses = address(r.primary_phone, r.primary_email);
        for (const p of list(r.phones)) addresses.push(...address(p, null));
        for (const e of list(r.emails)) addresses.push(...address(null, e));
        const id = await party(key('service_clients', r.id), r.display_name, addresses);
        ids.set(key('service_clients', r.id), id);
        if (await seen('service_clients', r.id)) return 'existing';
        await mark('service_clients', r, id);
        return 'imported';
      });
      await run('service_properties', async (r) => {
        const id = stable(scope.businessId, `property:${r.id}`);
        const dedupeKey = string(r.dedupe_key);
        const street = string(r.address);
        const standing = street ? null : asPostcode(r.postcode);
        if (!dedupeKey || !(street || standing))
          throw new Skip('property has no address or postcode, or no dedupe key');
        const [held] = await scope.tx
          .select({ id: properties.id })
          .from(properties)
          .where(and(eq(properties.businessId, scope.businessId), eq(properties.dedupeKey, dedupeKey)));
        if (held) {
          ids.set(key('service_properties', r.id), held.id);
          return 'existing';
        }
        const point =
          r.coordinates && typeof r.coordinates === 'object'
            ? (r.coordinates as Record<string, unknown>)
            : null;
        const latitude = point?.lat == null ? null : Number(point.lat);
        const longitude = point?.lng == null ? null : Number(point.lng);
        if (
          (latitude === null) !== (longitude === null) ||
          (latitude !== null &&
            (!Number.isFinite(latitude) ||
              Math.abs(latitude) > 90 ||
              !Number.isFinite(longitude) ||
              Math.abs(longitude!) > 180))
        )
          throw new Skip('invalid property coordinates');
        await scope.tx.insert(properties).values({
          id,
          latitude,
          longitude,
          businessId: scope.businessId,
          dedupeKey,
          // Never left empty: Handy OS completes an empty address in place, and several customers can
          // share one old postcode record.
          address: { line1: street || standing },
          postcode: standing ?? (string(r.postcode) || null),
          placeId: string(r.place_id) || null,
          accessNotes: string(r.access_notes) || null,
          ownerPartyId: ids.get(key('service_clients', string(r.client_id))) ?? null,
        });
        await appendEvent(scope, {
          type: 'property.created',
          actor: by,
          subjectId: id,
          payload: {},
          idempotencyKey: `cutover:property:${r.id}`,
        });
        ids.set(key('service_properties', r.id), id);
        return 'imported';
      });
      await run('users', async (r) => {
        if (r.role !== 'contractor') throw new Skip('staff login is not migrated');
        if (r.is_active !== true) throw new Skip('inactive contractor');
        const id = await party(
          key('users', r.id),
          `${string(r.first_name)} ${string(r.last_name)}`,
          address(r.phone, r.email),
        );
        ids.set(key('users', r.id), id);
        if (await seen('users', r.id)) return 'existing';
        await assignRole(scope, { partyId: id, role: 'contractor', by });
        await mark('users', r, id);
        return 'imported';
      });
      await run('handyman_profiles', async (r) => {
        const partyId = ids.get(key('users', string(r.user_id)));
        if (!partyId) throw new Skip('contractor user was not imported');
        if (await seen('handyman_profiles', r.id)) {
          ids.set(key('handyman_profiles', r.id), partyId);
          return 'existing';
        }
        const [currentProfile] = await scope.tx
          .select({ id: contractorProfiles.id })
          .from(contractorProfiles)
          .where(
            and(eq(contractorProfiles.businessId, scope.businessId), eq(contractorProfiles.partyId, partyId)),
          );
        if (currentProfile)
          throw new Skip('destination already has a contractor profile; manual reconciliation required');
        const skills = snapshot.handyman_skills
          .filter((s) => s.handyman_id === r.id)
          .map(
            (s) =>
              string(s.category_slug) ||
              string(snapshot.productized_services.find((p) => p.id === s.service_id)?.category),
          )
          .filter(Boolean);
        const latitude = r.latitude == null ? null : Number(r.latitude);
        const longitude = r.longitude == null ? null : Number(r.longitude);
        if (
          (latitude === null) !== (longitude === null) ||
          (latitude !== null &&
            (!Number.isFinite(latitude) ||
              Math.abs(latitude) > 90 ||
              !Number.isFinite(longitude) ||
              Math.abs(longitude!) > 180))
        )
          throw new Skip('invalid contractor coordinates');
        const radiusMiles = Number(r.radius_miles);
        if (!Number.isFinite(radiusMiles) || radiusMiles <= 0) throw new Skip('invalid contractor radius');
        await setContractorProfile(
          scope,
          {
            partyId,
            skills,
            radiusMiles,
            base: latitude === null ? null : { latitude, longitude: longitude! },
            by,
          },
          options.cutoverAt,
        );
        await mark('handyman_profiles', r, partyId);
        ids.set(key('handyman_profiles', r.id), partyId);
        return 'imported';
      });
      await run('productized_services', async (r) => {
        if (!string(r.category)) throw new Skip('SKU has no skill category');
        return 'existing';
      });
      await run('handyman_skills', async (r) => {
        if (!ids.has(key('handyman_profiles', string(r.handyman_id))))
          throw new Skip('contractor profile was not imported');
        if (
          !string(r.category_slug) &&
          !string(snapshot.productized_services.find((p) => p.id === r.service_id)?.category)
        )
          throw new Skip('skill has no category mapping');
        return 'existing';
      });
      await run('handyman_availability', async (r) => {
        const partyId = ids.get(key('handyman_profiles', string(r.handyman_id)));
        if (!partyId) throw new Skip('contractor profile was not imported');
        const startTime = string(r.start_time),
          endTime = string(r.end_time);
        if (
          !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(startTime) ||
          !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(endTime) ||
          startTime >= endTime ||
          !Number.isInteger(r.day_of_week) ||
          Number(r.day_of_week) < 0 ||
          Number(r.day_of_week) > 6
        )
          throw new Skip('invalid standing day or hours');
        const result = await importStandingDay(
          scope,
          {
            partyId,
            dayOfWeek: Number(r.day_of_week),
            startTime,
            endTime,
            isActive: r.is_active === true,
            by,
          },
          options.cutoverAt,
        );
        return result.imported ? 'imported' : 'existing';
      });
      await run('contractor_availability_dates', async (r) => {
        const partyId = ids.get(key('handyman_profiles', string(r.contractor_id)));
        if (!partyId) throw new Skip('contractor profile was not imported');
        if (await seen('contractor_availability_dates', r.id)) return 'existing';
        const day = ukDay(r.date);
        const [currentDay] = await scope.tx
          .select({ id: availabilityExceptions.id })
          .from(availabilityExceptions)
          .where(
            and(
              eq(availabilityExceptions.businessId, scope.businessId),
              eq(availabilityExceptions.partyId, partyId),
              eq(availabilityExceptions.day, day),
              isNull(availabilityExceptions.clearedAt),
            ),
          );
        if (currentDay) throw new Skip('destination already has a typed day; manual reconciliation required');
        const startTime = string(r.start_time),
          endTime = string(r.end_time);
        if (
          r.is_available === true &&
          (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(startTime) ||
            !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(endTime) ||
            startTime >= endTime)
        )
          throw new Skip('invalid typed-day hours');
        await setTypedDay(
          scope,
          {
            partyId,
            day,
            isAvailable: r.is_available === true,
            ...(r.is_available === true ? { startTime, endTime } : {}),
            by,
          },
          options.cutoverAt,
        );
        await mark('contractor_availability_dates', r, partyId);
        return 'imported';
      });
      await run('comms_opt_outs', async (r) => {
        if (r.revoked_at) throw new Skip('revoked suppression');
        if (r.scope !== 'all' && r.scope !== 'marketing') throw new Skip('unknown suppression scope');
        const recordedAt =
          r.created_at instanceof Date
            ? r.created_at
            : r.created_at
              ? new Date(String(r.created_at))
              : options.cutoverAt;
        if (!Number.isFinite(recordedAt.getTime())) throw new Skip('invalid suppression timestamp');
        const phoneKey = string(r.phone_key);
        const keyPhone = !phoneKey
          ? ''
          : /^\d{10}$/.test(phoneKey)
            ? `+44${phoneKey}`
            : /^0\d{10}$/.test(phoneKey)
              ? phoneKey
              : `+${phoneKey}`;
        // A suppression needs no single party: each identifier that parses is suppressed on its own.
        const addresses: Address[] = [];
        const invalid = new Set<string>();
        for (const [phone, email] of [
          [keyPhone, null],
          [r.e164, null],
          [null, r.email_key],
        ]) {
          try {
            for (const a of address(phone, email))
              if (!addresses.some((held) => held.kind === a.kind && held.value === a.value))
                addresses.push(a);
          } catch (error) {
            if (!(error instanceof Skip)) throw error;
            invalid.add(error.message);
          }
        }
        if (!addresses.length) throw new Skip('suppression has no valid identifier');
        if (await seen('comms_opt_outs', r.id)) return 'existing';
        const unheld: Address[] = [];
        for (const a of addresses) if (!(await findPartyByAddress(scope, a))) unheld.push(a);
        if (unheld.length) await party(key('comms_opt_outs', r.id), null, unheld);
        let firstPartyId: string | null = null;
        for (const a of addresses) {
          const identifier = await findPartyByAddress(scope, a);
          if (!identifier) throw new CutoverError('imported identifier missing');
          const partyId = identifier.partyId;
          await recordOptOut(scope, {
            partyId,
            identifierId: identifier.identifierId,
            scope: r.scope,
            recordedAt,
            by,
          });
          firstPartyId ??= partyId;
        }
        await mark('comms_opt_outs', r, firstPartyId!);
        if (invalid.size) notes.set(key('comms_opt_outs', r.id), [...invalid].join('; '));
        return 'imported';
      });
      const ensureJob = async (
        table: string,
        r: SourceRow,
        customerName: unknown,
        phone: unknown,
        email: unknown,
        description: unknown,
      ): Promise<string> => {
        const jobId = stable(scope.businessId, `job:${key(table, r.id)}`);
        const [held] = await scope.tx
          .select({ id: jobs.id })
          .from(jobs)
          .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId)));
        if (held) return jobId;
        const partyId =
          ids.get(key('service_clients', string(r.client_id))) ??
          (await party(key(table, r.id), customerName, address(phone, email)));
        let propertyId = ids.get(key('service_properties', string(r.property_id))) ?? null;
        if (r.property_id && !propertyId) throw new Skip('linked property was not imported');
        const rawAddress = string(r.address) || string(r.customer_address);
        const ownStreet = asPostcode(rawAddress) ? '' : rawAddress;
        const ownPostcode = asPostcode(r.postcode) ?? asPostcode(rawAddress);
        const linked = snapshot.service_properties.find((p) => p.id === r.property_id);
        const linkedPostcode = asPostcode(linked?.postcode);
        const elsewhere = Boolean(ownPostcode) && ownPostcode !== linkedPostcode;
        let point: { latitude: number | null; longitude: number | null } | undefined;
        // A postcode-only record says less than a row's own street, and may be another postcode's.
        if (propertyId && linked && !string(linked.address) && (ownStreet || elsewhere)) {
          if (!elsewhere)
            [point] = await scope.tx
              .select({ latitude: properties.latitude, longitude: properties.longitude })
              .from(properties)
              .where(and(eq(properties.businessId, scope.businessId), eq(properties.id, propertyId)));
          propertyId = null;
        }
        const line1 = ownStreet || ownPostcode;
        if (!propertyId && line1) {
          propertyId = stable(scope.businessId, `property:${key(table, r.id)}`);
          await scope.tx.insert(properties).values({
            ...point,
            id: propertyId,
            businessId: scope.businessId,
            dedupeKey: `cutover:${key(table, r.id)}`,
            address: { line1 },
            // Invoices hold no postcode of their own.
            postcode: ownStreet ? string(r.postcode) || linkedPostcode : ownPostcode,
            ownerPartyId: partyId,
          });
          await appendEvent(scope, {
            type: 'property.created',
            actor: by,
            subjectId: propertyId,
            payload: {},
            idempotencyKey: `cutover:property:${key(table, r.id)}`,
          });
        }
        const objectiveId = stable(scope.businessId, `objective:${key(table, r.id)}`);
        await scope.tx.insert(objectives).values({
          id: objectiveId,
          businessId: scope.businessId,
          title: string(description) || 'Imported job',
          requestedByPartyId: partyId,
          propertyId,
        });
        await appendEvent(scope, {
          type: 'objective.created',
          actor: by,
          subjectId: objectiveId,
          payload: {},
          idempotencyKey: `cutover:objective:${key(table, r.id)}`,
        });
        const stage: JobStage =
          table === 'personalized_quotes'
            ? r.completed_at
              ? 'done'
              : r.is_draft === true
                ? 'scoping'
                : 'quoted'
            : 'enquiry';
        await scope.tx.insert(jobs).values({
          id: jobId,
          businessId: scope.businessId,
          objectiveId,
          customerPartyId: partyId,
          propertyId,
          stage,
          scope: { description: string(description), cutoverSource: key(table, r.id) },
        });
        await appendEvent(scope, {
          type: 'job.created',
          actor: by,
          subjectId: jobId,
          payload: { objectiveId, stage },
          idempotencyKey: `cutover:job:${key(table, r.id)}`,
        });
        return jobId;
      };
      const cutoverDay = ukDay(options.cutoverAt);
      const bookingDays = (r: SourceRow): string[] => {
        const days = [...new Set(list(r.scheduled_dates))].sort();
        if (!days.length) {
          const first = ukDay(r.scheduled_date),
            n = whole(r.duration_days ?? 1);
          if (n < 1 || n > 366) throw new Skip('invalid booking duration');
          for (let i = 0; i < n; i++)
            days.push(new Date(Date.parse(`${first}T12:00:00Z`) + i * 86400000).toISOString().slice(0, 10));
        }
        return days;
      };
      const upcoming = (r: SourceRow): boolean => {
        if (r.status !== 'accepted') return false;
        try {
          return bookingDays(r).some((day) => day >= cutoverDay);
        } catch (error) {
          if (error instanceof Skip) return false;
          throw error;
        }
      };
      // The old app made one invoice as the deposit was paid and another later; paying the later one
      // left the earlier one unpaid, so its balance may already have been collected.
      const hasPaidTwin = (invoice: SourceRow): boolean =>
        Boolean(string(invoice.quote_id)) &&
        snapshot.invoices.some(
          (other) =>
            other.id !== invoice.id && other.quote_id === invoice.quote_id && string(other.status) === 'paid',
        );
      // A moved quote carries no deposit, so Handy OS would ask for it again, and an opening invoice
      // would stand in the way of the job's real one. A rerun cannot repair a row once imported.
      const heldDeposits = new Map(
        snapshot.personalized_quotes
          .filter((q) => q.deposit_paid_at && !q.completed_at && !q.refunded_at)
          .map((q) => {
            const bookings = snapshot.contractor_booking_requests.filter((b) => b.quote_id === q.id);
            const state = bookings.some((b) => b.status === 'completed')
              ? 'booking marked completed'
              : q.selected_date ||
                  bookings.some(
                    (b) =>
                      b.status === 'accepted' &&
                      Boolean(
                        b.scheduled_date || (Array.isArray(b.scheduled_dates) && b.scheduled_dates.length),
                      ),
                  )
                ? 'day booked'
                : 'no day booked';
            return [q.id, state] as const;
          }),
      );
      const refuseHeldDepositRow = (quoteId: unknown): void => {
        const state = heldDeposits.get(string(quoteId));
        if (state) throw new Skip(`its quote has a paid deposit and is not finished, ${state}; held back`);
      };
      await run('personalized_quotes', async (r) => {
        const held = heldDeposits.get(r.id);
        if (held) throw new Skip(`deposit paid, quote not finished, ${held}; held back`);
        const referenced =
          snapshot.contractor_booking_requests.some((b) => b.quote_id === r.id && upcoming(b)) ||
          snapshot.invoices.some(
            (i) => i.quote_id === r.id && ['sent', 'overdue'].includes(string(i.status)) && !hasPaidTwin(i),
          );
        if (
          !referenced &&
          (r.completed_at ||
            r.refunded_at ||
            string(r.rejection_reason) ||
            (r.expires_at && new Date(String(r.expires_at)) <= options.cutoverAt))
        )
          throw new Skip('quote is closed or expired');
        const total = whole(r.base_price),
          materials = whole(r.materials_cost_with_markup_pence ?? 0),
          deposit = whole(r.deposit_amount_pence ?? 0);
        if (total < 1 || materials > total || deposit > total)
          throw new Skip('quote amounts do not reconcile');
        if (Array.isArray(r.deferred_line_items) && r.deferred_line_items.length > 0)
          throw new Skip('split-scope quote requires manual reconciliation');
        let minutes = 0;
        if (Array.isArray(r.pricing_line_items)) {
          for (const item of r.pricing_line_items) {
            if (!item || typeof item !== 'object') throw new Skip('quote line has no trustworthy duration');
            const line = item as Record<string, unknown>;
            const duration =
              line.verifiedMinutes ??
              line.scheduleMinutes ??
              line.timeEstimateMinutes ??
              line.estimatedMinutes ??
              line.durationMins;
            if (!Number.isSafeInteger(duration) || Number(duration) < 1)
              throw new Skip('quote line has no trustworthy duration');
            minutes += Number(duration);
          }
        }
        if (!Number.isSafeInteger(minutes) || (minutes < 1 && !r.completed_at))
          throw new Skip('open quote has no trustworthy duration; manual review required');
        const agreedShare = options.agreedLabourShares?.[r.id];
        if (
          r.is_draft !== true &&
          (typeof agreedShare !== 'number' ||
            !Number.isInteger(agreedShare) ||
            agreedShare < 0 ||
            agreedShare > 100)
        )
          throw new Skip('approved quote needs its reconciled old-system labour share');
        // A single preserved total avoids reinterpreting legacy batch discounts and extras.
        const jobId = await ensureJob(
          'personalized_quotes',
          r,
          r.customer_name,
          r.phone,
          r.email,
          r.job_description,
        );
        const result = await recordImportedQuote(scope, {
          jobId,
          sourceKey: r.id,
          standing: r.is_draft === true ? 'draft' : 'approved',
          approvedByPartyId: options.approverPartyId,
          agreedLabourSharePercent: agreedShare,
          lines: [
            {
              description: string(r.job_description) || 'Imported work',
              category: 'other',
              minutes,
              labourPence: total - materials,
              materialsPence: materials,
            },
          ],
          depositPence: deposit,
          by,
        });
        ids.set(key('personalized_quotes', r.id), jobId);
        return result.created ? 'imported' : 'existing';
      });
      await run('contractor_booking_requests', async (r) => {
        if (r.status !== 'accepted') throw new Skip('booking is not accepted');
        refuseHeldDepositRow(r.quote_id);
        const contractorPartyId = ids.get(
          key('handyman_profiles', string(r.assigned_contractor_id) || string(r.contractor_id)),
        );
        if (!contractorPartyId) throw new Skip('assigned contractor was not imported');
        const jobId =
          ids.get(key('personalized_quotes', string(r.quote_id))) ??
          (r.quote_id
            ? null
            : await ensureJob(
                'contractor_booking_requests',
                r,
                r.customer_name,
                r.customer_phone,
                r.customer_email,
                r.description,
              ));
        if (!jobId) throw new Skip('linked quote was not imported');
        const days = bookingDays(r);
        if (!upcoming(r)) throw new Skip('booking was before the cutover; history stays in the old app');
        if (!['am', 'pm', 'full_day'].includes(string(r.scheduled_slot)))
          throw new Skip('booking has no recognised slot');
        const slot = r.scheduled_slot as SlotType;
        const [currentJob] = await scope.tx
          .select({ stage: jobs.stage })
          .from(jobs)
          .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId)));
        const stage = currentJob!.stage;
        if (stage === 'scoping') throw new Skip('linked quote is a draft; approve it before booking');
        if (JOB_STAGES.indexOf(stage) > JOB_STAGES.indexOf('scheduled'))
          throw new Skip('linked job is already past scheduling');
        const result = await recordImportedBooking(
          scope,
          {
            jobId,
            contractorPartyId,
            days,
            slot,
            minutes: days.length * (slot === 'full_day' ? 480 : 240),
            by,
          },
          options.cutoverAt,
        );
        if (result.reason) throw new Skip(result.reason);
        if (result.created) {
          const id = stable(scope.businessId, `assignment:${r.id}`);
          await scope.tx
            .insert(assignments)
            .values({ id, businessId: scope.businessId, jobId, contractorPartyId, role: 'lead' });
          await appendEvent(scope, {
            type: 'assignment.made',
            actor: by,
            subjectId: id,
            payload: { jobId, contractorPartyId, role: 'lead' },
            idempotencyKey: `cutover:assignment:${r.id}`,
          });
          if (stage !== 'scheduled') {
            await scope.tx
              .update(jobs)
              .set({ stage: 'scheduled' })
              .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId)));
            await appendEvent(scope, {
              type: 'job.stage_changed',
              actor: by,
              subjectId: jobId,
              payload: { from: stage, to: 'scheduled' },
              idempotencyKey: `cutover:booked:${r.id}`,
            });
          }
        }
        if (result.bookingId) ids.set(key('contractor_booking_requests', r.id), result.bookingId);
        return result.created ? 'imported' : 'existing';
      });
      await run('invoices', async (r) => {
        if (!['sent', 'overdue'].includes(string(r.status)))
          throw new Skip('invoice is not an issued unpaid invoice');
        const balance = whole(r.balance_due),
          total = whole(r.total_amount),
          paid = whole(r.deposit_paid ?? 0);
        if (balance < 1 || balance !== total - paid) throw new Skip('invoice balance does not reconcile');
        if (await seen('invoices', r.id)) {
          ids.set(key('invoices', r.id), stable(scope.businessId, `invoice:${r.id}`));
          return 'existing';
        }
        refuseHeldDepositRow(r.quote_id);
        if (hasPaidTwin(r))
          throw new Skip('another invoice on this quote is marked paid; manual reconciliation required');
        const jobId =
          ids.get(key('personalized_quotes', string(r.quote_id))) ??
          (r.quote_id
            ? null
            : await ensureJob(
                'invoices',
                r,
                r.customer_name,
                r.customer_phone,
                r.customer_email,
                'Imported unpaid invoice',
              ));
        if (!jobId) throw new Skip('linked quote was not imported');
        const [live] = await scope.tx
          .select({ id: invoices.id })
          .from(invoices)
          .where(and(eq(invoices.businessId, scope.businessId), eq(invoices.jobId, jobId)));
        if (live) throw new Skip('job already has an invoice; manual balance reconciliation required');
        const [job] = await scope.tx
          .select({ customerPartyId: jobs.customerPartyId })
          .from(jobs)
          .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId)));
        const [last] = await scope.tx
          .select({ n: sql<number>`coalesce(max(${invoices.number}), 0)::int` })
          .from(invoices)
          .where(eq(invoices.businessId, scope.businessId));
        const invoiceId = stable(scope.businessId, `invoice:${r.id}`);
        const dueOn = openingBalanceDueOn(cutoverDay, r.due_date ? ukDay(r.due_date) : null);
        await scope.tx.insert(invoices).values({
          id: invoiceId,
          businessId: scope.businessId,
          jobId,
          customerPartyId: job!.customerPartyId,
          number: (last?.n ?? 0) + 1,
          lines: [
            {
              category: 'general_repairs',
              kind: 'labour',
              grossPence: balance,
              vatRate: 'zero',
              vatRateBps: 0,
            },
          ],
          paymentOption: 'deposit_then_balance',
          totalGrossPence: balance,
          vatPence: 0,
          dueOnAcceptancePence: 0,
          cisInScope: false,
          balanceDueOn: dueOn,
          balancePresentedAt: options.cutoverAt,
        });
        await appendEvent(scope, {
          type: 'invoice.issued',
          actor: by,
          subjectId: invoiceId,
          payload: {
            jobId,
            paymentOption: 'deposit_then_balance',
            totalGrossPence: balance,
            vatPence: 0,
            dueOnAcceptancePence: 0,
            cisInScope: false,
          },
          idempotencyKey: `cutover:invoices:${r.id}`,
        });
        await postEntry(scope, {
          kind: 'adjustment',
          jobId,
          occurredAt: options.cutoverAt,
          by,
          idempotencyKey: `cutover:opening:${r.id}`,
          postings: [debit('accounts_receivable', balance), credit('owner_equity', balance)],
        });
        return 'imported';
      });
      if (
        ![unpaid.sourcePence, unpaid.importedPence, unpaid.existingPence, unpaid.skippedPence].every(
          Number.isSafeInteger,
        )
      )
        throw new CutoverError('unpaid totals exceed safe whole-pence arithmetic');
      if (unpaid.sourcePence !== unpaid.importedPence + unpaid.existingPence + unpaid.skippedPence)
        throw new CutoverError('unpaid totals do not reconcile');
      for (const count of Object.values(counts))
        if (count.source !== count.imported + count.existing + count.skipped)
          throw new CutoverError('row totals do not reconcile');
      if (!options.dryRun && unpaid.unquantifiedRows > 0)
        throw new CutoverError('cannot apply an unquantified invoice balance');
      const report = { dryRun: options.dryRun, fingerprint, rows, counts, unpaid };
      if (options.dryRun) throw new PreviewRollback(report);
      return report;
    });
  } catch (error) {
    if (error instanceof PreviewRollback) return error.report;
    throw error;
  }
}
function ukDay(value: unknown): string {
  if (value == null || value === '') throw new Skip('missing date');
  const date = new Date(value instanceof Date ? value : String(value));
  if (!Number.isFinite(date.getTime())) throw new Skip('invalid date');
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/London',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}
