/**
 * THE CUSTOMER PRIVACY NOTICE'S FACTS: what the published notice (apps/web, `/privacy`) says that is
 * the business's own and so cannot be typed into the page.
 *
 *   who the business is     the business record's trading name, and its legal entity when it holds one
 *   who to write to         `compliance.privacy_contact`, set by the business; never a default. Unset,
 *                           the notice gives the desk's own numbers and says the desk passes it on
 *   how long records last   the retention policy, and only while its sweep is switched on: a period
 *                           the sweep does not apply is not promised
 *   how prices are set      whether prices follow the customer, so the notice describes it only while on
 *   which way opens         whether the quote page has three ways to book, so the same holds of that
 *   who else handles it     the processors the register records as in use, in the register's words,
 *                           so the notice changes with the register and holds no list of its own
 *
 * Proved by privacy-notice.test.ts.
 */
import { PrivacyContact, type Actor, type PrivacyNoticeView } from '@handy-os/contracts';
import { schema, writeSetting, type BusinessScope } from '@handy-os/db';
import { loadCustomerPriceConfig, loadQuotePageConfig } from '@handy-os/quoting';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import { PROCESSORS } from './processors';
import { loadRetentionPolicy } from './retention-policy';

const { businesses, senderIdentities, settings } = schema;

export const PRIVACY_CONTACT_SETTING = 'compliance.privacy_contact';

/** The privacy contact the business has set, or null: unset, or a row its shape does not accept. */
export async function loadPrivacyContact(scope: BusinessScope): Promise<PrivacyContact | null> {
  const [row] = await scope.tx
    .select({ value: settings.value })
    .from(settings)
    .where(and(eq(settings.businessId, scope.businessId), eq(settings.key, PRIVACY_CONTACT_SETTING)));
  const parsed = PrivacyContact.safeParse(row?.value);
  return parsed.success ? parsed.data : null;
}

/**
 * Set who a customer writes to about their information. The value is held to `PrivacyContact` (a
 * ZodError otherwise): an email address, a postal address, or both.
 */
export async function setPrivacyContact(
  scope: BusinessScope,
  contact: unknown,
  by: Actor,
): Promise<{ changed: boolean }> {
  const value = PrivacyContact.parse(contact);
  const { changed } = await writeSetting(scope, { key: PRIVACY_CONTACT_SETTING, value, by });
  return { changed };
}

/** Whether prices follow the customer for this business: the setting is on. Off when unset or unreadable. */
async function pricesFollowCustomer(scope: BusinessScope): Promise<boolean> {
  return (await loadCustomerPriceConfig(scope)).mode === 'apply';
}

/** The notice's facts for this business, or null when the business is not one this database holds. */
export async function loadPrivacyNotice(scope: BusinessScope): Promise<PrivacyNoticeView | null> {
  const [business] = await scope.tx
    .select({ name: businesses.tradingName, legalEntity: businesses.legalEntity })
    .from(businesses)
    .where(eq(businesses.id, scope.businessId));
  if (!business) return null;
  const senders = await scope.tx
    .select({ channel: senderIdentities.channel, address: senderIdentities.address })
    .from(senderIdentities)
    .where(
      and(
        eq(senderIdentities.businessId, scope.businessId),
        inArray(senderIdentities.channel, ['whatsapp', 'call']),
        isNull(senderIdentities.retiredAt),
      ),
    );
  const sender = (channel: 'whatsapp' | 'call') =>
    senders.find((row) => row.channel === channel)?.address ?? null;
  const policy = await loadRetentionPolicy(scope);
  const [routing] = await scope.tx
    .select({ value: settings.value })
    .from(settings)
    .where(and(eq(settings.businessId, scope.businessId), eq(settings.key, 'routing.outside_provider')));
  const trafficCheckOn = routing?.value === 'google_traffic';
  return {
    business: { name: business.name, legalEntity: business.legalEntity?.trim() || null },
    contact: await loadPrivacyContact(scope),
    desk: { whatsapp: sender('whatsapp'), phone: sender('call') },
    retention: policy.enabled
      ? {
          callRecordingDays: policy.days.call_recording,
          transcriptDays: policy.days.transcript,
          customerMediaDays: policy.days.customer_media,
          conversationDays: policy.days.conversation,
        }
      : null,
    customerPrice: await pricesFollowCustomer(scope),
    threeWays: (await loadQuotePageConfig(scope)).checkout.ways === 'three_ways',
    processors: PROCESSORS.filter((processor) => processor.status === 'in_use').map((processor) => ({
      name: processor.name,
      purpose:
        trafficCheckOn && processor.routesUse
          ? `${processor.purpose}. ${processor.routesUse.purpose}`
          : processor.purpose,
      data:
        trafficCheckOn && processor.routesUse
          ? [...processor.data, ...processor.routesUse.data]
          : [...processor.data],
      location: processor.location,
    })),
  };
}
