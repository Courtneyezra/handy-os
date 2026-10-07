import { registerSenderIdentity, senderIdentityFor } from '@handy-os/comms';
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
