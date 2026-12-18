import type { DeskDeps } from '@handy-os/agents';
import { and, eq } from 'drizzle-orm';
import { isTenantsRepair, schema, withBusiness, type BusinessContext, type Database } from '@handy-os/db';
import { loadPaidCheckout } from '@handy-os/money';
import {
  createQuoteLink,
  findQuoteLinkForJob,
  loadQuoteForJob,
  lockJobQuoteLinks,
  quoteLink,
} from '@handy-os/quoting';
import { BookingNotConfirmedError, dateChangePicker } from '@handy-os/scheduling';
import { jobIdOf } from './quote-draft';

/**
 * The desk reads the assigned diary through Scheduling and returns the existing customer's picker.
 * Only a job paid for through its checkout has the picker on its quote page; any other is the handyman's.
 */
export function dateChangeLane(
  db: Database,
  context: BusinessContext,
  publicBaseUrl?: string,
): NonNullable<DeskDeps['dateChange']> {
  return async (file, suppliedJobId, now) => {
    const jobId = suppliedJobId ?? (await jobIdOf(db, context, file.id));
    if (!jobId) return null;
    return withBusiness(db, context, async (scope) => {
      await lockJobQuoteLinks(scope, jobId);
      if (!(await loadPaidCheckout(scope, jobId))) return null;
      // The picker is on the landlord's quote page: a tenant asking to move the visit is not sent it.
      const [owner] = await scope.tx
        .select({ partyId: schema.caseFiles.partyId })
        .from(schema.caseFiles)
        .where(and(eq(schema.caseFiles.businessId, scope.businessId), eq(schema.caseFiles.id, file.id)));
      if (await isTenantsRepair(scope, jobId, owner?.partyId)) return null;
      let picker;
      try {
        picker = await dateChangePicker(scope, jobId, now);
      } catch (error) {
        if (error instanceof BookingNotConfirmedError) return null;
        throw error;
      }
      const quote = await loadQuoteForJob(scope, jobId);
      if (!quote) return null;
      const [setting] = await scope.tx
        .select({ value: schema.settings.value })
        .from(schema.settings)
        .where(
          and(eq(schema.settings.businessId, scope.businessId), eq(schema.settings.key, 'app.public_origin')),
        );
      const origin = publicBaseUrl ?? (typeof setting?.value === 'string' ? setting.value : undefined);
      if (!origin) return null;
      await createQuoteLink(scope, { quoteId: quote.quoteId, by: 'agent:desk' });
      // The customer asked: a link that is a successor's after a hand-off is not theirs to be sent.
      const link = await findQuoteLinkForJob(scope, jobId);
      if (!link) return null;
      return {
        url: `${quoteLink(link.token, origin)}#change-date`,
        feePence: picker.feePence,
      };
    });
  };
}
