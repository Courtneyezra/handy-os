import type { BusinessScope } from '@handy-os/db';
import { priorityWithheld } from '@handy-os/domain';
import { materialSourceOf, onSiteMinutes, type QuoteLineView } from '@handy-os/quoting';
import { diaryMinutes } from './availability-settings';
import { jobNeeds } from './job-needs';

/**
 * Whether Priority is withheld on these kept lines (`priorityWithheld`): read by the quote page, its
 * checkout and the desk's account of the page, so all three sell the same ways.
 */
export async function priorityWithheldOn(
  scope: BusinessScope,
  jobId: string,
  lines: readonly QuoteLineView[],
): Promise<boolean> {
  return priorityWithheld({
    minutes: await diaryMinutes(scope, onSiteMinutes(lines), lines),
    accreditations: (await jobNeeds(scope, jobId)).accreditations,
    lines: lines.map((line) => ({
      unresolved: line.unresolved,
      materials: line.materials.map((material) => ({
        offList: materialSourceOf(material) === 'allowance',
        customerSupplies: material.customerSupplies,
      })),
    })),
  });
}
