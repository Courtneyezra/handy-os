import type { CustomerCharacterView } from '@handy-os/contracts';
import { schema, type BusinessScope } from '@handy-os/db';
import { upgradeCaseFile, type CaseFile } from '@handy-os/desk';
import { CHARACTER_LINES, characterOf } from '@handy-os/domain';
import { and, desc, eq, isNull } from 'drizzle-orm';

const { caseFiles, landlords } = schema;

const heldFacts = (file: CaseFile, dimension: string) =>
  (file.context?.picture?.facts ?? []).filter(
    (fact) =>
      fact.dimension === dimension &&
      fact.value !== null &&
      ['supported', 'confirmed'].includes(fact.status) &&
      fact.polarity !== 'negated' &&
      fact.basis !== 'staff_suggested' &&
      fact.confidenceBand !== 'low',
  );

/**
 * The character Ben's card shows, read from the customer's newest case file (their picture and the
 * desk's reading of their writing) and their record. Display only: it is never read for a price.
 */
export async function customerCharacter(
  scope: BusinessScope,
  input: { partyId: string; jobsPaid: number; anyBooked: boolean },
): Promise<CustomerCharacterView> {
  const [row] = await scope.tx
    .select({ record: caseFiles.record })
    .from(caseFiles)
    .where(
      and(
        eq(caseFiles.businessId, scope.businessId),
        eq(caseFiles.partyId, input.partyId),
        isNull(caseFiles.redactedAt),
      ),
    )
    .orderBy(desc(caseFiles.openedAt), desc(caseFiles.createdAt))
    .limit(1);
  const file = row ? upgradeCaseFile(row.record as unknown as CaseFile) : null;
  const value = (dimension: string) => (file ? (heldFacts(file, dimension)[0]?.value ?? null) : null);
  const [letter] = await scope.tx
    .select({ id: landlords.id })
    .from(landlords)
    .where(and(eq(landlords.businessId, scope.businessId), eq(landlords.partyId, input.partyId)))
    .limit(1);
  const property = value('property');
  const urgency = value('urgency');
  const detail = value('detail');
  const reading = characterOf({
    urgent: urgency === 'urgent' || urgency === 'danger',
    unbooked: !input.anyBooked,
    landlordOrAgent: !!letter || property === 'landlord' || property === 'managing_agent',
    businessPremises: property === 'business_premises',
    priceMinded: value('priceSensitivity') !== null,
    detail: detail === 'concise' || detail === 'standard' || detail === 'detailed' ? detail : null,
    style: file?.context?.writingStyle?.style ?? null,
    jobsPaid: input.jobsPaid,
  });
  return {
    character: reading.character,
    level: reading.level,
    line: CHARACTER_LINES[reading.character],
    because: reading.because,
    jobsPaid: input.jobsPaid,
  };
}
