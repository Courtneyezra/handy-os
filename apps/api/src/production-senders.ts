import { originOf, registerSenderIdentity, senderIdentityFor, setPublicOrigin } from '@handy-os/comms';
import { systemActor, type ProductionConfig, type SenderChannel } from '@handy-os/contracts';
import { withBusiness, type Database } from '@handy-os/db';

/** Register configured business addresses once, through the existing channel service. */
export async function ensureProductionSenders(
  db: Database,
  config: Pick<
    ProductionConfig,
    'businessId' | 'businessTradingName' | 'twilioFromNumber' | 'resendFromEmail'
  >,
): Promise<void> {
  await withBusiness(db, { businessId: config.businessId }, async (scope) => {
    const channels: SenderChannel[] = ['email', 'whatsapp', 'sms', 'call'];
    for (const channel of channels) {
      const address = channel === 'email' ? config.resendFromEmail : config.twilioFromNumber;
      const existing = await senderIdentityFor(scope, channel);
      if (existing) {
        if (existing.address !== address) {
          throw new Error(
            `configured ${channel} sender differs from the registered sender; retire it through the channel service before changing it`,
          );
        }
        continue;
      }
      await registerSenderIdentity(scope, {
        channel,
        address,
        label: config.businessTradingName,
        by: systemActor('bootstrap'),
      });
    }
  });
}

/**
 * Give the business its app origin (`app.public_origin`) when nobody has set one: the host's own web
 * address. A handyman's notice builds its link on the setting alone, so without it his offer would
 * carry a bare path and no closed-window template. An origin a person set is never replaced.
 */
export async function ensurePublicOrigin(
  db: Database,
  config: Pick<ProductionConfig, 'businessId' | 'webBaseUrl'>,
): Promise<'set' | 'already_set'> {
  return withBusiness(db, { businessId: config.businessId }, async (scope) => {
    if (await originOf(scope)) return 'already_set';
    await setPublicOrigin(scope, new URL(config.webBaseUrl).origin, systemActor('bootstrap'));
    return 'set';
  });
}
