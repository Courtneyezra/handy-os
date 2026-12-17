/**
 * The durable record behind the recruiting counts: when a draft stands unsent because nobody covers
 * it, one event per version names its sub-categories and postcode district. A later booking cannot
 * erase it, so a week's count of unmet work stays what it was. Never a name or an address.
 */
import { systemActor } from '@handy-os/contracts';
import { appendEvent, schema, type BusinessScope } from '@handy-os/db';
import { postcodeDistrict } from '@handy-os/domain';
import { and, eq } from 'drizzle-orm';

const BY = systemActor('unsent_quotes');

export const subCategoriesOf = (lines: ReadonlyArray<{ category: string; subcategories?: string[] }>) => [
  ...new Set(lines.flatMap((line) => (line.subcategories?.length ? line.subcategories : [line.category]))),
];

export async function recordNobodyCouldTake(
  scope: BusinessScope,
  version: {
    id: string;
    jobId: string;
    lines: ReadonlyArray<{ category: string; subcategories?: string[] }>;
  },
  now: Date,
): Promise<void> {
  const key = `quote.nobody_could_take:${version.id}`;
  // Once for a version: the watch asks again every pass while the draft stands.
  const [seen] = await scope.tx
    .select({ id: schema.events.id })
    .from(schema.events)
    .where(and(eq(schema.events.businessId, scope.businessId), eq(schema.events.idempotencyKey, key)));
  if (seen) return;
  const [row] = await scope.tx
    .select({ postcode: schema.properties.postcode })
    .from(schema.jobs)
    .leftJoin(
      schema.properties,
      and(
        eq(schema.properties.businessId, schema.jobs.businessId),
        eq(schema.properties.id, schema.jobs.propertyId),
      ),
    )
    .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, version.jobId)));
  await appendEvent(scope, {
    type: 'quote.nobody_could_take',
    actor: BY,
    subjectId: version.id,
    payload: {
      jobId: version.jobId,
      subCategories: subCategoriesOf(version.lines),
      area: (row?.postcode && postcodeDistrict(row.postcode)) || 'unplaced',
    },
    idempotencyKey: key,
    occurredAt: now,
    jobId: version.jobId,
  });
}
