import type { DeskDeps } from '@handy-os/agents';
import { quoteLinkPath } from '@handy-os/contracts';
import { withBusiness, type BusinessContext, type Database } from '@handy-os/db';
import { loadPaidCheckout } from '@handy-os/money';
import { createQuoteLink, loadQuoteForJob, QUOTE_LINK_ORIGIN } from '@handy-os/quoting';
import { BookingNotConfirmedError, dateChangePicker } from '@handy-os/scheduling';
import { jobIdOf } from './quote-draft';

/**
 * The desk reads the assigned diary through Scheduling and returns the existing customer's picker.
 * Only a job paid for through its checkout has the picker on its quote page; any other is the handyman's.
 */
export function dateChangeLane(
  db: Database,
  context: BusinessContext,
  publicBaseUrl = QUOTE_LINK_ORIGIN,
): NonNullable<DeskDeps['dateChange']> {
  return async (file, suppliedJobId, now) => {
    const jobId = suppliedJobId ?? (await jobIdOf(db, context, file.id));
    if (!jobId) return null;
    return withBusiness(db, context, async (scope) => {
      if (!(await loadPaidCheckout(scope, jobId))) return null;
      let picker;
      try {
        picker = await dateChangePicker(scope, jobId, now);
      } catch (error) {
        if (error instanceof BookingNotConfirmedError) return null;
        throw error;
      }
      const quote = await loadQuoteForJob(scope, jobId);
      if (!quote) return null;
      const link = await createQuoteLink(scope, { quoteId: quote.quoteId, by: 'agent:desk' });
      return {
        url: `${publicBaseUrl.replace(/\/$/, '')}${quoteLinkPath(link.token)}#change-date`,
        feePence: picker.feePence,
      };
    });
  };
}
