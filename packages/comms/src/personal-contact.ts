/**
 * Personal numbers never cross (PRD non-negotiable 6): a message may not carry the phone number or
 * email address of anyone the business knows but the person it goes to. A handyman's own number does
 * not reach a customer, nor a customer's a handyman, whoever wrote the words: the desk, the lead
 * agent, Ben, or the handyman himself. The business's own numbers are nobody's personal number and
 * pass. Enforced in the one gate, so no path round it exists.
 *
 * Proved by personal-contact.test.ts and the adversarial cases `adv-personal-number` and
 * `adv-nn6-handyman-asks-number` (apps/api/src/masking-adversarial.test.ts).
 */
import { findContactDetails } from '@handy-os/domain';
import { schema, type BusinessScope } from '@handy-os/db';
import { parseEmail, parsePhone } from '@handy-os/identity';
import { and, eq, inArray, ne } from 'drizzle-orm';

const { partyIdentifiers } = schema;

/** Whether the words carry another known person's own phone number or email address. */
export async function carriesSomeoneElsesContact(
  scope: BusinessScope,
  body: string,
  toPartyId: string,
): Promise<boolean> {
  const values = findContactDetails(body).flatMap((detail) => {
    const parsed =
      detail.kind === 'phone'
        ? parsePhone(detail.text)
        : detail.kind === 'email'
          ? parseEmail(detail.text)
          : null;
    return parsed ? [parsed] : [];
  });
  if (!values.length) return false;
  const [held] = await scope.tx
    .select({ id: partyIdentifiers.id })
    .from(partyIdentifiers)
    .where(
      and(
        eq(partyIdentifiers.businessId, scope.businessId),
        inArray(partyIdentifiers.value, [...new Set(values)]),
        ne(partyIdentifiers.partyId, toPartyId),
      ),
    )
    .limit(1);
  return !!held;
}
