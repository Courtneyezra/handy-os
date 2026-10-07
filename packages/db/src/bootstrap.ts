import { systemActor } from '@handy-os/contracts';
import { eq } from 'drizzle-orm';
import { withBusiness, type Database } from './client';
import { appendEvent } from './events';
import { businesses } from './schema';

export interface BusinessBootstrap {
  id: string;
  slug: string;
  tradingName: string;
  isTest?: boolean;
}

/**
 * Make sure the configured deployment business exists. The id is the founder's, so a deploy can run this
 * again and leave the row as it is. The insert is the same path as every other business: one
 * transaction, one event. Two deploys at the same moment can race; bootstrap must run serially.
 */
export async function ensureBusiness(db: Database, spec: BusinessBootstrap): Promise<'created' | 'present'> {
  return withBusiness(db, { businessId: spec.id }, async (scope) => {
    const [existing] = await scope.tx
      .select({ id: businesses.id })
      .from(businesses)
      .where(eq(businesses.id, spec.id));
    if (existing) return 'present';
    await scope.tx.insert(businesses).values({
      id: spec.id,
      slug: spec.slug,
      tradingName: spec.tradingName,
      isTest: spec.isTest ?? false,
    });
    await appendEvent(scope, {
      type: 'business.created',
      actor: systemActor('bootstrap'),
      subjectId: spec.id,
      payload: { slug: spec.slug },
      idempotencyKey: `bootstrap:business.created:${spec.id}`,
    });
    return 'created';
  });
}
