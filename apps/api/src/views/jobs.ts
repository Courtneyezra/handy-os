/**
 * What the views share: a job as a card, read from the core tables.
 *
 * These reads decide nothing about a price, a match or a hold. Projected enquiry work follows
 * the current quote; stable intake line identities preserve detail through renames and removals.
 * Before task estimates exist, duration comes from that quote.
 */
import { JOB_STAGES, type JobCard, type JobStage } from '@handy-os/contracts';
import { loadCurrentQuoteVersions, onSiteMinutes } from '@handy-os/quoting';
import { jobContactPartyId, schema, type BusinessScope } from '@handy-os/db';
import { and, eq, inArray, ne, sql } from 'drizzle-orm';

const { documents, jobs, objectives, parties, properties, tasks } = schema;

/** The documents that are pictures of the job: what the customer sent, and the work before and after. */
export const PHOTO_KINDS = ['customer_photo', 'before', 'after'] as const;

/** The stages a job is still live in: everything before it is done with. */
export const OPEN_STAGES: readonly JobStage[] = JOB_STAGES.filter(
  (stage) => stage !== 'done' && stage !== 'closed' && stage !== 'cancelled' && stage !== 'not_serviceable',
);

export interface Material {
  name: string;
  quantity: number | null;
  unit: string | null;
  unitCostPence?: number;
}

export interface Address {
  line1: string | null;
  line2: string | null;
  town: string | null;
  postcode: string | null;
}

/** A job with what a card shows and what only some viewers may see. The caller decides which to send. */
export interface JobRecord {
  card: JobCard;
  /** Still live: in an open stage and not closed. */
  open: boolean;
  customerName: string;
  customerPartyId: string;
  scopeSummary: string | null;
  scopeVersion: number;
  scopeLines: Array<{
    description: string;
    minutes: number;
    aiMinutes: number | null;
    assumptions: string[];
    notIncluded: string[];
  }>;
  materials: Material[];
  address: Address;
  accessNotes: string | null;
  parkingNotes: string | null;
}

const text = (value: unknown): string | null =>
  typeof value === 'string' && value.trim() ? value.trim() : null;

const field = (bag: unknown, key: string): unknown =>
  bag && typeof bag === 'object' ? (bag as Record<string, unknown>)[key] : undefined;

/**
 * Read a job's scope for the sheet. The scope is the scoping lane's to shape; until it does, this
 * reads the two things a handyman needs from it (`summary`, and `materials` as name, quantity and
 * unit) and treats anything else, or anything malformed, as not there.
 */
export function readScope(scope: unknown): { summary: string | null; materials: Material[] } {
  const listed = field(scope, 'materials');
  const materials: Material[] = [];
  for (const item of Array.isArray(listed) ? listed : []) {
    const name = text(field(item, 'name'));
    if (!name) continue;
    const quantity = field(item, 'quantity');
    materials.push({
      name,
      quantity: typeof quantity === 'number' && Number.isFinite(quantity) && quantity >= 0 ? quantity : null,
      unit: text(field(item, 'unit')),
    });
  }
  return { summary: text(field(scope, 'summary')), materials };
}

/** Where a job is, coarsely: the town and the outward half of the postcode. Never the door. */
export function areaOf(address: Address): string | null {
  const outward = address.postcode?.split(/\s+/)[0] ?? null;
  return [address.town, outward].filter(Boolean).join(' ') || null;
}

/** The jobs with these ids, in this business, each as a record. An id the business does not hold is simply absent. */
export async function loadJobs(
  scope: BusinessScope,
  jobIds: readonly string[],
): Promise<Map<string, JobRecord>> {
  const ids = [...new Set(jobIds)];
  const records = new Map<string, JobRecord>();
  if (!ids.length) return records;

  const rows = await scope.tx
    .select({
      id: jobs.id,
      stage: jobs.stage,
      closedAt: jobs.closedAt,
      scope: jobs.scope,
      scopeVersion: jobs.scopeVersion,
      customerTimeframe: jobs.customerTimeframe,
      createdAt: jobs.createdAt,
      title: objectives.title,
      customerName: parties.displayName,
      // Who the work is arranged with: the tenant on a tenant's repair, who is also whom a handyman sees.
      customerPartyId: jobContactPartyId,
      address: properties.address,
      postcode: properties.postcode,
      accessNotes: properties.accessNotes,
      parkingNotes: properties.parkingNotes,
      visitAccessNotes: jobs.visitAccessNotes,
      visitParkingNotes: jobs.visitParkingNotes,
    })
    .from(jobs)
    .innerJoin(
      objectives,
      and(eq(objectives.businessId, jobs.businessId), eq(objectives.id, jobs.objectiveId)),
    )
    .innerJoin(parties, and(eq(parties.businessId, jobs.businessId), eq(parties.id, jobContactPartyId)))
    .leftJoin(properties, and(eq(properties.businessId, jobs.businessId), eq(properties.id, jobs.propertyId)))
    .where(and(eq(jobs.businessId, scope.businessId), inArray(jobs.id, ids)));

  const drafts = await loadCurrentQuoteVersions(scope, ids);
  const estimates = await scope.tx
    .select({ jobId: tasks.jobId, minutes: sql<number | null>`sum(${tasks.estimatedMinutes})::int` })
    .from(tasks)
    .where(
      and(eq(tasks.businessId, scope.businessId), inArray(tasks.jobId, ids), ne(tasks.status, 'cancelled')),
    )
    .groupBy(tasks.jobId);
  const minutes = new Map(estimates.map((row) => [row.jobId, row.minutes]));

  const pictures = await scope.tx
    .select({ jobId: documents.jobId, count: sql<number>`count(*)::int` })
    .from(documents)
    .where(
      and(
        eq(documents.businessId, scope.businessId),
        inArray(documents.jobId, ids),
        inArray(documents.kind, PHOTO_KINDS),
      ),
    )
    .groupBy(documents.jobId);
  const photos = new Map(pictures.map((row) => [row.jobId, row.count]));

  for (const row of rows) {
    const draft = drafts.get(row.id);
    const saved = readScope(row.scope);
    const projectedLines = field(row.scope, 'lines');
    const projected = draft && Array.isArray(projectedLines);
    const summary = projected
      ? draft.lines
          .map((line) => {
            const original = projectedLines.find(
              (item: unknown) => text(field(item, 'lineId')) === line.lineKey,
            );
            return [line.description, text(field(original, 'detail'))].filter(Boolean).join(': ');
          })
          .join('\n')
      : (saved.summary ?? draft?.lines.map((line) => line.description).join('\n') ?? null);
    const materials =
      !projected && saved.materials.length
        ? saved.materials
        : draft
          ? draft.lines.flatMap((line) =>
              line.materials.map((material) => ({
                name: material.name,
                quantity: material.quantity,
                unit: null,
                unitCostPence: material.unitCostPence,
              })),
            )
          : [];
    const scopeLines =
      (!minutes.has(row.id) || Array.isArray(field(row.scope, 'lines')) ? draft : undefined)?.lines.map(
        (line) => ({
          description: line.description,
          minutes: line.minutes,
          aiMinutes: line.aiMinutes,
          assumptions: Array.isArray(line.assumptions)
            ? line.assumptions.filter((v): v is string => typeof v === 'string')
            : [],
          notIncluded: Array.isArray(line.notIncluded)
            ? line.notIncluded.filter((v): v is string => typeof v === 'string')
            : [],
        }),
      ) ?? [];
    const address: Address = {
      line1: text(field(row.address, 'line1')),
      line2: text(field(row.address, 'line2')),
      town: text(field(row.address, 'town')),
      postcode: text(row.postcode),
    };
    records.set(row.id, {
      card: {
        jobId: row.id,
        ...(row.customerTimeframe ? { customerTimeframe: row.customerTimeframe } : {}),
        title: projected ? draft.lines.map((line) => line.description).join('; ') : row.title,
        stage: row.stage,
        area: areaOf(address),
        estimatedMinutes: minutes.get(row.id) ?? (draft ? onSiteMinutes(draft.lines) : null),
        photoCount: photos.get(row.id) ?? 0,
        materialCount: materials.length,
        createdAt: row.createdAt.toISOString(),
      },
      open: row.closedAt === null && OPEN_STAGES.includes(row.stage),
      customerName: row.customerName,
      customerPartyId: row.customerPartyId,
      scopeSummary: summary,
      scopeVersion: row.scopeVersion,
      scopeLines,
      materials,
      address,
      // What the customer left for this visit comes before the home's standing words.
      accessNotes: text(row.visitAccessNotes ?? row.accessNotes),
      parkingNotes: text(row.visitParkingNotes ?? row.parkingNotes),
    });
  }
  return records;
}
